import type { Pt } from './crop';

// 把「留下的範圍」（遮罩，不透明＝留下）的邊界畫成粉色線用的輪廓（Z43）：
// 筆刷、橡皮擦用過之後，自由裁切的粉色線要貼著最後留下的地方，不是原本圈的那一圈。
// marching squares：外面補一圈空白（碰到邊界的形狀也會封閉），可能有很多圈（中間被擦掉的洞也有一圈）。

/** alpha：w×h 個值（0–255）；大於 thresh 算留下。回傳每一圈的頂點（座標 0–1，已簡化） */
export function contours(alpha: ArrayLike<number>, w: number, h: number, thresh = 128, eps = 0.004): Pt[][] {
  const on = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h && alpha[y * w + x]! > thresh ? 1 : 0;
  // 邊的中點用兩倍整數座標當 key
  type Seg = [number, number, number, number];
  const segs: Seg[] = [];
  for (let y = -1; y < h; y++)
    for (let x = -1; x < w; x++) {
      const idx = (on(x, y) << 3) | (on(x + 1, y) << 2) | (on(x + 1, y + 1) << 1) | on(x, y + 1);
      if (idx === 0 || idx === 15) continue;
      const T: [number, number] = [2 * x + 1, 2 * y];
      const R: [number, number] = [2 * x + 2, 2 * y + 1];
      const B: [number, number] = [2 * x + 1, 2 * y + 2];
      const L: [number, number] = [2 * x, 2 * y + 1];
      const add = (a: [number, number], b: [number, number]) => segs.push([a[0], a[1], b[0], b[1]]);
      switch (idx) {
        case 1:
        case 14:
          add(L, B);
          break;
        case 2:
        case 13:
          add(B, R);
          break;
        case 3:
        case 12:
          add(L, R);
          break;
        case 4:
        case 11:
          add(T, R);
          break;
        case 5:
          add(L, T);
          add(B, R);
          break;
        case 6:
        case 9:
          add(T, B);
          break;
        case 7:
        case 8:
          add(L, T);
          break;
        case 10:
          add(T, R);
          add(L, B);
          break;
      }
    }
  // 把線段接成圈
  const key = (a: number, b: number) => a * 100003 + b;
  const at = new Map<number, number[]>();
  segs.forEach((s, i) => {
    for (const k of [key(s[0], s[1]), key(s[2], s[3])]) {
      const l = at.get(k);
      if (l) l.push(i);
      else at.set(k, [i]);
    }
  });
  const used = new Array<boolean>(segs.length).fill(false);
  const loops: Pt[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const s0 = segs[i]!;
    const pts: [number, number][] = [[s0[0], s0[1]]];
    let cur: [number, number] = [s0[2], s0[3]];
    for (;;) {
      pts.push(cur);
      const next = (at.get(key(cur[0], cur[1])) ?? []).find((j) => !used[j]);
      if (next === undefined) break;
      used[next] = true;
      const s = segs[next]!;
      cur = s[0] === cur[0] && s[1] === cur[1] ? [s[2], s[3]] : [s[0], s[1]];
    }
    const norm = pts.map(([a, b]) => [(a / 2 + 0.5) / w, (b / 2 + 0.5) / h] as Pt);
    // 封閉的圈首尾相同：從離起點最遠的點切成兩段各自簡化再接起來（不然首尾同一點、基準線長度是 0）
    let m = 1;
    for (let k = 1; k < norm.length; k++)
      if (
        Math.hypot(norm[k]![0] - norm[0]![0], norm[k]![1] - norm[0]![1]) >
        Math.hypot(norm[m]![0] - norm[0]![0], norm[m]![1] - norm[0]![1])
      )
        m = k;
    const simple = [...simplify(norm.slice(0, m + 1), eps), ...simplify(norm.slice(m), eps).slice(1, -1)];
    if (simple.length >= 3) loops.push(simple);
  }
  return loops;
}

/** Douglas–Peucker（開放折線；封閉的圈首尾相同，照樣能用） */
function simplify(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let far = -1;
    let dMax = eps;
    const [ax, ay] = pts[a]!;
    const [bx, by] = pts[b]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i]![0] - ax) - dx * (pts[i]![1] - ay)) / len;
      if (d > dMax) {
        dMax = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = true;
      stack.push([a, far], [far, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}
