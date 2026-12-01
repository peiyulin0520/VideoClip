import { expect, test, type Page } from '@playwright/test';
import { addOverlays, createProjectWith, isGreen, openTab, samplePreview } from './helpers';

// Z42：捏合縮放之後，iPhone 有時沒送 pointerup（幽靈手指），之後一根手指塗抹會被當成縮放、回不去筆刷。
async function setup(page: Page) {
  await createProjectWith(page, ['solid-red.webm']);
  await addOverlays(page, ['solid-green.webm']);
  await openTab(page, '剪輯');
  await expect.poll(async () => isGreen(await samplePreview(page, 0.5, 0.5))).toBe(true);
  await page.getByTestId('tool-edit.crop').tap();
  await expect(page.getByTestId('crop-layer')).toBeVisible();
}
const keepAlpha = (page: Page, fx: number, fy: number) =>
  page.getByTestId('crop-tint').evaluate(
    (c, p) => {
      const cv = c as HTMLCanvasElement;
      const d = cv
        .getContext('2d')!
        .getImageData(Math.floor(cv.width * p[0]!), Math.floor(cv.height * p[1]!), 1, 1).data;
      return d[3]! < 40;
    },
    [fx, fy],
  );

test('幽靈手指：兩指按下、只收到一根的放開之後，一指塗抹照樣畫（不縮放）', async ({ page }) => {
  test.setTimeout(120_000);
  await setup(page);
  await page.getByTestId('crop-tool-brush').tap();
  await page.getByLabel('粗細').fill('10');
  await page.getByLabel('距離').fill('0');
  // 模擬 iPhone 漏掉 pointerup：兩根手指按下，只有第一根放開
  await page.getByTestId('crop-stage').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const ev = (type: string, id: number, primary: boolean, dx: number) =>
      el.dispatchEvent(
        new PointerEvent(type, {
          pointerId: id,
          isPrimary: primary,
          pointerType: 'touch',
          clientX: r.x + r.width / 2 + dx,
          clientY: r.y + r.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    ev('pointerdown', 71, true, -20);
    ev('pointerdown', 72, false, 20);
    ev('pointerup', 71, true, -20);
  });
  const zoomBefore = await page.getByTestId('crop-zoom').innerText();
  const fr = (await page.getByTestId('crop-frame').boundingBox())!;
  const y = fr.y + fr.height * 0.3;
  await page.mouse.move(fr.x + fr.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(fr.x + fr.width * 0.6, y, { steps: 8 });
  await page.mouse.up();
  expect(await page.getByTestId('crop-zoom').innerText()).toBe(zoomBefore); // 沒有縮放
  expect(await keepAlpha(page, 0.4, 0.3)).toBe(true); // 刷到的地方留下來
  expect(await keepAlpha(page, 0.9, 0.9)).toBe(false);
});
