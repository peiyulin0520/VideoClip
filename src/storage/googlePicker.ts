import { GOOGLE_API_KEY, GOOGLE_APP_ID } from './googleConfig';
import { AuthExpiredError } from './drive';
import { getToken } from './googleAuth';

// Google 檔案選擇器（Picker）：選「備份資料夾」。drive.file 權限下，使用者在選擇器裡選過的資料夾，App 才有權限寫進去。

type PickerData = { action: string; docs?: { id: string; name: string }[] };
type DocsView = {
  setSelectFolderEnabled: (b: boolean) => DocsView;
  setIncludeFolders: (b: boolean) => DocsView;
  setMimeTypes: (m: string) => DocsView;
  setParent: (id: string) => DocsView;
};
type PickerBuilder = {
  addView: (v: DocsView) => PickerBuilder;
  setOAuthToken: (t: string) => PickerBuilder;
  setDeveloperKey: (k: string) => PickerBuilder;
  setAppId: (a: string) => PickerBuilder;
  setOrigin: (o: string) => PickerBuilder;
  setTitle: (t: string) => PickerBuilder;
  setLocale: (l: string) => PickerBuilder;
  setCallback: (f: (d: PickerData) => void) => PickerBuilder;
  build: () => { setVisible: (b: boolean) => void };
};
type PickerNs = {
  DocsView: new (viewId: string) => DocsView;
  PickerBuilder: new () => PickerBuilder;
  ViewId: { FOLDERS: string };
};
type Win = { gapi?: { load: (name: string, cb: () => void) => void }; google?: { picker?: PickerNs } };
const w = () => window as unknown as Win;

let loading: Promise<void> | null = null;
function loadPicker(): Promise<void> {
  if (w().google?.picker) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const fail = () => {
      loading = null;
      reject(new Error('連不上 Google（請檢查網路）'));
    };
    const ready = () => w().gapi!.load('picker', () => resolve());
    if (w().gapi) return ready();
    const s = document.createElement('script');
    s.src = 'https://apis.google.com/js/api.js';
    s.async = true;
    s.onload = ready;
    s.onerror = () => {
      s.remove();
      fail();
    };
    document.head.appendChild(s);
  });
  return loading;
}

/** 開資料夾選擇器。選了回傳 {id, name}，按取消回傳 null。parentId 有值就先開在那個資料夾裡 */
export async function pickFolder(parentId?: string): Promise<{ id: string; name: string } | null> {
  const token = getToken();
  if (!token) throw new AuthExpiredError();
  await loadPicker();
  const g = w().google!.picker!;
  const view = new g.DocsView(g.ViewId.FOLDERS)
    .setSelectFolderEnabled(true)
    .setIncludeFolders(true)
    .setMimeTypes('application/vnd.google-apps.folder');
  if (parentId) view.setParent(parentId);
  return new Promise((resolve) => {
    new g.PickerBuilder()
      .addView(view)
      .setOAuthToken(token)
      .setDeveloperKey(GOOGLE_API_KEY)
      .setAppId(GOOGLE_APP_ID)
      .setOrigin(location.origin)
      .setTitle('選擇備份資料夾')
      .setLocale('zh-TW')
      .setCallback((d) => {
        if (d.action === 'picked' && d.docs?.[0]) resolve({ id: d.docs[0].id, name: d.docs[0].name });
        else if (d.action === 'cancel') resolve(null);
      })
      .build()
      .setVisible(true);
  });
}
