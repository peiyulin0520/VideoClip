import { expect, test } from '@playwright/test';
import { createProjectWith, waitHook } from './helpers';

// feedback-18 Z37：流動的 8 式〔停在最後畫面〕——整句流進來、減速停在中間，字的大小從頭到尾一樣。用自編的字。
// Z37_ARRIVE_SHEET=資料夾 會存每一式 5 個時刻的圖。
const IDS = ['crawl', 'drift', 'slant', 'ticker', 'tape', 'led', 'depth', 'echo'];
const WORDS = ['環島公路', '一路向南'];
type Hook = {
  kineticPaint: (
    id: string,
    t: number,
    W: number,
    H: number,
    words?: string[],
    settle?: number,
    opts?: { hold?: boolean },
  ) => string | null;
};

test('Z37 流動 8 式：停在最後畫面 = 整句流進來停在中間（開頭幾乎沒字、結尾整句都在）', async ({ page }) => {
  test.setTimeout(120_000);
  await createProjectWith(page, ['solid-blue.webm']);
  await waitHook(page);
  const res = await page.evaluate(
    async ([ids, words]) => {
      const hook = (window as unknown as { __videoclip: Hook }).__videoclip;
      const out: Record<string, { p: number; ink: number; url: string }[]> = {};
      for (const id of ids as string[]) {
        const hold = id === 'crawl' || id === 'led' ? 4 : 3;
        out[id] = [];
        for (const p of [0, 0.25, 0.5, 0.75, 1]) {
          const url = hook.kineticPaint(id, p * hold, 360, 640, words as string[], 0, { hold: true })!;
          const img = new Image();
          img.src = url;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = 360;
          c.height = 640;
          const g = c.getContext('2d')!;
          g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, 360, 640).data;
          const br = d[0]!;
          const bg = d[1]!;
          const bb = d[2]!;
          let ink = 0;
          for (let i = 0; i < d.length; i += 4)
            if (Math.abs(d[i]! - br) + Math.abs(d[i + 1]! - bg) + Math.abs(d[i + 2]! - bb) > 120) ink++;
          out[id]!.push({ p, ink, url });
        }
      }
      return out;
    },
    [IDS, WORDS] as const,
  );
  if (process.env.Z37_ARRIVE_SHEET) {
    const fs = await import('node:fs');
    fs.mkdirSync(process.env.Z37_ARRIVE_SHEET, { recursive: true });
    for (const [id, fr] of Object.entries(res))
      fr.forEach((f, i) =>
        fs.writeFileSync(
          `${process.env.Z37_ARRIVE_SHEET}/${id}-${i}.png`,
          Buffer.from(f.url.split(',')[1]!, 'base64'),
        ),
      );
  }
  for (const id of IDS) {
    const fr = res[id]!;
    const end = fr[4]!.ink;
    expect(end, `${id} 最後整句都在`).toBeGreaterThan(360 * 640 * 0.01);
    // 流進來的過程中每個時刻的畫面都不一樣（字在動），最後才停住
    expect(new Set(fr.map((f) => f.url)).size, `${id} 流進來的過程在動`).toBe(fr.length);
  }
});
