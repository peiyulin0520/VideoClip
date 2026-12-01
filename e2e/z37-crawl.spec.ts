import { expect, test } from '@playwright/test';
import { createProjectWith, waitHook } from './helpers';

// feedback-18 Z37：巨字橫移〔停在最後畫面〕——一份整句字照原方向流進來、減速停在中間，字的大小從頭到尾一樣、跟著文字〔大小〕。
// 用自編的字。Z37_SHEET=資料夾 會存圖（流進來 5 個時刻 × 〔大小〕0.6／1／1.5）。
type Hook = {
  kineticPaint: (
    id: string,
    t: number,
    W: number,
    H: number,
    words?: string[],
    settle?: number,
    opts?: { hold?: boolean; sizeK?: number },
  ) => string | null;
};
const WORDS = ['環島公路', '一路向南'];

async function frames(page: import('@playwright/test').Page, W: number, H: number, sizeK: number) {
  return page.evaluate(
    async ([W, H, words, sizeK]) => {
      const hook = (window as unknown as { __videoclip: Hook }).__videoclip;
      const out: {
        p: number;
        url: string;
        ink: number;
        x0: number;
        x1: number;
        y0: number;
        y1: number;
        bandTop: number;
      }[] = [];
      for (const p of [0, 0.2, 0.45, 0.55, 0.8, 1]) {
        const url = hook.kineticPaint('crawl', p * 4, W as number, H as number, words as string[], 0, {
          hold: true,
          sizeK: sizeK as number,
        })!;
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = W as number;
        c.height = H as number;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const br = d[0]!;
        const bg = d[1]!;
        const bb = d[2]!;
        let ink = 0;
        let x0 = 1e9;
        let x1 = -1;
        let y0 = 1e9;
        let y1 = -1;
        let bandTop = c.height;
        for (let y = 0; y < c.height; y++)
          for (let x = 0; x < c.width; x++) {
            const i = (y * c.width + x) * 4;
            // 副標色帶（強調色的橘）的上緣
            if (d[i]! > 200 && d[i + 1]! < 130 && d[i + 2]! < 100) bandTop = Math.min(bandTop, y);
            // 白字（主色）：跟底色差很多、而且不是強調色的橘
            if (
              d[i]! > 200 &&
              d[i + 1]! > 200 &&
              d[i + 2]! > 200 &&
              Math.abs(d[i]! - br) + Math.abs(d[i + 1]! - bg) + Math.abs(d[i + 2]! - bb) > 300
            ) {
              ink++;
              x0 = Math.min(x0, x);
              x1 = Math.max(x1, x);
              y0 = Math.min(y0, y);
              y1 = Math.max(y1, y);
            }
          }
        out.push({ p, url, ink, x0, x1, y0, y1, bandTop });
      }
      return out;
    },
    [W, H, WORDS, sizeK] as const,
  );
}

test('Z37 巨字橫移（寬扁的框 540×240）：整句流進來、字一樣大、最後停在中間；〔大小〕0.6／1.5 倍字跟著變', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await createProjectWith(page, ['solid-blue.webm']);
  await waitHook(page);
  const sets: Record<string, Awaited<ReturnType<typeof frames>>> = {};
  for (const k of [0.6, 1, 1.5]) sets[String(k)] = await frames(page, 540, 240, k);
  if (process.env.Z37_SHEET) {
    const fs = await import('node:fs');
    fs.mkdirSync(process.env.Z37_SHEET, { recursive: true });
    for (const [k, fr] of Object.entries(sets))
      fr.forEach((f, i) =>
        fs.writeFileSync(
          `${process.env.Z37_SHEET}/k${k}-p${i}.png`,
          Buffer.from(f.url.split(',')[1]!, 'base64'),
        ),
      );
  }
  const one = sets['1']!;
  const hOf = (f: (typeof one)[number]) => f.y1 - f.y0;
  // 字高（主字的墨範圍高）從頭到尾一樣：進來的過程中被框切掉的是左右，不是上下
  const hs = one.filter((f) => f.ink > 0 && f.p >= 0.8).map(hOf);
  expect(Math.max(...hs) - Math.min(...hs), '字高從頭到尾一樣').toBeLessThan(3);
  // 開始時整句還在框外（幾乎沒有白字），最後停在中間
  expect(one[0]!.ink).toBeLessThan(one[5]!.ink * 0.1);
  expect(Math.abs((one[5]!.x0 + one[5]!.x1) / 2 - 270)).toBeLessThan(6);
  // 照閱讀順序：p＝0.45 上排差不多停好、下排完全還沒進來（下半是空的）；進來之後（0.8）下半才有字
  const lowerInk = (f: (typeof one)[number]) => (f.ink > 0 ? f.y1 : -1);
  expect(lowerInk(one[2]!), '上排停好前下排還沒進來').toBeLessThan(
    one[5]!.y0 + (one[5]!.y1 - one[5]!.y0) / 2,
  );
  expect(lowerInk(one[4]!), '下排進來之後').toBeGreaterThan(lowerInk(one[2]!));
  // 大字最下緣與副標色帶之間有固定間距（〔大小〕0.6、1）
  for (const k of ['0.6', '1']) {
    const f = sets[k]![5]!;
    expect(f.bandTop - f.y1, `〔大小〕${k}：大字與色帶的間距`).toBeGreaterThan(3);
  }
  // 〔大小〕0.6 倍字比較小、1.5 倍字比較大
  const final = (k: string) => sets[k]![5]!;
  expect(hOf(final('0.6'))).toBeLessThan(hOf(final('1')) * 0.8);
  expect(hOf(final('1.5'))).toBeGreaterThanOrEqual(hOf(final('1')));
});
