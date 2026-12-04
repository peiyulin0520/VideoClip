import { expect, test, type Page } from '@playwright/test';
import { createFakeDrive } from '../src/test/fakeDrive';
import { createProjectWith } from './helpers';

// Z46：Google 雲端備份（用假的 Google 登入腳本與假的 Drive，不連網）
// 注意：沙盒 Chromium 對中文檔名／路徑有問題，這裡不選本機檔案。

async function mockGoogle(page: Page) {
  const drive = createFakeDrive();
  // 假的 Google 登入腳本：initTokenClient → requestAccessToken 直接回傳權杖
  await page.route('https://accounts.google.com/gsi/client', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.google = Object.assign(window.google || {}, { accounts: { oauth2: {
        initTokenClient: (c) => ({ requestAccessToken: () => setTimeout(() => c.callback({ access_token: 'fake-token', expires_in: 3599 }), 20) }),
        revoke: (t, done) => done && done(),
      } } });`,
    }),
  );
  await page.route('https://www.googleapis.com/**', async (route) => {
    const req = route.request();
    const body = req.postDataBuffer() ?? Buffer.alloc(0);
    const r = drive.handle(req.method(), req.url(), req.headers(), new Uint8Array(body));
    await route.fulfill({
      status: r.status,
      headers: {
        ...r.headers,
        'access-control-allow-origin': '*',
        'access-control-expose-headers': 'Location',
      },
      body: typeof r.body === 'string' ? r.body : Buffer.from(r.body),
    });
  });
  // 預檢請求（OPTIONS）放行
  await page.route('https://www.googleapis.com/**', (route, req) =>
    req.method() === 'OPTIONS'
      ? route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*',
            'access-control-allow-methods': '*',
          },
        })
      : route.fallback(),
  );
  return drive;
}

test('設定頁選 Google 雲端：登入 → 備份 → 刪掉專案 → 從雲端還原 → 專案能開', async ({ page }) => {
  const drive = await mockGoogle(page);
  await createProjectWith(page, ['clip-a.webm']);
  await page.goto('./');
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  await page.getByRole('button', { name: '改名' }).tap();
  await page.getByLabel('新名稱').fill('山頂看日出測試');
  await page.getByRole('button', { name: '儲存', exact: true }).tap();
  await page.getByTestId('sheet-close').first().tap();

  await page.goto('./#/settings');
  await page.getByRole('radio', { name: 'Google 雲端' }).click();
  await expect(page.getByTestId('cloud-status')).toContainText('尚未登入');
  await page.getByTestId('cloud-login').click();
  await expect(page.getByTestId('cloud-status')).toContainText('已登入');

  await page.getByTestId('cloud-backup-all').click();
  await expect(page.getByTestId('cloud-result')).toContainText('最後備份', { timeout: 20_000 });
  const projects = drive.all().filter((f) => f.appProperties.vc === 'project');
  expect(projects.length).toBeGreaterThan(0);
  expect(projects.some((f) => JSON.parse(f.description!).name === '山頂看日出測試')).toBe(true);
  expect(drive.all().some((f) => f.appProperties.vc === 'media')).toBe(true);
  await expect(page.getByTestId('cloud-folder')).toContainText('VideoClip 備份');

  // 刪掉專案後還原
  await page.goto('./');
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  await page.getByRole('button', { name: '刪除' }).tap();
  await page.getByRole('button', { name: '刪除', exact: true }).last().tap();
  await expect(page.getByText('山頂看日出測試')).toHaveCount(0);

  await page.goto('./#/settings');
  await page.getByTestId('cloud-restore').click();
  const row = page.getByTestId('cloud-project').filter({ hasText: '山頂看日出測試' });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('cloud-restore-go').click();
  await expect(page.getByText(/已從雲端還原/)).toBeVisible({ timeout: 20_000 });
  await page.goto('./');
  await page.getByText('山頂看日出測試').first().tap();
  await expect(page).toHaveURL(/#\/p\//);
  await expect(page.getByTestId('clip')).toHaveCount(1, { timeout: 20_000 });
});

test('資料夾是公開的：顯示警告；沒登入時首頁顯示雲端備份暫停', async ({ page }) => {
  const drive = await mockGoogle(page);
  await page.addInitScript(() => localStorage.setItem('vc-skip-onboarding', '1'));
  await page.goto('./#/settings');
  await page.getByRole('radio', { name: 'Google 雲端' }).click();
  await page.getByTestId('cloud-login').click();
  await expect(page.getByTestId('cloud-status')).toContainText('已登入');
  await page.getByTestId('cloud-backup-all').click(); // 沒有專案也會建立資料夾
  await expect(page.getByTestId('cloud-folder')).not.toContainText('第一次備份', { timeout: 20_000 });
  const root = drive.all().find((f) => f.name === 'VideoClip 備份')!;
  drive.setPublic(root.id);
  await page.reload(); // 登入權杖放在 sessionStorage，重新整理還在
  await expect(page.getByTestId('cloud-status')).toContainText('已登入');
  await expect(page.getByTestId('cloud-public-warn')).toBeVisible({ timeout: 10_000 });

  await page.getByTestId('cloud-logout').click();
  await page.goto('./');
  await expect(page.getByTestId('cloud-banner')).toBeVisible();
});

test('權杖被 Google 退回（401）：設定頁顯示要再登入', async ({ page }) => {
  await mockGoogle(page);
  await page.addInitScript(() => localStorage.setItem('vc-skip-onboarding', '1'));
  await page.goto('./#/settings');
  await page.getByRole('radio', { name: 'Google 雲端' }).click();
  await page.getByTestId('cloud-login').click();
  await expect(page.getByTestId('cloud-status')).toContainText('已登入');
  await page.unroute('https://www.googleapis.com/**');
  await page.route('https://www.googleapis.com/**', (r) =>
    r.request().method() === 'OPTIONS'
      ? r.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*',
            'access-control-allow-methods': '*',
          },
        })
      : r.fulfill({ status: 401, headers: { 'access-control-allow-origin': '*' }, body: '{}' }),
  );
  await page.getByTestId('cloud-backup-all').click();
  await expect(page.getByTestId('cloud-status')).toContainText('尚未登入', { timeout: 10_000 });
  await expect(page.getByTestId('cloud-result')).toContainText('登入過期');
});

test('首次精靈：從 Google 雲端還原（登入 → 勾選 → 還原）', async ({ page }) => {
  const drive = await mockGoogle(page);
  // 事先在假 Drive 放一個備份（用自己的測試文字）
  const info = JSON.stringify({ name: '換手機測試專案', updatedAt: 1, assets: 0, media: false });
  const proj = {
    id: 'p_cloudtest1',
    name: '換手機測試專案',
    aspect: '9:16',
    assets: [],
    tracks: [],
    updatedAt: 1,
    createdAt: 1,
    version: 2,
  };
  drive.put(
    {
      name: 'p_cloudtest1.json',
      description: info,
      parents: ['root'],
      appProperties: { vc: 'project', vcId: 'p_cloudtest1' },
    },
    new TextEncoder().encode(JSON.stringify(proj)),
  );

  await page.goto('./');
  await expect(page.getByTestId('welcome')).toBeVisible();
  await page.getByRole('button', { name: /我之前用過/ }).tap();
  await page.getByTestId('welcome-cloud-restore').tap();
  const row = page.getByTestId('cloud-project').filter({ hasText: '換手機測試專案' });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('cloud-restore-go').tap();
  await expect(page.getByText(/已從雲端還原 1 個專案/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: '專案要備份到哪裡？' })).toBeVisible();
});

test('首頁專案選單：備份到 Google 雲端（雲端模式才有；沒登入會提醒）', async ({ page }) => {
  const drive = await mockGoogle(page);
  await createProjectWith(page, ['clip-b.webm']);
  await page.goto('./');
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  await expect(page.getByTestId('menu-cloud-backup')).toHaveCount(0); // 預設是手機檔案模式
  await page.getByTestId('sheet-close').first().tap();

  await page.goto('./#/settings');
  await page.getByRole('radio', { name: 'Google 雲端' }).click();
  await page.goto('./');
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  await page.getByTestId('menu-cloud-backup').tap();
  await expect(page.getByText('請先到「設定」登入 Google')).toBeVisible();

  await page.goto('./#/settings');
  await page.getByTestId('cloud-login').click();
  await expect(page.getByTestId('cloud-status')).toContainText('已登入');
  await page.goto('./');
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  await page.getByTestId('menu-cloud-backup').tap();
  await expect(page.getByText('已備份到 Google 雲端')).toBeVisible({ timeout: 20_000 });
  expect(drive.all().some((f) => f.appProperties.vc === 'project')).toBe(true);
});
