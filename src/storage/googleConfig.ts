// Google 雲端備份的公開設定值。這三個值本來就會出現在網站的 JS 裡（任何人都看得到），
// 安全靠 Google Cloud 那邊的限制：API key 只能從 peiyulin0520.github.io 用、只能呼叫 Drive／Picker API；
// OAuth Client ID 只接受已授權的來源與重新導向網址。⚠ 不要放 Client secret（純前端用不到）。
export const GOOGLE_CLIENT_ID = '1095052172580-sj1ljp9qmebgd4gc1crrrqsumvplqdit.apps.googleusercontent.com';
export const GOOGLE_API_KEY = 'AIzaSyBddMbZTfFO2wN4GcNkfK2U9fPaEVrAulI';
/** Google Cloud 專案編號（Picker 的 App ID） */
export const GOOGLE_APP_ID = '1095052172580';
/** 只能存取「這個 App 自己建立的檔案」與使用者在選擇器裡選的資料夾 */
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** 整頁轉址登入回來的網址（要跟 Google Cloud 的「已授權的重新導向 URI」一模一樣） */
export const redirectUri = () => location.origin + import.meta.env.BASE_URL;
