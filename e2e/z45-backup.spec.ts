import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProjectWith } from './helpers';

// Z45：備份成 .zip（全部／單一專案、含原檔）→ 刪掉專案 → 從備份檔還原
test('設定頁備份全部（含原檔）→ 刪掉專案 → 還原；專案名字、素材都回來', async ({ page }, info) => {
  await createProjectWith(page, ['clip-a.webm']);
  await page.goto('./');
  // 改名成自己的測試文字
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  await page.getByRole('button', { name: '改名' }).tap();
  await page.getByLabel('新名稱').fill('海邊散步測試');
  await page.getByRole('button', { name: '儲存', exact: true }).tap();
  await page.getByTestId('sheet-close').first().tap();
  await expect(page.getByText('海邊散步測試').first()).toBeVisible();

  await page.goto('./#/settings');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('backup-all').click()]);
  // 沙盒 Chromium 遇到中文檔名會顯示成 download（真瀏覽器正常），所以只驗內容
  // 沙盒的中文路徑會讓 setInputFiles 靜默失敗，所以用英文檔名的暫存路徑
  const zipPath = path.join(os.tmpdir(), `vc-backup-${info.workerIndex}.zip`);
  await dl.saveAs(zipPath);
  const files = unzipSync(new Uint8Array(fs.readFileSync(zipPath)));
  const mf = JSON.parse(strFromU8(files['manifest.json']!));
  expect(mf.app).toBe('VideoClip');
  expect(mf.projects[0].name).toBe('海邊散步測試');
  expect(mf.projects[0].media).toBe(true);
  expect(Object.keys(files).some((k) => k.includes('/media/'))).toBe(true);

  // 刪掉專案
  await page.goto('./');
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  await page.getByRole('button', { name: '刪除' }).tap();
  await page.getByRole('button', { name: '刪除', exact: true }).last().tap();
  await expect(page.getByText('海邊散步測試')).toHaveCount(0);

  // 還原
  await page.goto('./#/settings');
  await page.getByTestId('restore-input').setInputFiles(zipPath);
  await expect(page.getByText(/已還原 1 個專案/)).toBeVisible({ timeout: 20_000 });
  await page.goto('./');
  await expect(page.getByText('海邊散步測試')).toBeVisible();
  await page.getByText('海邊散步測試').first().tap();
  await expect(page).toHaveURL(/#\/p\//);
  await expect(page.getByTestId('clip')).toHaveCount(1, { timeout: 20_000 });
});

test('首頁專案選單：備份這個專案（.zip）會下載', async ({ page }) => {
  await createProjectWith(page, ['clip-b.webm']);
  await page.goto('./');
  await page
    .getByRole('button', { name: /的選單$/ })
    .first()
    .tap();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('menu-backup').tap()]);
  expect(fs.statSync((await dl.path())!).size).toBeGreaterThan(100);
});
