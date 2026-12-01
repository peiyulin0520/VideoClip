// 裁切畫面的手指追蹤（Z42）：靠 pointer 事件累計「現在按著幾根手指」，兩根以上＝捏合縮放。
// iPhone 有時手指放開只收到 lostpointercapture／touchend，沒收到 pointerup → 多算一根「幽靈手指」，
// 之後一根手指塗抹也被當成兩指縮放，回不去筆刷。所以：
// ① 新的一次觸控開始（isPrimary 按下）就先清掉舊的；
// ② lostpointercapture、window 上的 pointerup／cancel、touchend（沒有手指了）也算放開；
// ③ 超過 STALE_MS 沒有任何事件，下一次按下先清掉。

export const STALE_MS = 1500;

export class TouchTracker {
  private pts = new Map<number, { x: number; y: number }>();
  private last = 0;

  get size(): number {
    return this.pts.size;
  }

  /** 回傳按下後的手指數（isPrimary＝這一次觸控的第一根手指） */
  down(id: number, primary: boolean, x: number, y: number, now: number): number {
    if (primary || (this.pts.size > 0 && now - this.last > STALE_MS)) this.pts.clear();
    this.pts.set(id, { x, y });
    this.last = now;
    return this.pts.size;
  }

  move(id: number, x: number, y: number, now: number) {
    if (this.pts.has(id)) this.pts.set(id, { x, y });
    this.last = now;
  }

  /** pointerup、pointercancel、lostpointercapture 都走這裡 */
  up(id: number, now: number) {
    this.pts.delete(id);
    this.last = now;
  }

  reset() {
    this.pts.clear();
  }

  /** 前兩根手指的距離與中點（捏合用）；不到兩根回傳 null */
  two(): { d: number; mx: number; my: number } | null {
    if (this.pts.size < 2) return null;
    const [a, b] = [...this.pts.values()];
    return { d: Math.hypot(a!.x - b!.x, a!.y - b!.y), mx: (a!.x + b!.x) / 2, my: (a!.y + b!.y) / 2 };
  }
}
