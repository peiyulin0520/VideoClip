import type { Draft } from 'immer';
import {
  assignAspect,
  createAudioClip,
  customSize,
  createOverlayClip,
  createShapeItem,
  createTextItem,
  createTrack,
  newId,
  pickAspect,
} from '../model/defaults';
import {
  TEXT_STYLE_KEYS,
  type Aspect,
  type Adjust,
  type Asset,
  type EffectKind,
  type LookRef,
  type Item,
  type Project,
  type KineticFade,
  type KineticId,
  type TextFxKind,
  type TextItem,
  type TextRun,
  type TextStyle,
  type Track,
  type Transform,
  type TransitionKind,
  type VideoItem,
} from '../model/types';
import {
  baseMediaTrack,
  duplicateFree,
  type DropTarget,
  type Range,
  findItem,
  findFreeStart,
  canPlace,
  firstFreeTrack,
  trackKindOf,
  insertIndexFor,
  isVideoItem,
  mediaItems,
  mergeTracksByIds,
  moveItemToTrack,
  moveTrack,
  moveTrackInKind,
  moveTracksBy,
  placeSequential,
  removeTracksByIds,
  reorderInKind,
  reorderTrack,
  rippleDelete,
  splitByRanges,
  splitFree,
  maxDuration,
  totalDuration,
  trackEnd,
  trackUnits,
  trimEndFree,
} from '../engine/timeline';
import {
  arrangeCells,
  cellDefaultSeconds,
  fitFrameToCells,
  moveToCellTracks,
  rippleAfter,
  shiftCellTrack,
  textsOnItem,
} from '../engine/cellOps';
import { cellItems } from '../engine/cellGap';
import { kineticById } from '../engine/kinetic';
import { areaCenter } from '../engine/kinetic/hit';
import { fitDuration } from '../engine/kinetic/speed';
import {
  cellNoOf,
  cellTracksOf,
  cellsOf,
  ensureCellNos,
  frameOfGroup,
  isFrameItem,
  rowsOfCell,
} from '../engine/layoutTracks';
import { remapKeepOnStage } from '../engine/aspectRemap';
import { geoCtx } from '../engine/scene';
import {
  buildIn,
  cellItem,
  cellRect,
  cellTransform,
  defOf,
  inkFor,
  MAX_CELL_VIDEOS,
  planCell,
  type CellMode,
  type LayoutText,
  type Rect,
} from '../engine/layouts';
import {
  DEFAULT_EFFECT_DURATION,
  DEFAULT_TRANSITION_DURATION,
  seamPrev,
  seamsOf,
  type TransitionAudioMode,
} from '../engine/transitions';
import { composeWith, groupPatch, transformAbout } from '../engine/groupTransform';
import { DEFAULT_PULSE, type Pulse } from '../engine/pulse';
import {
  hasKeyframes,
  KEYFRAME_EPS,
  keyframeIndexAt,
  keyframeNear,
  removeKeyframe,
  timeResolved,
  upsertKeyframe,
  usesKeyframeLook,
  withTime,
} from '../engine/keyframes';
import { useGroupOpen } from './groupOpenStore';
import { useProjectStore } from './projectStore';
import { toast, useUI } from './uiStore';

const store = () => useProjectStore.getState();

type Opts = { coalesce?: string; select?: string | null };

/** 改某個物件（任何軌道）的欄位。recipe 直接改草稿。 */
export function editItem(id: string, recipe: (it: Draft<Item>) => void, opts?: Opts) {
  store().apply((d) => {
    for (const tr of d.tracks) {
      const it = tr.items.find((x) => x.id === id);
      if (it) {
        recipe(it);
        return;
      }
    }
  }, opts);
}

/**
 * 把影片的原音分離成音樂軌上的一段（同一個素材、同樣的起點、長度、速度、音量與淡入淡出），
 * 影片本身改成靜音。之後可以單獨移動、修剪、刪除這段聲音。回傳新的音訊物件 id；沒有聲音的影片回傳 null。一步復原。
 */
export function separateAudio(id: string): string | null {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f || f.item.type !== 'video') return null;
  const asset = p.assets.find((a) => a.id === (f.item as VideoItem).assetId);
  if (!asset?.hasAudio) return null;
  let audioId = '';
  store().apply((d) => {
    const v = d.tracks[f.trackIndex]!.items.find((x) => x.id === id) as VideoItem;
    const audio = JSON.parse(JSON.stringify(v)) as VideoItem;
    audio.id = newId('i_');
    audio.type = 'audio';
    audio.fit = 'contain';
    audio.label = v.label ? `${v.label} 原音` : '原音';
    delete audio.crop;
    delete audio.mask;
    delete audio.cell;
    delete audio.group;
    delete audio.maskBitmap;
    delete audio.transitionIn;
    delete audio.inEffect;
    delete audio.outEffect;
    v.volume = 0;
    const ti = trackIndexFor(d.tracks as Track[], 'audio', audio.start, audio.duration);
    d.tracks[ti]!.items.push(audio);
    audioId = audio.id;
  });
  return audioId || null;
}

/** 幫物件命名（空字串＝恢復預設名稱）；一步復原 */
export function renameItem(id: string, label: string) {
  editItem(id, (it) => {
    if (label.trim()) it.label = label.trim();
    else delete it.label;
  });
}

/**
 * 位置、大小、旋轉歸位。版型的任何物件＝整個版型歸位（外框回到正中央、原大小）；
 * 最下面那條影像軌的片段與字卡回到滿版／原大小，疊在上面的（畫中畫）預設縮小一半。
 */
export function resetTransform(id: string): void {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f) return;
  if (f.item.type !== 'audio' && f.item.group) {
    const frame = groupFrame(p, f.item.group);
    if (frame) return setTransform(frame.item.id, { x: 0.5, y: 0.5, scale: 1, rotation: 0 }, `reset:${id}`);
  }
  const scale = f.item.type === 'text' || f.track.id === baseMediaTrack(p)?.id ? 1 : 0.5;
  if (hasKeyframes(f.item)) return setTransform(id, { x: 0.5, y: 0.5, scale, rotation: 0 }, `reset:${id}`);
  editItem(id, (x) => {
    x.transform.x = 0.5;
    x.transform.y = 0.5;
    x.transform.scale = scale;
    x.transform.rotation = 0;
  });
}

/** 版型（同一個 group）的外框與各格：外框的 transform 就是整組的 transform */
function groupFrame(p: Project, group: string): { item: VideoItem; track: Track } | null {
  return frameOfGroup(p.tracks, group);
}

function groupItems(p: Project, group: string): VideoItem[] {
  return p.tracks
    .flatMap((t) => t.items)
    .filter((i): i is VideoItem => i.type !== 'text' && i.group === group);
}

/** 播放頭在這個物件自己的時間裡的位置（夾在 0～長度之間）；定格（關鍵影格）用 */
function localTime(it: Item): number {
  const t = useUI.getState().player?.time ?? 0;
  return Math.min(Math.max(t - it.start, 0), it.duration);
}

/** 播放線碰到定格菱形的範圍（CSS px，菱形的一半寬） */
const KF_HIT_PX = 8;

/**
 * 定格要改的時間（物件自己的秒）：播放線碰到某個定格的菱形 → 那個定格的時間；沒碰到 → 播放線的位置（會新增一個）。
 */
export function keyframeLocal(it: Item): number {
  const local = localTime(it);
  const pps = useUI.getState().timelinePps || 40;
  const i = keyframeNear(it, local, KF_HIT_PX / pps);
  return i >= 0 ? it.keyframes![i]!.t : local;
}

/** 色調分頁的「套用到」：沒有定格＝整段素材；有定格＝預設「這個定格」，使用者可以改成「整段素材」 */
export function gradeScopeOf(target: Item): 'item' | 'key' {
  if (!hasKeyframes(target)) return 'item';
  const o = useUI.getState().gradeScope;
  return o && o.id === target.id ? o.scope : 'key';
}

export function setTransform(id: string, patch: Partial<Transform>, coalesce = `tf:${id}`) {
  const p = store().project;
  const f = p && findItem(p, id);
  const frame = p && f && f.item.type !== 'audio' && f.item.group ? groupFrame(p, f.item.group) : null;
  // 選到的是版型裡的某個素材（格子、文字、貼圖）：只動它自己（素材層）；選到外框才是整組一起動（版型層）
  if (p && f && frame && f.item.type !== 'audio' && !isFrameItem(f.item)) {
    const group = f.item.group!;
    let stored: Partial<Transform> = patch;
    if (hasKeyframes(frame.item)) {
      // 整組有定格：畫面上看到的是「素材自己的值」套上整組的變化；存回去要反過來換算
      const t = useUI.getState().player?.time ?? 0;
      const pr = timeResolved(p, t);
      const rf = groupFrame(pr, group);
      const rm = findItem(pr, id);
      if (rf && rm) {
        const merged = { ...(rm.item.transform as Transform), ...patch };
        const s = transformAbout(merged, rf.item.transform, frame.item.transform, p.width, p.height);
        stored = {
          x: s.x,
          y: s.y,
          scale: s.scale,
          rotation: s.rotation,
          ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}),
        };
      }
    }
    editItem(
      id,
      (it) => {
        if (it.type !== 'text' && it.type !== 'audio' && it.cell) it.cellEdit = true;
        if (hasKeyframes(it as Item))
          it.keyframes = upsertKeyframe(it as Item, keyframeLocal(it as Item), stored);
        else Object.assign(it.transform, stored);
      },
      { coalesce },
    );
    return;
  }
  if (p && f && frame && f.item.type !== 'audio') {
    // 版型裡的任何物件：移動、縮放、旋轉都變成「整組」一起動（格子不會單獨跑掉）
    const group = f.item.group!;
    if (hasKeyframes(frame.item)) {
      // 外框有定格：改的是播放頭這個時間的定格（整組一起動，各格由外框算出來，不用動）
      const t = useUI.getState().player?.time ?? 0;
      const pr = timeResolved(p, t);
      const rf = groupFrame(pr, group);
      const rm = findItem(pr, id);
      if (!rf || !rm) return;
      const T1 = groupPatch(rf.item.transform, rm.item.transform, patch);
      editItem(
        frame.item.id,
        (it) => {
          it.keyframes = upsertKeyframe(it, keyframeLocal(it), T1);
        },
        { coalesce },
      );
      return;
    }
    const T0 = frame.item.transform;
    const T1 = groupPatch(T0, f.item.transform, patch);
    const W = p.width;
    const H = p.height;
    store().apply(
      (d) => {
        for (const track of d.tracks)
          for (const it of track.items) {
            if (it.type === 'audio' || it.group !== group) continue;
            const op = patch.opacity ?? it.transform.opacity;
            it.transform =
              it.id === frame.item.id
                ? { ...T1 }
                : { ...transformAbout(it.transform as Transform, T0, T1, W, H), opacity: op };
            it.transform.opacity = op;
            // 素材自己的定格也要跟著整組換算（不然整組一動，它們的定格位置就對不上）
            if (it.id !== frame.item.id && it.keyframes)
              it.keyframes = it.keyframes.map((k) => ({
                ...k,
                ...transformAbout(k as Transform, T0, T1, W, H),
                opacity: k.opacity,
              }));
          }
      },
      { coalesce },
    );
    return;
  }
  editItem(
    id,
    (it) => {
      // 有定格：改的是播放頭這個時間的定格（沒有就自動新增一個）；沒有定格：改物件本身
      if (hasKeyframes(it as Item))
        it.keyframes = upsertKeyframe(it as Item, keyframeLocal(it as Item), patch);
      else Object.assign(it.transform, patch);
    },
    { coalesce },
  );
}

/** 定格（關鍵影格）作用的物件：選到外框＝整個版型（整組一起動）；選到版型裡的素材＝只有它自己；音樂沒有 */
export function keyframeTarget(p: Project, id: string | null): Item | null {
  const f = id ? findItem(p, id) : null;
  if (!f || f.item.type === 'audio') return null;
  return f.item; // 外框＝整個版型；版型裡的素材＝它自己（素材層）
}

/** 播放頭這個時間有沒有定格：沒有就新增（值＝目前畫面上的樣子），有就刪掉。回傳做了什麼 */
export function toggleKeyframe(id: string): 'added' | 'removed' | null {
  const p = store().project;
  const target = p && keyframeTarget(p, id);
  if (!p || !target) return null;
  const local = localTime(target);
  const idx = keyframeIndexAt(target, local);
  const t = useUI.getState().player?.time ?? 0;
  if (t < target.start || t > target.start + target.duration + 1e-6) {
    toast('播放頭要在這個素材的時間範圍裡才能打關鍵格');
    return null;
  }
  editItem(target.id, (it) => {
    if (idx >= 0) {
      const next = removeKeyframe(it as Item, idx);
      if (next.length) it.keyframes = next;
      else delete it.keyframes;
    } else it.keyframes = upsertKeyframe(it as Item, local, {});
  });
  return idx >= 0 ? 'removed' : 'added';
}

/** 刪除播放線碰到的那個定格（沒碰到什麼都不做）。回傳有沒有刪 */
export function deleteNearKeyframe(id: string): boolean {
  const p = store().project;
  const target = p && keyframeTarget(p, id);
  if (!p || !target || !hasKeyframes(target)) return false;
  const idx = keyframeNear(target, localTime(target), KF_HIT_PX / (useUI.getState().timelinePps || 40));
  if (idx < 0) return false;
  editItem(target.id, (it) => {
    const next = removeKeyframe(it as Item, idx);
    if (next.length) it.keyframes = next;
    else delete it.keyframes;
  });
  return true;
}

/**
 * 設定（或取消）播放線碰到的那個定格的小特效（震／彈／晃／跳）。回傳設定到的定格時間（物件自己的秒），沒碰到定格回傳 null。
 * patch 只改指定的欄位（沒有小特效時用預設值補齊）；null＝取消。
 */
export function setKeyframePulse(
  id: string,
  patch: Partial<Pulse> | null,
  coalesce?: string,
  /** 指定第幾個定格（試播中播放線不在定格上時用）；沒給就用播放線碰到的 */
  index?: number,
): number | null {
  const p = store().project;
  const target = p && keyframeTarget(p, id);
  if (!p || !target || !hasKeyframes(target)) return null;
  const idx =
    index ?? keyframeNear(target, localTime(target), KF_HIT_PX / (useUI.getState().timelinePps || 40));
  if (idx < 0 || !target.keyframes![idx]) return null;
  const at = target.keyframes![idx]!.t;
  editItem(
    target.id,
    (it) => {
      const k = it.keyframes![idx]!;
      if (patch === null) delete k.pulse;
      else k.pulse = { ...DEFAULT_PULSE, ...k.pulse, ...patch };
    },
    coalesce ? { coalesce } : undefined,
  );
  return at;
}

/** 清除全部定格：物件停在播放頭這個時間的樣子（畫面不跳）；一步復原 */
export function clearKeyframes(id: string): void {
  const p = store().project;
  const target = p && keyframeTarget(p, id);
  if (!p || !target || !hasKeyframes(target)) return;
  const t = useUI.getState().player?.time ?? 0;
  const now = withTime(target, t);
  editItem(target.id, (it) => {
    it.transform = { ...now.transform };
    it.adjust = now.adjust ? { ...now.adjust } : undefined;
    if (!it.adjust) delete it.adjust;
    if (usesKeyframeLook(target)) delete it.look; // 色調組合已經算進 adjust
    delete it.keyframes;
  });
}

/**
 * 色調（亮度、飽和度、色溫、色調）。有定格＝改播放頭這個時間的定格；沒有＝改物件本身（版型＝整組每個物件都改）。
 */
export function setAdjust(id: string, patch: Partial<Adjust>, coalesce = `adj:${id}`): void {
  const p = store().project;
  const target = p && keyframeTarget(p, id);
  if (!p || !target) return;
  if (hasKeyframes(target) && gradeScopeOf(target) === 'key') {
    editItem(
      target.id,
      (it) => {
        it.keyframes = upsertKeyframe(it as Item, keyframeLocal(it as Item), { adjust: patch });
      },
      { coalesce },
    );
    return;
  }
  // 選到版型外框＝整組（外框與各格）一起調；選到格子裡的某個影像＝只調它自己
  const group = target.type !== 'audio' && isFrameItem(target) ? target.group : undefined;
  store().apply(
    (d) => {
      for (const track of d.tracks)
        for (const it of track.items) {
          if (it.id !== target.id && !(group && it.type !== 'audio' && it.group === group)) continue;
          it.adjust = { ...it.adjust, ...patch };
        }
    },
    { coalesce },
  );
}

/** 調色作用的物件：版型外框＝整組（外框與各格）；格子裡的影像、文字、貼圖＝只有自己 */
function colorTargetIds(p: Project, id: string): string[] {
  const f = findItem(p, id);
  if (!f) return [];
  if (f.item.type !== 'audio' && f.item.group && isFrameItem(f.item)) {
    const group = f.item.group;
    return p.tracks
      .flatMap((t) => t.items)
      .filter((x) => x.type !== 'audio' && x.group === group)
      .map((x) => x.id);
  }
  return [id];
}

/** 設定（或取消）色調組合；amount 沒給就沿用原本的（新選的預設 1）。一步復原，拖強度滑桿會合併成一步 */
export function setLook(id: string, lookId: LookRef['id'] | null, amount?: number, coalesce?: string): void {
  const p = store().project;
  if (!p) return;
  const target = keyframeTarget(p, id);
  if (target && hasKeyframes(target) && gradeScopeOf(target) === 'key') {
    // 有定格：改的是播放線碰到（或這個時間新增）的定格；null＝這個定格明確用原色
    editItem(
      target.id,
      (it) => {
        const local = keyframeLocal(it as Item);
        const cur = (it.keyframes ?? []).find((k) => Math.abs(k.t - local) <= KEYFRAME_EPS);
        const prev = cur?.look === undefined ? it.look : cur.look;
        const look: LookRef | null = lookId
          ? { id: lookId, amount: amount ?? (prev?.id === lookId ? prev.amount : 1) }
          : null;
        it.keyframes = upsertKeyframe(it as Item, local, { look });
      },
      coalesce ? { coalesce } : undefined,
    );
    return;
  }
  const ids = new Set(colorTargetIds(p, id));
  store().apply(
    (d) => {
      for (const track of d.tracks)
        for (const it of track.items) {
          if (!ids.has(it.id) || it.type === 'audio') continue;
          if (!lookId) delete it.look;
          else it.look = { id: lookId, amount: amount ?? (it.look?.id === lookId ? it.look.amount : 1) };
        }
    },
    coalesce ? { coalesce } : undefined,
  );
}

/** 調色全部歸零：色調組合、手動調整、定格裡的調色都清掉（定格的位置大小不動）；一步復原 */
export function resetGrade(id: string): void {
  const p = store().project;
  if (!p) return;
  const ids = new Set(colorTargetIds(p, id));
  store().apply((d) => {
    for (const track of d.tracks)
      for (const it of track.items) {
        if (!ids.has(it.id)) continue;
        delete it.look;
        delete it.adjust;
        for (const k of it.keyframes ?? []) {
          delete k.adjust;
          delete k.look;
        }
      }
  });
}

/** 清掉定格上的調色（色調組合、手動調整），位置大小不動；從「這個定格」改成「整段素材」時用；一步復原 */
export function clearKeyframeGrade(id: string): void {
  const p = store().project;
  const target = p && keyframeTarget(p, id);
  if (!p || !target) return;
  editItem(target.id, (it) => {
    for (const k of it.keyframes ?? []) {
      delete k.adjust;
      delete k.look;
    }
  });
}

/** 定格上有沒有調色（色調組合或手動調整） */
export function keyframeHasGrade(it: Item): boolean {
  return !!it.keyframes?.some((k) => k.look !== undefined || (k.adjust && Object.keys(k.adjust).length > 0));
}

/** 把這個素材的調色（色調組合＋手動調整）套用到「同一類」的所有素材：字卡→所有字卡；影像、貼圖→所有影片、照片、貼圖。回傳套用了幾個 */
export function applyGradeToAll(id: string): number {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f || f.item.type === 'audio') return 0;
  const src = f.item;
  const isText = src.type === 'text';
  let n = 0;
  store().apply((d) => {
    for (const track of d.tracks)
      for (const it of track.items) {
        if (it.type === 'audio' || it.id === id || (it.type === 'text') !== isText) continue;
        if (src.look) it.look = { ...src.look };
        else delete it.look;
        if (src.adjust) it.adjust = { ...src.adjust };
        else delete it.adjust;
        n++;
      }
  });
  return n;
}

/** 把一群疊加素材放在 t 秒：各自放進第一條有空位的疊加軌，沒有就新增一條（所以會疊在同一秒） */
/** scale：預設大小（貼圖用比較小的 0.3）；整個加入是一步復原 */
export function addOverlayClips(
  assets: Asset[],
  t: number,
  opts: { scale?: number; sticker?: boolean } = {},
): string | null {
  if (assets.length === 0) return null;
  // 貼圖：選到版型時加進版型裡（版型中的任何位置、可以疊在外框上；不是填進格子）
  const target = opts.sticker ? addTargetGroup() : null;
  if (target) {
    store().apply((d) => {
      for (const asset of assets) {
        const have = d.assets.find((a) => a.id === asset.id);
        if (!have) d.assets.push({ ...asset, origin: 'sticker' });
        else have.origin = 'sticker';
      }
    });
    let first: string | null = null;
    for (const asset of assets) {
      const clip = createOverlayClip(asset, t);
      if (opts.scale) clip.transform.scale = opts.scale;
      const id = addGroupMember(target, clip);
      first ??= id;
    }
    return first;
  }
  let firstId: string | null = null;
  store().apply((d) => {
    // 素材和片段在同一步加入（一次復原就整個拿掉）；已經在專案裡的素材不重複加
    for (const asset of assets) {
      const have = d.assets.find((a) => a.id === asset.id);
      if (!have) d.assets.push(opts.sticker ? { ...asset, origin: 'sticker' } : asset);
      else if (opts.sticker) have.origin = 'sticker';
    }
    for (const asset of assets) {
      const clip = createOverlayClip(asset, t);
      if (opts.scale) clip.transform.scale = opts.scale;
      // 貼圖放貼圖軌（時間軸上自成一類「貼圖」），影片、照片放影像軌
      const ti = trackIndexFor(
        d.tracks as Track[],
        opts.sticker ? 'sticker' : 'media',
        clip.start,
        clip.duration,
      );
      d.tracks[ti]!.items.push(clip);
      firstId ??= clip.id;
    }
  });
  if (firstId) store().select(firstId);
  return firstId;
}

/** 同種類軌道裡第一條放得下的；沒有就在那一區的最上面新增一條（會直接改傳進來的軌道陣列），回傳 index */
export function trackIndexFor(tracks: Track[], kind: Track['kind'], start: number, duration: number): number {
  const ti = firstFreeTrack({ tracks } as never, kind, start, duration);
  if (ti >= 0) return ti;
  const at = insertIndexFor(tracks, kind);
  tracks.splice(at, 0, createTrack(kind, tracks));
  return at;
}

/**
 * 匯入的影片／照片接在最下面那條影像軌的最後面（等於以前的「主軌」）；回傳新片段開始的時間。
 * 專案裡還沒有任何影像、而且比例是「自動」：照第一個素材的形狀決定專案比例。不自動選取。
 */
export function importToBase(assets: Asset[], clips: VideoItem[]): number {
  let startOfNew = 0;
  store().apply((d) => {
    for (const a of assets) if (!d.assets.some((x) => x.id === a.id)) d.assets.push(a);
    let tr = baseMediaTrack(d as never);
    if (!tr) {
      d.tracks.splice(
        insertIndexFor(d.tracks as Track[], 'media'),
        0,
        createTrack('media', d.tracks as Track[]),
      );
      tr = baseMediaTrack(d as never)!;
    }
    const noMediaYet = mediaItems(d as never).length === 0;
    const first = assets[0];
    if (d.aspectAuto && noMediaYet && first) assignAspect(d, pickAspect(first.width, first.height), true);
    startOfNew = trackEnd(tr.items);
    tr.items.push(...(placeSequential(clips, startOfNew) as never[]));
  });
  return startOfNew;
}

/** 背景音樂：放在播放頭這一秒（最長到專案結束），放在音樂軌；同一時間有別的音樂就開新的音樂軌 */
export function addMusic(assets: Asset[], t: number): string | null {
  if (assets.length === 0) return null;
  const target = addTargetGroup();
  if (target) {
    // 加進版型的音效：時間夾在版型範圍內
    store().apply((d) => {
      for (const asset of assets) if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
    });
    let first: string | null = null;
    for (const asset of assets) first ??= addGroupMember(target, createAudioClip(asset, t));
    return first;
  }
  const total = totalDuration(store().project!);
  let firstId: string | null = null;
  store().apply((d) => {
    for (const asset of assets) if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
    for (const asset of assets) {
      const start = Math.min(Math.max(t, 0), Math.max(total - 0.5, 0));
      const dur = Math.max(Math.min(asset.duration, total - start), 0.5);
      const clip = createAudioClip(asset, start, dur);
      const ti = trackIndexFor(d.tracks as Track[], 'audio', clip.start, clip.duration);
      d.tracks[ti]!.items.push(clip);
      firstId ??= clip.id;
    }
  });
  if (firstId) store().select(firstId);
  return firstId;
}

/** 影片的軌道（影像軌）是不是全部靜音了 */
export function videoTracksMuted(p: Project): boolean {
  const tracks = p.tracks.filter((t) => t.kind === 'media' && t.items.length > 0);
  return tracks.length > 0 && tracks.every((t) => !!t.muted);
}

/** 一鍵把所有影片（影像軌）的聲音關掉／恢復；背景音樂不受影響。一步復原。 */
export function setAllVideoMuted(muted: boolean) {
  store().apply((d) => {
    for (const t of d.tracks) if (t.kind === 'media') t.muted = muted;
  });
}

/**
 * 加一個多格版型：每一格一個物件（各自一條軌道，放在下面；時間軸上藏起來）＋最上面一條外框軌道（外框是有洞的 PNG，
 * 在時間軸上代表整個版型）。它們共用同一個 group：一起縮放、移動、同一段時間；預覽上點到的是整個版型，
 * 再點一下格子才會選到那一格（可以個別選片段，但不能單獨縮放）。只有第 1 格預設出聲。一步復原整個拿掉。
 */
export function addLayout(o: {
  /** asset 沒給＝空的格子（之後再匯入素材） */
  cells: { asset?: Asset; win: Rect }[];
  frame: Asset;
  start: number;
  duration: number;
  frameName: string;
  /** 外框看得到的範圍（px，畫面座標）：選取框、點選範圍用它 */
  frameVisible?: Rect;
  motion?: 'drift' | 'slide';
  /** 整個版型的進場／出場特效（外框、各格、色塊一起） */
  inEffect?: TransitionKind;
  outEffect?: TransitionKind;
  /** 外框的樣式（之後改顏色、透明度要用它重畫外框） */
  frameStyle?: { layout: string; color: string; opacity: number };
  /** 版型附的文字（拍貼機的 PHOTO BOOTH…）：跟著整個版型一起動 */
  texts?: LayoutText[];
}): string | null {
  const proj = store().project;
  if (!proj || o.cells.length === 0) return null;
  const { width: W, height: H } = proj;
  const group = newId('g_');
  let firstId: string | null = null;
  let frameId = '';
  store().apply((d) => {
    for (const a of [...o.cells.map((c) => c.asset), o.frame])
      if (a && !d.assets.some((x) => x.id === a.id)) d.assets.push(a);
    // 外框是一個普通的影像片段：放在最下面（主軌）那段時間有空的影像列，沒有就開新的一列
    const frame = createOverlayClip(o.frame, o.start);
    frame.duration = o.duration;
    frame.fit = 'contain';
    frame.transform = { x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1 };
    frame.group = group;
    frame.label = o.frameName;
    if (o.frameStyle) frame.frameStyle = o.frameStyle;
    frame.gapMode = 'hold'; // 格子的空檔停在前一段的最後一格
    frame.layoutPlay = 'sync';
    if (o.motion) frame.motion = o.motion;
    if (o.inEffect)
      frame.inEffect = { kind: o.inEffect, duration: Math.min(DEFAULT_EFFECT_DURATION, o.duration) };
    if (o.outEffect)
      frame.outEffect = { kind: o.outEffect, duration: Math.min(DEFAULT_EFFECT_DURATION, o.duration) };
    if (o.frameVisible)
      frame.visible = {
        x: o.frameVisible.x / W,
        y: o.frameVisible.y / H,
        w: o.frameVisible.w / W,
        h: o.frameVisible.h / H,
      };
    frameId = frame.id;
    const free = (d.tracks as Track[]).find(
      (t) =>
        t.kind === 'media' &&
        !t.groupRole &&
        !t.locked &&
        !t.items.some((x) => x.start < o.start + o.duration - 1e-6 && x.start + x.duration > o.start + 1e-6),
    );
    let ft: Track;
    if (free) {
      ft = d.tracks.find((t) => t.id === free.id) as Track;
      ft.items.push(frame);
      ft.items.sort((x, y) => x.start - y.start);
    } else {
      ft = createTrack('media', d.tracks as Track[]);
      ft.items.push(frame);
      d.tracks.splice(insertIndexFor(d.tracks as Track[], 'media'), 0, ft);
    }
    // 各格：版型自己的格子軌（藏起來），一律貼在外框那一列的正下面
    o.cells.forEach((c, i) => {
      const tr = createTrack('media', d.tracks as Track[]);
      tr.group = group;
      tr.groupRole = 'cell';
      tr.cellNo = i + 1;
      tr.fill = '#000000';
      tr.cell = { x: c.win.x / W, y: c.win.y / H, w: c.win.w / W, h: c.win.h / H };
      if (c.asset) {
        const dur = c.asset.kind === 'image' ? o.duration : Math.min(c.asset.duration, o.duration);
        const item = cellItem(c.asset, c.win, W, H, o.start, dur, group);
        if (i > 0) item.volume = 0; // 只有第 1 格出聲
        tr.items.push(item);
        firstId ??= item.id;
      }
      d.tracks.splice(
        d.tracks.findIndex((t) => t.id === ft.id),
        0,
        tr,
      );
    });
    // 版型的文字：普通的字卡，但 group 跟版型一樣——跟著整個版型移動、縮放、進出場，一起刪除
    const ink = inkFor(o.frameStyle?.color ?? '#ffffff');
    for (const lt of o.texts ?? []) {
      const ti = createTextItem(o.start, lt.text);
      ti.duration = o.duration;
      ti.group = group;
      ti.transform = { x: lt.x / W, y: lt.y / H, scale: 1, rotation: 0, opacity: 1 };
      const run = ti.card.runs[0]!;
      run.size = lt.size;
      run.fontId = lt.fontId;
      run.weight = lt.bold ? 'bold' : 'normal';
      run.letterSpacing = lt.letterSpacing;
      run.color = ink;
      run.lineHeight = 1.3;
      delete run.shadow;
      memberTrackFor(d as { tracks: Track[] }, group, 'text', ti.start, ti.duration).items.push(ti as never);
    }
  });
  const pick = firstId ?? frameId;
  useGroupOpen.getState().openGroup(group); // 新版型在播放軸上預設展開
  if (pick) store().select(pick);
  return pick || null;
}

/**
 * 版型的成員軌：這個版型裡同種類、這段時間放得下的那一條；沒有就新增一條（放在該種類那一區的最上面）。
 * 直接改傳進來的草稿。
 */
function memberTrackFor(
  d: { tracks: Track[] },
  group: string,
  kind: Track['kind'],
  start: number,
  duration: number,
): Track {
  const free = d.tracks.find(
    (t) =>
      t.group === group &&
      t.groupRole === 'member' &&
      t.kind === kind &&
      !t.locked &&
      canPlace(t.items, start, duration),
  );
  if (free) return free;
  const tr = createTrack(kind, d.tracks);
  tr.group = group;
  tr.groupRole = 'member';
  // 畫面成員軌（文字、貼圖）：放在這個版型最上面那條成員軌的上面；還沒有就貼在外框那一列的正上方（X9）。音效跟其他音訊放最後
  let at = insertIndexFor(d.tracks, kind);
  if (kind !== 'audio') {
    let last = -1;
    d.tracks.forEach((t, i) => {
      if (t.group === group && t.groupRole === 'member' && t.kind !== 'audio') last = i;
    });
    const fr = frameOfGroup(d.tracks, group);
    const fi = fr ? d.tracks.findIndex((t) => t.id === fr.track.id) : -1;
    if (last >= 0) at = last + 1;
    else if (fi >= 0) at = fi + 1;
  }
  d.tracks.splice(at, 0, tr);
  return d.tracks[at]!;
}

/** 版型的時間範圍（外框的開始與結束） */
function groupSpan(p: Project, group: string): { start: number; end: number } | null {
  const f = groupFrame(p, group);
  return f ? { start: f.item.start, end: f.item.start + f.item.duration } : null;
}

/**
 * 把文字／貼圖／音效加進版型（放在版型自己的成員軌）：開始時間＝播放線，夾在版型的時間範圍裡，
 * 長度最多到版型結束。回傳物件 id；找不到版型回傳 null。
 */
export function addGroupMember(group: string, item: Item): string | null {
  const p = store().project;
  const span = p && groupSpan(p, group);
  if (!p || !span) return null;
  const kind = trackKindOf(item, p.assets);
  const start = Math.min(Math.max(item.start, span.start), Math.max(span.end - 0.2, span.start));
  item.start = start;
  item.duration = Math.max(Math.min(item.duration, span.end - start), 0.2);
  item.group = group;
  if (item.type !== 'text') (item as VideoItem).member = true;
  store().apply((d) => {
    memberTrackFor(d as { tracks: Track[] }, group, kind, item.start, item.duration).items.push(
      item as never,
    );
  });
  store().select(item.id);
  return item.id;
}

/**
 * 這個物件可以加進哪個版型：時間有重疊的版型外框（沒有重疊＝不能加）；有好幾個取最上層（圖層順序最後）的那個。
 * 已經在版型裡、或是格子上的色塊文字（onItem）回傳 null。
 */
export function groupToJoin(p: Project, item: Item): string | null {
  if (item.group || (item.type === 'text' && item.onItem)) return null;
  let found: string | null = null;
  for (const t of p.tracks)
    for (const x of t.items)
      if (
        isFrameItem(x) &&
        x.group &&
        x.start < item.start + item.duration - 1e-6 &&
        item.start < x.start + x.duration - 1e-6
      )
        found = x.group;
  return found;
}

/** 把選到的文字、貼圖、音效加進版型（搬到版型自己的成員軌，時間夾在版型範圍內，之後跟著版型動）。一步復原 */
export function attachToGroup(itemId: string, group: string): boolean {
  const p = store().project;
  const f = p && findItem(p, itemId);
  const span = p && groupSpan(p, group);
  if (!p || !f || !span || f.item.group) return false;
  const kind = trackKindOf(f.item, p.assets);
  store().apply((d) => {
    const from = d.tracks[f.trackIndex]!;
    const idx = from.items.findIndex((x) => x.id === itemId);
    if (idx < 0) return;
    const it = from.items.splice(idx, 1)[0] as Item;
    const start = Math.min(Math.max(it.start, span.start), Math.max(span.end - 0.2, span.start));
    it.start = start;
    it.duration = Math.max(Math.min(it.duration, span.end - start), 0.2);
    it.group = group;
    if (it.type !== 'text') (it as VideoItem).member = true;
    if (from.items.length === 0 && !from.groupRole) {
      const lastMedia =
        from.kind === 'media' && d.tracks.filter((t) => t.kind === 'media' && !t.groupRole).length <= 1;
      if (!lastMedia) d.tracks.splice(d.tracks.indexOf(from), 1);
    }
    memberTrackFor(d as { tracks: Track[] }, group, kind, it.start, it.duration).items.push(it as never);
  });
  return true;
}

/** 把版型裡的文字、貼圖、音效移出版型（搬到一般的軌道，位置、時間不變）。一步復原 */
export function detachFromGroup(itemId: string): boolean {
  const p = store().project;
  const f = p && findItem(p, itemId);
  if (!p || !f || !f.item.group || f.track.groupRole !== 'member') return false;
  const kind = f.track.kind;
  store().apply((d) => {
    const from = d.tracks[f.trackIndex]!;
    const idx = from.items.findIndex((x) => x.id === itemId);
    if (idx < 0) return;
    const it = from.items.splice(idx, 1)[0] as Item;
    delete it.group;
    if (it.type !== 'text') delete (it as VideoItem).member;
    if (from.items.length === 0) d.tracks.splice(d.tracks.indexOf(from), 1);
    const ti = trackIndexFor(d.tracks as Track[], kind, it.start, it.duration);
    d.tracks[ti]!.items.push(it as never);
  });
  return true;
}

/** 版型成員的時間夾在版型範圍裡（拖移、修剪用）：回傳夾好的 start、duration */
export function clampToGroup(
  p: Project,
  item: Item,
  start: number,
  duration: number,
): { start: number; duration: number } {
  const span = item.group && !isFrameItem(item) ? groupSpan(p, item.group) : null;
  if (!span) return { start, duration };
  const d = Math.min(duration, span.end - span.start);
  return { start: Math.min(Math.max(start, span.start), span.end - d), duration: d };
}

/**
 * 把素材放進版型的某一格（空格或換掉原本的素材）。素材比版型長只用前面（版型長度不變）。
 * 名稱、音量保留。回傳這一格的物件 id。
 */
export function importIntoCell(trackId: string, asset: Asset): string | null {
  const p = store().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  const frame = p && track?.group ? groupFrame(p, track.group) : null;
  const box = track?.cell ?? (track && cellMain(track)?.cell);
  if (!p || !track || !frame || !box) return null;
  const group = track.group!;
  const old = cellMain(track);
  let id = '';
  store().apply((d) => {
    if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
    const tr = d.tracks.find((t) => t.id === trackId)!;
    const L = frame.item.duration;
    const rect = cellRect(box, d.width, d.height);
    const dur = asset.kind === 'image' ? L : Math.min(asset.duration, L);
    const fresh = cellItem(asset, rect, d.width, d.height, frame.item.start, dur, group);
    if (old) {
      fresh.volume = old.volume;
      if (old.label) fresh.label = old.label;
      fresh.id = old.id;
    } else if (
      d.tracks.filter((t) => t.group === group && t.groupRole === 'cell').some((t) => t.items.length > 0)
    )
      fresh.volume = 0; // 只有第一個放進去的出聲
    id = fresh.id;
    tr.cell = { ...box };
    tr.items = [fresh] as never;
  });
  // 同時播放的影片太多（手機解不動）：剛好超過的那一次提醒
  const videos = store()
    .project!.tracks.filter((t) => t.group === group && t.groupRole === 'cell')
    .filter((t) => cellMain(t)?.type === 'video').length;
  if (asset.kind === 'video' && videos === MAX_CELL_VIDEOS + 1)
    toast(`同時播放超過 ${MAX_CELL_VIDEOS} 支影片，手機可能會卡，建議多放照片`, 9000);
  return id || null;
}

/** 依序把素材放進版型還空著的格子（素材比空格少就留空，比空格多就只用前面的） */
export function fillEmptyCells(group: string, assets: Asset[]): number {
  const p = store().project;
  if (!p) return 0;
  // 整格都空的格子（一格有好幾列時用第一列）
  const empty = cellsOf(p.tracks as Track[], group)
    .filter((c) => c.tracks.every((t) => !cellMain(t)))
    .map((c) => c.tracks[0]!);
  let n = 0;
  empty.forEach((t, i) => {
    const a = assets[i];
    if (a && importIntoCell(t.id, a)) n++;
  });
  return n;
}

/**
 * 版型改形狀（自訂格數的列欄、版型的長寬）：新的外框圖（已經重畫好）換掉外框素材，格子依新的排版換位置，
 * 多出來的格子新增（空的）、少掉的格子拿掉（呼叫端要先確認）；格子裡的素材重新裁成填滿新的格子，版型裡的文字貼圖照比例換位置。
 * 一步復原。
 */
export function applyLayoutShape(
  group: string,
  asset: Asset,
  style: NonNullable<VideoItem['frameStyle']>,
  opts?: Opts,
): void {
  const p = store().project;
  const fr = p && groupFrame(p, group);
  if (!p || !fr) return;
  const W = p.width;
  const H = p.height;
  const oldBox = fr.item.frameStyle?.box ?? { w: 1, h: 1 };
  const newBox = style.box ?? { w: 1, h: 1 };
  const b = buildIn(defOf(style), W, H, style.box, style.line, style.cells, style.gap);
  const rs = b.panels.length ? b.panels : b.windows;
  const l = Math.min(...rs.map((r) => r.x));
  const tp = Math.min(...rs.map((r) => r.y));
  const visible = {
    x: l / W,
    y: tp / H,
    w: (Math.max(...rs.map((r) => r.x + r.w)) - l) / W,
    h: (Math.max(...rs.map((r) => r.y + r.h)) - tp) / H,
  };
  const frac = (r: Rect) => ({ x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H });
  store().apply((d) => {
    if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
    const frameTrack = d.tracks.find((t) => t.id === fr.track.id)!;
    const frameItem = frameTrack.items.find((x) => x.id === fr.item.id) as VideoItem;
    d.tracks = ensureCellNos(d.tracks as Track[]) as never;
    const rowsOf = (no: number) =>
      (d.tracks as Track[]).filter((t) => t.group === group && t.groupRole === 'cell' && t.cellNo === no);
    b.windows.forEach((win, i) => {
      let rows = rowsOf(i + 1);
      if (rows.length === 0) {
        const tr = createTrack('media', d.tracks as Track[]);
        tr.group = group;
        tr.groupRole = 'cell';
        tr.cellNo = i + 1;
        tr.fill = '#000000';
        d.tracks.splice(
          d.tracks.findIndex((t) => t.id === frameTrack.id),
          0,
          tr,
        );
        rows = [d.tracks.find((t) => t.id === tr.id) as Track];
      }
      for (const tr of rows) {
        tr.cell = frac(win);
        for (const it of tr.items) {
          if (it.type === 'text' || it.type === 'audio' || !it.cell) continue;
          const a = d.assets.find((x) => x.id === it.assetId);
          if (!a) continue;
          // 自己裁切過（筆刷、自由形狀）的保留裁切；其他的不裁切（整張素材蓋滿新的格子、畫面被格子遮住）
          if (!it.cropEdit && !it.mask && !it.maskBitmap) delete it.crop;
          const base = cellTransform(a as Asset, it.crop, win, W, H);
          it.transform = {
            ...composeWith(base, frameItem.transform as Transform, W, H),
            opacity: it.transform.opacity,
          };
          it.cell = frac(win);
          delete it.cellEdit;
        }
      }
    });
    // 少掉的格子：拿掉（連素材）
    d.tracks = d.tracks.filter(
      (t) => !(t.group === group && t.groupRole === 'cell' && (t.cellNo ?? 0) > b.windows.length),
    ) as never;
    // 版型的大小變了：版型裡的文字、貼圖照比例換位置（版型在畫面正中央排版）
    if (Math.abs(newBox.w - oldBox.w) > 1e-6 || Math.abs(newBox.h - oldBox.h) > 1e-6) {
      const kx = newBox.w / oldBox.w;
      const ky = newBox.h / oldBox.h;
      for (const t of d.tracks)
        for (const it of t.items) {
          if (it.group !== group || it.id === frameItem.id || it.type === 'audio') continue;
          if (it.type !== 'text' && it.cell) continue;
          it.transform.x = 0.5 + (it.transform.x - 0.5) * kx;
          it.transform.y = 0.5 + (it.transform.y - 0.5) * ky;
        }
    }
    frameItem.assetId = asset.id;
    frameItem.frameStyle = { ...style };
    frameItem.visible = visible;
  }, opts);
}

/**
 * 版型外框換顏色／透明度：新的外框圖（已經重畫好）換掉外框物件的素材，一步復原；
 * 版型文字如果還是舊顏色的「自動深淺字」，跟著換成新外框配的深／淺字（自己改過顏色的不動）。
 */
export function applyFrameStyle(
  group: string,
  asset: Asset,
  style: { layout: string; color: string; opacity: number },
): void {
  const p = store().project;
  const frame = p && groupFrame(p, group);
  if (!p || !frame) return;
  const oldInk = inkFor(frame.item.frameStyle?.color ?? '#ffffff');
  const newInk = inkFor(style.color);
  store().apply((d) => {
    if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
    for (const track of d.tracks)
      for (const it of track.items) {
        if (it.type === 'audio' || it.group !== group) continue;
        if (it.id === frame.item.id && it.type !== 'text') {
          it.assetId = asset.id;
          it.frameStyle = { ...style };
        } else if (it.type === 'text') {
          const run = it.card.runs[0];
          if (run && run.color === oldInk) run.color = newInk;
        }
      }
  });
}

/** 整個版型換位置：整組的開始時間往前或往後移（不能小於 0 秒），各格跟著一起 */
export function moveGroupTo(group: string, start: number) {
  const p = store().project;
  const frame = p && groupFrame(p, group);
  if (!p || !frame) return;
  const items = groupItems(p, group);
  const minStart = Math.min(...items.map((i) => i.start));
  const delta = Math.max(start, 0) - frame.item.start;
  const shift = Math.max(delta, -minStart);
  if (Math.abs(shift) < 1e-9) return;
  store().apply((d) => {
    for (const track of d.tracks) for (const it of track.items) if (it.group === group) it.start += shift;
  });
}

/**
 * 整個版型的長度：外框改成 duration 秒；各格超出新的結尾的部分切掉（整段在結尾之後的拿掉）。
 * 變長時各格的片段不拉長，多出來的時間顯示色塊（素材放完了）。一步復原。
 */
export function setGroupDuration(group: string, duration: number, opts?: Opts) {
  const p = store().project;
  const frame = p && groupFrame(p, group);
  if (!p || !frame) return;
  const d1 = Math.max(duration, 0.5);
  store().apply((d) => {
    const end = frame.item.start + d1;
    for (const track of d.tracks) {
      const keep: Item[] = [];
      for (const it of track.items) {
        if (it.group !== group) {
          keep.push(it as Item);
          continue;
        }
        if (it.id === frame.item.id) {
          it.duration = d1;
          keep.push(it as Item);
        } else if (it.start >= end - 0.05) continue;
        else {
          if (it.start + it.duration > end) it.duration = end - it.start;
          keep.push(it as Item);
        }
      }
      track.items = keep as never;
    }
  }, opts);
}

/**
 * 版型的開始時間（結尾不動，長度跟著變）：拖版型左端、〔時間〕視窗用。
 * 往右（變短）：各格、文字、貼圖、音效在新開頭之前的部分切掉（影片的入點 trimIn 跟著往後，整段都在前面的拿掉）；
 * 往左（變長）：各素材不動，開頭多出來的時間照版型的「空檔」設定顯示。最短 0.5 秒、不能小於 0 秒。一步復原。
 */
export function setGroupStart(group: string, start: number, opts?: Opts) {
  const p = store().project;
  const frame = p && groupFrame(p, group);
  if (!p || !frame) return;
  const end = frame.item.start + frame.item.duration;
  const ns = Math.min(Math.max(start, 0), end - 0.5);
  if (Math.abs(ns - frame.item.start) < 1e-9) return;
  store().apply((d) => {
    for (const track of d.tracks) {
      const keep: Item[] = [];
      for (const it of track.items) {
        if (it.group !== group) {
          keep.push(it as Item);
          continue;
        }
        if (it.id === frame.item.id) {
          it.start = ns;
          it.duration = end - ns;
          keep.push(it as Item);
          continue;
        }
        if (it.start >= ns - 1e-9) {
          keep.push(it as Item);
          continue;
        }
        const itEnd = it.start + it.duration;
        if (itEnd <= ns + 0.05) continue; // 整段都在新開頭之前：拿掉
        const cut = ns - it.start;
        it.start = ns;
        it.duration = itEnd - ns;
        if ('trimIn' in it && typeof it.trimIn === 'number') it.trimIn += cut * (it.speed ?? 1);
        if ('transitionIn' in it) delete (it as { transitionIn?: unknown }).transitionIn; // 開頭被切掉，不再接在前一段後面
        keep.push(it as Item);
      }
      track.items = keep as never;
    }
  }, opts);
}

/** 刪掉整個版型（同一個 group 的外框與所有格子），空掉的軌道一起拿掉；一步復原 */
export function removeGroup(group: string) {
  store().apply(
    (d) => {
      for (const t of d.tracks) t.items = t.items.filter((x) => (x as VideoItem).group !== group) as never;
      // 空掉的軌道拿掉；至少留一條影像軌
      const keep = d.tracks.find((t) => t.kind === 'media' && !t.groupRole)?.id;
      d.tracks = d.tracks.filter(
        (t) => t.id === keep || t.items.length > 0 || (t.groupRole === 'cell' && t.group !== group),
      ) as never;
    },
    { select: null },
  );
}

/** 清空版型的一格（這一條格子軌的素材全刪、色塊上的文字一起刪）：軌道留著，依序時不補位。一步復原 */
export function clearCellTrack(trackId: string) {
  const p = store().project;
  const tr = p?.tracks.find((t) => t.id === trackId);
  if (!p || !tr || tr.groupRole !== 'cell' || tr.items.length === 0) return;
  const gone = new Set<string>();
  for (const it of tr.items) {
    gone.add(it.id);
    for (const x of textsOnItem(p.tracks as Track[], it.id)) gone.add(x.id);
  }
  store().apply(
    (d) => {
      for (const t of d.tracks) t.items = t.items.filter((x) => !gone.has(x.id)) as never;
    },
    { select: null },
  );
}

/** 轉場資料換成新的總長（前後的分配照原本的比例；沒分別設定就維持對稱） */
function withDuration(
  prev: { duration: number; before?: number; after?: number } | undefined,
  duration: number,
) {
  if (!prev || (prev.before === undefined && prev.after === undefined)) return { duration };
  const total = (prev.before ?? 0) + (prev.after ?? 0) || 1;
  return {
    duration,
    before: ((prev.before ?? 0) / total) * duration,
    after: ((prev.after ?? 0) / total) * duration,
  };
}

/** 換轉場效果時，原本設好的「轉場聲音」要留著 */
function keepAudio(
  tr: { audio?: unknown; audioCut?: number; audioOutA?: number; audioInB?: number } | undefined,
) {
  if (!tr) return {};
  const { audio, audioCut, audioOutA, audioInB } = tr as {
    audio?: TransitionAudioMode;
    audioCut?: number;
    audioOutA?: number;
    audioInB?: number;
  };
  return {
    ...(audio ? { audio } : {}),
    ...(audioCut !== undefined ? { audioCut } : {}),
    ...(audioOutA !== undefined ? { audioOutA } : {}),
    ...(audioInB !== undefined ? { audioInB } : {}),
  };
}

/** 這個片段和它後面同一軌的所有片段整個往後（正）或往前（負）挪 delta 秒（停格轉場的空白長度變了、或開關停格轉場） */
function shiftFrom(d: { tracks: Track[] }, tr: { items: Item[] }, it: Item, delta: number) {
  if (Math.abs(delta) < 1e-6) return;
  const cell = tr as Track;
  if (cell.groupRole === 'cell' && cell.group) {
    // 版型格子軌：依序播放時後面的格子一起挪（漣漪）；同步播放只挪這一格；外框長度跟著變。色塊上的文字跟著
    const fr = frameOfGroup(d.tracks, cell.group);
    const at = it.start - 1e-6;
    if (fr?.item.layoutPlay === 'seq') {
      const idx = cellTracksOf(d.tracks, cell.group).findIndex((c) => c.id === cell.id);
      d.tracks = rippleAfter(d.tracks, cell.group, idx, at, delta) as never;
    } else d.tracks = shiftCellTrack(d.tracks, cell.id, at, delta) as never;
    return;
  }
  const from = it.start - 1e-6;
  for (const x of tr.items) if (x.start >= from) x.start = Math.max(x.start + delta, 0);
}

/**
 * 在 draft 上設定（或取消）一個片段的進場轉場。停格轉場（mode:'hold'）保留模式；它的長度＝兩段中間空白的長度，
 * 所以改長度、取消時，這個片段和後面的片段要跟著挪。
 */
function applyTransition(
  d: { tracks: Track[] },
  tr: { items: Item[] },
  it: Item,
  kind: TransitionKind | null,
  duration: number | undefined,
) {
  if (it.type === 'audio') return;
  const old = it.transitionIn;
  const wasHold = old?.mode === 'hold';
  const oldD = wasHold ? old!.duration : 0;
  let newD = 0;
  if (!kind) delete it.transitionIn;
  else {
    const nd = duration ?? old?.duration ?? DEFAULT_TRANSITION_DURATION;
    it.transitionIn = {
      ...keepAudio(old),
      kind,
      ...(wasHold ? { duration: nd, mode: 'hold' as const } : withDuration(old, nd)),
    };
    newD = wasHold ? nd : 0;
  }
  if (wasHold) shiftFrom(d, tr, it, newD - oldD);
}

/** 設定（或取消）一個片段的進場轉場；duration 沒給就沿用原本的 */
export function setTransition(id: string, kind: TransitionKind | null, duration?: number, opts?: Opts): void {
  store().apply((d) => {
    for (const tr of d.tracks) {
      const it = tr.items.find((x) => x.id === id);
      if (it) return applyTransition(d, tr as { items: Item[] }, it as Item, kind, duration);
    }
  }, opts);
}

/**
 * 轉場方式：'overlap'＝邊轉邊播（兩段重疊，預設）、'hold'＝停格轉場（前一段播完 → 轉場時間插在兩段中間、兩段都停格 → 後一段從頭播）。
 * 停格轉場會把這個片段和後面的片段往後挪一個轉場長度（中間多出空白）；切回邊轉邊播再挪回來。一步復原。
 * 版型的格子軌也可以：依序播放時後面的格子一起挪、外框跟著變長；同步播放只挪這一格。
 */
export function setTransitionMode(id: string, mode: 'overlap' | 'hold'): boolean {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f || f.item.type === 'audio' || !f.item.transitionIn) return false;
  const isHold = f.item.transitionIn.mode === 'hold';
  if (isHold === (mode === 'hold')) return true;
  const s = seamPrev(f.track.items, f.item);
  if (!s) return false;
  const dur = f.item.transitionIn.duration;
  store().apply((d) => {
    const tr = d.tracks[f.trackIndex]!;
    const it = tr.items.find((x) => x.id === id) as Item;
    if (it.type === 'audio' || !it.transitionIn) return;
    // 先改轉場設定，最後才挪（挪版型格子會換掉整個 tracks，之後就不能再碰這個 draft 物件）
    if (mode === 'hold') {
      it.transitionIn = { ...it.transitionIn, mode: 'hold' };
      delete it.transitionIn.before;
      delete it.transitionIn.after;
    } else delete it.transitionIn.mode;
    shiftFrom(d, tr as { items: Item[] }, it, mode === 'hold' ? dur : -dur);
  });
  return true;
}

/** 字卡的文字樣式特效（閃爍、發光閃亮、方格字、震動）；null＝取消。跟動態字卡二選一（選了這個會拿掉動態字卡） */
export function setTextFx(id: string, kind: TextFxKind | null, opts?: Opts): void {
  editItem(
    id,
    (it) => {
      if (it.type !== 'text') return;
      if (!kind) delete it.textFx;
      else {
        it.textFx = { kind };
        delete it.kinetic;
      }
    },
    opts,
  );
}

/**
 * 動態字卡（64 式）：選一式；null＝取消。跟文字樣式特效二選一。
 * 框（顯示範圍）：之前自己調過大小的保留；沒有的用那一式的預設框，位置也放到預設位置（歌詞框在中下方、其他正中央），縮放、旋轉歸位。
 * 之前選過的底色、速度保留，強調色換成新那一式的原版配色。
 */
export function setKinetic(id: string, kid: KineticId | null, opts?: Opts): void {
  editItem(
    id,
    (it) => {
      if (it.type !== 'text') return;
      if (!kid) {
        delete it.kinetic;
        return;
      }
      const prev = it.kinetic;
      it.kinetic = {
        id: kid,
        ...(prev?.bg ? { bg: prev.bg } : {}),
        ...(prev?.speed ? { speed: prev.speed } : {}),
        ...(prev?.size ? { size: prev.size } : {}),
      };
      delete it.textFx;
      if (!prev?.size) {
        const c = areaCenter(kineticById(kid)?.area ?? 'wide');
        it.transform = { ...it.transform, x: c.x, y: c.y, scale: 1, rotation: 0 };
      }
    },
    opts,
  );
}

/** 動態字卡的設定（強調色、底色、速度、邊緣淡出）；undefined 的欄位＝拿掉（回到預設）。連續調整合併成一步復原 */
export function patchKinetic(
  id: string,
  patch: {
    accent?: string | undefined;
    bg?: string | undefined;
    speed?: number | undefined;
    fade?: KineticFade | undefined;
    fadeW?: number | undefined;
    wrap?: 'auto' | undefined;
    sub?: string | undefined;
    end?: 'loop' | 'hold' | undefined;
    fit?: boolean | undefined;
    sizeOn?: boolean | undefined;
  },
): void {
  editItem(
    id,
    (it) => {
      if (it.type !== 'text' || !it.kinetic) return;
      const k = it.kinetic;
      for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
        const v = patch[key];
        if (v === undefined) delete k[key];
        else (k as Record<string, unknown>)[key] = v;
      }
    },
    { coalesce: `kinetic:${id}` },
  );
}

/**
 * 動態字卡〔停在最後畫面〕：拖速度＝改字卡在播放軸上的長度（特效在字卡時間內剛好播完，見 engine/kinetic/speed.ts）。
 * hold＝這一式播到所有字都出現要幾秒（速度 1 時）。字卡後面緊接著別的東西時最長只能到它的開頭（跟拖播放軸一樣）。
 * 回傳實際的字卡長度（被擋住時比想要的短）。一步復原（連續拖合併）。
 */
export function setKineticFitSpeed(id: string, speed: number, hold: number): number | null {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f || f.item.type !== 'text' || !f.item.kinetic) return null;
  const items = p.tracks[f.trackIndex]!.items as Item[];
  const want = fitDuration(hold, speed);
  const dur = trimEndFree(items, id, want, undefined).find((x) => x.id === id)!.duration;
  editItem(
    id,
    (it) => {
      if (it.type !== 'text' || !it.kinetic) return;
      it.kinetic.end = 'hold';
      it.kinetic.fit = true;
      it.duration = dur;
    },
    { coalesce: `kinetic-speed:${id}` },
  );
  return dur;
}

/** 動態字卡的字色：改字卡所有文字段的顏色（文字分頁看到的也一起變）。連續調整合併成一步復原 */
export function setKineticTextColor(id: string, color: string): void {
  editItem(
    id,
    (it) => {
      if (it.type !== 'text') return;
      for (const r of it.card.runs) r.color = color;
    },
    { coalesce: `kinetic-fg:${id}` },
  );
}

/** 動態字卡的顯示範圍（框）：中心 x、y 與大小 w、h 都是佔畫面的比例。一步復原 */
export function setKineticArea(id: string, r: { x: number; y: number; w: number; h: number }): void {
  editItem(id, (it) => {
    if (it.type !== 'text' || !it.kinetic) return;
    it.kinetic.size = { w: r.w, h: r.h };
    it.transform = { ...it.transform, x: r.x, y: r.y };
  });
}

/** 動態字卡的顯示範圍回到那一式的預設框（大小、位置；縮放、旋轉歸位）。一步復原 */
export function resetKineticArea(id: string): void {
  editItem(id, (it) => {
    if (it.type !== 'text' || !it.kinetic) return;
    delete it.kinetic.size;
    const c = areaCenter(kineticById(it.kinetic.id)?.area ?? 'wide');
    it.transform = { ...it.transform, x: c.x, y: c.y, scale: 1, rotation: 0 };
  });
}

/** 轉場分配：佔前一段結尾 before 秒、佔這一段開頭 after 秒（總長＝兩者相加） */
export function setTransitionSplit(id: string, before: number, after: number, opts?: Opts): void {
  editItem(
    id,
    (it) => {
      if (it.type === 'audio' || !it.transitionIn) return;
      it.transitionIn = { ...it.transitionIn, before, after, duration: before + after };
    },
    opts,
  );
}

/** 轉場時的聲音：模式（交叉淡化／直接切換／自訂起迄／只要前段／只要後段／靜音）與時間點（相對接縫的秒數）。一步復原 */
export function setTransitionAudio(
  id: string,
  patch: {
    audio?: TransitionAudioMode;
    audioCut?: number;
    audioOutA?: number;
    audioInB?: number;
  },
  opts?: Opts,
): void {
  editItem(
    id,
    (it) => {
      if (it.type === 'audio' || !it.transitionIn) return;
      Object.assign(it.transitionIn, patch);
      if (it.transitionIn.audio === 'cross') it.transitionIn.audio = undefined; // 預設不用寫
      if (it.transitionIn.audio === undefined) delete it.transitionIn.audio;
    },
    opts,
  );
}

/** 單一素材的進場（role in）／出場（role out）特效；kind 是 null＝取消；duration 沒給就沿用原本的（預設 0.8 秒） */
export function setItemEffect(
  id: string,
  role: 'in' | 'out',
  kind: EffectKind | null,
  duration?: number,
  opts?: Opts,
): void {
  editItem(
    id,
    (it) => {
      if (it.type === 'audio') return;
      const key = role === 'in' ? 'inEffect' : 'outEffect';
      if (!kind) delete it[key];
      else it[key] = { kind, duration: duration ?? it[key]?.duration ?? DEFAULT_EFFECT_DURATION };
    },
    opts,
  );
}

/** 同一軌上所有「前面緊接著另一個同類片段」的片段都套用同一種轉場；回傳套用了幾個 */
export function setTransitionAll(trackId: string, kind: TransitionKind | null, duration?: number): number {
  const p = store().project;
  const tr = p?.tracks.find((t) => t.id === trackId);
  if (!p || !tr) return 0;
  const ids = seamsOf(tr.items).map((x) => x.next.id);
  if (ids.length === 0) return 0;
  store().apply((d) => {
    const t = d.tracks.find((x) => x.id === trackId);
    if (!t) return;
    // 照時間順序一個一個套：停格轉場改長度會把後面的片段往後挪，先挪前面的再處理後面的
    const order = [...t.items].sort((a, b) => a.start - b.start);
    for (const it of order) {
      if (!ids.includes(it.id) || it.type === 'audio') continue;
      applyTransition(d, t as { items: Item[] }, it as Item, kind, duration);
    }
  });
  return ids.length;
}

/** 「整段」效果（捲動、滑入滑出）：任何影像、貼圖、文字、版型外框（整組一起動）都能用。一步復原 */
export function setItemMotion(id: string, motion: 'drift' | 'slide' | undefined) {
  editItem(id, (it) => {
    if (it.type === 'audio') return;
    if (motion) it.motion = motion;
    else delete it.motion;
  });
}

/** 版型某一格的素材放完（或這段是空位）時顯示的色塊：反黑或反白 */
export function setCellFill(trackId: string, fill: string) {
  store().apply((d) => {
    const t = d.tracks.find((x) => x.id === trackId);
    if (t) t.fill = fill;
  });
}

/** 「這一格」視窗的設定（按「套用」一次寫入，一步復原） */
export type CellDraft = {
  name: string;
  assetId: string;
  mode: CellMode;
  /** 空白畫面放在素材前面或後面 */
  pos: 'before' | 'after';
  color: string;
  /** 空白畫面上的文字（空白＝沒有） */
  text: string;
};

/** 這一格的主要素材（版型的格子軌上第一個影片／照片物件） */
export function cellMain(track: Track): VideoItem | undefined {
  return cellItems(track)[0];
}

/** 這一格素材從入點算起還能用幾秒（照片＝不限） */
export function cellAvailable(item: VideoItem, asset: Asset | undefined): number {
  if (item.type === 'image' || !asset) return Infinity;
  return Math.max(asset.duration - item.trimIn, 0.2);
}

export function applyCell(trackId: string, draft: CellDraft, itemId?: string): boolean {
  const p = store().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  // 要換的是這一格的哪一段（沒指定＝第一段）
  const first = track && ((itemId && cellItems(track).find((x) => x.id === itemId)) || cellMain(track));
  const frame = p && track?.group ? groupFrame(p, track.group) : null;
  if (!p || !track || !first || !frame || !first.cell) return false;
  const group = track.group!;
  const L = frame.item.duration;
  // 一格只有一個素材、而且空檔不是「停格」：照舊用「素材比這一格短／長」整理時間；否則只改名稱（和空檔顏色），不動時間
  const legacy = cellItems(track).length === 1 && frame.item.gapMode !== 'hold';
  store().apply((d) => {
    const tr = d.tracks.find((t) => t.id === trackId)!;
    const idx = tr.items.findIndex((x) => x.id === first.id);
    let it = tr.items[idx] as VideoItem;
    const asset = d.assets.find((a) => a.id === draft.assetId);
    if (asset && asset.id !== it.assetId) {
      // 換素材：照這一格的位置重新裁成填滿，名稱、音量保留
      const rect = cellRect(first.cell!, d.width, d.height);
      const fresh = cellItem(
        asset as Asset,
        rect,
        d.width,
        d.height,
        legacy ? frame.item.start : it.start,
        legacy ? L : it.duration,
        group,
      );
      const next = { ...fresh, id: it.id, volume: it.volume } as VideoItem;
      if (it.label) next.label = it.label;
      tr.items[idx] = next;
      it = tr.items[idx] as VideoItem;
    }
    const name = draft.name.trim();
    if (name) it.label = name;
    else delete it.label;
    if (!legacy) {
      if (frame.item.gapMode === 'fill') tr.fill = draft.color;
      return;
    }
    // 時間安排（照片沒有「太短」的問題，永遠整段）
    const a = d.assets.find((x) => x.id === it.assetId);
    const S = cellAvailable(it, a as Asset | undefined);
    const plan = Number.isFinite(S)
      ? planCell(S, L, draft.mode, draft.pos)
      : { speed: 1, duration: L, offset: 0, blank: null };
    it.speed = plan.speed;
    it.duration = Math.max(plan.duration, 0.2);
    it.start = frame.item.start + plan.offset;
    if (draft.mode === 'blank' || plan.blank || frame.item.gapMode === 'fill') tr.fill = draft.color;
    // 空白畫面上的文字
    let ti = -1;
    let li = -1;
    d.tracks.forEach((t, k) =>
      t.items.forEach((x, m) => {
        if (x.type === 'text' && x.cellFor === trackId) {
          ti = k;
          li = m;
        }
      }),
    );
    const wantText = draft.mode === 'blank' && plan.blank && draft.text.trim();
    if (!wantText) {
      if (ti >= 0) d.tracks[ti]!.items.splice(li, 1);
      return;
    }
    const [b0, b1] = plan.blank!;
    let txt = ti >= 0 ? (d.tracks[ti]!.items[li] as TextItem) : null;
    if (!txt) {
      txt = createTextItem(frame.item.start + b0, draft.text.trim());
      txt.group = group;
      txt.cellFor = trackId;
      txt.transform = {
        x: first.cell!.x + first.cell!.w / 2,
        y: first.cell!.y + first.cell!.h / 2,
        scale: 1,
        rotation: 0,
        opacity: 1,
      };
      const run = txt.card.runs[0]!;
      run.size = 72;
      run.weight = 'bold';
      delete run.shadow;
      const k = trackIndexFor(d.tracks as Track[], 'text', frame.item.start + b0, b1 - b0);
      d.tracks[k]!.items.push(txt);
    }
    txt.start = frame.item.start + b0;
    txt.duration = Math.max(b1 - b0, 0.2);
    txt.card.runs[0]!.text = draft.text.trim();
    txt.card.runs[0]!.color = inkFor(draft.color);
  });
  return true;
}

/** 這一格換入點（秒，素材時間）；長度不變 */
/** 版型的空檔（格子沒素材可播的時候）：停格＝停在前一段最後一格、色塊＝格子的 fill 色、透明＝不畫。一步復原 */
export function setGapMode(group: string, mode: 'hold' | 'fill' | 'none') {
  const p = store().project;
  const frame = p && groupFrame(p, group);
  if (!p || !frame) return;
  editItem(frame.item.id, (it) => {
    if (it.type !== 'text' && it.type !== 'audio') it.gapMode = mode;
  });
}

/** 同步／依序：把各格的素材排好（同步＝都從版型開頭；依序＝一格接一格），外框長度跟著算。一步復原 */
export function arrangeGroup(group: string, mode: 'sync' | 'seq') {
  const p = store().project;
  if (!p || !groupFrame(p, group)) return;
  const next = arrangeCells(p.tracks as Track[], group, mode);
  store().apply((d) => void (d.tracks = next as never));
}

/**
 * 把素材（影片、照片、色塊）加進版型的某一格，接在這一格最後一個素材後面（還沒有素材就從版型開頭）。
 * 依序時後面各格的素材往後推、外框變長；同步時超出版型結尾就把外框拉長。回傳新物件的 id。一步復原
 */
export function addToCell(trackId: string, asset: Asset): string | null {
  const p = store().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  const frame = p && track?.group ? groupFrame(p, track.group) : null;
  const box = track?.cell ?? (track && cellMain(track)?.cell);
  if (!p || !track || !frame || !box) return null;
  const group = track.group!;
  const seq = frame.item.layoutPlay === 'seq';
  const dur = cellDefaultSeconds(asset);
  const existing = cellItems(track);
  const start = existing.length ? Math.max(...existing.map((x) => x.start + x.duration)) : frame.item.start;
  const cells = cellTracksOf(p.tracks, group);
  let id = '';
  store().apply((d) => {
    if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
    let tracks = d.tracks as Track[];
    if (seq)
      tracks = rippleAfter(
        tracks,
        group,
        cells.findIndex((c) => c.id === trackId),
        start,
        dur,
      );
    const item = cellItem(asset, cellRect(box, d.width, d.height), d.width, d.height, start, dur, group);
    // 依序時各自單獨播，都有聲音；同步時只有第一個放進去的出聲
    const others = tracks.some((t) => t.group === group && t.groupRole === 'cell' && t.items.length > 0);
    if (!seq && others) item.volume = 0;
    id = item.id;
    tracks = tracks.map((t) =>
      t.id === trackId ? ({ ...t, cell: { ...box }, items: [...t.items, item] } as Track) : t,
    );
    const fr = frameOfGroup(tracks, group)!;
    const needEnd = start + dur;
    if (seq) tracks = fitFrameToCells(tracks, group);
    else if (needEnd > fr.item.start + fr.item.duration + 1e-9) {
      const nd = needEnd - fr.item.start;
      tracks = tracks.map((t) =>
        t.id === fr.track.id
          ? ({ ...t, items: t.items.map((x) => (x.id === fr.item.id ? { ...x, duration: nd } : x)) } as Track)
          : t,
      );
    }
    d.tracks = tracks as never;
  });
  return id || null;
}

/** 把一個格子素材移到同一版型的另一格（時間不變，畫面照新格子重新填滿，色塊上的文字跟著）。一步復原 */
export function moveToCell(itemId: string, cellTrackId: string): boolean {
  const p = store().project;
  if (!p) return false;
  const next = moveToCellTracks(p.tracks as Track[], p.assets, p.width, p.height, itemId, cellTrackId);
  if (!next) return false;
  store().apply((d) => void (d.tracks = next as never));
  return true;
}

/** 這一格再加一列（同一格、同一範圍的另一條格子軌，疊在這一格最上面）。回傳新軌的 id；一步復原 */
export function addCellRow(trackId: string): string | null {
  const p = store().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  if (!p || !track || track.groupRole !== 'cell' || !track.group) return null;
  let id: string | null = null;
  store().apply((d) => {
    d.tracks = ensureCellNos(d.tracks as Track[]) as never;
    const mine = d.tracks.find((t) => t.id === trackId) as Track;
    const rows = rowsOfCell(d.tracks as Track[], mine);
    const last = rows[rows.length - 1]!;
    const nt = createTrack('media', d.tracks as Track[]);
    nt.group = mine.group;
    nt.groupRole = 'cell';
    nt.cellNo = mine.cellNo;
    nt.fill = mine.fill;
    if (mine.cell) nt.cell = { ...mine.cell };
    d.tracks.splice(d.tracks.findIndex((t) => t.id === last.id) + 1, 0, nt);
    id = nt.id;
  });
  return id;
}

/** 刪掉這一格的某一列（連裡面的素材與色塊上的文字）；這一格只剩一列時不能刪。一步復原 */
export function removeCellRow(trackId: string): boolean {
  const p = store().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  if (!p || !track || track.groupRole !== 'cell' || !track.group) return false;
  if (rowsOfCell(p.tracks as Track[], track).length < 2) {
    toast('這一格只有一列，不能刪');
    return false;
  }
  const gone = new Set(track.items.map((x) => x.id));
  store().apply(
    (d) => {
      let tracks = (d.tracks as Track[])
        .filter((t) => t.id !== trackId)
        .map((t) =>
          t.items.some((x) => x.type === 'text' && x.onItem && gone.has(x.onItem))
            ? ({
                ...t,
                items: t.items.filter((x) => !(x.type === 'text' && x.onItem && gone.has(x.onItem))),
              } as Track)
            : t,
        );
      tracks = fitFrameToCells(tracks, track.group!);
      d.tracks = tracks as never;
    },
    { select: null },
  );
  return true;
}

/** 把這一列的素材全部改放到第 no 格（時間不變，畫面照那一格重新蓋滿）；這一格還有別的列就把空列刪掉。一步復原 */
export function setCellNo(trackId: string, no: number): boolean {
  const p = store().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  if (!p || !track || track.groupRole !== 'cell' || !track.group) return false;
  const cells = cellsOf(p.tracks as Track[], track.group);
  const target = cells.find((c) => c.no === no);
  if (!target || cellNoOf(p.tracks as Track[], track) === no) return false;
  const dest = target.tracks[target.tracks.length - 1]!;
  let tracks = p.tracks as Track[];
  for (const it of cellItems(track)) {
    const next = moveToCellTracks(tracks, p.assets, p.width, p.height, it.id, dest.id);
    if (next) tracks = next;
  }
  const sameCellRows = rowsOfCell(p.tracks as Track[], track).length;
  if (sameCellRows > 1) tracks = tracks.filter((t) => t.id !== trackId);
  store().apply((d) => void (d.tracks = tracks as never));
  return true;
}

/** 這一格裡的列上下換（dir＝-1 往上＝蓋在上面）；已經在最上／最下回傳 false。一步復原 */
export function swapCellRows(trackId: string, dir: -1 | 1): boolean {
  const p = store().project;
  const track = p?.tracks.find((t) => t.id === trackId);
  if (!p || !track || track.groupRole !== 'cell') return false;
  const rows = rowsOfCell(p.tracks as Track[], track);
  const i = rows.findIndex((r) => r.id === trackId);
  const other = rows[i - dir]; // 往上＝陣列後面
  if (!other) return false;
  store().apply((d) => {
    const a = d.tracks.findIndex((t) => t.id === trackId);
    const b = d.tracks.findIndex((t) => t.id === other.id);
    const ta = d.tracks[a]!;
    d.tracks[a] = d.tracks[b]!;
    d.tracks[b] = ta;
  });
  return true;
}

/**
 * 拖時間軸上格子素材的尾端（snapshot＝開始拖之前的專案）。同步時跟一般素材一樣（不能壓到後面的素材）；
 * 依序時不受後面素材限制：後面的素材、後面各格一起往後（前）推，外框長度跟著。超出版型結尾會把外框拉長。
 * 連續拖用同一個 coalesce 合併成一步復原。
 */
export function trimCellEnd(snapshot: Project, itemId: string, newDuration: number, opts?: Opts): boolean {
  const f = findItem(snapshot, itemId);
  const it = f?.item;
  if (!f || !it || it.type === 'text' || it.type === 'audio' || !it.cell || !it.group) return false;
  const group = it.group;
  const fr = frameOfGroup(snapshot.tracks, group);
  if (!fr || f.track.groupRole !== 'cell') return false;
  const asset = snapshot.assets.find((a) => a.id === it.assetId);
  const seq = fr.item.layoutPlay === 'seq';
  let tracks = snapshot.tracks as Track[];
  if (seq) {
    const d2 = Math.min(Math.max(newDuration, 0.2), maxDuration(it, asset));
    const delta = d2 - it.duration;
    const idx = cellTracksOf(tracks, group).findIndex((c) => c.id === f.track.id);
    tracks = tracks.map((t) =>
      t.id === f.track.id
        ? ({ ...t, items: t.items.map((x) => (x.id === itemId ? { ...x, duration: d2 } : x)) } as Track)
        : t,
    );
    tracks = rippleAfter(tracks, group, idx, it.start + it.duration, delta);
  } else {
    const items = trimEndFree(f.track.items as Item[], itemId, newDuration, asset);
    tracks = tracks.map((t) => (t.id === f.track.id ? ({ ...t, items } as Track) : t));
    const cur = items.find((x) => x.id === itemId)!;
    const fr2 = frameOfGroup(tracks, group)!;
    const need = cur.start + cur.duration - fr2.item.start;
    if (need > fr2.item.duration + 1e-9)
      tracks = tracks.map((t) =>
        t.id === fr2.track.id
          ? ({
              ...t,
              items: t.items.map((x) => (x.id === fr2.item.id ? { ...x, duration: need } : x)),
            } as Track)
          : t,
      );
  }
  store().apply((d) => void (d.tracks = tracks as never), opts);
  return true;
}

/** 刪掉一個格子素材（上面的色塊文字一起刪）；依序時後面的素材、各格往前補，外框縮短 */
export function removeCellItem(id: string): boolean {
  const p = store().project;
  const f = p && findItem(p, id);
  const it = f?.item;
  if (!p || !f || !it || it.type === 'text' || it.type === 'audio' || !it.cell || !it.group) return false;
  const group = it.group;
  const fr = frameOfGroup(p.tracks, group);
  const seq = fr?.item.layoutPlay === 'seq';
  const idx = cellTracksOf(p.tracks, group).findIndex((c) => c.id === f.track.id);
  const gone = new Set([id, ...textsOnItem(p.tracks as Track[], id).map((x) => x.id)]);
  store().apply(
    (d) => {
      let tracks = (d.tracks as Track[]).map((t) =>
        t.items.some((x) => gone.has(x.id))
          ? ({ ...t, items: t.items.filter((x) => !gone.has(x.id)) } as Track)
          : t,
      );
      if (seq && idx >= 0) tracks = rippleAfter(tracks, group, idx, it.start + it.duration, -it.duration);
      d.tracks = tracks as never;
    },
    { select: null },
  );
  return true;
}

/** 色塊素材換顏色（asset＝那個顏色的色塊素材）；不是色塊素材不處理。一步復原 */
export function setColorItem(itemId: string, asset: Asset): boolean {
  const p = store().project;
  const f = p && findItem(p, itemId);
  if (!p || !f || f.item.type === 'text' || f.item.type === 'audio' || !f.item.cell) return false;
  store().apply((d) => {
    if (!d.assets.some((a) => a.id === asset.id)) d.assets.push(asset);
    const it = d.tracks[f.trackIndex]!.items.find((x) => x.id === itemId);
    if (it && it.type !== 'text' && it.type !== 'audio') it.assetId = asset.id;
  });
  return true;
}

/**
 * 色塊（或格子素材）上的文字：空白＝拿掉；有字就建一個文字（時間、長度跟那一段一樣、在那一格中間），
 * 之後色塊移動、改長度、刪除時它跟著（TextItem.onItem）。一步復原
 */
export function setCellCaption(itemId: string, text: string): boolean {
  const p = store().project;
  const f = p && findItem(p, itemId);
  const it = f?.item;
  if (!p || !f || !it || it.type === 'text' || it.type === 'audio' || !it.cell || !it.group) return false;
  const group = it.group;
  const t = text.trim();
  const old = textsOnItem(p.tracks as Track[], itemId)[0];
  if (!t && !old) return true;
  store().apply((d) => {
    if (!t) {
      for (const tr of d.tracks)
        tr.items = tr.items.filter((x) => !(x.type === 'text' && x.onItem === itemId)) as never;
      return;
    }
    if (old) {
      for (const tr of d.tracks)
        for (const x of tr.items)
          if (x.type === 'text' && x.onItem === itemId) {
            const run = x.card.runs[0];
            if (run) run.text = t;
            delete x.placeholder;
          }
      return;
    }
    const tx = createTextItem(it.start, t);
    tx.duration = it.duration;
    tx.group = group;
    tx.onItem = itemId;
    tx.transform = {
      x: it.cell!.x + it.cell!.w / 2,
      y: it.cell!.y + it.cell!.h / 2,
      scale: 1,
      rotation: 0,
      opacity: 1,
    };
    memberTrackFor(d as { tracks: Track[] }, group, 'text', tx.start, tx.duration).items.push(tx as never);
  });
  return true;
}

export function setCellTrim(itemId: string, trimIn: number) {
  const p = store().project;
  const f = p && findItem(p, itemId);
  if (!f || f.item.type === 'text' || f.item.type === 'audio') return;
  const a = p.assets.find((x) => x.id === (f.item as VideoItem).assetId);
  const span = f.item.duration * f.item.speed;
  const max = a ? Math.max(a.duration - span, 0) : 0;
  editItem(itemId, (it) => {
    if (it.type !== 'text' && it.type !== 'audio') it.trimIn = Math.min(Math.max(trimIn, 0), max);
  });
}

/**
 * 現在選到的東西屬於哪個版型（外框、格子、版型裡的文字貼圖都算）：
 * 新增文字、貼圖、音效就加進這個版型（成員軌、時間夾在版型範圍內；不要的話選到文字後按〔移出版型〕）。沒有就是 null（照一般流程）。
 */
export function addTargetGroup(): string | null {
  const p = store().project;
  const id = store().selectedId;
  const f = p && id ? findItem(p, id) : null;
  const g = f?.item.group;
  return g && p && groupFrame(p, g) ? g : null;
}

export function addText(t: number, shape = false): string {
  const item = shape ? createShapeItem(t) : createTextItem(t);
  const target = addTargetGroup();
  if (target) {
    // 加進版型：樣式一樣沿用上一次的
    const last = store().project?.lastTextStyle;
    if (!shape && last) Object.assign(item.card.runs[0]!, JSON.parse(JSON.stringify(last)) as TextStyle);
    return addGroupMember(target, item) ?? item.id;
  }
  store().apply((d) => {
    // 新文字沿用上一次的樣式（字體、大小、顏色、透明度、描邊、陰影…），內容與位置照預設
    if (!shape && d.lastTextStyle)
      Object.assign(item.card.runs[0]!, JSON.parse(JSON.stringify(d.lastTextStyle)) as TextStyle);
    const ti = trackIndexFor(d.tracks as Track[], 'text', item.start, item.duration);
    d.tracks[ti]!.items.push(item);
  });
  store().select(item.id);
  return item.id;
}

/** 這個字的樣式欄位（複製一份，不含文字內容、位置、字塊、裝飾） */
export function pickTextStyle(run: TextRun): TextStyle {
  const out: Record<string, unknown> = {};
  for (const k of TEXT_STYLE_KEYS) if (run[k] !== undefined) out[k] = JSON.parse(JSON.stringify(run[k]));
  return out as TextStyle;
}

export function editText(id: string, recipe: (card: Draft<TextItem['card']>) => void, opts?: Opts) {
  store().apply((d) => {
    for (const tr of d.tracks) {
      const it = tr.items.find((x) => x.id === id);
      if (!it) continue;
      if (it.type === 'text') {
        recipe(it.card);
        const run = it.card.runs[0];
        // 打了字就不再是提示狀態；全部刪光（不是獨立圖形）又變回提示
        if (run && run.text !== '') delete it.placeholder;
        else if (run && !it.card.box) it.placeholder = true;
        // 獨立圖形（沒有文字）的樣式不算
        if (run && run.text !== '') d.lastTextStyle = pickTextStyle(run as TextRun);
      }
      return;
    }
  }, opts);
}

/** 把這個字卡的樣式複製到專案裡所有其他的文字（不動內容、位置、字塊、裝飾）；回傳套用了幾個。一步復原 */
export function applyTextStyleToAll(id: string): number {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f || f.item.type !== 'text') return 0;
  const style = pickTextStyle(f.item.card.runs[0]!);
  let n = 0;
  store().apply((d) => {
    for (const tr of d.tracks)
      for (const it of tr.items) {
        if (it.type !== 'text' || it.id === id || it.card.runs[0]?.text === '') continue;
        for (const run of it.card.runs) {
          for (const k of TEXT_STYLE_KEYS) {
            if (style[k] === undefined) delete (run as Record<string, unknown>)[k];
            else (run as Record<string, unknown>)[k] = JSON.parse(JSON.stringify(style[k]));
          }
        }
        n++;
      }
    d.lastTextStyle = style;
  });
  return n;
}

export function removeAnyItem(id: string): boolean {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f) return false;
  // 版型的外框＝整個版型：刪掉就是整個拿掉
  if (isFrameItem(f.item)) {
    removeGroup(f.item.group!);
    return true;
  }
  // 格子素材：色塊上的文字一起刪；依序時後面的往前補
  const cur = f.item as Item;
  if (cur.type !== 'text' && cur.type !== 'audio' && cur.cell && cur.group && removeCellItem(id)) return true;
  store().apply(
    (d) => {
      const tr = d.tracks[f.trackIndex]!;
      tr.items = tr.items.filter((x) => x.id !== id) as never;
      // 刪完軌道空了就一起拿掉（最後一條影像軌、版型的格子軌除外）；復原時軌道跟物件一起回來
      if (tr.items.length === 0 && tr.groupRole !== 'cell') {
        const lastMedia =
          tr.kind === 'media' &&
          !tr.groupRole &&
          d.tracks.filter((t) => t.kind === 'media' && !t.groupRole).length <= 1;
        if (!lastMedia) d.tracks.splice(f.trackIndex, 1);
      }
    },
    { select: null },
  );
  return true;
}

/** 補齊空位：這條軌道在 [from, to) 空位後面的物件整個往前移（to - from）秒 */
export function closeGap(trackId: string, from: number, to: number) {
  store().apply((d) => {
    const tr = d.tracks.find((t) => t.id === trackId);
    if (!tr) return;
    const len = to - from;
    for (const it of tr.items) if (it.start >= to - 1e-6) it.start = Math.max(it.start - len, 0);
  });
}

/** 刪除並補齊：同一軌在它後面的物件整個往前移，填掉空位 */
export function rippleRemoveItem(id: string): boolean {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f) return false;
  // 版型：外框＝整個版型一起拿掉；格子只是空出來（不補齊）
  if (f.item.type !== 'text' && f.item.type !== 'audio' && f.item.group) return removeAnyItem(id);
  store().apply(
    (d) => {
      d.tracks[f.trackIndex]!.items = rippleDelete(d.tracks[f.trackIndex]!.items as Item[], id) as never;
    },
    { select: null },
  );
  return true;
}

export function splitAny(id: string, t: number): string | null {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f) return null;
  if (isFrameItem(f.item)) {
    toast('版型不能分割，可以拖尾端改長度');
    return null;
  }
  const out = splitFree(f.track.items, id, t);
  if (!out) return null;
  const right = out[out.findIndex((x) => x.id === id) + 1]!;
  store().apply(
    (d) => {
      d.tracks[f.trackIndex]!.items = out as never;
    },
    { select: right.id },
  );
  return right.id;
}

export function duplicateAny(id: string): boolean {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f) return false;
  const r = duplicateFree(f.track.items, id);
  if (!r) return false;
  store().apply(
    (d) => {
      d.tracks[f.trackIndex]!.items = r.items as never;
    },
    { select: r.newId },
  );
  return true;
}

export function patchTrack(
  trackId: string,
  patch: Partial<Pick<Track, 'hidden' | 'locked' | 'muted' | 'name'>>,
) {
  store().apply((d) => {
    const tr = d.tracks.find((t) => t.id === trackId);
    if (tr) Object.assign(tr, patch);
  });
}

export function shiftTrackLayer(trackId: string, dir: -1 | 1) {
  store().apply((d) => {
    d.tracks = moveTrack(d.tracks as Track[], trackId, dir) as never;
  });
}

/**
 * 版型裡的文字／貼圖軌道往上（dir=1）或往下（-1）一層：可以跟同一個版型的其他成員軌（含不同種類，
 * 版型裡的文字可以在貼圖下面）換位置，不會跑到版型外面的圖層上。已經在最上面／最下面回傳 false。一步復原。
 */
export function shiftMemberLayer(trackId: string, dir: -1 | 1): boolean {
  const p = store().project;
  const i = p ? p.tracks.findIndex((t) => t.id === trackId) : -1;
  const t = p?.tracks[i];
  if (!p || !t || t.groupRole !== 'member' || !t.group) return false;
  const o = p.tracks[i + dir];
  if (!o || o.group !== t.group || o.groupRole !== 'member' || (o.kind === 'audio') !== (t.kind === 'audio'))
    return false;
  store().apply((d) => {
    const a = d.tracks[i]!;
    d.tracks[i] = d.tracks[i + dir]!;
    d.tracks[i + dir] = a;
  });
  return true;
}

/** 播放軸用：同類換一層（往上／往下一條同種類的軌道，跨過中間別種類的軌道）。沒有同類鄰居回傳 false。一步復原 */
export function shiftTrackInKind(trackId: string, dir: -1 | 1): boolean {
  const p = store().project;
  if (!p) return false;
  const next = moveTrackInKind(p.tracks as Track[], trackId, dir);
  if (next === p.tracks) return false;
  store().apply((d) => void (d.tracks = next as never));
  return true;
}

/** 播放軸拖軌道圖示：搬到同種類裡的第 toKindIndex 條（0＝同類最下面）。一步復原 */
export function moveTrackInKindTo(trackId: string, toKindIndex: number) {
  store().apply((d) => {
    d.tracks = reorderInKind(d.tracks as Track[], trackId, toKindIndex) as never;
  });
}

/**
 * 圖層分頁用：把軌道搬到另一條軌道的上面（above=true）或下面，可以跨類別（文字夾在兩個影像中間）。
 * 一般軌整塊搬（版型的格子、成員跟著外框）；版型成員只能在同一個版型的成員之間。
 * 搬不動回傳 false。一步復原
 */
export function moveTrackPast(trackId: string, otherId: string, above: boolean): boolean {
  const p = store().project;
  if (!p) return false;
  const tracks = p.tracks as Track[];
  const from = tracks.findIndex((t) => t.id === trackId);
  const to = tracks.findIndex((t) => t.id === otherId);
  const t = tracks[from];
  const o = tracks[to];
  if (!t || !o || from === to) return false;
  if (t.groupRole === 'member') {
    if (o.groupRole !== 'member' || o.group !== t.group || (o.kind === 'audio') !== (t.kind === 'audio'))
      return false;
    const next = tracks.slice();
    next.splice(from, 1);
    next.splice(next.findIndex((x) => x.id === otherId) + (above ? 1 : 0), 0, t);
    store().apply((d) => void (d.tracks = next as never));
    return true;
  }
  if (t.groupRole) return false; // 版型的格子不在這裡換
  const units = trackUnits(tracks);
  const k = units.findIndex((u) => u.lo <= from && from <= u.hi);
  // 對方如果是版型的成員／格子：以它所屬的那一整塊為準
  const j = units.findIndex((u) => u.lo <= to && to <= u.hi);
  if (k < 0 || j < 0 || k === j || (units[k]!.kind === 'audio') !== (units[j]!.kind === 'audio'))
    return false;
  const order = units.map((_, n) => n).filter((n) => n !== k);
  order.splice(order.indexOf(j) + (above ? 1 : 0), 0, k);
  if (order.every((v, n) => v === n)) return false;
  const next = order.flatMap((n) => tracks.slice(units[n]!.lo, units[n]!.hi + 1));
  store().apply((d) => void (d.tracks = next as never));
  return true;
}

/**
 * 圖層分頁「移到最上層／最下層」：一般軌搬到所有畫面圖層的最上面／最下面（整塊）；
 * 版型成員搬到那個版型成員的最上面／最下面。已經在那裡回傳 false。一步復原
 */
export function moveTrackToEdge(trackId: string, edge: 'top' | 'bottom'): boolean {
  const p = store().project;
  const t = p?.tracks.find((x) => x.id === trackId);
  if (!p || !t || t.groupRole === 'cell') return false;
  if (t.groupRole === 'member') {
    const mates = p.tracks.filter(
      (x) => x.group === t.group && x.groupRole === 'member' && (x.kind === 'audio') === (t.kind === 'audio'),
    );
    const end = edge === 'top' ? mates[mates.length - 1] : mates[0];
    return !!end && end.id !== trackId && moveTrackPast(trackId, end.id, edge === 'top');
  }
  const next = reorderTrack(p.tracks as Track[], trackId, edge === 'top' ? Number.MAX_SAFE_INTEGER : 0);
  if (next === p.tracks) return false;
  store().apply((d) => void (d.tracks = next as never));
  return true;
}

/** 直接把軌道搬到新的圖層位置（拖時間軸左邊的軌道圖示）；一步復原 */
export function moveTrackTo(trackId: string, toIndex: number) {
  store().apply((d) => {
    d.tracks = reorderTrack(d.tracks as Track[], trackId, toIndex) as never;
  });
}

/** 多選軌道：一起上移（dir=1）／下移（-1），一步復原 */
export function moveTracksMulti(ids: string[], dir: 1 | -1): boolean {
  const p = store().project;
  if (!p) return false;
  const next = moveTracksBy(p.tracks as Track[], ids, dir);
  if (next === p.tracks) return false;
  store().apply((d) => void (d.tracks = next as never));
  return true;
}

/** 多選軌道：一起刪（版型整個），一步復原 */
export function removeTracksMulti(ids: string[]): void {
  const p = store().project;
  if (!p) return;
  const next = removeTracksByIds(p.tracks as Track[], ids);
  if (next.length === p.tracks.length) return;
  store().apply((d) => void (d.tracks = next as never), { select: null });
}

/** 多選軌道：整併成一條；回傳結果（null＝不能整併） */
export function mergeTracksMulti(ids: string[]): { merged: number; kept: number } | null {
  const p = store().project;
  if (!p) return null;
  const r = mergeTracksByIds(p.tracks as Track[], ids);
  if (!r) return null;
  store().apply((d) => void (d.tracks = r.tracks as never));
  return { merged: r.merged, kept: r.kept };
}

/**
 * 刪掉一條軌道（含裡面的物件）。版型的軌道各自處理（不再整個版型一起刪）：
 * 成員軌（版型裡的文字、貼圖、音效）＝只刪這一條；格子軌＝清空這一格（軌道留著，版型不會少一格）；
 * 外框軌＝整個版型拿掉。一步復原。
 */
export function removeTrack(trackId: string) {
  const t0 = store().project?.tracks.find((t) => t.id === trackId);
  if (t0?.groupRole === 'member') {
    store().apply((d) => void (d.tracks = d.tracks.filter((t) => t.id !== trackId) as never), {
      select: null,
    });
    return;
  }
  if (t0?.groupRole === 'cell') return clearCellTrack(trackId);
  if (t0?.group) return removeGroup(t0.group); // 版型的外框軌：整個版型拿掉
  // 軌道上有版型的外框：那些版型一起拿掉（格子軌留著會變孤兒）
  const frameGroups = [...new Set((t0?.items ?? []).filter(isFrameItem).map((x) => x.group!))];
  for (const g of frameGroups) removeGroup(g);
  if (frameGroups.length && !store().project?.tracks.some((t) => t.id === trackId)) return;
  store().apply(
    (d) => {
      const i = d.tracks.findIndex((t) => t.id === trackId);
      const medias = d.tracks.filter((t) => t.kind === 'media');
      if (i < 0 || (d.tracks[i]!.kind === 'media' && medias.length <= 1)) return; // 至少留一條影像軌
      d.tracks.splice(i, 1);
    },
    { select: null },
  );
}

/**
 * 把物件搬到另一條軌道（同種類）或新增的軌道，並放在 start 秒（那裡有東西就移到最近的空位）。
 * 種類不符回傳 false。一步復原。原軌道空了也不自動刪掉。
 */
export function moveItemTo(id: string, target: DropTarget, start: number): boolean {
  const p = store().project;
  if (!p) return false;
  const cur = findItem(p, id)?.item;
  const at = cur ? clampToGroup(p, cur, start, cur.duration).start : start; // 版型裡的東西時間夾在版型範圍內
  // 版型格子裡的素材只能在同一個版型的格子之間移動（搬到別格要重新填滿那一格）；一般素材也不能放進格子軌
  const dstTrack = target.type === 'track' ? p.tracks.find((t) => t.id === target.trackId) : undefined;
  const isCellItem =
    !!cur && cur.type !== 'text' && cur.type !== 'audio' && !!cur.cell && !!cur.group && !isFrameItem(cur);
  // 版型裡的文字、貼圖、音效：也只能放進同一個版型的成員軌（不能放到版型外面的軌道）
  const isMember = !!cur && !isFrameItem(cur) && !isCellItem && !!cur.group;
  if (isMember && (!dstTrack || dstTrack.group !== cur!.group || dstTrack.groupRole !== 'member')) {
    toast('版型裡的素材只能移到同一個版型裡');
    return false;
  }
  if (isCellItem || dstTrack?.groupRole === 'cell') {
    const srcTrack = cur ? findItem(p, id)?.track : undefined;
    if (
      !isCellItem ||
      !dstTrack ||
      dstTrack.groupRole !== 'cell' ||
      dstTrack.group !== (cur as VideoItem).group
    ) {
      toast('版型裡的素材只能移到同一個版型的格子');
      return false;
    }
    if (srcTrack && dstTrack.id !== srcTrack.id) {
      const moved = moveToCellTracks(p.tracks as Track[], p.assets, p.width, p.height, id, dstTrack.id, at);
      if (!moved) return false;
      store().apply((d) => void (d.tracks = moved as never));
      return true;
    }
  }
  const next = moveItemToTrack(p.tracks, id, target, at, createTrack, p.assets);
  if (!next) return false;
  const moved = findItem({ ...p, tracks: next }, id)?.item;
  const old = findItem(p, id)?.item;
  // 版型的外框換列、換時間：格子與版型裡的文字跟著（時間一起位移；格子軌由 apply 貼回外框那一列下面）
  const shift = moved && old && isFrameItem(moved) ? moved.start - old.start : 0;
  store().apply((d) => {
    d.tracks = next as never;
    if (shift && moved && isFrameItem(moved))
      for (const tr of d.tracks)
        for (const it of tr.items)
          if (it.type !== 'audio' && it.group === moved.group && it.id !== moved.id) it.start += shift;
  });
  return true;
}

/**
 * 修剪面板按「完成」：影片／音樂依標的幾段留下來。一段＝修剪；多段＝拆成多個物件，
 * 每段留在原本的時間位置（不要的地方變空位；位置被占住就移到最近的空位）。回傳第一段的 id，一步復原。
 */
export function applyRanges(itemId: string, ranges: Range[]): string | null {
  const p = store().project;
  const f = p && findItem(p, itemId);
  if (!p || !f || !isVideoItem(f.item) || f.item.type === 'image') return null;
  const asset = p.assets.find((a) => a.id === (f.item as VideoItem).assetId);
  if (!asset) return null;
  const pieces = splitByRanges(f.item, ranges, asset.duration);
  if (pieces.length === 0) return null;
  store().apply(
    (d) => {
      const tr = d.tracks[f.trackIndex]!;
      const placed: Item[] = tr.items.filter((x) => x.id !== itemId) as Item[];
      for (const piece of pieces) {
        piece.start = findFreeStart(placed, piece.start, piece.duration);
        placed.push(piece);
      }
      tr.items = placed as never;
    },
    { select: pieces[0]!.id },
  );
  return pieces[0]!.id;
}

/** 物件放到新位置（自由放置，避開同軌其他物件） */
export function placeItem(id: string, start: number, opts?: Opts) {
  const p = store().project;
  const f = p && findItem(p, id);
  if (!p || !f) return;
  if (isFrameItem(f.item)) {
    moveGroupTo(f.item.group!, start);
    return;
  }
  let s = findFreeStart(f.track.items, start, f.item.duration, id);
  if (f.item.group && !isFrameItem(f.item)) {
    // 版型裡的東西：時間不能跑出版型的範圍
    const span = groupSpan(p, f.item.group);
    if (span) s = Math.min(Math.max(s, span.start), span.end - f.item.duration);
  }
  editItem(id, (it) => void (it.start = s), opts);
}

export { isVideoItem };

/**
 * 改專案比例。choice='auto'＝照第一個影片／照片的形狀決定，並維持「自動」（沒有片段就維持現在的比例）。
 * 手動選比例後 aspectAuto 會關掉。可以復原。
 */
export function setProjectAspect(
  choice: Aspect | 'auto',
  /** keep＝物件在預覽上看起來的位置大小不變（超出的在斜線區）；fill＝座標照新畫面比例（影片填滿新畫面） */
  mode: 'keep' | 'fill' = 'keep',
): Aspect | null {
  const p = store().project;
  if (!p) return null;
  let aspect: Aspect;
  if (choice === 'auto') {
    const first = mediaItems(p)[0];
    const asset = first && p.assets.find((a) => a.id === first.assetId);
    aspect = asset ? pickAspect(asset.width, asset.height) : p.aspect === 'custom' ? '9:16' : p.aspect;
  } else aspect = choice;
  store().apply((d) => {
    const oldW = d.width;
    const oldH = d.height;
    assignAspect(d, aspect, choice === 'auto');
    if (mode === 'keep' && (oldW !== d.width || oldH !== d.height))
      remapKeepOnStage(d, oldW, oldH, d.width, d.height, (w, h) => geoCtx(d as Project, w, h));
  });
  return aspect;
}

/** 自訂比例（寬／高）：長邊 1920；一步復原 */
export function setProjectCustomRatio(ratio: number, mode: 'keep' | 'fill' = 'keep'): void {
  if (!store().project) return;
  const { width, height } = customSize(ratio);
  store().apply((d) => {
    const oldW = d.width;
    const oldH = d.height;
    d.aspect = 'custom';
    d.width = width;
    d.height = height;
    delete d.aspectAuto;
    if (mode === 'keep' && (oldW !== width || oldH !== height))
      remapKeepOnStage(d, oldW, oldH, width, height, (w, h) => geoCtx(d as Project, w, h));
  });
}
