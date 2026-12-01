import type { Asset, Item, Project, Track, VideoItem } from '../model/types';
import { frameIndexAt, loadAnim, peekAnim } from './animImage';
import { AudioOut, fadeGain, isIOSDevice } from './audio';
import { Compositor, videoFrameCount } from './compositor';
import { stageLayout } from './stage';
import { VideoPool } from './mediaPool';
import { expandThumbs, thumbCount, thumbIndex } from './thumbs';
import {
  HANDOVER_A_LAG,
  HANDOVER_AFTER,
  handoverRemain,
  inHandover,
  pickSource,
  rampShown,
} from './handover';
import { setKineticPlaying } from './kinetic/render';
import { activeTransition, earlyOf, transitionAudioGain, transitionSpan } from './transitions';
import {
  FRAME_SIDE,
  FRAME_SIDE_SMOOTH,
  TransitionFrames,
  transitionNeeds,
  type FrameNeed,
} from './transitionFrames';
import { showPlaceholders } from './placeholder';
import { driftPlan, hiddenSyncPlan, videoSyncPlan } from './videoSync';
import { captureThumb } from './probe';
import { buildScene, canTransition } from './scene';
import { previewSizeFor } from './previewQuality';
import { thumbOf } from './labels';
import { onMaskReady } from './maskBitmap';
import { audioRetained } from './audioRanges';
import { baseMediaTrack, sourceTimeAt, sourceTimeClamped, totalDuration } from './timeline';

type Deps = {
  getProject: () => Project | null;
  urlFor: (assetId: string) => string | undefined;
  /** 素材沒有縮圖時，播放器拿到畫面後順手擷取一張（iPhone 匯入時可能產生不出來） */
  onThumb?: (assetId: string, thumbs: string[]) => void;
  /** iPhone 擋住了出聲播放（要使用者再按一次播放） */
  onAudioBlocked?: () => void;
  /** 播放了幾秒，同時有 2 支以上影片，平均每秒不到 20 格：建議改用流暢預覽（只通知一次） */
  onSlow?: () => void;
  /** 流暢預覽（畫布小一半） */
  smooth?: boolean;
  /** 同時要播的影片超過影片池上限，多的格子先改畫縮圖（只通知一次） */
  onPoolFull?: () => void;
};
type Listener = (t: number, playing: boolean) => void;

/** 影片和時鐘差超過這個秒數才硬跳（會頓一下）；小的差距用 playbackRate 慢慢追 */
const IOS = isIOSDevice();
const PREFETCH_S = 1.0;
/** 有轉場的片段多提前這麼多秒開始準備（要同時解兩支影片，來不及會卡） */
const PREFETCH_TRANSITION_S = 2.5;
/** 轉場的 B 提早這麼多秒開始（靜音）播放暖機 */
const WARM_S = 1.2;
/** 等一下再轉：最多停這麼多秒 */
const STALL_S = 0.3;
const POOL_SIZE = 6;
const MUSIC_POOL_SIZE = 3;

export { driftPlan };

/** 預覽畫面的內部解析度：長邊 960（1:1 也是 960）；流暢預覽 480 */
export function previewSize(
  p: Pick<Project, 'width' | 'height'>,
  smooth = false,
  aspect?: number,
): { width: number; height: number } {
  return previewSizeFor(p, smooth, aspect);
}

/**
 * 預覽播放引擎。時間由時鐘驅動；每個 t 算出要畫的圖層（主軌＋疊加＋文字…），
 * 影片物件各用一個 <video>（VideoPool），再交給 Pixi 合成到 canvas。
 * 即將開始的片段/疊加會提前載入並停在起點，切換時不會黑畫面。
 */
export class Player {
  private t = 0;
  private playing = false;
  private raf = 0;
  private renderRaf = 0;
  private wallStart = 0;
  private tStart = 0;
  private listeners = new Set<Listener>();
  private images = new Map<string, HTMLImageElement>();
  /** 播放時逐格補縮圖：每個素材補過哪幾格、上次補的時間 */
  private thumbSlots = new Map<string, Set<number>>();
  private thumbAt = new Map<string, number>();
  /** 除錯／測試用：播放時每秒畫了幾格、每格畫面合成花多久 */
  private statFrames = 0;
  private statSince = 0;
  private statMs = 0;
  private statFps = 0;
  private statAvgMs = 0;
  private statBuild = 0;
  private statComp = 0;
  private statUpload = 0;
  private statPrep = 0;
  private statDraw = 0;
  private statGpu = 0;
  private accPrep = 0;
  private accDraw = 0;
  private accGpu = 0;
  private accBuild = 0;
  private accComp = 0;
  private accUpload = 0;
  private seg = { build: 0, comp: 0, upload: 0, prep: 0, draw: 0, gpu: 0 };
  private videoInfo = '';
  /** 這一刻正在轉場的片段 id（A、B）：對時規則放寬、統計轉場掉格 */
  private transIds = new Set<string>();
  /** 剛結束轉場的前一段（上一格是轉場的 A、這一格不是）：合成器一定要刪掉它的圖層 */
  private endedA: ReadonlySet<string> = new Set();
  /** 每個影片物件最後一次套用的聲音倍數（測試、效能框用） */
  private gains = new Map<string, number>();
  private trans = { frames: 0, drops: 0, hardSeeks: 0, lastAt: 0, lastSeek: '' };
  /** 轉場用的預先解好的畫面（背景解碼，見 transitionFrames.ts） */
  private frames = new TransitionFrames({
    projectId: () => this.deps.getProject()?.id,
    getAsset: (id) => this.deps.getProject()?.assets.find((a) => a.id === id),
  });
  private framesProject: Project | null = null;
  private framesNeeds: FrameNeed[] = [];
  private framesAt = -1e9;
  /** 預先解碼開關（測試用：關掉就一定走「等一下再轉」） */
  predecode = true;
  /** 轉場預先解好的畫面：已解好幾個／共幾個（測試用） */
  framesState(): { ready: number; total: number; bytes: number } {
    return { ready: this.frames.ready, total: this.frames.total, bytes: this.frames.usedBytes };
  }
  /** 等一下再轉（備用）：轉場開始時後一段還沒畫面、預先解好的也沒有，播放時間停在原地最多 STALL_S 秒 */
  private stallWanted = false;
  private stalled = false;
  private stallLeft = 0;
  private lastTickAt = 0;
  /** 最近一次轉場的畫面來源統計：預先解好的幾格、影片幾格、等了幾毫秒 */
  private transSrc = { cached: 0, video: 0, waitMs: 0 };
  /** 轉場前後換手：用了預解圖幾格、換回影片幾次、換回影片時差多少秒（最大） */
  private hand = { cached: 0, back: 0, diff: 0 };
  /** 這一刻正在轉場的片段是前一段（a）還是後一段（b） */
  private transRole = new Map<string, 'a' | 'b'>();
  /** 前一段 A 進換手範圍時 <video> 落後時鐘多少秒（轉場中預解圖畫「目標 − 落後」那一格，跟 A 的聲音、之前看到的畫面接得上） */
  private aLag = new Map<string, { lag: number; at: number }>();
  /** 藏起來的影片的預約對時：什麼時候 play()、已經重對幾次 */
  private hid = new WeakMap<HTMLVideoElement, { playAt: number | null; tries: number }>();
  /** play() 起跑延遲量測：呼叫 play() 的時間與當時的 currentTime；最近幾次的毫秒數 */
  private probes = new WeakMap<HTMLVideoElement, { at: number; from: number; viaFrame?: boolean }>();
  private lats: number[] = (() => {
    try {
      const v = Number(localStorage.getItem('vc-play-lat'));
      return v >= 100 && v <= 2000 ? [v] : [];
    } catch {
      return [];
    }
  })();
  private playTimers = new WeakMap<HTMLVideoElement, number>();
  /** 這次播放中，為了對時重新 seek 預約的次數（效能框用） */
  private resyncs = 0;
  /** 後一段 B 的 <video> 狀態（效能框「B：」那行）：接縫那一刻的狀態、play() 被拒絕、各種原因的 pause() 次數 */
  private bStat: {
    seam: string;
    rejects: number;
    rejName: string;
    pauses: Record<string, number>;
  } = { seam: '', rejects: 0, rejName: '', pauses: {} };
  /** 暫停時動態字卡預覽畫什麼：'final'＝播放時真的會看到的那一格（預設，所見即所得）；'now'＝當下這一格（一格一格看特效）。記在這支手機上 */
  kineticPause: 'final' | 'now' = (() => {
    try {
      return localStorage.getItem('vc-kn-pause') === 'now' ? 'now' : 'final';
    } catch {
      return 'final';
    }
  })();
  setKineticPause(mode: 'final' | 'now') {
    this.kineticPause = mode;
    try {
      localStorage.setItem('vc-kn-pause', mode);
    } catch {
      /* 沒有儲存空間就算了 */
    }
    if (!this.playing) this.render(this.t);
  }
  /** 測試用：讓 <video> 的 play() 晚這麼多毫秒才呼叫（模擬 iPhone 的起跑延遲） */
  playDelayMs = 0;
  private transHeavyTold = false;
  private videoCount = 0;
  /** 效能框用：這一格正在解碼的每支影片（解碼後的大小、用預覽檔還是原檔）、播放中每秒格數的最低值 */
  private sources: string[] = [];
  private fpsMin = Infinity;
  private poolFullTold = false;
  offMask: (() => void) | null = null;
  private thumbImgs = new Map<string, HTMLImageElement>();
  private slowSecs = 0;
  private slowTold = false;
  /** 「看原色」：這些物件（或 'all'＝整個專案）暫時不調色（不改專案資料、不進復原紀錄） */
  private bypass: Set<string> | 'all' | null = null;
  /** 裁切模式：暫時把某個物件換成「完整畫面」來畫（不改專案資料） */
  private patch: { itemId: string; apply: (it: VideoItem) => VideoItem } | null = null;

  private constructor(
    readonly compositor: Compositor,
    private pool: VideoPool,
    private music: VideoPool,
    private deps: Deps,
    readonly audio: AudioOut = new AudioOut(),
  ) {}

  static async create(
    opts: { host: HTMLElement; canvas: HTMLCanvasElement; aspect?: number } & Deps,
  ): Promise<Player> {
    const p = opts.getProject();
    const size = p ? previewSize(p, opts.smooth, opts.aspect) : { width: 540, height: 960 };
    const lay = stageLayout(size.width, size.height, opts.aspect);
    const compositor = await Compositor.create({
      ...size,
      canvas: opts.canvas,
      canvasWidth: lay.baseW,
      canvasHeight: lay.baseH,
      offsetX: lay.offX,
      offsetY: lay.offY,
    });
    let player: Player | null = null;
    const pool = new VideoPool(opts.host, POOL_SIZE, () => player?.scheduleRender());
    const music = new VideoPool(opts.host, MUSIC_POOL_SIZE, () => {}, 'audio');
    player = new Player(compositor, pool, music, opts);
    const p2 = player;
    p2.offMask = onMaskReady(() => p2.scheduleRender());
    return player;
  }

  get time() {
    return this.t;
  }
  get isPlaying() {
    return this.playing;
  }
  /** 最近一次畫的畫面是不是全部準備好了（換預覽畫質重建引擎時，等它好了才拿掉暫存的舊畫面） */
  private settledNow = false;
  get settled() {
    return this.settledNow;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const l of this.listeners) l(this.t, this.playing);
  }

  private total(): number {
    const p = this.deps.getProject();
    return p ? totalDuration(p) : 0;
  }

  seek(t: number) {
    this.t = Math.min(Math.max(t, 0), this.total());
    if (this.playing) {
      this.wallStart = performance.now();
      this.tStart = this.t;
    }
    this.render(this.t);
    this.emit();
  }

  /** 只更新畫面到 t 秒，不移動播放頭（修剪時預覽邊緣畫格用） */
  peek(t: number) {
    if (!this.playing) this.render(Math.min(Math.max(t, 0), this.total()));
  }

  play() {
    const total = this.total();
    if (total <= 0 || this.playing) return;
    if (this.t >= total - 0.01) this.t = 0;
    this.audio.unlock(); // 要在使用者點擊當下：解鎖聲音、設成「播放」類別（靜音模式也有聲音）
    this.playing = true;
    setKineticPlaying(true);
    this.lastTickAt = 0;
    this.stalled = false;
    this.statSince = 0;
    this.statFrames = 0;
    this.statMs = 0;
    this.resyncs = 0;
    for (const v of this.pool.els) delete v.dataset.seamT; // 這次播放重新記「接縫那一刻」的狀態
    this.bStat = { seam: '', rejects: 0, rejName: '', pauses: {} };
    this.wallStart = performance.now();
    this.tStart = this.t;
    this.render(this.t); // 目前要播的影片在這裡同步 play()（還在點擊裡）
    this.pool.unlock(); // 其他停著等著的影片也趁現在解鎖
    this.music.unlock(); // 背景音樂的 <audio> 也一樣要在點擊裡解鎖
    this.emit();
    this.raf = requestAnimationFrame(this.tick);
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    setKineticPlaying(false);
    cancelAnimationFrame(this.raf);
    this.render(this.t);
    this.emit();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  /** 專案內容改變後呼叫：修正播放頭並重新對畫面 */
  refresh() {
    const total = this.total();
    if (this.t > total) this.t = total;
    this.render(this.t);
    this.emit();
  }

  scheduleRender() {
    if (this.playing || this.renderRaf) return;
    this.renderRaf = requestAnimationFrame(() => {
      this.renderRaf = 0;
      if (!this.playing) this.render(this.t);
    });
  }

  private tick = () => {
    if (!this.playing) return;
    const total = this.total();
    const nowMs = performance.now();
    const dtMs = this.lastTickAt ? nowMs - this.lastTickAt : 0;
    this.lastTickAt = nowMs;
    const t = this.tStart + (nowMs - this.wallStart) / 1000;
    if (t >= total) {
      this.t = total;
      this.playing = false;
      setKineticPlaying(false);
      this.render(total);
      this.emit();
      return;
    }
    this.t = t;
    const r0 = performance.now();
    this.stallWanted = false;
    this.render(t);
    // 等一下再轉（備用）：轉場裡後一段還沒畫面（預先解好的沒有、影片也沒準備好）→ 這一格的時間不前進，最多 STALL_S 秒
    if (this.stallWanted && this.stallLeft > 0) {
      const d = Math.min(dtMs, this.stallLeft * 1000);
      this.stallLeft -= d / 1000;
      this.transSrc.waitMs += d;
      this.wallStart += dtMs;
      this.stalled = true;
    } else this.stalled = false;
    this.recordStats(r0);
    this.emit();
    this.raf = requestAnimationFrame(this.tick);
  };

  private recordStats(renderStart: number) {
    const now = performance.now();
    this.statMs += now - renderStart;
    this.accBuild += this.seg.build;
    this.accComp += this.seg.comp;
    this.accUpload += this.seg.upload;
    this.accPrep += this.seg.prep;
    this.accDraw += this.seg.draw;
    this.accGpu += this.seg.gpu;
    this.statFrames++;
    if (this.statSince === 0) this.statSince = now;
    if (now - this.statSince >= 1000) {
      this.statFps = (this.statFrames * 1000) / (now - this.statSince);
      if (this.playing) this.fpsMin = Math.min(this.fpsMin, this.statFps);
      else this.fpsMin = Infinity;
      // 連續 3 秒：播放中、同時 2 支以上影片、每秒不到 20 格 → 建議流暢預覽
      if (this.playing && this.videoCount >= 2 && this.statFps < 20) this.slowSecs++;
      else this.slowSecs = 0;
      if (this.slowSecs >= 3 && !this.slowTold) {
        this.slowTold = true;
        this.deps.onSlow?.();
      }
      this.statAvgMs = this.statMs / this.statFrames;
      this.statBuild = this.accBuild / this.statFrames;
      this.statComp = this.accComp / this.statFrames;
      this.statUpload = this.accUpload / this.statFrames;
      this.statPrep = this.accPrep / this.statFrames;
      this.statDraw = this.accDraw / this.statFrames;
      this.statGpu = this.accGpu / this.statFrames;
      this.accBuild = this.accComp = this.accUpload = this.accPrep = this.accDraw = this.accGpu = 0;
      this.statFrames = 0;
      this.statMs = 0;
      this.statSince = now;
    }
  }

  /** 最近一秒的播放畫格數與每格各段花的毫秒（算場景／影片上傳／整個合成）、掉格數、目前影片資訊 */
  /** 每個影片物件目前的聲音倍數（含轉場聲音） */
  audioGains(): Record<string, number> {
    return Object.fromEntries(this.gains);
  }

  /** 效能框要看「等 GPU」那一段時打開（每格多等一次 gl.finish，會稍微拖慢） */
  setMeasureGpu(on: boolean) {
    this.compositor.measureGpu = on;
  }

  stats(): {
    fps: number;
    renderMs: number;
    buildMs: number;
    compMs: number;
    uploadMs: number;
    /** 合成再拆開：準備圖層、送出繪製（含影片貼圖上傳）、等 GPU 畫完（要開「顯示播放效能」才量） */
    prepMs: number;
    drawMs: number;
    gpuMs: number;
    /** 播放中真的重畫了幾格、因為畫面沒變而跳過幾格（累計） */
    renders: number;
    /** 播放中影片畫面凍住的次數（影片時間在走、畫面卻沒更新；應該是 0） */
    frozen: number;
    skipped: number;
    dropped: number;
    video: string;
    /** 最近一次轉場：畫了幾格、兩格間隔超過 50ms 的次數、為了追時間硬 seek 的次數 */
    transition: {
      frames: number;
      drops: number;
      hardSeeks: number;
      lastSeek: string;
      /** 這次轉場畫面的來源：預先解好的幾格、影片幾格、等了幾毫秒（做法二）；預先解好幾個轉場／共幾個 */
      cached: number;
      video: number;
      waitMs: number;
      ready: number;
      total: number;
      /** 轉場前後換手：用預解圖的格數、換回影片的次數、換回影片時兩邊差幾秒（最大，應 ≤ 0.04） */
      handCached: number;
      handBack: number;
      handDiff: number;
      /** play() 到真的開始動的中位數（毫秒）、這次播放為了對時重新 seek 預約的次數 */
      lat: number;
      resync: number;
      /** 後一段 B 的 <video>：接縫那一刻的狀態、play() 被拒絕、各原因的 pause() 次數 */
      bSeam: string;
      bRejects: string;
      bPauses: string;
    };
    /** 目前每支在解碼的影片：解碼大小＋預覽檔／原檔 */
    sources: string[];
    /** 同時在用的影片數、影片池裡總共開著幾個解碼器 */
    decoders: number;
    pool: number;
    /** 預覽合成畫布的大小 */
    canvas: string;
    /** 這次播放中每秒格數的最低值（0＝還沒播） */
    fpsMin: number;
    /** 聲音（AudioContext）狀態 */
    audio: string;
  } {
    let dropped = 0;
    for (const v of this.pool.els) {
      if (v.paused) continue;
      dropped += v.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0;
    }
    return {
      fps: this.statFps,
      renderMs: this.statAvgMs,
      buildMs: this.statBuild,
      compMs: this.statComp,
      uploadMs: this.statUpload,
      prepMs: this.statPrep,
      drawMs: this.statDraw,
      gpuMs: this.statGpu,
      renders: this.compositor.renders,
      frozen: this.compositor.frozen,
      skipped: this.compositor.skipped,
      dropped,
      video: this.videoInfo,
      transition: {
        frames: this.trans.frames,
        drops: this.trans.drops,
        hardSeeks: this.trans.hardSeeks,
        lastSeek: this.trans.lastSeek,
        cached: this.transSrc.cached,
        video: this.transSrc.video,
        waitMs: Math.round(this.transSrc.waitMs),
        ready: this.frames.ready,
        total: this.frames.total,
        handCached: this.hand.cached,
        handBack: this.hand.back,
        handDiff: Math.round(this.hand.diff * 1000) / 1000,
        lat: Math.round(this.latency() * 1000),
        resync: this.resyncs,
        bSeam: this.bStat.seam,
        bRejects: `${this.bStat.rejects}${this.bStat.rejName ? ` ${this.bStat.rejName}` : ''}`,
        bPauses: Object.entries(this.bStat.pauses)
          .map(([k, v]) => `${k} ${v}`)
          .join(' '),
      },
      sources: this.sources,
      decoders: this.videoCount,
      pool: this.pool.els.length,
      canvas: `${this.compositor.width}×${this.compositor.height}`,
      fpsMin: Number.isFinite(this.fpsMin) ? this.fpsMin : 0,
      audio: this.audio.state,
    };
  }

  private imageFor(assetId: string): HTMLImageElement | null {
    let img = this.images.get(assetId);
    if (!img) {
      const url = this.deps.urlFor(assetId);
      if (!url) return null;
      img = new Image();
      img.onload = () => this.scheduleRender();
      img.src = url;
      this.images.set(assetId, img);
    }
    return img;
  }

  /** 前一段 A 進換手範圍（第一格）時記下 <video> 落後時鐘多少秒（0～HANDOVER_A_LAG），回傳這個落後 */
  private noteALag(id: string, t: number, d: number): number {
    let e = this.aLag.get(id);
    if (!e || t < e.at || t - e.at > 3) {
      e = { lag: d > 0.04 ? Math.min(d, HANDOVER_A_LAG) : 0, at: t };
      this.aLag.set(id, e);
    }
    return e.lag;
  }

  /** play() 到真的開始動的時間（秒）：最近幾次的中位數，預設 0.35，夾在 0.1～0.8 */
  private latency(): number {
    if (this.lats.length === 0) return 0.35;
    const a = [...this.lats].sort((x, y) => x - y);
    return Math.min(Math.max(a[a.length >> 1]! / 1000, 0.1), 0.8);
  }

  private probeLatency(el: HTMLVideoElement) {
    const pr = this.probes.get(el);
    if (!pr || pr.viaFrame) return; // 有 requestVideoFrameCallback 的瀏覽器改用它量（見 startPlay）
    if (el.seeking) {
      this.probes.delete(el);
      return;
    }
    if (!el.paused && el.currentTime !== pr.from) {
      this.probes.delete(el);
      this.noteLatency(performance.now() - pr.at);
    }
  }

  private noteLatency(ms: number) {
    if (ms >= 2000) return;
    this.lats = [...this.lats.slice(-4), ms];
    // 記在這支手機上：下次打開直接用，不用從預設值重新猜
    try {
      localStorage.setItem('vc-play-lat', String(Math.round(this.latency() * 1000)));
    } catch {
      /* 沒有儲存空間（私密瀏覽）就算了 */
    }
  }

  /** 暫停一支影片，記下原因（效能框「B：」那行：看是誰把後一段的影片停掉的） */
  private pauseVideo(el: HTMLVideoElement, why: string, isB = false) {
    if (el.paused) return;
    el.pause();
    if (isB) this.bStat.pauses[why] = (this.bStat.pauses[why] ?? 0) + 1;
  }

  private startPlay(el: HTMLVideoElement) {
    if (this.playTimers.has(el)) return;
    const asked = performance.now();
    const go = () => {
      this.playTimers.delete(el);
      if (!this.playing) return;
      const from = el.currentTime;
      const viaFrame = typeof el.requestVideoFrameCallback === 'function';
      this.probes.set(el, { at: asked, from, viaFrame });
      // 起跑延遲＝要求 play() 到「第一個比 play() 當時更後面的新畫面」真的呈現（iPhone 上 currentTime 一下就動，不代表畫面出來了）
      if (viaFrame) {
        const tick = (_now: number, meta: { mediaTime: number }) => {
          if (this.probes.get(el)?.at !== asked) return;
          if (meta.mediaTime > from + 0.02) {
            this.probes.delete(el);
            this.noteLatency(performance.now() - asked);
          } else if (performance.now() - asked < 2000) el.requestVideoFrameCallback(tick);
          else this.probes.delete(el);
        };
        el.requestVideoFrameCallback(tick);
      }
      el.play().catch((e: unknown) => {
        this.bStat.rejects++;
        if (e instanceof DOMException) this.bStat.rejName = e.name;
        // 沒有出聲播放的許可（iPhone）：停下來請使用者再按一次播放（那一下點擊就能解鎖）
        if (e instanceof DOMException && e.name === 'NotAllowedError' && !el.muted) this.blocked();
      });
    };
    if (this.playDelayMs > 0) this.playTimers.set(el, window.setTimeout(go, this.playDelayMs));
    else go();
  }

  private cancelPlay(el: HTMLVideoElement) {
    const id = this.playTimers.get(el);
    if (id !== undefined) {
      clearTimeout(id);
      this.playTimers.delete(el);
    }
  }

  private syncVideo(el: HTMLVideoElement, item: VideoItem, asset: Asset, track: Track, t: number) {
    const s = sourceTimeClamped(item, t, asset);
    // 轉場裡的虛擬物件（提前出現的 B、延長的 A）是靜音的；聲音改用「原本的物件」＋轉場聲音倍數算，兩段才能交叉淡化
    const orig = (track.items.find((x) => x.id === item.id) as VideoItem | undefined) ?? item;
    let tg = transitionAudioGain(track.items, orig, t);
    if (this.audio.mode === 'element') tg = tg >= 0.5 ? 1 : 0; // 舊 iPhone 只能開／關
    const vol =
      orig.volume *
      fadeGain(t - orig.start, orig.duration, orig.fadeIn, orig.fadeOut) *
      (audioRetained(orig, s) ? 1 : 0) *
      tg;
    // 版型格子空檔裡的停格：沒有聲音、暫停在那一格（不 play()）
    const held = !!item.hold;
    const vol2 = held ? 0 : vol;
    this.gains.set(item.id, vol2);
    this.audio.apply(el, vol2, !!track.muted || !asset.hasAudio);
    if (held) {
      this.pauseVideo(el, 'held');
      if (!el.seeking && Math.abs(el.currentTime - s) > 0.05) el.currentTime = s;
      return;
    }
    if (this.playing && !this.stalled) {
      const transitioning = this.transIds.has(item.id);
      // 後一段（B）：從暖機到轉場結束後 1 秒是保護期，不輕易硬 seek（seek 中的影片沒有畫面，轉場會黑掉）
      const span = orig.transitionIn ? transitionSpan(track.items, orig) : null;
      // 保護期（不輕易硬 seek）：只有「暖機」（轉場開始前）、以及轉場中「這一格沒有預解圖、真的要顯示 <video>」的時候。
      // 轉場中有預解圖就不需要保護：<video> 沒人看，趁這時把時間追對，轉場結束換回 <video> 時才對得上
      const cachedNow = this.predecode && !!this.frames.frameAt(asset.id, s);
      const warm = !!span && t < span.cut - span.before;
      this.probeLatency(el);
      videoFrameCount(el); // 藏著的時候也讓瀏覽器一直呈現新畫面，換手那一刻第一次上傳才不會是舊畫面
      // 藏起來（沒人看）的後一段：暖機中、轉場中和換手範圍裡畫的是預解圖。這時 <video> 落後太多就預約重對：
      // 暫停 → seek 到「目標＋起跑延遲＋一點」→ 等時鐘走到再 play()，一次對準（iPhone 不用速度追，也追不上）
      const hidden =
        !!span && this.predecode && (warm || (t < span.cut + span.after + HANDOVER_AFTER && cachedNow));
      if (span && t >= span.cut && el.dataset.seamT !== String(span.cut)) {
        // 接縫那一刻（B 開始正式播的時間）B 的 <video> 是什麼狀態
        el.dataset.seamT = String(span.cut);
        this.bStat.seam = `paused=${el.paused} rs=${el.readyState} 時間 ${el.currentTime.toFixed(2)} 目標 ${s.toFixed(2)}`;
      }
      el.dataset.isB = span ? '1' : '0';
      const hid = this.hid.get(el) ?? { playAt: null, tries: 0 };
      // 轉場前、轉場中：不管聲音多大都重對（前一段的聲音還在，後一段斷一下聽不太出來）；轉場結束後聲音已經是 1，只有落後 0.4 秒以上才做
      const post = !!span && t >= span.cut + span.after;
      if (hidden && (tg <= 0.3 || !post)) {
        if (hid.tries > 0 && Math.abs(s - el.currentTime) <= 0.1) hid.tries = 0;
        const hp = hiddenSyncPlan({
          t,
          raw: item.trimIn + (t - item.start) * item.speed,
          target: s,
          current: el.currentTime,
          speed: item.speed,
          duration: asset.duration,
          lat: this.latency(),
          seeking: el.seeking,
          paused: el.paused,
          playAt: hid.playAt,
          tries: hid.tries,
          resync: post ? 0.4 : undefined,
        });
        if (hp.kind === 'early-play') {
          this.startPlay(el);
          return;
        }
        if (hp.kind === 'keep') return;
        if (hp.kind === 'play') {
          this.hid.set(el, { playAt: null, tries: hid.tries });
          this.startPlay(el);
          return;
        }
        if (hp.kind === 'resync') {
          this.cancelPlay(el);
          this.pauseVideo(el, 'resync', !!orig.transitionIn);
          el.currentTime = hp.seekTo;
          this.hid.set(el, { playAt: hp.playAt, tries: hid.tries + 1 });
          this.resyncs++;
          return;
        }
      } else if (hid.playAt !== null) {
        this.hid.set(el, { playAt: null, tries: hid.tries }); // 不能藏著對了：預約作廢，下面一般流程會 play()
      }
      // 前一段 A 在轉場中畫的是預解圖（<video> 沒人看）：落後 1.5 秒以內不硬跳，聲音才不會跳
      const aHidden = this.transRole.get(item.id) === 'a' && cachedNow;
      const protect =
        aHidden ||
        (!!span &&
          t >= span.cut - span.before - WARM_S &&
          (warm || (t < span.cut + span.after && !cachedNow)));
      const plan = videoSyncPlan({
        target: s,
        current: el.currentTime,
        duration: asset.duration,
        speed: item.speed,
        ended: el.ended,
        seeking: el.seeking,
        soft: !IOS || hidden,
        transitioning,
        protect,
        raw: item.trimIn + (t - item.start) * item.speed,
      });
      if (plan.seekTo !== undefined) {
        if (plan.hardSeek && transitioning) {
          this.trans.hardSeeks++;
          this.trans.lastSeek = `${orig.transitionIn ? '後段' : '前段'} 目標 ${s.toFixed(2)} 實際 ${el.currentTime.toFixed(2)}`;
        }
        el.currentTime = plan.seekTo;
      }
      // 素材放完了／還沒到開頭：停在那一格，不要呼叫 play()（ended 的影片 play() 會從頭播）
      if (plan.hold) {
        this.pauseVideo(el, 'hold', !!orig.transitionIn);
        return;
      }
      if (el.playbackRate !== plan.rate) el.playbackRate = plan.rate;
      if (el.paused) this.startPlay(el);
    } else {
      if (el.playbackRate !== item.speed) el.playbackRate = item.speed;
      this.pauseVideo(el, 'idle');
      // 還在 seek 的時候不要再設新的時間：iPhone 上往回拖很慢，前一個 seek 還沒完成就又設新的，
      // 會一直在 seeking、畫面一直沒準備好（預覽上只剩白框）。seeked 後重畫時會再對一次最新的時間。
      if (Math.abs(el.currentTime - s) > 0.02 && !el.seeking) el.currentTime = s;
    }
  }

  /** 背景音樂：現在這一秒有的音樂各用一個 <audio>，跟著時間軸播放／暫停／對時 */
  private syncMusic(p: Project, t: number) {
    const used = new Set<HTMLVideoElement>();
    for (const track of p.tracks) {
      if (track.kind !== 'audio' || track.hidden) continue;
      for (const it of track.items as VideoItem[]) {
        if (t < it.start || t >= it.start + it.duration) continue;
        const asset = p.assets.find((a) => a.id === it.assetId);
        const url = asset && this.deps.urlFor(asset.id);
        if (!asset || !url) continue;
        const el = this.music.acquire(it.id, asset.id, url, used);
        if (!el) continue;
        used.add(el);
        const s = it.trimIn + (t - it.start);
        const vol =
          it.volume *
          fadeGain(t - it.start, it.duration, it.fadeIn, it.fadeOut) *
          (audioRetained(it, s) ? 1 : 0);
        this.audio.apply(el, vol, !!track.muted);
        if (this.playing && !this.stalled) {
          const plan = driftPlan(s - el.currentTime, 1, !IOS);
          if (plan.seek) el.currentTime = s;
          if (el.playbackRate !== plan.rate) el.playbackRate = plan.rate;
          if (el.paused)
            el.play().catch((e: unknown) => {
              if (e instanceof DOMException && e.name === 'NotAllowedError' && !el.muted) this.blocked();
            });
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - s) > 0.05) el.currentTime = s;
        }
      }
    }
    this.music.pauseAllExcept(used);
  }

  /** 影片池不夠用時，那個影片物件這一刻先畫素材縮圖（靜態、零成本），不要變黑 */
  private thumbFallback(item: VideoItem, asset: Asset, t: number, quiet = false) {
    if (!quiet && !this.poolFullTold) {
      this.poolFullTold = true;
      queueMicrotask(() => this.deps.onPoolFull?.());
    }
    const url = thumbOf({ ...item, trimIn: sourceTimeAt(item, t) }, asset);
    if (!url) return null;
    let img = this.thumbImgs.get(url);
    if (!img) {
      if (this.thumbImgs.size > 60) this.thumbImgs.clear();
      img = new Image();
      img.onload = () => this.scheduleRender();
      img.src = url;
      this.thumbImgs.set(url, img);
    }
    return {
      source: img,
      ready: img.complete && img.naturalWidth > 0,
      srcW: img.naturalWidth || asset.width,
      srcH: img.naturalHeight || asset.height,
    };
  }

  private blocked() {
    if (!this.playing) return;
    this.pause();
    this.deps.onAudioBlocked?.();
  }

  /**
   * 這一刻正在轉場的片段（A、B）：對時規則放寬；播放時順便統計轉場掉格（效能框）；
   * 兩支都是大檔、輕量影片還沒做好時，建議改流暢預覽（一次）。
   */
  private trackTransitions(p: Project, t: number) {
    const ids = new Set<string>();
    const roles = new Map<string, 'a' | 'b'>();
    const heavy: Asset[] = [];
    for (const tr of p.tracks) {
      if (!canTransition(tr)) continue;
      const at = activeTransition(tr.items, t);
      if (!at) continue;
      for (const x of [at.a, at.b]) {
        if (!x || x.type === 'text') continue;
        ids.add(x.id);
        roles.set(x.id, x === at.a ? 'a' : 'b');
        const a = p.assets.find((y) => y.id === x.assetId);
        if (
          a &&
          a.kind === 'video' &&
          a.proxy?.status !== 'ready' &&
          (Math.max(a.width, a.height) > 1920 || a.hdr)
        )
          heavy.push(a);
      }
    }
    if (this.playing && ids.size > 0) {
      const now = performance.now();
      if (this.transIds.size === 0) {
        this.trans = { frames: 0, drops: 0, hardSeeks: 0, lastAt: now, lastSeek: '' };
        this.stallLeft = STALL_S;
        this.transSrc = { cached: 0, video: 0, waitMs: 0 };
        this.hand = { cached: 0, back: 0, diff: 0 };
      } else if (now - this.trans.lastAt > 50) this.trans.drops++;
      this.trans.lastAt = now;
      this.trans.frames++;
      if (heavy.length >= 2 && !this.transHeavyTold) {
        this.transHeavyTold = true;
        this.deps.onSlow?.(); // 兩支大檔同時解碼：建議流暢預覽（預覽檔做好之後會更順）
      }
    }
    // 剛結束轉場的前一段 A：合成器不管準備好沒有都把它的圖層刪掉（不然會留在畫面上，看起來跳回前一段）
    const ended = new Set<string>();
    for (const [id, r] of this.transRole) if (r === 'a' && !ids.has(id)) ended.add(id);
    this.endedA = ended;
    this.transIds = ids;
    this.transRole = roles;
  }

  /** 預先解碼：專案變了重算要解的轉場；播放線移動超過 0.5 秒重新照距離排序 */
  private updateFrames(p: Project, t: number) {
    if (!this.predecode) return;
    if (p !== this.framesProject) {
      this.framesProject = p;
      this.framesNeeds = transitionNeeds(p, this.deps.smooth ? FRAME_SIDE_SMOOTH : FRAME_SIDE);
      this.framesAt = t;
      this.frames.update(this.framesNeeds, t);
    } else if (Math.abs(t - this.framesAt) > 0.5) {
      this.framesAt = t;
      this.frames.update(this.framesNeeds, t);
    }
  }

  private render(t: number) {
    const p0 = this.deps.getProject();
    const p = p0 ? this.effectiveProject(p0) : p0;
    const { compositor: comp } = this;
    if (!p) {
      comp.render([]);
      this.settledNow = true;
      return;
    }
    const used = new Set<HTMLVideoElement>();
    const srcs: string[] = [];
    this.trackTransitions(p, t);
    this.updateFrames(p, t);

    const t0 = performance.now();
    const scene = buildScene(
      p,
      t,
      comp.width,
      comp.height,
      (item, asset, track) => {
        const url = this.deps.urlFor(asset.id);
        if (!url) return null;
        if (item.type === 'image' && asset.anim) {
          // 會動的圖片：依「物件開始後經過的時間」取第幾格（預覽、暫停、拖時間軸都準確）
          const anim = peekAnim(asset.id);
          if (anim === undefined) {
            void loadAnim(asset.id, async () => (await fetch(url)).blob()).then(() => this.scheduleRender());
          } else if (anim) {
            return {
              source: anim.frames[frameIndexAt(anim.delays, t - item.start)]!,
              ready: true,
              srcW: anim.width,
              srcH: anim.height,
            };
          }
          // 還沒解好（或解不了）：先用第一格的靜態圖
        }
        if (item.type === 'image') {
          const img = this.imageFor(asset.id);
          if (!img) return null;
          return {
            source: img,
            ready: img.complete && img.naturalWidth > 0,
            srcW: img.naturalWidth || asset.width,
            srcH: img.naturalHeight || asset.height,
          };
        }
        const el = this.pool.acquire(item.id, asset.id, url, used);
        if (!el) return this.thumbFallback(item, asset, t); // 同時疊的影片超過上限：多的先畫縮圖
        used.add(el);
        srcs.push(
          `${el.videoWidth}×${el.videoHeight} ${asset.proxy?.status === 'ready' ? '預覽檔' : '原檔'}`,
        );
        this.syncVideo(el, item, asset, track, t);
        this.maybeCaptureThumb(el, asset);
        if (track.kind === 'media' && el.videoWidth)
          this.videoInfo = `${el.videoWidth}×${el.videoHeight} ${asset.codec ?? ''}${asset.hdr ? ' HDR' : ''}｜預覽檔：${asset.proxy?.status ?? '無'}`;
        const ready = el.readyState >= 2 && !el.seeking && el.videoWidth > 0;
        // 轉場前後的換手範圍：預解圖有畫面，就等 <video> 準備好、時間對上（差不到 1 格）才換回 <video>，不然繼續用預解圖
        if (this.playing && this.predecode && !this.transIds.has(item.id)) {
          const orig = track.items.find((x) => x.id === item.id);
          if (orig && inHandover(track.items as Item[], orig as Item, t)) {
            const s0 = sourceTimeClamped(item, t, asset);
            // 後一段 B：換手範圍快結束、<video> 還落後一點，預解圖慢慢靠到 <video> 的那一格（換過去不往回跳）
            // 前一段 A：記下進換手範圍時 <video> 落後多少，之後（含轉場中）預解圖畫「目標 − 落後」那一格
            const remain = handoverRemain(track.items as Item[], orig as Item, t);
            let s = s0;
            if (remain !== null) {
              if (ready) s = rampShown(s0, el.currentTime, remain);
            } else s = s0 - this.noteALag(item.id, t, ready ? s0 - el.currentTime : 0);
            const bm = this.frames.frameAt(asset.id, s);
            const diff = Math.abs(el.currentTime - s);
            if (
              pickSource({ inHandover: true, haveCached: !!bm, videoReady: ready, diff }) === 'cached' &&
              bm
            ) {
              this.hand.cached++;
              return { source: bm, ready: true, srcW: bm.width, srcH: bm.height };
            }
            if (bm) {
              this.hand.back++;
              this.hand.diff = Math.max(this.hand.diff, diff);
            }
          }
        }
        // 轉場中：先用背景預先解好的畫面（不用等 iPhone 的 <video> 啟動）；沒有才用影片
        if (this.playing && this.transIds.has(item.id) && this.predecode) {
          let sT = sourceTimeClamped(item, t, asset);
          if (this.transRole.get(item.id) === 'a') {
            const e = this.aLag.get(item.id);
            if (e && t >= e.at && t - e.at < 3) sT -= e.lag;
          }
          const bm = this.frames.frameAt(asset.id, sT);
          if (bm) {
            this.transSrc.cached++;
            return { source: bm, ready: true, srcW: bm.width, srcH: bm.height };
          }
        }
        if (this.playing && this.transIds.has(item.id)) {
          this.transSrc.video++;
          // 後一段（有轉場的那個）：預先解好的沒有、影片也還沒準備好 → 等一下再轉（不放縮圖，縮圖跟真的畫面不一樣，看起來會卡）
          const orig = track.items.find((x) => x.id === item.id);
          if (!ready && orig && orig.type !== 'audio' && orig.transitionIn) this.stallWanted = true;
        }
        // 暫停（拖時間軸、點選）時影片還沒 seek 完：先畫素材縮圖頂著，不要留舊的一格或什麼都沒有
        if (!ready && !this.playing) {
          const th = this.thumbFallback(item, asset, t, true);
          if (th) return th;
        }
        return {
          source: el,
          ready,
          srcW: el.videoWidth || asset.width,
          srcH: el.videoHeight || asset.height,
        };
      },
      { guardCells: !this.patch, kineticFinal: !this.playing && this.kineticPause === 'final' },
    );

    this.videoCount = used.size;
    this.sources = srcs;

    // 預載：下一個主軌片段、1 秒內要開始的疊加影片
    for (const { item, asset, track } of this.upcoming(p, t)) {
      const url = this.deps.urlFor(asset.id);
      if (!url) continue;
      const el = this.pool.acquire(item.id, asset.id, url, used);
      if (!el) continue;
      used.add(el);
      // 有轉場的話 B 會提前出現（入點不夠的部分停在第一格）：從轉場開始的位置往前算
      const tr = item.transitionIn;
      // 提前幾秒：跟畫面、匯出用同一個函式（沒設分配＝各一半、夾在片段長度內），不要自己另外算
      const before = tr ? earlyOf(track.items, item) : 0;
      const early: VideoItem = {
        ...item,
        start: item.start - before,
        trimIn: item.trimIn - before * item.speed,
        duration: item.duration + before,
      };
      if (tr && this.playing && t >= early.start - WARM_S) {
        // 暖機：轉場開始前 0.4 秒就靜音開始播，轉場一開始它已經在動（iPhone 的 play() 要好幾百毫秒才真的動）
        this.syncVideo(el, early, asset, track, t);
        continue;
      }
      if (el.dataset.primed !== '1') {
        // 先停在轉場開始時要的那一格，轉場一開始就不用再 seek
        el.currentTime = Math.max(early.trimIn, 0);
        el.dataset.primed = '1';
      }
      this.pauseVideo(el, 'primed', !!tr);
    }
    this.pool.pauseAllExcept(used, (v) => {
      if (this.bStat)
        this.bStat.pauses.pool = (this.bStat.pauses.pool ?? 0) + (v.dataset.isB === '1' ? 1 : 0);
    });
    this.syncMusic(p, t);
    if (this.playing) this.audio.keepAlive();
    const t1 = performance.now();
    this.settledNow = comp.render(scene, { skipIfIdle: this.playing, drop: this.endedA });
    const t2 = performance.now();
    this.seg = { build: t1 - t0, comp: t2 - t1, upload: comp.takeUploadMs(), ...comp.seg };
  }

  /**
   * 縮圖還沒補滿時（例如 iPhone 的大檔匯入時拿不到縮圖，輕量影片也還沒做好），播到哪裡就把那一格補上；
   * 每格只補一次、同一個素材最多每 0.5 秒補一張。其他格先用最近的舊縮圖頂著。
   */
  private maybeCaptureThumb(el: HTMLVideoElement, asset: Asset) {
    if (!this.deps.onThumb || asset.thumbsFull || asset.duration <= 0) return;
    if (el.seeking || el.readyState < 2) return;
    const n = thumbCount(asset.duration);
    const slot = thumbIndex(n, el.currentTime, asset.duration);
    const done = this.thumbSlots.get(asset.id) ?? new Set<number>();
    if (done.has(slot)) return;
    const now = performance.now();
    if (now - (this.thumbAt.get(asset.id) ?? -1e9) < 500) return;
    const url = captureThumb(el);
    if (!url) return;
    done.add(slot);
    this.thumbSlots.set(asset.id, done);
    this.thumbAt.set(asset.id, now);
    const next =
      asset.thumbs.length > 0 ? expandThumbs(asset.thumbs, n) : Array.from({ length: n }, () => url);
    next[slot] = url;
    // render() 進行中不要改 store，等這一輪結束
    queueMicrotask(() => this.deps.onThumb?.(asset.id, next));
  }

  private upcoming(p: Project, t: number): { item: VideoItem; asset: Asset; track: Track }[] {
    const out: { item: VideoItem; asset: Asset; track: Track }[] = [];
    for (const track of p.tracks) {
      const push = (item: VideoItem) => {
        if (item.type !== 'video') return;
        const asset = p.assets.find((a) => a.id === item.assetId);
        if (asset) out.push({ item, asset, track });
      };
      if (track.hidden) continue;
      if (track.kind !== 'media') continue;
      // 這條軌道接下來要開始的影片：目前這個片段正在播就預載下一個（無縫接下去）；
      // 目前沒有片段（在空白裡）就只預載 1 秒內要開始的
      const items = [...(track.items as VideoItem[])].sort((a, b) => a.start - b.start);
      const cur = items.some((x) => t >= x.start && t < x.start + x.duration);
      const next = items.find((x) => x.start > t);
      // 有轉場的要多提前：轉場在接縫前 before 秒開始，再加暖機的時間
      const lead = next?.transitionIn
        ? Math.max(PREFETCH_TRANSITION_S, earlyOf(items, next) + WARM_S + 0.5)
        : PREFETCH_S;
      if (next && (cur || next.start <= t + lead)) push(next);
    }
    return out;
  }

  /** 預覽時暫時改某個影片／照片物件（裁切模式顯示整張畫面）；null＝還原。會馬上重畫。 */
  setPreviewPatch(patch: { itemId: string; apply: (it: VideoItem) => VideoItem } | null) {
    this.patch = patch;
    if (!this.playing) this.render(this.t);
  }

  /** 看原色：這些物件暫時不套調色（'all'＝整個專案；null＝還原）；暫停時會馬上重畫 */
  setGradeBypass(ids: string[] | 'all' | null) {
    this.bypass = ids === 'all' ? 'all' : ids && ids.length ? new Set(ids) : null;
    if (!this.playing) this.render(this.t);
  }

  get gradeBypassed(): boolean {
    return this.bypass !== null;
  }

  private effectiveProject(p: Project): Project {
    p = showPlaceholders(p); // 還沒輸入的文字：預覽顯示半透明提示字（匯出不畫）
    const bypass = this.bypass;
    if (bypass) {
      const hit = (id: string) => bypass === 'all' || bypass.has(id);
      p = {
        ...p,
        tracks: p.tracks.map((tr) =>
          tr.items.some((x) => hit(x.id))
            ? {
                ...tr,
                items: tr.items.map((x) => {
                  if (!hit(x.id)) return x;
                  const {
                    look: _l,
                    adjust: _a,
                    ...rest
                  } = x as typeof x & { look?: unknown; adjust?: unknown };
                  void _l;
                  void _a;
                  return {
                    ...rest,
                    keyframes: x.keyframes?.map(({ adjust: _k, look: _l2, ...k }) => (void _k, void _l2, k)),
                  } as typeof x;
                }),
              }
            : tr,
        ) as Project['tracks'],
      };
    }
    const patch = this.patch;
    if (!patch) return p;
    return {
      ...p,
      tracks: p.tracks.map((tr) =>
        tr.items.some((x) => x.id === patch.itemId)
          ? {
              ...tr,
              items: tr.items.map((x) => (x.id === patch.itemId && x.type !== 'text' ? patch.apply(x) : x)),
            }
          : tr,
      ) as Project['tracks'],
    };
  }

  /** 預覽最下面那條影像軌目前的片段 id（測試用） */
  currentMainItemId(): string | undefined {
    const p = this.deps.getProject();
    if (!p) return undefined;
    const base = baseMediaTrack(p);
    return base?.items.find((x) => this.t >= x.start && this.t < x.start + x.duration)?.id;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.renderRaf);
    this.offMask?.();
    this.playing = false;
    setKineticPlaying(false);
    this.listeners.clear();
    this.pool.destroy();
    this.music.destroy();
    this.audio.destroy();
    this.frames.dispose();
    this.compositor.destroy();
  }
}
