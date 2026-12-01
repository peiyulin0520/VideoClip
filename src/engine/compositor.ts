import {
  Application,
  BlurFilter,
  CanvasSource,
  Container,
  Graphics,
  ImageSource,
  Rectangle,
  Sprite,
  Texture,
} from 'pixi.js';
import 'pixi.js/advanced-blend-modes';
import type { Adjust, BlendMode, Crop, Outline } from '../model/types';
import { isNeutral } from './grade';
import { GradeFilter } from './gradeFilter';
import type { Box } from './geometry';
import { staleKeep } from './staleLayers';
import { uiScale } from './textRender';
import { freshUploadState, shouldUpload, type UploadState } from './videoUpload';

/** 每個 <video> 已經呈現過幾個新畫面（requestVideoFrameCallback）；沒有這個 API 就回傳 null */
const frameCounts = new WeakMap<HTMLVideoElement, number>();
/**
 * 先呼叫過一次，瀏覽器才會一直「呈現」這支影片的新畫面（看不到的影片不註冊就不會更新目前畫面）。
 * Player 在影片暖機、轉場藏著的時候就呼叫，免得換手那一刻第一次上傳到的是很久以前的舊畫面。
 */
export function videoFrameCount(v: HTMLVideoElement): number | null {
  if (typeof v.requestVideoFrameCallback !== 'function') return null;
  if (!frameCounts.has(v)) {
    frameCounts.set(v, 0);
    const loop = () => {
      frameCounts.set(v, (frameCounts.get(v) ?? 0) + 1);
      v.requestVideoFrameCallback(loop);
    };
    v.requestVideoFrameCallback(loop);
  }
  return frameCounts.get(v)!;
}

export type LayerSource = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | ImageBitmap;

/** 一個要畫的圖層（由 scene.ts 依專案與時間算出）。座標都是合成器畫布的像素。 */
export type SceneLayer = {
  id: string;
  kind: 'video' | 'image' | 'text';
  source: LayerSource;
  /** 來源目前能不能取到畫面（影片正在 seek / 還沒載入就是 false，保留上一格） */
  ready: boolean;
  /** 來源的原始像素大小（文字用文字畫布大小） */
  srcW: number;
  srcH: number;
  box: Box;
  /** 文字：內容改變時才重新上傳貼圖 */
  textKey?: string;
  /** 文字圖層的畫布每格都會重畫（動態字卡）：貼圖不重建，只重新上傳 */
  dynamic?: boolean;
  /** 影片/照片：暫存畫面的解析度（固定，免得縮放手勢時一直重建貼圖） */
  frameW?: number;
  frameH?: number;
  crop?: Crop;
  /** 自由形狀遮罩：多邊形，座標是原始素材畫面的比例（搭配 crop 換算到方框內） */
  mask?: [number, number][];
  /** 點陣圖遮罩（整張原始畫面的 canvas，不透明＝留下）；maskKey 變了才重建貼圖 */
  maskBitmap?: HTMLCanvasElement;
  maskKey?: string;
  opacity: number;
  blend: BlendMode;
  cornerRadius: number; // 0–0.5
  outline?: Outline;
  /** 轉場：只畫這個範圍裡面的（畫布像素；矩形可以有好幾塊，或一個圓） */
  clip?: {
    rects?: [number, number, number, number][];
    circle?: { cx: number; cy: number; r: number };
    /** 多邊形（畫布座標，例如旋轉過的版型範圍）：每個是一圈頂點 */
    poly?: [number, number][][];
  };
  /** 轉場：模糊程度（畫布像素） */
  blur?: number;
  /** 色調（亮度、飽和度、色溫、色調）；沒有或全是 0＝不加濾鏡 */
  adjust?: Partial<Adjust>;
};

/** 這個圖層已經有貼圖可以顯示（文字畫過、影片上傳過、預解圖用過）：沒準備好時照上一格畫 */
function hasPicture(o: Obj): boolean {
  return !!o.texture && (o.hasFrame || o.videoEl !== null || o.lastBm !== null);
}

type Obj = {
  /** 最外層（沒有位移旋轉）：轉場的裁切遮罩用畫布座標，掛在這一層 */
  holder: Container;
  container: Container;
  clip: Graphics | null;
  clipKey: string;
  blurF: BlurFilter | null;
  colorF: GradeFilter | null;
  sprite: Sprite;
  texture: Texture | null;
  textureSource: CanvasSource | ImageSource | null;
  /** 影片「直接當貼圖」模式：不經過暫存畫布，每格只通知 GPU 重新上傳 */
  videoEl: HTMLVideoElement | null;
  videoKey: string;
  uploadState: UploadState;
  /** 預先解好的畫面（ImageBitmap）直接當貼圖時：目前的貼圖來源、大小、上一張圖 */
  bmSrc: ImageSource | null;
  bmW: number;
  bmH: number;
  lastBm: ImageBitmap | null;
  /** 影片時間：上次上傳時、以及上次算「凍住」時的位置（效能框用） */
  upTime: number;
  frameCanvas: HTMLCanvasElement | null;
  frameCtx: CanvasRenderingContext2D | null;
  textKey: string | undefined;
  hasFrame: boolean;
  mask: Graphics | null;
  outline: Graphics | null;
  maskKey: string;
  outlineKey: string;
  shape: Graphics | null;
  shapeKey: string;
  maskSprite: Sprite | null;
  maskSpriteKey: string;
};

export class Compositor {
  private objs = new Map<string, Obj>();
  /** 這一輪合成裡，影片貼圖上傳（update）花的毫秒；Player 讀走後歸零 */
  private uploadMs = 0;
  /** 播放中影片畫面凍住的次數（累計；效能框、測試用） */
  frozen = 0;
  /** 所有圖層放在這裡面；預覽時整個往右下移 offset，讓輸出範圍（版面）置中、範圍外的東西也畫得出來 */
  private world = new Container();
  private constructor(
    private app: Application,
    /** 輸出範圍（版面）的寬高，場景的座標都是以它為準 */
    readonly width: number,
    readonly height: number,
    /** 版面左上角在 canvas 上的位置（匯出時是 0,0） */
    readonly offsetX = 0,
    readonly offsetY = 0,
  ) {
    this.world.position.set(offsetX, offsetY);
    app.stage.addChild(this.world);
  }

  static async create(opts: {
    width: number;
    height: number;
    canvas?: HTMLCanvasElement;
    /** 預覽用：canvas 比版面大（版面外面也畫）。沒給＝跟版面一樣大 */
    canvasWidth?: number;
    canvasHeight?: number;
    offsetX?: number;
    offsetY?: number;
  }): Promise<Compositor> {
    const app = new Application();
    await app.init({
      canvas: opts.canvas,
      width: opts.canvasWidth ?? opts.width,
      height: opts.canvasHeight ?? opts.height,
      background: 0x000000,
      antialias: true,
      resolution: 1,
      autoDensity: false,
      autoStart: false,
      preference: 'webgl',
      preserveDrawingBuffer: true,
    });
    app.ticker.stop();
    return new Compositor(app, opts.width, opts.height, opts.offsetX ?? 0, opts.offsetY ?? 0);
  }

  /** 效能框用：true 時每格畫完多等一次 GPU（gl.finish），才量得出 GPU 真正花的時間（會稍微拖慢，只在顯示播放效能時開） */
  measureGpu = false;
  /** 最近一格合成各段花的毫秒：準備圖層（含建遮罩、換貼圖）、送出繪製（含影片貼圖上傳）、等 GPU 畫完 */
  seg = { prep: 0, draw: 0, gpu: 0 };
  /** 播放中因為沒有變化而跳過的格數、真的畫了的格數（效能框、測試用） */
  skipped = 0;
  renders = 0;

  takeUploadMs(): number {
    const v = this.uploadMs;
    this.uploadMs = 0;
    return v;
  }

  get canvas(): HTMLCanvasElement {
    return this.app.canvas as HTMLCanvasElement;
  }

  /** 這一格有沒有新的影片畫面上傳（updateVideo 設；render 用它判斷畫面變了沒） */
  private uploadedNow = false;
  private lastSig = '';

  /**
   * 回傳：這一輪的圖層是不是全部準備好了（影片都 seek 完、圖都載好）。
   * skipIfIdle：播放中螢幕 60 格、影片只有 30 格——這一格如果所有圖層的樣子跟上一格一模一樣、也沒有新的影片畫面，
   * 就不重畫（畫布留著上一格，preserveDrawingBuffer）。預設（匯出、單格輸出）每次都畫。
   */
  render(layers: SceneLayer[], opts?: { skipIfIdle?: boolean; drop?: ReadonlySet<string> }): boolean {
    this.uploadedNow = false;
    const stage = this.world;
    const seen = new Set<string>();
    let allReady = true;
    const s0 = performance.now();

    const info: { id: string; ready: boolean; hasPicture: boolean }[] = [];
    const objs: Obj[] = [];
    layers.forEach((layer) => {
      seen.add(layer.id);
      if (!layer.ready) allReady = false;
      const o = this.ensure(layer);
      this.update(o, layer);
      objs.push(o);
      info.push({ id: layer.id, ready: layer.ready, hasPicture: hasPicture(o) });
    });

    // 沒出現在這一格的舊圖層：要留的放在最下面（不蓋住別人），不要留的刪掉（見 staleLayers.ts）
    const stale = [...this.objs.keys()].filter((id) => !seen.has(id));
    const { keep, destroy } = staleKeep({ stale, layers: info, drop: opts?.drop });
    let destroyedAny = false;
    for (const id of destroy) {
      const o = this.objs.get(id);
      if (!o) continue;
      this.destroyObj(o);
      this.objs.delete(id);
      destroyedAny = true;
    }
    let at = 0;
    for (const id of keep) {
      const o = this.objs.get(id);
      if (o && stage.children[at] !== o.holder)
        stage.addChildAt(o.holder, Math.min(at, stage.children.length));
      at++;
    }
    objs.forEach((o, index) => {
      if (stage.children[at + index] !== o.holder)
        stage.addChildAt(o.holder, Math.min(at + index, stage.children.length));
    });
    const s1 = performance.now();
    // 圖層的樣子（位置、大小、透明度、遮罩、文字內容…；不含來源本身）加上有沒有新的影片畫面
    const sig = layers
      .map((l) =>
        JSON.stringify(l, (k, v) =>
          k === 'source' || k === 'maskBitmap'
            ? undefined
            : k === 'mask' && Array.isArray(v)
              ? `${v.length}|${v[0]}|${v[v.length >> 1]}`
              : v,
        ),
      )
      .join('\n');
    const idle = !this.uploadedNow && sig === this.lastSig && !destroyedAny;
    this.lastSig = sig;
    if (opts?.skipIfIdle && idle) {
      this.seg = { prep: s1 - s0, draw: 0, gpu: 0 };
      this.skipped++;
      return allReady;
    }
    this.renders++;
    this.app.renderer.render({ container: stage });
    const s2 = performance.now();
    let gpu = 0;
    if (this.measureGpu) {
      const gl = (this.app.renderer as unknown as { gl?: WebGLRenderingContext }).gl;
      gl?.finish();
      gpu = performance.now() - s2;
    }
    this.seg = { prep: s1 - s0, draw: s2 - s1, gpu };
    return allReady;
  }

  private ensure(layer: SceneLayer): Obj {
    let o = this.objs.get(layer.id);
    if (o) return o;
    const container = new Container();
    const sprite = new Sprite();
    sprite.anchor.set(0.5);
    container.addChild(sprite);
    container.visible = false;
    const holder = new Container();
    holder.addChild(container);
    o = {
      holder,
      clip: null,
      clipKey: '',
      blurF: null,
      colorF: null,
      container,
      sprite,
      texture: null,
      textureSource: null,
      videoEl: null,
      videoKey: '',
      uploadState: freshUploadState(),
      bmSrc: null,
      bmW: 0,
      bmH: 0,
      lastBm: null,
      upTime: 0,
      frameCanvas: null,
      frameCtx: null,
      textKey: undefined,
      hasFrame: false,
      mask: null,
      outline: null,
      maskKey: '',
      outlineKey: '',
      shape: null,
      shapeKey: '',
      maskSprite: null,
      maskSpriteKey: '',
    };
    this.objs.set(layer.id, o);
    return o;
  }

  private setSource(o: Obj, canvas: HTMLCanvasElement) {
    this.dropTexture(o);
    o.textureSource = new CanvasSource({ resource: canvas, scaleMode: 'linear' });
    o.texture = new Texture({ source: o.textureSource });
    o.sprite.texture = o.texture;
  }

  private dropTexture(o: Obj) {
    o.texture?.destroy(false);
    o.textureSource?.destroy();
    o.texture = null;
    o.textureSource = null;
    o.videoEl = null;
    o.videoKey = '';
    o.uploadState = freshUploadState();
    o.bmSrc = null;
    o.lastBm = null;
  }

  /** 影片直接當貼圖：裁切改用貼圖的子矩形，不再每格 drawImage 到暫存畫布 */
  private updateVideo(o: Obj, layer: SceneLayer, v: HTMLVideoElement) {
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!layer.ready || vw <= 0 || vh <= 0) return; // 保留上一格
    const key = `${v.currentSrc}|${vw}x${vh}`;
    if (o.videoEl !== v || o.videoKey !== key || !o.texture) {
      this.dropTexture(o);
      const src = new ImageSource({ resource: v, scaleMode: 'linear', autoGarbageCollect: false });
      o.textureSource = src;
      o.texture = new Texture({ source: src, frame: new Rectangle(0, 0, vw, vh), dynamic: true });
      o.sprite.texture = o.texture;
      o.videoEl = v;
      o.videoKey = key;
      o.hasFrame = false;
    }
    const c = layer.crop ?? { l: 0, t: 0, r: 0, b: 0 };
    const f = o.texture.frame;
    const x = vw * c.l;
    const y = vh * c.t;
    const w = Math.max(vw * (1 - c.l - c.r), 1);
    const h = Math.max(vh * (1 - c.t - c.b), 1);
    if (f.x !== x || f.y !== y || f.width !== w || f.height !== h) {
      f.x = x;
      f.y = y;
      f.width = w;
      f.height = h;
      o.texture.update(); // 通知精靈：貼圖的範圍改了
    }
    // 影片沒有新畫面（暫停、或螢幕更新比影片快）就不重新上傳：播放中看「呈現過幾個新畫面」，
    // 暫停（拖時間軸 seek）時看 currentTime（iPhone 播放中 currentTime 每次都不一樣，用它會每次都上傳）
    const fc = v.paused ? null : videoFrameCount(v);
    const want = shouldUpload(o.uploadState, {
      fc,
      currentTime: v.currentTime,
      paused: v.paused,
      now: performance.now(),
    });
    // 「凍住」：播放中影片時間已經往前超過 0.1 秒、卻一直沒有上傳（應該永遠是 0）
    if (v.paused || want) o.upTime = v.currentTime;
    else if (v.currentTime - o.upTime > 0.1) {
      this.frozen++;
      o.upTime = v.currentTime;
    }
    if (!o.hasFrame || want) {
      try {
        const t0 = performance.now();
        o.textureSource?.update();
        this.uploadedNow = true;
        this.uploadMs += performance.now() - t0;
        o.hasFrame = true;
      } catch {
        /* 解碼中，保留上一格 */
      }
    }
  }

  /**
   * 預先解好的畫面（ImageBitmap）直接當貼圖：不經過暫存畫布（2D drawImage 再整張上傳在 iPhone 上很慢）。
   * 同樣大小的圖只換 resource 再上傳；裁切改貼圖的子矩形（跟影片一樣）。
   */
  private updateBitmap(o: Obj, layer: SceneLayer, bm: ImageBitmap) {
    const bw = bm.width;
    const bh = bm.height;
    if (bw <= 0 || bh <= 0) return;
    const same = !!o.bmSrc && o.textureSource === o.bmSrc && !!o.texture && o.bmW === bw && o.bmH === bh;
    if (!same) {
      this.dropTexture(o);
      const src = new ImageSource({ resource: bm, scaleMode: 'linear', autoGarbageCollect: false });
      o.textureSource = src;
      o.texture = new Texture({ source: src, frame: new Rectangle(0, 0, bw, bh) });
      o.sprite.texture = o.texture;
      o.bmSrc = src;
      o.bmW = bw;
      o.bmH = bh;
      o.lastBm = bm;
    } else if (o.lastBm !== bm) {
      const t0 = performance.now();
      o.bmSrc!.resource = bm;
      o.bmSrc!.update();
      this.uploadedNow = true;
      this.uploadMs += performance.now() - t0;
      o.lastBm = bm;
    }
    const c = layer.crop ?? { l: 0, t: 0, r: 0, b: 0 };
    const f = o.texture!.frame;
    const x = bw * c.l;
    const y = bh * c.t;
    const w = Math.max(bw * (1 - c.l - c.r), 1);
    const h = Math.max(bh * (1 - c.t - c.b), 1);
    if (f.x !== x || f.y !== y || f.width !== w || f.height !== h) {
      f.x = x;
      f.y = y;
      f.width = w;
      f.height = h;
      o.texture!.update();
    }
    o.hasFrame = true;
  }

  private update(o: Obj, layer: SceneLayer) {
    // ---- 內容 ----
    if (layer.kind === 'text') {
      if (o.textKey !== layer.textKey || !o.texture) {
        // 動態字卡：同一張畫布每格重畫，貼圖不用重建，通知它重新上傳就好
        if (layer.dynamic && o.texture && o.textureSource && o.textureSource.resource === layer.source)
          o.textureSource.update();
        else this.setSource(o, layer.source as HTMLCanvasElement);
        o.textKey = layer.textKey;
        o.hasFrame = true;
      }
    } else if (layer.kind === 'video' && layer.source instanceof HTMLVideoElement) {
      this.updateVideo(o, layer, layer.source);
    } else if (typeof ImageBitmap !== 'undefined' && layer.source instanceof ImageBitmap && layer.ready) {
      this.updateBitmap(o, layer, layer.source);
    } else {
      const fw = Math.max(Math.round(layer.frameW ?? layer.box.w), 2);
      const fh = Math.max(Math.round(layer.frameH ?? layer.box.h), 2);
      if (
        !o.frameCanvas ||
        o.frameCanvas.width !== fw ||
        o.frameCanvas.height !== fh ||
        o.textureSource?.resource !== o.frameCanvas // 之前換成影片貼圖了（轉場預先解好的畫面 ⇄ 影片）：換回來
      ) {
        const c = o.frameCanvas ?? document.createElement('canvas');
        c.width = fw;
        c.height = fh;
        o.frameCanvas = c;
        o.frameCtx = c.getContext('2d');
        this.setSource(o, c);
        o.hasFrame = false;
      }
      if (layer.ready && o.frameCtx) {
        const crop = layer.crop ?? { l: 0, t: 0, r: 0, b: 0 };
        const sx = layer.srcW * crop.l;
        const sy = layer.srcH * crop.t;
        const sw = Math.max(layer.srcW * (1 - crop.l - crop.r), 1);
        const sh = Math.max(layer.srcH * (1 - crop.t - crop.b), 1);
        try {
          // 先清掉：版型外框這種有透明區的圖換了新的以後，舊的圖不能留在底下（會出現兩個版型疊在一起）
          o.frameCtx.clearRect(0, 0, fw, fh);
          o.frameCtx.drawImage(layer.source, sx, sy, sw, sh, 0, 0, fw, fh);
          o.textureSource?.update();
          o.hasFrame = true;
        } catch {
          /* 來源暫時畫不出來（解碼中），保留上一格 */
        }
      }
    }

    // ---- 位置、大小、旋轉、透明度、混合 ----
    const { box } = layer;
    o.container.visible = o.hasFrame;
    o.container.position.set(box.cx, box.cy);
    o.container.rotation = (box.rotation * Math.PI) / 180;
    o.container.alpha = layer.opacity;
    o.sprite.width = box.w;
    o.sprite.height = box.h;
    o.sprite.blendMode = layer.blend;
    this.applyClipBlur(o, layer);

    // ---- 遮罩：自由形狀（多邊形）優先，沒有才用圓角 ----
    const radius = Math.min(layer.cornerRadius * Math.min(box.w, box.h), Math.min(box.w, box.h) / 2);
    const poly = layer.mask && layer.mask.length >= 3 ? layer.mask : null;
    if (layer.maskBitmap) {
      // 點陣圖遮罩：貼圖只取留下來的那一塊（crop），大小跟畫面一樣
      const c = layer.crop ?? { l: 0, t: 0, r: 0, b: 0 };
      const bw = layer.maskBitmap.width;
      const bh = layer.maskBitmap.height;
      const key = `${layer.maskKey}|${c.l}|${c.t}|${c.r}|${c.b}`;
      if (!o.maskSprite || o.maskSpriteKey !== key) {
        o.maskSprite?.texture.destroy(false);
        const source = new CanvasSource({ resource: layer.maskBitmap, scaleMode: 'linear' });
        const tex = new Texture({
          source,
          frame: new Rectangle(
            bw * c.l,
            bh * c.t,
            Math.max(bw * (1 - c.l - c.r), 1),
            Math.max(bh * (1 - c.t - c.b), 1),
          ),
        });
        if (!o.maskSprite) {
          o.maskSprite = new Sprite(tex);
          o.maskSprite.anchor.set(0.5);
          o.container.addChild(o.maskSprite);
        } else o.maskSprite.texture = tex;
        o.maskSpriteKey = key;
      }
      o.maskSprite.width = box.w;
      o.maskSprite.height = box.h;
      o.sprite.mask = o.maskSprite;
      this.finishOutline(o, layer, radius);
      return;
    }
    if (o.maskSprite) {
      o.sprite.mask = null;
      o.container.removeChild(o.maskSprite);
      o.maskSprite.texture.destroy(false);
      o.maskSprite.destroy();
      o.maskSprite = null;
      o.maskSpriteKey = '';
    }
    if (poly) {
      const c = layer.crop ?? { l: 0, t: 0, r: 0, b: 0 };
      const kw = Math.max(1 - c.l - c.r, 0.001);
      const kh = Math.max(1 - c.t - c.b, 0.001);
      const key = `${box.w.toFixed(1)}|${box.h.toFixed(1)}|${c.l}|${c.t}|${c.r}|${c.b}|${poly.length}|${poly[0]![0]}|${poly[poly.length >> 1]![1]}`;
      if (!o.shape) {
        o.shape = new Graphics();
        o.container.addChild(o.shape);
      }
      if (o.shapeKey !== key) {
        const pts = poly.flatMap(([u, v]) => [
          ((u - c.l) / kw - 0.5) * box.w,
          ((v - c.t) / kh - 0.5) * box.h,
        ]);
        o.shape.clear().poly(pts).fill(0xffffff);
        o.shapeKey = key;
      }
      o.sprite.mask = o.shape;
      if (o.mask) {
        o.container.removeChild(o.mask);
        o.mask.destroy();
        o.mask = null;
        o.maskKey = '';
      }
    } else {
      if (o.shape) {
        o.sprite.mask = null;
        o.container.removeChild(o.shape);
        o.shape.destroy();
        o.shape = null;
        o.shapeKey = '';
      }
      if (radius > 0.5) {
        const key = `${box.w.toFixed(1)}|${box.h.toFixed(1)}|${radius.toFixed(1)}`;
        if (!o.mask) {
          o.mask = new Graphics();
          o.container.addChild(o.mask);
        }
        if (o.maskKey !== key) {
          o.mask
            .clear()
            .roundRect(-box.w / 2, -box.h / 2, box.w, box.h, radius)
            .fill(0xffffff);
          o.maskKey = key;
        }
        o.sprite.mask = o.mask;
      } else if (o.mask) {
        o.sprite.mask = null;
        o.container.removeChild(o.mask);
        o.mask.destroy();
        o.mask = null;
        o.maskKey = '';
      }
    }

    this.finishOutline(o, layer, radius);
  }

  private finishOutline(o: Obj, layer: SceneLayer, radius: number) {
    const { box } = layer;
    // ---- 外框（畫在框內側，方框大小不變，選取框才對得準）----
    if (layer.outline && layer.outline.width > 0) {
      const w = layer.outline.width * uiScale(this.width, this.height);
      const key = `${box.w.toFixed(1)}|${box.h.toFixed(1)}|${radius.toFixed(1)}|${w.toFixed(1)}|${layer.outline.color}`;
      if (!o.outline) {
        o.outline = new Graphics();
        o.container.addChild(o.outline);
      }
      if (o.outlineKey !== key) {
        o.outline
          .clear()
          .roundRect(-box.w / 2, -box.h / 2, box.w, box.h, radius)
          .stroke({ width: w, color: layer.outline.color, alignment: 1 });
        o.outlineKey = key;
      }
    } else if (o.outline) {
      o.container.removeChild(o.outline);
      o.outline.destroy();
      o.outline = null;
      o.outlineKey = '';
    }
  }

  /** 轉場用：裁切範圍（畫布座標的遮罩）與模糊 */
  private applyClipBlur(o: Obj, layer: SceneLayer) {
    const c = layer.clip;
    if (c) {
      const key = JSON.stringify(c);
      if (!o.clip) {
        o.clip = new Graphics();
        o.holder.addChild(o.clip);
      }
      if (o.clipKey !== key) {
        o.clip.clear();
        if (c.circle) o.clip.circle(c.circle.cx, c.circle.cy, Math.max(c.circle.r, 0.5)).fill(0xffffff);
        for (const [x, y, w, h] of c.rects ?? []) o.clip.rect(x, y, w, h).fill(0xffffff);
        for (const pts of c.poly ?? []) o.clip.poly(pts.flat()).fill(0xffffff);
        // 一塊都沒有：遮罩要有東西，不然 Pixi 會當作沒有遮罩 → 畫一個看不到的小點
        if (!c.circle && (c.rects ?? []).length === 0 && (c.poly ?? []).length === 0)
          o.clip.rect(-10, -10, 1, 1).fill(0xffffff);
        o.clipKey = key;
      }
      o.holder.mask = o.clip;
    } else if (o.clip) {
      o.holder.mask = null;
      o.holder.removeChild(o.clip);
      o.clip.destroy();
      o.clip = null;
      o.clipKey = '';
    }
    const blur = layer.blur && layer.blur > 0.5 ? layer.blur : 0;
    if (blur) {
      if (!o.blurF) o.blurF = new BlurFilter({ strength: blur, quality: 1 });
      o.blurF.strength = blur;
    } else if (o.blurF) {
      o.blurF.destroy();
      o.blurF = null;
    }
    if (!isNeutral(layer.adjust)) {
      // 調色濾鏡（跟 grade.ts 同一套算式）；沒有調色的圖層不掛，省效能
      if (!o.colorF) o.colorF = new GradeFilter();
      o.colorF.setAdjust(layer.adjust!);
    } else if (o.colorF) {
      o.colorF.destroy();
      o.colorF = null;
    }
    const fl = [o.colorF, o.blurF].filter((x): x is GradeFilter | BlurFilter => !!x);
    o.container.filters = fl.length ? fl : null;
  }

  private destroyObj(o: Obj) {
    o.holder.parent?.removeChild(o.holder);
    o.holder.destroy({ children: true });
    this.dropTexture(o);
  }

  /** 讀畫面上某一點的 RGBA（x、y 是合成器畫布像素） */
  samplePixel(x: number, y: number): [number, number, number, number] {
    const { pixels } = this.app.renderer.extract.pixels({
      target: this.app.stage,
      frame: new Rectangle(Math.floor(x) + this.offsetX, Math.floor(y) + this.offsetY, 1, 1),
    });
    return [pixels[0]!, pixels[1]!, pixels[2]!, pixels[3]!];
  }

  /** 讀一塊區域的 RGBA（測試用：數某個顏色有幾個像素） */
  readRegion(x: number, y: number, w: number, h: number): Uint8ClampedArray {
    const { pixels } = this.app.renderer.extract.pixels({
      target: this.app.stage,
      frame: new Rectangle(
        Math.floor(x) + this.offsetX,
        Math.floor(y) + this.offsetY,
        Math.max(Math.floor(w), 1),
        Math.max(Math.floor(h), 1),
      ),
    });
    return pixels;
  }

  toCanvas(): HTMLCanvasElement {
    // 明確指定 (0,0,寬,高)：不然 Pixi 會用內容的外框，內容超出畫面（例如填滿的影片）時尺寸和位置都會跑掉
    return this.app.renderer.extract.canvas({
      target: this.app.stage,
      frame: new Rectangle(this.offsetX, this.offsetY, this.width, this.height),
    }) as HTMLCanvasElement;
  }

  destroy() {
    for (const o of this.objs.values()) this.destroyObj(o);
    this.objs.clear();
    this.app.destroy(false, { children: true, texture: true });
  }
}
