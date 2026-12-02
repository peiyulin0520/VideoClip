import { expect, test } from '@playwright/test';

// Z44：換主題時，桌面圖示（apple-touch-icon）也換成那個主題的顏色
test('設定頁選〔溫暖〕：apple-touch-icon 換成溫暖版、圖載得到；換回暗黑還原；有提示文字', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('vc-skip-onboarding', '1'));
  await page.goto('./#/settings');
  await expect(page.getByRole('heading', { name: '設定' })).toBeVisible();
  const href = () => page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect(await href()).toMatch(/apple-touch-icon\.png$/);
  await page.getByRole('radio', { name: '主題 溫暖' }).click();
  await expect.poll(href).toMatch(/apple-touch-icon-warm\.png$/);
  const res = await page.request.get((await href())!, { failOnStatusCode: true });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('image/png');
  await expect(page.getByTestId('icon-hint')).toBeVisible(); // 模擬 iPhone：有提示
  // 重新整理後（index.html 先套用主題的小段 script）仍是溫暖版
  await page.reload();
  await expect.poll(href).toMatch(/apple-touch-icon-warm\.png$/);
  await page.getByRole('radio', { name: '主題 暗黑' }).click();
  await expect.poll(href).toMatch(/apple-touch-icon\.png$/);
});
