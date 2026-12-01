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

// Z41：手指圓點、焦點圓不跟著畫面放大；距離 0 不畫手指圓點；〔圓點〕可選大小
test('Z41 放大 200% 後：焦點圓的螢幕直徑＝粗細 × 畫面寬（只放大一次）；手指圓點大小不變；距離 0 沒有手指圓點；〔圓點〕可切', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await setup(page);
  await page.getByTestId('crop-tool-brush').tap();
  await page.getByLabel('粗細').fill('5');
  await page.getByLabel('距離').fill('60');
  const dia = async (id: string) => (await page.getByTestId(id).boundingBox())!.width;
  const hold = async () => {
    const st = (await page.getByTestId('crop-stage').boundingBox())!;
    await page.mouse.move(st.x + st.width / 2, st.y + st.height * 0.7);
    await page.mouse.down();
    await page.mouse.move(st.x + st.width / 2 + 10, st.y + st.height * 0.7, { steps: 3 });
  };
  await hold();
  const f1 = await dia('brush-finger');
  const c1 = await dia('brush-cursor');
  const fw1 = (await page.getByTestId('crop-frame').boundingBox())!.width;
  expect(c1).toBeGreaterThan(fw1 * 0.05 - 3);
  expect(c1).toBeLessThan(fw1 * 0.05 + 3);
  expect(f1).toBeLessThan(18); // 預設小圓點
  await page.mouse.up();
  await page.getByRole('button', { name: '放大畫面' }).tap();
  await page.getByRole('button', { name: '放大畫面' }).tap();
  await page.getByRole('button', { name: '放大畫面' }).tap();
  const zoomPct =
    Number.parseInt((await page.getByTestId('crop-zoom').innerText()).replace('%', ''), 10) / 100;
  expect(zoomPct).toBeGreaterThan(1.5);
  await hold();
  const f2 = await dia('brush-finger');
  const c2 = await dia('brush-cursor');
  expect(Math.abs(f2 - f1)).toBeLessThan(1); // 手指圓點不跟著放大
  expect(Math.abs(c2 - c1 * zoomPct)).toBeLessThan(4); // 焦點圓＝粗細 × 放大後的畫面寬（只乘一次）
  await page.mouse.up();
  // 距離 0：不畫手指圓點
  await page.getByLabel('距離').fill('0');
  await hold();
  await expect(page.getByTestId('brush-finger')).toBeHidden();
  await page.mouse.up();
  // 〔圓點〕切到大：30px
  await page.getByLabel('距離').fill('60');
  await page.getByTestId('crop-dot').tap();
  await page.getByTestId('crop-dot').tap();
  await hold();
  expect(await dia('brush-finger')).toBeGreaterThan(28);
  await page.mouse.up();
});

// Z43：自由裁切的粉色線＝最後留下來的範圍（橡皮擦擦掉一塊、筆刷補上，粉色線跟著變）
test('Z43 圈一個形狀 → 橡皮擦擦掉右半 → 切回〔自由〕：粉色線縮到左半；重新圈會取代筆畫、提示、↩ 回來', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await setup(page);
  await page.getByTestId('crop-tool-lasso').tap();
  await page.getByLabel('距離').fill('0');
  const fr = (await page.getByTestId('crop-frame').boundingBox())!;
  const at = (x: number, y: number) => [fr.x + fr.width * x, fr.y + fr.height * y] as const;
  // 圈一個大方形（10%–90%）
  const pts = [at(0.1, 0.1), at(0.9, 0.1), at(0.9, 0.9), at(0.1, 0.9), at(0.1, 0.1)];
  await page.mouse.move(...pts[0]!);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(...p, { steps: 6 });
  await page.mouse.up();
  const bbox = async () =>
    page.getByTestId('crop-result').evaluate((svg) => {
      const b = (svg.querySelector('path') as SVGGraphicsElement).getBBox();
      return { x: b.x, w: b.width, loops: Number((svg as SVGElement).dataset.loops) };
    });
  // 還沒有筆畫：粉色線就是圈的那一圈（crop-polygon）
  await expect(page.getByTestId('crop-polygon')).toBeVisible();
  // 橡皮擦：把右邊一大塊擦掉（粗一點、來回幾趟）
  await page.getByTestId('crop-tool-erase').tap();
  await page.getByLabel('粗細').fill('15');
  await page.getByLabel('距離').fill('0');
  for (let y = 0.08; y < 0.95; y += 0.04) {
    await page.mouse.move(...at(0.55, y));
    await page.mouse.down();
    await page.mouse.move(...at(0.95, y), { steps: 6 });
    await page.mouse.up();
  }
  await page.getByTestId('crop-tool-lasso').tap();
  await expect(page.getByTestId('crop-result')).toBeVisible();
  const b = await bbox();
  expect(b.x).toBeLessThan(0.15);
  expect(b.x + b.w).toBeLessThan(0.7); // 右邊被擦掉：粉色線縮到左半附近
  // 重新圈：筆畫清掉、提示；↩ 之後筆畫還在
  const before = await page.getByTestId('crop-undo').isEnabled();
  expect(before).toBe(true);
  await page.mouse.move(...at(0.2, 0.2));
  await page.mouse.down();
  for (const p of [at(0.8, 0.2), at(0.8, 0.8), at(0.2, 0.8), at(0.2, 0.2)])
    await page.mouse.move(...p, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('crop-result')).toHaveCount(0); // 沒有筆畫了：粉色線＝新圈的形狀
  await expect(page.getByTestId('crop-polygon')).toBeVisible();
  await page.getByTestId('crop-undo').tap();
  await expect(page.getByTestId('crop-result')).toBeVisible();
});
