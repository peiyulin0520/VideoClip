# Phase 6B：Google 雲端備份（規劃，2026-12-04）

> Opus 規劃、Sonnet 實作。前置：Z45 本機 .zip 備份已完成（`src/storage/backup.ts`）。
> 使用者原話：「C，然後其他的包括雲端儲存也要開始執行」；已建立 Google Cloud 專案並給了 Client ID、API key。

## 0. 使用者已給的設定值（都是公開值，會出現在網站的 JS 裡）

| 名稱 | 值 |
| --- | --- |
| OAuth Client ID | `1095052172580-sj1ljp9qmebgd4gc1crrrqsumvplqdit.apps.googleusercontent.com` |
| API key（Picker 用） | `AIzaSyBddMbZTfFO2wN4GcNkfK2U9fPaEVrAulI` |
| App ID（專案編號＝Client ID 開頭那串數字） | `1095052172580` |

- 這三個值本來就會被任何人從網站 JS 看到，安全靠的是 Google 端的限制，不是保密：
  - API key 必須在 Google Cloud 限制「網站 `https://peiyulin0520.github.io/*`」與「只能用 Drive API、Picker API」（要使用者確認做過）。
  - OAuth Client ID 只接受「已授權的 JavaScript 來源」`https://peiyulin0520.github.io`。
- **不要**放 Client secret（純前端用不到）。
- 寫在 `src/storage/googleConfig.ts`（常數 export），不要用 `.env`（GitHub Pages 建置沒有 secrets 也不需要）。

## 1. 範圍與決定

1. **Scope 只用 `https://www.googleapis.com/auth/drive.file`**：App 只能看到自己建立的檔案、或使用者在 Picker 選的檔案／資料夾。換手機重新登入同一個 Google 帳號，仍看得到 App 之前建立的檔案（drive.file 是「這個 App＋這個使用者」的權限），所以**還原不需要 Picker**。
2. **預設資料夾**：第一次備份時 App 在「我的雲端硬碟」根目錄建立 `VideoClip 備份` 資料夾，id 記在 `appState.backup.driveFolderId`。
   - 使用者有貼自己的資料夾網址（或按〔換資料夾〕）→ 開 Google Picker（資料夾模式，`setParent(<貼上的id>)`）讓他點選一次，App 才有權限寫進去。
   - 所以 Picker 只在「換資料夾」時用；第一版沒有 Picker 也能完整備份與還原（Picker 放在 D4，可最後做）。
3. **雲端檔案結構**（在選定資料夾裡）：
   ```
   VideoClip 備份/
     projects/<projectId>.json     ← 專案內容（小，每次變更都覆寫同一個檔案 id）
     media/<projectId>/<assetId>   ← 素材原檔（大，上傳一次就不再傳；檔案 description 存 size，用來判斷要不要重傳）
     fonts/<fontId>                ← 個人字體
   ```
   不用 zip：zip 每次都要整包重傳，影片很大時不可行。Drive 的「資料夾」用 `mimeType: application/vnd.google-apps.folder` 建立；用 `appProperties`（`vc: 'project'|'media'|'font'`、`vcId`、`vcProject`）標記與查找，不靠檔名。
4. **還原規則跟 Z45 一樣**：同 id 專案已在手機上 → 另存成「名稱（還原）」，絕不覆蓋。把 `backup.ts` 的還原核心抽成共用函式（見 §3 D1）。
5. **登入**：Google Identity Services（GIS）token flow，彈出視窗授權；token 存 `sessionStorage`（`vc-gtoken`＝`{token, exp}`），約 1 小時過期，過期要使用者再按一次〔登入 Google〕（純前端沒有 refresh token，不能偷偷續期）。
   - ⚠ iPhone「加入主畫面」的 App 裡，彈出視窗授權可能失敗（回不到原頁）。準備**退路：整頁轉址（implicit flow）**，見 §3 D2。為此要使用者在 OAuth 用戶端多加一個「已授權的重新導向 URI」：`https://peiyulin0520.github.io/VideoClip/`。
6. **自動備份**：設定裡〔雲端自動備份〕開啟時，專案存檔後 30 秒（同一專案 debounce）上傳 `projects/<id>.json`，再補傳還沒上傳的素材。token 過期就不傳，首頁／設定顯示「雲端備份暫停：請再登入」。
7. **素材原檔**：設定〔上傳影片、照片原檔〕預設開。iPhone Safari 沒有 `navigator.connection`，不做「只在 Wi‑Fi」判斷；提示文字說明會用行動數據。
8. **資料夾公開警告**：選定資料夾後讀 `permissions`，有 `type: 'anyone'` 或 `domain` 就顯示紅字「這個資料夾是公開的，別人可能看得到你的影片」。
9. **不做**：多台手機同時編輯的衝突合併（後傳的蓋掉雲端那份，還原時才看得到）；雲端刪除同步（手機刪專案不會刪雲端，設定頁可手動〔刪除雲端上的這個備份〕—第二版再做）。

## 2. 檔案清單

| 檔案 | 內容 |
| --- | --- |
| `src/storage/googleConfig.ts`（新） | `GOOGLE_CLIENT_ID`、`GOOGLE_API_KEY`、`GOOGLE_APP_ID`、`DRIVE_SCOPE`、`REDIRECT_URI = location.origin + import.meta.env.BASE_URL` |
| `src/storage/googleAuth.ts`（新） | 載入 GIS 腳本、`signIn({ prompt })`（彈窗）、`signInRedirect()`（整頁轉址）、`takeRedirectToken(location)`（開機時從網址取出 token）、`getToken()`（未過期才回傳）、`signOut()`（`google.accounts.oauth2.revoke`＋清 sessionStorage）、`onAuthChange` 訂閱 |
| `src/storage/drive.ts`（新） | Drive REST 薄封裝（只用 `fetch`，方便 mock）：`findOrCreateFolder`、`listFiles(q)`、`uploadSmall(meta, blob, fileId?)`（multipart）、`uploadResumable(meta, blob, onProgress)`（8 MB 分段，256 KB 倍數）、`download(fileId)`、`folderPermissions(id)`；401 時丟 `AuthExpiredError` |
| `src/storage/cloudBackup.ts`（新） | `backupProjectToCloud(id, { media })`、`backupAllToCloud`、`listCloudProjects()`（讀每個 json 的 name／updatedAt，用 `appProperties` 查）、`restoreFromCloud(ids)`、`syncFonts`、自動備份排程 `scheduleCloudBackup(id)` |
| `src/storage/backup.ts` | 抽出 `importProject(raw, getMedia: (assetId) => Promise<Blob|null>, existing)` 給 zip 和雲端共用；`collectFonts(project)` 共用 |
| `src/storage/projects.ts` | `saveProject` 成功後呼叫 `onProjectSaved` 監聽者（新的小型事件），cloudBackup 用它排程；不要讓 projects.ts 直接 import cloudBackup（避免循環） |
| `src/storage/appState.ts` | `backup` 加 `driveFolderName?`、`cloudAuto?: boolean`（預設 true）、`cloudMedia?: boolean`（預設 true）、`lastCloudBackup?: number` |
| `src/app/main.tsx` 或 `App.tsx` | **在 HashRouter 之前**呼叫 `takeRedirectToken`：轉址回來時網址是 `…/VideoClip/#access_token=…&state=…`，會被 HashRouter 當成路由；取出 token 後 `history.replaceState` 改回 `#/settings`（state 裡帶原本的路由） |
| `src/app/pages/Settings.tsx` | 雲端區塊（§4） |
| `src/app/CloudRestoreSheet.tsx`（新） | 雲端專案列表（名稱、更新時間、有沒有原檔、勾選）→〔還原選取的〕 |
| `src/app/Welcome.tsx` | 「從 Google 雲端還原」按鈕打開：登入 → `CloudRestoreSheet`；選雲端模式的說明拿掉「之後才開放」 |
| `src/app/pages/Home.tsx` | 專案選單加〔備份到 Google 雲端〕（雲端模式才出現）；頂部小提示「雲端備份暫停：請再登入」 |
| `public/privacy.html`（新） | 隱私權說明（中文＋英文）：只存取 App 自己建立的檔案、不收集資料、沒有伺服器、token 只在手機上、如何撤銷（Google 帳戶 → 安全性 → 第三方存取）。Google 同意畫面「正式版」時要填這個網址 |
| `vite.config.ts` | workbox `navigateFallbackDenylist` 不影響（轉址回來是同一頁）；確認 `privacy.html` 有被複製到 dist（放 public/ 即可） |
| 測試 | `googleAuth.test.ts`、`drive.test.ts`、`cloudBackup.test.ts`（mock `fetch`）、`e2e/z46-cloud.spec.ts`（`page.route` 攔 Google 網址） |

## 3. 做法（依序，每步可單獨 commit）

### D1 共用還原核心（純重構）
- `backup.ts` 的還原迴圈改呼叫 `importProject`；Z45 的單元測試與 e2e 不改就要過。

### D2 登入
- 載入 `https://accounts.google.com/gsi/client`（動態 `<script>`，只在使用者按雲端相關按鈕時才載）。
- `google.accounts.oauth2.initTokenClient({ client_id, scope: DRIVE_SCOPE, callback, error_callback })`；`requestAccessToken({ prompt: '' })` **必須在點擊事件裡同步呼叫**（先預載腳本：設定頁一打開、選了雲端模式就預載，避免點擊時才 await 導致彈窗被擋）。
- 回傳 `expires_in` → 存 `exp = Date.now() + (expires_in - 60) * 1000`。
- `error_callback` 收到 `popup_failed_to_open`／`popup_closed`：顯示「彈出視窗被擋住了」＋〔改用整頁登入〕按鈕 → `signInRedirect()`：
  - 先 flush 專案存檔，`sessionStorage['vc-oauth-state'] = 隨機字串`；
  - `location.href = https://accounts.google.com/o/oauth2/v2/auth?client_id&redirect_uri=REDIRECT_URI&response_type=token&scope&include_granted_scopes=true&state=<隨機|原路由>`。
  - 回來時 `takeRedirectToken` 比對 state（不符就丟掉 token），存 token、還原路由、toast「已登入 Google」。
- 登入後呼叫 `https://www.googleapis.com/oauth2/v3/userinfo`？**不要**（要多一個 scope）。設定頁只顯示「已登入」，不顯示帳號。

### D3 Drive 與雲端備份
- 所有請求帶 `Authorization: Bearer <token>`；401 → `AuthExpiredError` → 清 token、通知 UI。
- 資料夾：`appState.backup.driveFolderId` 有值且 `files.get` 成功就用；沒有就 `files.list(q: "name='VideoClip 備份' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents")`，找不到就建立。子資料夾 `projects`／`media`／`fonts` 同樣方式（id 快取在記憶體）。
- `projects/<id>.json`：用 `appProperties.vcId=<projectId>` 找既有檔 → 有就 `PATCH upload/drive/v3/files/<fileId>?uploadType=multipart`，沒有就 `POST`。
- 素材：`appProperties { vc:'media', vcProject, vcId:assetId, size }` 已存在且 size 相同就跳過；大於 5 MB 用 resumable，逐段 `blob.slice` 上傳（不整個讀進記憶體），進度顯示在 busy 文字「上傳 2/5 個素材 37%」。
- 字體：專案用到的個人字體（`u:` 前綴，沿用 Z45 的判斷）同樣方式上傳到 `fonts/`。
- `listCloudProjects`：`files.list(q: "appProperties has { key='vc' and value='project' } and trashed=false", fields: files(id,appProperties,modifiedTime,size))`；名稱存在 `appProperties.vcName`（上傳 json 時一起寫，免下載每個 json）。
- `restoreFromCloud(ids)`：下載 json → `importProject(raw, assetId => 下載 media 檔)`；字體不在手機上就下載。
- 自動備份：`onProjectSaved(id)` → 若 `mode==='cloud' && cloudAuto && getToken()` → 30 秒 debounce → `backupProjectToCloud(id, { media: cloudMedia })`。同時間只跑一個上傳（佇列）。失敗不 toast 轟炸：記在 store，設定頁顯示最後一次結果。

### D4 Picker（換資料夾）
- 載入 `https://apis.google.com/js/api.js` → `gapi.load('picker')`。
- `new google.picker.DocsView(google.picker.ViewId.FOLDERS).setSelectFolderEnabled(true).setIncludeFolders(true)`，有貼網址的 id 就 `.setParent(id)`；`PickerBuilder().setOAuthToken(token).setDeveloperKey(GOOGLE_API_KEY).setAppId(GOOGLE_APP_ID).setOrigin(location.origin)`。
- 選好 → 存 `driveFolderId`／`driveFolderName` → 讀 permissions → 公開就警告。
- iPhone 上 Picker 是全螢幕 iframe，若太難用，D4 可以只做「貼網址 → 用 Picker 確認」一種入口。

## 4. 介面（設定頁〔專案備份位置〕選了 Google 雲端時）

```
Google 雲端
  狀態：● 已登入（約 52 分鐘後要再登入）   〔登出〕
        ○ 尚未登入                       〔登入 Google〕
  資料夾：VideoClip 備份                  〔換資料夾〕
          ⚠ 這個資料夾是公開的…（只有公開時）
  ☑ 專案變更後自動備份（30 秒後）
  ☑ 上傳影片、照片原檔（檔案大，會用行動數據）
  〔立刻備份全部專案〕   〔從雲端還原…〕
  最後備份：12/04 14:32（3 個專案）／失敗原因
  說明：只有登入才能寫入雲端；就算資料夾設成「知道連結的人可以編輯」也一樣。
       App 只看得到它自己建立的檔案，看不到你雲端上的其他東西。
```
- 原本的「資料夾網址」輸入框保留，貼了網址 → 按〔換資料夾〕會開在那個資料夾。
- 「Google 雲端（之後開放，先記下選擇）」改成「Google 雲端」。

## 5. 驗收

- 單元測試（mock `fetch`，不連網）：
  - `drive.test.ts`：建立資料夾一次後重用；multipart 內容含 metadata＋檔案；resumable 分段大小與 `Content-Range`；401 → `AuthExpiredError`。
  - `cloudBackup.test.ts`：同一專案連續備份兩次只 PATCH 同一個檔；素材 size 相同不重傳；還原時同 id 已存在 → 「（還原）」；debounce 30 秒（`vi.useFakeTimers`）；token 沒了不上傳。
  - `googleAuth.test.ts`：`takeRedirectToken` 解析 `#access_token=…&expires_in=3599&state=…`、state 不符丟掉、還原路由；過期判斷。
- e2e `z46-cloud.spec.ts`：`page.route('https://accounts.google.com/gsi/client', 回傳假的 google.accounts.oauth2 stub)`、`page.route('https://www.googleapis.com/**', 用記憶體模擬 Drive)`：登入 → 立刻備份 → 刪專案 → 從雲端還原 → 專案能開、素材在。測試資料用自己的文字（例如「山頂看日出測試」），不要用使用者的。
- `npm run check`、相關 e2e（z45、phase3b）都要過；先 `npm run build` 再跑 e2e（reuseExistingServer）。
- 🔴 真機（列進 PLAN §7）：iPhone Safari 與主畫面 App 各試一次登入（彈窗／整頁轉址）、備份含一支影片的專案、到另一個瀏覽器（或刪掉網站資料後）從雲端還原。

## 6. 要改的既有測試
- `e2e/phase3b.spec.ts` 第 29 行：「從 Google 雲端還原」從 `toBeDisabled` 改成 `toBeEnabled`。
- 設定頁有斷言「之後開放」文字的測試（實作時 `grep -rn 之後開放 e2e src`）跟著改。

## 7. 給使用者的待辦（回覆時帶）
1. API key 一定要加限制（因為會出現在公開的網站程式裡）：Google Cloud → API 和服務 → 憑證 → 點這把 API 金鑰 →
   - 應用程式限制：〔網站〕→ 新增 `https://peiyulin0520.github.io/*`
   - API 限制：〔限制金鑰〕→ 勾 Google Drive API、Google Picker API → 儲存
2. OAuth 用戶端 → 〔已授權的重新導向 URI〕新增 `https://peiyulin0520.github.io/VideoClip/`（主畫面 App 彈窗登入失敗時的退路）。
3. OAuth 同意畫面 → 目標對象（測試使用者）加入自己的 Gmail。
