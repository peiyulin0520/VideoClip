/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';

// 版本號：建置時間（台北時間）＋ commit，顯示在設定頁，讓使用者確認手機上是不是新版
const sha = (
  process.env.GITHUB_SHA ??
  (() => {
    try {
      return execSync('git rev-parse HEAD').toString().trim();
    } catch {
      return 'dev';
    }
  })()
).slice(0, 7);
const built = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16);

// GitHub Pages 網址：https://peiyulin0520.github.io/VideoClip/
// 把版本號另外寫成 version.json（不進預快取）：網頁開著或回到前景時，拿它跟自己的版本比對，不一樣就更新
const versionJson = (): Plugin => ({
  name: 'version-json',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ version: `${built}（${sha}）` }),
    });
  },
});

export default defineConfig({
  base: '/VideoClip/',
  define: { __APP_VERSION__: JSON.stringify(`${built}（${sha}）`) },
  plugins: [
    react(),
    versionJson(),
    VitePWA({
      registerType: 'autoUpdate',
      // 自己在 main.tsx 註冊：開網頁、回到前景時都檢查新版，新版接手後自動重新整理（不然 iPhone 會一直開到快取的舊版）
      injectRegister: false,
      includeAssets: [
        'icons/apple-touch-icon.png',
        'icons/apple-touch-icon-mono.png',
        'icons/apple-touch-icon-fresh.png',
        'icons/apple-touch-icon-warm.png',
        'icons/favicon.png',
      ],
      manifest: {
        name: 'VideoClip 剪輯',
        short_name: 'VideoClip',
        description: '手機瀏覽器就能用的影片剪輯：多專案、多圖層、字卡、特效。',
        lang: 'zh-TW',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/VideoClip/',
        scope: '/VideoClip/',
        background_color: '#111111',
        theme_color: '#111111',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // 字體（Phase 3）另外用 Cache Storage 管理，不放進預快取
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        // 貼圖（約 400 個 SVG、4.7 MB）用到才下載，不放進預快取
        globIgnores: ['**/stickers/**'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/privacy\.html$/], // 隱私權說明是獨立頁面，不要被換成 App 首頁
      },
    }),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
