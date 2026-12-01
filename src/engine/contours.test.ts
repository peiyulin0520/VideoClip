import { contours } from './contours';

const grid = (w: number, h: number, f: (x: number, y: number) => boolean) => {
  const a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = f(x, y) ? 255 : 0;
  return a;
};

describe('留下範圍的輪廓（Z43）', () => {
  it('空白 → 0 圈', () => {
    expect(
      contours(
        grid(32, 32, () => false),
        32,
        32,
      ),
    ).toHaveLength(0);
  });
  it('實心圓 → 1 圈，範圍貼著圓', () => {
    const c = contours(
      grid(64, 64, (x, y) => Math.hypot(x - 32, y - 32) < 16),
      64,
      64,
    );
    expect(c).toHaveLength(1);
    const xs = c[0]!.map((p) => p[0]);
    expect(Math.min(...xs)).toBeGreaterThan(0.2);
    expect(Math.max(...xs)).toBeLessThan(0.8);
  });
  it('中間挖洞（橡皮擦擦掉一塊）→ 2 圈', () => {
    const c = contours(
      grid(64, 64, (x, y) => Math.hypot(x - 32, y - 32) < 24 && Math.hypot(x - 32, y - 32) > 8),
      64,
      64,
    );
    expect(c).toHaveLength(2);
  });
  it('整張都留（碰到邊界）→ 1 圈（外框）', () => {
    expect(
      contours(
        grid(16, 16, () => true),
        16,
        16,
      ),
    ).toHaveLength(1);
  });
  it('兩塊分開 → 2 圈', () => {
    const c = contours(
      grid(64, 64, (x, y) => (x < 20 || x > 40) && y > 20 && y < 40),
      64,
      64,
    );
    expect(c).toHaveLength(2);
  });
});
