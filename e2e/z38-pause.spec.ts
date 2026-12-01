import { expect, test, type Page } from '@playwright/test';
import { createProjectWith, openTab, openTool, pressPlay, regionHash, seekTo } from './helpers';

// feedback-18 Z38：暫停時動態字卡預覽畫「播放時真的會看到的那一格」（所見即所得），按播放才跑特效。用自編的字。
const full: [number, number, number, number] = [0, 0, 1, 1];

async function setup(page: Page, style: 'hit' | 'crawl') {
  await page.addInitScript(() => localStorage.setItem('vc-kn-pause', 'final'));
  await createProjectWith(page, ['solid-blue.webm']);
  await openTab(page, '文字');
  await page.getByTestId('tool-text.add').tap();
  await page.getByLabel('文字內容').fill('週末 一起出遊');
  await openTab(page, '特效');
  await openTool(page, 'fx.textfx');
  await page.getByTestId(style === 'hit' ? 'kn-group-in' : 'kn-group-flow').tap();
  await openTool(page, 'fx.textfx');
  await page.locator(`[data-testid="kn-card"][data-kn-id="${style}"]`).tap();
}
const at = async (page: Page, t: number) => {
  await seekTo(page, t);
  await page.waitForTimeout(350);
  return regionHash(page, full);
};

test('Z38 暫停：預覽是固定的一格（拖到哪都一樣）；按播放才動；切成〔當下這一格〕就一格一格看', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await setup(page, 'hit');
  // 〔重複播放〕＋暫停：不管拖到字卡的哪裡，畫的都是「最長的詞完整出現」那一格
  const a = await at(page, 0.1);
  const b = await at(page, 0.7);
  expect(a).toBe(b);
  // 切成〔當下這一格〕：照時間畫，拖到不同時間畫面不同
  await page.getByTestId('kn-pause-now').tap();
  const c = await at(page, 0.1);
  const d = await at(page, 0.7);
  expect(c).not.toBe(d);
  // 切回〔播放時的樣子〕：又固定了
  await page.getByTestId('kn-pause-final').tap();
  expect(await at(page, 0.1)).toBe(a);
  // 按播放：特效在跑（畫面會變）
  await seekTo(page, 0);
  await pressPlay(page);
  const h1 = await regionHash(page, full);
  await page.waitForTimeout(260);
  const h2 = await regionHash(page, full);
  await page.waitForTimeout(260);
  const h3 = await regionHash(page, full);
  expect(new Set([h1, h2, h3]).size, '播放時特效在動').toBeGreaterThan(1);
});

test('Z38 巨字橫移＋〔停在最後畫面〕：暫停就是整句停在中間；字卡拉長後按播放一開始整句還在框外', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await setup(page, 'crawl');
  await page.getByTestId('kn-end-hold').tap();
  const fin = await at(page, 0.2);
  expect(await at(page, 1.0)).toBe(fin);
  // 當下這一格：第 0.05 秒整句才剛從右邊進來，跟停住的畫面不同
  await page.getByTestId('kn-pause-now').tap();
  expect(await at(page, 0.05)).not.toBe(fin);
});
