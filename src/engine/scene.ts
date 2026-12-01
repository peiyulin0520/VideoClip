import type { Asset, Item, Project, Track, VideoItem } from '../model/types';
import type { SceneLayer } from './compositor';
import { fittedSize, itemBox, type GeoCtx } from './geometry';
import { effectiveAdjust } from './grade';
import { timeResolved } from './keyframes';
import { renderText, measureTextItem, uiScale } from './textRender';
import { applyTextFx, typingCount } from './textFx';
import { kineticById } from './kinetic';
import { renderKinetic } from './kinetic/render';
import { cellItems, gapFillColor, ownsGapFill } from './cellGap';
import { visibleLayers } from './timeline';
import { frameOfGroup, isFrameItem, rowsOfCell } from './layoutTracks';
import { composeWith, motionOffset } from './groupTransform';
import { cellRect, cellTransform } from './layouts';
import { maskCanvasFor } from './maskBitmap';
import {
  activeTransition,
  applyLook,
  clipPx,
  effectFrame,
  extendForGroupTransition,
  itemEffectAt,
  type ClipFrac,
  type Cover,
  type TransitionFrame,
} from './transitions';

/** 預覽/匯出各自提供「這個影片/照片物件現在的畫面」 */
export type SourceProvider = (
  item: VideoItem,
  asset: Asset,
  track: Track,
) => {
  source: HTMLVideoElement | HTMLImageElement | ImageBitmap;
  ready: boolean;
  srcW: number;
  srcH: number;
} | null;

export function geoCtx(project: Project, canvasW: number, canvasH: number): GeoCtx {
  return { canvasW, canvasH, assets: project.assets, textSize: measureTextItem };
}

const fillCanvases = new Map<string, HTMLCanvasElement>();
/** 色塊貼圖（純色小畫布，各顏色共用） */
function solidCanvas(color: string): HTMLCanvasElement {
  let c = fillCanvases.get(color);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = 8;
    const g = c.getContext('2d');
    if (g) {
      g.fillStyle = color;
      g.fillRect(0, 0, 8, 8);
    }
    fillCanvases.set(color, c);
  }
  return c;
}

let flashCanvas: HTMLCanvasElement | null = null;
/** 暖色閃光：中間亮橘黃、四周稍微暗一點的暖色（程式畫的，不用外部素材） */
function warmFlashCanvas(): HTMLCanvasElement {
  if (!flashCanvas) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    if (g) {
      const rg = g.createRadialGradient(32, 32, 0, 32, 32, 46);
      rg.addColorStop(0, 'rgba(255,236,190,1)');
      rg.addColorStop(0.55, 'rgba(255,184,96,0.92)');
      rg.addColorStop(1, 'rgba(235,120,50,0.75)');
      g.fillStyle = rg;
      g.fillRect(0, 0, 64, 64);
    }
    flashCanvas = c;
  }
  return flashCanvas;
}

export const FILL_COLORS = { black: '#000000', white: '#ffffff' } as const;

/** 版型外框（代表整個版型的那一個物件）；動畫、整組變形都看它 */
function frameOf(project: Project, group: string): { item: VideoItem } | null {
  return frameOfGroup(project.tracks, group);
}

type GroupTr = {
  look: TransitionFrame['a'];
  early: number;
  late: number;
  frameStart: number;
  frameEnd: number;
};

/** 這一刻有哪些版型正在參加轉場（外框是轉場的 A 或 B）：整個版型照外框的轉場一起動 */
export function groupTransitions(project: Project, t: number): Map<string, GroupTr> {
  const out = new Map<string, GroupTr>();
  for (const track of project.tracks) {
    if (track.kind === 'audio' || track.hidden || track.groupRole) continue;
    const at = activeTransition(track.items, t);
    if (!at) continue;
    for (const [role, x] of [
      ['a', at.a],
      ['b', at.b],
    ] as const) {
      if (!x || !isFrameItem(x)) continue;
      const real = track.items.find((i) => i.id === x.id) ?? x;
      out.set(x.group!, {
        look: at.frame[role],
        early: Math.max(real.start - x.start, 0),
        late: Math.max(x.duration - real.duration, 0),
        frameStart: real.start,
        frameEnd: real.start + real.duration,
      });
    }
  }
  return out;
}

/** 版型轉場延長的那一小段：這一軌（格子軌、版型文字）這一刻要畫的虛擬物件 */
function groupExtended(track: Track, gts: Map<string, GroupTr>, t: number): Item | null {
  for (const [g, gt] of gts) {
    const mine =
      track.groupRole === 'cell'
        ? track.group === g
        : track.items.some((x) => x.type === 'text' && x.group === g);
    if (!mine) continue;
    const items = track.groupRole === 'cell' ? track.items : track.items.filter((x) => x.group === g);
    const it = extendForGroupTransition(items as Item[], gt, t);
    if (it) return it;
  }
  return null;
}

/** 這一條軌道能不能有轉場：一般軌道、版型的格子軌（同一格前後兩段素材之間）；版型的文字貼圖音效成員軌不行 */
export function canTransition(track: Track): boolean {
  return track.kind !== 'audio' && !track.hidden && (!track.groupRole || track.groupRole === 'cell');
}

/**
 * 這個時間點要畫的所有物件（含轉場期間延長／提前的虛擬物件）。匯出時要先備好這些物件的畫面，所以獨立成函式。
 */
export function sceneItems(project: Project, t: number): { item: Item; track: Track }[] {
  const out: { item: Item; track: Track }[] = [];
  const live = new Map(visibleLayers(project, t).map((l) => [l.trackIndex, l]));
  const gts = groupTransitions(project, t);
  project.tracks.forEach((track, i) => {
    const at = canTransition(track) ? activeTransition(track.items, t) : null;
    if (at) {
      for (const x of [at.a, at.b]) if (x) out.push({ item: x, track });
      return;
    }
    const l = live.get(i);
    if (l) out.push({ item: l.item, track });
    else if (gts.size) {
      const ext = groupExtended(track, gts, t);
      if (ext) out.push({ item: ext, track });
    }
  });
  return out;
}

/** 依專案與時間算出要畫的圖層（由下到上）。canvasW/H 是合成器畫布的像素。 */
export function buildScene(
  projectIn: Project,
  t: number,
  canvasW: number,
  canvasH: number,
  provide: SourceProvider,
  opts: { guardCells?: boolean; kineticFinal?: boolean } = {},
): SceneLayer[] {
  // 有定格（關鍵影格）的物件換成「這個時間」的位置、大小、色調；預覽、單格輸出、整支匯出都走這裡所以一致
  const project = timeResolved(projectIn, t);
  const ctx = geoCtx(project, canvasW, canvasH);
  const out: SceneLayer[] = [];
  const live = new Map(visibleLayers(project, t).map((l) => [l.trackIndex, l]));
  const gts = groupTransitions(project, t); // 版型整組參加轉場
  // 參加轉場的版型：格子（在外框那一列下面）要跟著外框一起疊在 A、B 之間，不然會被 A（例如主軌影片）蓋住
  const deferred = new Map<string, SceneLayer[]>();
  const emit = (group: string | undefined, layer: SceneLayer, isCell: boolean) => {
    if (isCell && group && gts.has(group)) {
      const list = deferred.get(group) ?? [];
      list.push(layer);
      deferred.set(group, list);
    } else out.push(layer);
  };
  // 轉場期間要蓋的顏色層（蓋在最上面）
  const covers: { id: string; c: Cover }[] = [];
  const covered = new Set<string>(); // 版型整組的顏色層只蓋一次
  project.tracks.forEach((track, i) => {
    let l = live.get(i);
    if (!l && gts.size) {
      const ext = groupExtended(track, gts, t);
      if (ext) l = { item: ext, track, trackIndex: i };
    }
    const li = l?.item;
    const group = li && li.type !== 'audio' ? li.group : track.group;
    const frame = group ? frameOf(project, group) : null;
    // 版型整組的「整段」效果（捲動、滑入滑出）：整組的位置一起偏移（以版型看得到的範圍大小算捲多遠）
    const off = frame
      ? motionOffset(
          frame.item.motion,
          t - frame.item.start,
          frame.item.duration,
          frameSize(frame.item, ctx, canvasW, canvasH),
        )
      : { x: 0, y: 0 };
    // 格子的底色層（跟「沒有素材」時的色塊同一套）：素材被裁成形狀（自由／筆刷）時，裁掉的地方墊上它，不要透出下面的影片
    const pushCellFill = (color: string, cellBox: { x: number; y: number; w: number; h: number }) => {
      const fr = frame!.item;
      const gtf = group ? gts.get(group) : undefined;
      const r = cellRect(cellBox, canvasW, canvasH);
      const c = composeWith(
        { x: (r.x + r.w / 2) / canvasW, y: (r.y + r.h / 2) / canvasH, scale: 1, rotation: 0, opacity: 1 },
        fr.transform,
        canvasW,
        canvasH,
      );
      const fillLayer: SceneLayer = {
        id: `fill-${track.id}`,
        kind: 'text',
        source: solidCanvas(FILL_COLORS[color as keyof typeof FILL_COLORS] ?? color),
        ready: true,
        srcW: 8,
        srcH: 8,
        textKey: `fill-${FILL_COLORS[color as keyof typeof FILL_COLORS] ?? color}`,
        box: {
          cx: c.x * canvasW + off.x * canvasW,
          cy: c.y * canvasH + off.y * canvasH,
          w: r.w * fr.transform.scale,
          h: r.h * fr.transform.scale,
          rotation: fr.transform.rotation,
        },
        opacity: fr.transform.opacity,
        blend: 'normal',
        cornerRadius: 0,
      };
      const fillFx = itemEffectAt(fr, t - fr.start);
      if (fillFx)
        applyGroupOrItemEffect(fillLayer, fillFx, group, fr, ctx, canvasW, canvasH, covers, covered, `${i}`);
      if (gtf) applyGroupLook(fillLayer, gtf.look, canvasW, canvasH);
      emit(group, fillLayer, true);
    };
    // 格子有素材在畫時，底下一律墊格子的底色層（素材移開、縮小、旋轉、半透明都不透出下面）：
    // 空檔〔透明〕不墊；舊版型（沒有 gapMode）要有 fill 才墊；被裁成形狀的素材照舊一定墊（裁掉的地方要有底）
    // 同一格有好幾列：只有「最下面那列有素材在播的」墊，不然上面那列的底色會蓋住下面那列
    const maskedCell = (it: Item | null | undefined) => {
      if (
        track.groupRole !== 'cell' ||
        !frame ||
        !it ||
        it.type === 'text' ||
        it.type === 'audio' ||
        !it.cell ||
        frame.item.gapMode === 'none'
      )
        return false;
      if ((it.mask && it.mask.length >= 3) || !!it.maskBitmap) return true;
      const mode = frame.item.gapMode;
      if (!(mode === 'fill' || mode === 'hold' || !!track.fill)) return false;
      const rows = rowsOfCell(project.tracks, track);
      if (rows.length <= 1) return true;
      const live = rows.find((r) => cellItems(r).some((x) => t >= x.start && t < x.start + x.duration));
      return !live || live === track;
    };
    const cellFillColor = () => track.fill ?? frame!.item.frameStyle?.color ?? '#000000';
    const at = canTransition(track) ? activeTransition(track.items, t) : null;
    if (at) {
      // 轉場期間：A、B 兩段同時畫（B 在上或 A 在上看轉場種類），各自套上位移、縮放、透明度、裁切、模糊
      const mk = (item: Item | null, look: (typeof at.frame)['a']): SceneLayer | null => {
        if (!item) return null;
        // 格子裡的素材：位置跟格子對不上（版型動過）時拉回格子裡，跟沒有轉場時一樣（不然轉場那一秒格子是空的、露出下面）
        const layer = toLayer(
          track.groupRole === 'cell' && opts.guardCells !== false
            ? guardCell(item, frame?.item, project, canvasW, canvasH)
            : item,
          track,
          project,
          ctx,
          provide,
          { t },
        );
        if (!layer) return null;
        // 版型格子裡前後兩段素材之間的轉場：跟著整組動，畫面只露出這一格
        const inCell = track.groupRole === 'cell' && !!frame;
        if (inCell)
          layer.box = {
            ...layer.box,
            cx: layer.box.cx + off.x * canvasW,
            cy: layer.box.cy + off.y * canvasH,
          };
        layer.box = applyLook(layer.box, look, canvasW, canvasH);
        layer.opacity *= look.opacity;
        if (look.clip) layer.clip = clipPx(look.clip, canvasW, canvasH);
        if (look.blur) layer.blur = look.blur * Math.min(canvasW, canvasH);
        if (inCell) {
          const gclip = groupClipFor(item, frame!.item, ctx, canvasW, canvasH, off);
          if (gclip) layer.clip = intersectClip(layer.clip, gclip);
        }
        return layer;
      };
      const A = mk(at.a, at.frame.a);
      const B = mk(at.b, at.frame.b);
      const pairs: [SceneLayer | null, Item | null][] = at.frame.bOnTop
        ? [
            [A, at.a],
            [B, at.b],
          ]
        : [
            [B, at.b],
            [A, at.a],
          ];
      const mc = [at.a, at.b].find((x) => maskedCell(x));
      if (mc && mc.type !== 'text' && mc.type !== 'audio' && mc.cell) pushCellFill(cellFillColor(), mc.cell);
      for (const [x, it] of pairs) {
        if (!x) continue;
        const g = it && isFrameItem(it) ? it.group! : undefined;
        if (g) {
          out.push(...(deferred.get(g) ?? []));
          deferred.delete(g);
        }
        out.push(x);
      }
      if (track.groupRole !== 'cell') at.frame.covers.forEach((c, n) => covers.push({ id: `${i}-${n}`, c }));
    } else if (l) {
      // 單一素材的進場／出場特效；版型的格子與外框看外框的特效（整組一起動）；字卡的「打字」只決定露出幾個字
      const fxItem = group ? frame?.item : l.item;
      const fx = fxItem ? itemEffectAt(fxItem, t - fxItem.start) : null;
      // 版型裡的素材（格子、文字、貼圖）自己也可以有進出場特效，疊在整個版型的特效上
      const isFrameSelf = !!frame && l.item.id === frame.item.id;
      const own = group && frame && !isFrameSelf ? itemEffectAt(l.item, t - l.item.start) : null;
      const textFx = group ? own : fx;
      const visible =
        l.item.type === 'text' && textFx?.kind === 'typewriter'
          ? typingCount(
              textFx.role,
              textFx.p,
              Array.from(l.item.card.runs.map((r) => r.text).join('')).filter((c) => c.trim() !== '').length,
            )
          : undefined;
      const layer = toLayer(
        opts.guardCells === false ? l.item : guardCell(l.item, frame?.item, project, canvasW, canvasH),
        track,
        project,
        ctx,
        provide,
        { t, visible, kineticFinal: opts.kineticFinal },
      );
      if (layer) {
        layer.box = { ...layer.box, cx: layer.box.cx + off.x * canvasW, cy: layer.box.cy + off.y * canvasH };
        // 自己的「整段」效果（版型外框的由整組處理）：任何影像、貼圖、文字、版型裡的素材都可以
        if (l.item.type !== 'audio' && l.item.motion && !isFrameSelf) {
          const mo = motionOffset(l.item.motion, t - l.item.start, l.item.duration, {
            w: layer.box.w / canvasW,
            h: layer.box.h / canvasH,
          });
          layer.box = { ...layer.box, cx: layer.box.cx + mo.x * canvasW, cy: layer.box.cy + mo.y * canvasH };
        }
        const gt = group ? gts.get(group) : undefined;
        // 版型裡的素材可以放大、移到框外，但畫面只露出版型裡面（格子：自己那一格；文字、貼圖：版型外框的範圍）
        if (frame && group && !layer.clip) {
          const clip = groupClipFor(l.item, frame.item, ctx, canvasW, canvasH, off);
          if (clip) layer.clip = clip;
        }
        if (fx)
          applyGroupOrItemEffect(
            layer,
            fx,
            group,
            frame?.item,
            ctx,
            canvasW,
            canvasH,
            covers,
            covered,
            `${i}`,
          );
        if (own)
          applyItemEffect(
            layer,
            own,
            canvasW,
            canvasH,
            covers,
            `${i}o`,
            track.groupRole === 'cell' && frame && l.item.type !== 'text' && l.item.type !== 'audio'
              ? cellRefBox(l.item, frame.item, canvasW, canvasH, off)
              : undefined,
          );
        if (gt) applyGroupLook(layer, gt.look, canvasW, canvasH);
        if (maskedCell(l.item) && l.item.type !== 'text' && l.item.type !== 'audio' && l.item.cell)
          pushCellFill(cellFillColor(), l.item.cell);
        emit(group, layer, track.groupRole === 'cell');
      }
    } else if (
      track.groupRole === 'cell' &&
      !track.hidden &&
      frame &&
      gapFillColor(track, frame.item) &&
      ownsGapFill(project.tracks, track, t)
    ) {
      // 這一格沒有素材可播（放完了或空位）：顯示色塊，湊滿版型的秒數
      const fr = frame.item;
      const gtf = group ? gts.get(group) : undefined;
      const inFrame = t >= fr.start && t < fr.start + fr.duration;
      const inExt = !!gtf && t >= fr.start - gtf.early && t < fr.start + fr.duration + gtf.late;
      if (!inFrame && !inExt) return;
      const ref = track.items.find((x) => x.type !== 'text' && x.cell);
      const cellBox =
        track.cell ?? (ref && ref.type !== 'text' && ref.type !== 'audio' ? ref.cell : undefined);
      if (!cellBox) return;
      pushCellFill(gapFillColor(track, frame.item)!, cellBox);
    }
  });
  for (const list of deferred.values()) out.push(...list); // 外框不在轉場那一列的保險
  // 轉場的顏色層：蓋在最上面
  for (const { id, c } of covers) {
    const r = c.rect ?? [0, 0, 1, 1];
    out.push({
      id: `cover-${id}`,
      kind: 'text',
      source: c.kind === 'flash' ? warmFlashCanvas() : solidCanvas(c.color),
      ready: true,
      srcW: c.kind === 'flash' ? 64 : 8,
      srcH: c.kind === 'flash' ? 64 : 8,
      textKey: c.kind === 'flash' ? 'flash-warm' : `fill-${c.color}`,
      box: {
        cx: (r[0] + r[2] / 2) * canvasW,
        cy: (r[1] + r[3] / 2) * canvasH,
        w: r[2] * canvasW,
        h: r[3] * canvasH,
        rotation: 0,
      },
      opacity: c.alpha,
      blend: 'normal',
      cornerRadius: 0,
    });
  }
  return out;
}

/**
 * 版型裡的素材「露出的範圍」（畫面像素的四個頂點，版型旋轉也算進去）：
 * 單獨動過的格子（或 force）＝它自己那一格；版型裡的文字、貼圖＝外框線以內的整個範圍（含格子與邊框）。
 * 沒有需要遮的（沒動過的格子、外框自己）回傳 undefined。
 */
export function groupClipArea(
  item: Item,
  frame: VideoItem,
  ctx: GeoCtx,
  W: number,
  H: number,
  off: { x: number; y: number },
  force = false,
): [number, number][] | undefined {
  if (item.type === 'audio' || !item.group || item.group !== frame.group) return undefined;
  const a = (frame.transform.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const corners = (cx: number, cy: number, w: number, h: number): [number, number][] =>
    (
      [
        [-w / 2, -h / 2],
        [w / 2, -h / 2],
        [w / 2, h / 2],
        [-w / 2, h / 2],
      ] as const
    ).map(([dx, dy]) => [cx + dx * cos - dy * sin + off.x * W, cy + dx * sin + dy * cos + off.y * H]);
  if (item.type !== 'text' && item.cell) {
    // 格子裡的素材不預先裁切，畫面一律只露出自己那一格（force 只是舊的參數：以前沒動過的格子不用遮）
    void force;
    const r = cellRect(item.cell, W, H);
    const c = composeWith(
      { x: (r.x + r.w / 2) / W, y: (r.y + r.h / 2) / H, scale: 1, rotation: 0, opacity: 1 },
      frame.transform,
      W,
      H,
    );
    return corners(c.x * W, c.y * H, r.w * frame.transform.scale, r.h * frame.transform.scale);
  }
  if (item.type !== 'text' && !item.member) return undefined; // 外框自己
  const fb = itemBox(frame, ctx);
  if (!fb) return undefined;
  const v = frame.visible ?? { x: 0, y: 0, w: 1, h: 1 };
  const ox = (v.x + v.w / 2 - 0.5) * fb.w;
  const oy = (v.y + v.h / 2 - 0.5) * fb.h;
  return corners(fb.cx + ox * cos - oy * sin, fb.cy + ox * sin + oy * cos, v.w * fb.w, v.h * fb.h);
}

/** 遮罩：沒旋轉用矩形（省事），旋轉過用多邊形 */
export function groupClipFor(
  item: Item,
  frame: VideoItem,
  ctx: GeoCtx,
  W: number,
  H: number,
  off: { x: number; y: number },
): SceneLayer['clip'] | undefined {
  const pts = groupClipArea(item, frame, ctx, W, H, off);
  if (!pts) return undefined;
  const rot = ((frame.transform.rotation % 360) + 360) % 360;
  if (rot < 0.01 || rot > 359.99) {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { rects: [[x, y, Math.max(...xs) - x, Math.max(...ys) - y]] };
  }
  return { poly: [pts] };
}

/** 版型外框看得到的範圍占畫面的寬、高比例（捲動要捲多遠用） */
function frameSize(
  frame: VideoItem,
  ctx: GeoCtx,
  W: number,
  H: number,
): { w: number; h: number } | undefined {
  const fb = itemBox(frame, ctx);
  if (!fb) return undefined;
  const v = frame.visible ?? { x: 0, y: 0, w: 1, h: 1 };
  return { w: (v.w * fb.w) / W, h: (v.h * fb.h) / H };
}

/** 格子在畫面上的方框（版型的移動、縮放、旋轉都算進去）：格子素材自己的進出場特效用它當參考範圍 */
function cellRefBox(
  item: VideoItem,
  frame: VideoItem,
  W: number,
  H: number,
  off: { x: number; y: number },
): { cx: number; cy: number; w: number; h: number } | undefined {
  if (!item.cell) return undefined;
  const r = cellRect(item.cell, W, H);
  const c = composeWith(
    { x: (r.x + r.w / 2) / W, y: (r.y + r.h / 2) / H, scale: 1, rotation: 0, opacity: 1 },
    frame.transform,
    W,
    H,
  );
  return {
    cx: c.x * W + off.x * W,
    cy: c.y * H + off.y * H,
    w: r.w * frame.transform.scale,
    h: r.h * frame.transform.scale,
  };
}

/** 兩個裁切範圍取交集：都是矩形就真的取交集；其他（多邊形、圓）以版型範圍（b）為準 */
function intersectClip(a: SceneLayer['clip'], b: SceneLayer['clip']): SceneLayer['clip'] {
  if (!a) return b;
  if (!b) return a;
  if (a.rects?.length === 1 && b.rects?.length === 1 && !a.poly && !b.poly && !a.circle && !b.circle) {
    const [ax, ay, aw, ah] = a.rects[0]!;
    const [bx, by, bw, bh] = b.rects[0]!;
    const x0 = Math.max(ax, bx);
    const y0 = Math.max(ay, by);
    const x1 = Math.min(ax + aw, bx + bw);
    const y1 = Math.min(ay + ah, by + bh);
    return { rects: [[x0, y0, Math.max(x1 - x0, 0), Math.max(y1 - y0, 0)]] };
  }
  return b;
}

/** 版型參加轉場：整組都套外框的轉場（位移、放大、透明度、裁切、模糊，跟外框完全一樣所以一起動） */
function applyGroupLook(layer: SceneLayer, look: TransitionFrame['a'], W: number, H: number) {
  layer.box = applyLook(layer.box, look, W, H);
  layer.opacity *= look.opacity;
  if (look.clip) layer.clip = clipPx(look.clip, W, H);
  if (look.blur) layer.blur = look.blur * Math.min(W, H);
}

/**
 * 版型整組的特效：格子、色塊、外框都用外框「看得到的範圍」當參考方框（一起縮放、一起裁切、顏色層只蓋一次）。
 * 沒有版型（單一素材）就以素材自己的方框為準。
 */
function applyGroupOrItemEffect(
  layer: SceneLayer,
  fx: Parameters<typeof effectFrame>[0],
  group: string | undefined,
  frameItem: VideoItem | undefined,
  ctx: GeoCtx,
  W: number,
  H: number,
  covers: { id: string; c: Cover }[],
  covered: Set<string>,
  id: string,
) {
  if (!group || !frameItem) return applyItemEffect(layer, fx, W, H, covers, id);
  const fb = itemBox(frameItem, ctx);
  let ref: { cx: number; cy: number; w: number; h: number } | undefined;
  if (fb) {
    const v = frameItem.visible ?? { x: 0, y: 0, w: 1, h: 1 };
    ref = {
      cx: fb.cx + (v.x + v.w / 2 - 0.5) * fb.w,
      cy: fb.cy + (v.y + v.h / 2 - 0.5) * fb.h,
      w: v.w * fb.w,
      h: v.h * fb.h,
    };
  }
  const first = !covered.has(group);
  covered.add(group);
  applyItemEffect(layer, fx, W, H, first ? covers : null, group, ref);
}

/** 把單一素材的進出場特效套到它的圖層：位移照畫面比例、縮放與裁切、顏色層都以「素材自己的方框」為準 */
function applyItemEffect(
  layer: SceneLayer,
  fx: Parameters<typeof effectFrame>[0],
  W: number,
  H: number,
  covers: { id: string; c: Cover }[] | null,
  id: string,
  /** 特效的參考方框（縮放中心、裁切與顏色層的範圍）；版型整組用外框的範圍，沒給＝素材自己的方框 */
  ref?: { cx: number; cy: number; w: number; h: number },
) {
  const { look, covers: cs } = effectFrame(fx);
  const b0 = layer.box;
  const r0 = ref ?? b0;
  const left = r0.cx - r0.w / 2;
  const top = r0.cy - r0.h / 2;
  const rel = (r: [number, number, number, number]): [number, number, number, number] => [
    left + r[0] * r0.w,
    top + r[1] * r0.h,
    r[2] * r0.w,
    r[3] * r0.h,
  ];
  layer.box = {
    ...b0,
    cx: r0.cx + (b0.cx - r0.cx) * look.scale + look.dx * W,
    cy: r0.cy + (b0.cy - r0.cy) * look.scale + look.dy * H,
    w: b0.w * look.scale,
    h: b0.h * look.scale,
  };
  layer.opacity *= look.opacity;
  const dx = look.dx * W;
  const dy = look.dy * H;
  if (look.clip) {
    const c: ClipFrac = look.clip;
    layer.clip =
      c.kind === 'rects'
        ? { rects: c.rects.map((r) => rel(r)).map(([x, y, w, h]) => [x + dx, y + dy, w, h]) }
        : {
            circle: {
              cx: left + c.cx * r0.w + dx,
              cy: top + c.cy * r0.h + dy,
              r: c.r * Math.max(r0.w, r0.h),
            },
          };
  }
  if (look.blur) layer.blur = look.blur * Math.min(W, H);
  if (!covers) return;
  cs.forEach((c, n) => {
    const r = c.rect ?? [0, 0, 1, 1];
    // 顏色層直接換成畫面像素（比例）貼在素材的方框上
    const px = rel(r);
    covers.push({
      id: `${id}-fx${n}`,
      c: { ...c, rect: [px[0] / W, px[1] / H, px[2] / W, px[3] / H] },
    });
  });
}

/**
 * 版型格子的保險：格子應該永遠在外框的洞裡（由「格子在版型自己座標裡的位置」套上整組的變形算出來）。
 * 如果存的 transform 跟這個差太多（有哪一條路徑單獨動了格子造成跑版），以算出來的為準。
 */
export function guardCell(
  item: Item,
  frame: VideoItem | undefined,
  project: Project,
  W: number,
  H: number,
): Item {
  if (item.type === 'text' || item.type === 'audio' || !item.cell || !frame || item.group !== frame.group)
    return item;
  if (item.cellEdit) return item; // 使用者單獨動過這一格（素材層）：不拉回洞裡
  const asset = project.assets.find((a) => a.id === item.assetId);
  if (!asset) return item;
  const want = composeWith(
    cellTransform(asset, item.crop, cellRect(item.cell, W, H), W, H),
    frame.transform,
    W,
    H,
  );
  const cur = item.transform;
  const off = Math.max(Math.abs(cur.x - want.x), Math.abs(cur.y - want.y));
  const ratio = want.scale > 1e-9 ? cur.scale / want.scale : 1;
  if (off < 0.02 && Math.abs(ratio - 1) < 0.02 && Math.abs(cur.rotation - want.rotation) < 1) return item;
  return { ...item, transform: { ...want, opacity: cur.opacity } };
}

function toLayer(
  item: Item,
  track: Track,
  project: Project,
  ctx: GeoCtx,
  provide: SourceProvider,
  extra: { t?: number; visible?: number; kineticFinal?: boolean } = {},
): SceneLayer | null {
  if (item.type === 'audio') return null;
  const box = itemBox(item, ctx);
  if (!box) return null;
  const common = {
    id: item.id,
    box,
    opacity: item.transform.opacity,
    blend: item.blend ?? 'normal',
    cornerRadius: item.cornerRadius ?? 0,
    outline: item.outline,
    crop: item.crop,
    adjust: effectiveAdjust(item, item.adjust),
  };
  if (item.type === 'text') {
    if (item.kinetic) {
      // 動態字卡：整個畫面大小的舞台，每一格重畫在同一張畫布上（compositor 用 dynamic 更新貼圖）
      const kr = renderKinetic(
        item,
        extra.t !== undefined ? extra.t - item.start : (kineticById(item.kinetic.id)?.poster ?? 0),
        ctx.canvasW,
        ctx.canvasH,
        extra.kineticFinal && extra.t !== undefined,
      );
      if (kr)
        return {
          ...common,
          kind: 'text',
          source: kr.canvas,
          ready: true,
          srcW: kr.w,
          srcH: kr.h,
          textKey: kr.key,
          dynamic: true,
        };
    }
    const sc = uiScale(ctx.canvasW, ctx.canvasH);
    let r = renderText(item.card, sc, extra.visible);
    if (item.textFx && extra.t !== undefined) {
      const run = item.card.runs[0];
      r = applyTextFx(
        r,
        item.textFx.kind,
        extra.t - item.start,
        item.id,
        (run?.size ?? 60) * sc,
        run?.color ?? '#ffffff',
      );
    }
    return { ...common, kind: 'text', source: r.canvas, ready: true, srcW: r.w, srcH: r.h, textKey: r.key };
  }
  const asset = project.assets.find((a) => a.id === item.assetId);
  if (!asset) return null;
  const src = provide(item, asset, track);
  if (!src) return null;
  const maskCanvas = item.maskBitmap ? maskCanvasFor(item.maskBitmap) : undefined;
  // 暫存畫面的解析度：scale=1 時的顯示大小，最多放大 2 倍（縮放手勢時才不會一直重建貼圖）
  const crop = item.crop ?? { l: 0, t: 0, r: 0, b: 0 };
  const cw = Math.max(asset.width * (1 - crop.l - crop.r), 1);
  const ch = Math.max(asset.height * (1 - crop.t - crop.b), 1);
  const base = fittedSize(cw, ch, ctx.canvasW, ctx.canvasH, item.fit);
  const k = Math.min(2, Math.max(cw / base.w, 1));
  return {
    ...common,
    kind: item.type,
    mask: item.maskBitmap ? undefined : item.mask,
    maskBitmap: maskCanvas,
    maskKey: item.maskBitmap ? item.maskBitmap.slice(-48) + item.maskBitmap.length : undefined,
    source: src.source,
    ready: src.ready && (!item.maskBitmap || !!maskCanvas), // 遮罩還在解碼：先不畫，免得閃一下沒遮罩的樣子
    srcW: src.srcW,
    srcH: src.srcH,
    frameW: base.w * k,
    frameH: base.h * k,
  };
}
