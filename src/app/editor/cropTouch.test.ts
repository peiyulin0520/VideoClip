import { STALE_MS, TouchTracker } from './cropTouch';

describe('裁切的手指追蹤（Z42）', () => {
  it('兩指按下＝2 根；放開一根剩 1 根', () => {
    const t = new TouchTracker();
    expect(t.down(1, true, 0, 0, 0)).toBe(1);
    expect(t.down(2, false, 10, 0, 10)).toBe(2);
    expect(t.two()!.d).toBe(10);
    t.up(2, 20);
    expect(t.size).toBe(1);
  });
  it('幽靈手指：兩指縮放後只收到一根的 up，另一根沒收到 → 下一次一指按下（primary）是 1 根，不是捏合', () => {
    const t = new TouchTracker();
    t.down(1, true, 0, 0, 0);
    t.down(2, false, 10, 0, 10);
    t.up(1, 100); // 只收到一根放開
    expect(t.size).toBe(1); // 2 號變成幽靈
    expect(t.down(3, true, 5, 5, 300)).toBe(1); // 新的一次觸控：舊的清掉
  });
  it('幽靈手指：沒有 primary 標記時，超過 1.5 秒沒事件也會清掉', () => {
    const t = new TouchTracker();
    t.down(1, true, 0, 0, 0);
    t.up(1, 10);
    t.down(2, false, 0, 0, 20); // 殘留
    expect(t.down(3, false, 0, 0, 20 + STALE_MS + 1)).toBe(1);
  });
  it('lostpointercapture／touchend 都用 up／reset 歸零', () => {
    const t = new TouchTracker();
    t.down(1, true, 0, 0, 0);
    t.down(2, false, 1, 1, 1);
    t.reset();
    expect(t.size).toBe(0);
    expect(t.two()).toBeNull();
  });
});
