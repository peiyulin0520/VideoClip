# 桌面圖示跟著介面主題變色（使用者 2026-12-01 提問）

使用者：「存到桌面的快捷鍵可以根據我的主題變顏色嗎」（附圖：目前是黑底、粉紅三角形＋進度條的圖示）。

## 能不能做、限制（Opus 查過）
- iPhone 的主畫面圖示是**按〔加入主畫面〕那一刻**，網頁 `<link rel="apple-touch-icon">` 指到的那張圖存下來的，之後網頁沒辦法改它。所以：
  - ✅ 做得到：換主題時，網頁把 `apple-touch-icon` 換成「這個主題顏色」的那張；使用者**換好主題之後**再〔加入主畫面〕，圖示就是該主題的顏色。
  - ❌ 做不到：已經在主畫面的舊圖示，換主題後不會自己變色（iOS 不允許）；要換就把舊的刪掉、重新〔加入主畫面〕。
  - ❌ 啟動畫面（`manifest` 的 `background_color`、`theme_color`）是安裝時就固定的，不會隨主題變；先維持現狀（暗黑）。
- 現有圖示由 `scripts/make-icons.py` 畫（PIL，三角形＋進度條，暗底粉紅）。

## 做法
1. `scripts/make-icons.py` 加主題版：同一個圖案（三角形＋進度條，進度條 35% 填色）換色，輸出 `public/icons/apple-touch-icon-{mono,fresh,warm}.png`（180×180，暗黑版就是現有的 `apple-touch-icon.png`）。顏色用 `src/ui/theme.ts` 的 `THEMES[].colors`：底＝第 1 色、三角形與進度條填色＝第 4 色（重點色）、進度條底＝第 2 色加深一點（黑白主題用 #cfcfcf），白底主題圖示外圍不加框（iOS 自己切圓角）。四種都畫完存圖。
2. `src/ui/theme.ts` 的 `applyTheme(id)` 多做一件事：把 `<link rel="apple-touch-icon">` 的 `href` 換成 `…/icons/apple-touch-icon{-id}.png`（dark 沒有後綴）。`index.html` 開頭那段先套用主題的 script 也一起換（避免打開網頁時 href 還是舊的）。`vite-plugin-pwa` 的 `includeAssets` 加進新圖。
3. 設定頁〔介面主題〕下面加一句提示：「想讓主畫面的圖示也變成這個主題的顏色：先選好主題，再把舊的圖示刪掉、重新〔分享〕→〔加入主畫面〕。」（只有 iPhone／iPad 的 Safari 顯示。）
4. 測試：單元測試（`theme.test.ts` 新增）`applyTheme('warm')` 之後 `apple-touch-icon` 的 href 以 `apple-touch-icon-warm.png` 結尾、`dark` 回到沒有後綴；e2e：設定頁點〔溫暖〕後頁面上的 `link[rel=apple-touch-icon]` href 變了、那張圖載得到（200、PNG）；截圖：四張圖示排在一起 `docs/screenshots/theme-icons.png`（自畫圖示，沒有使用者資料）。
- PLAN §7：iPhone 上設定頁選〔溫暖〕→ 刪掉舊圖示 → 〔加入主畫面〕→ 桌面圖示是米色底、磚紅三角形；其他主題各試一次。

實作：Sonnet。
