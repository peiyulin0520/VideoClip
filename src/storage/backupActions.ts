import { toast, useUI } from '../store/uiStore';
import { backupFileName, buildBackup, deliverBackup, restoreBackup } from './backup';

/** 備份（全部或指定專案）並交給使用者；含忙碌提示與結果訊息 */
export async function runBackup(opts: { projectIds?: string[]; includeMedia: boolean }): Promise<void> {
  const ui = useUI.getState();
  ui.setBusy('備份中…');
  try {
    const blob = await buildBackup({ ...opts, onProgress: (t) => useUI.getState().setBusy(t) });
    ui.setBusy(null);
    const r = await deliverBackup(blob, backupFileName());
    if (r === 'shared') toast('已交給「檔案」，請選要存的位置');
    else if (r === 'downloaded') toast('已下載備份檔');
  } catch (e) {
    toast(`備份失敗：${(e as Error).message}`);
  } finally {
    useUI.getState().setBusy(null);
  }
}

/** 從 .zip 還原；回傳還原的專案數（失敗回 0） */
export async function runRestore(file: File): Promise<number> {
  const ui = useUI.getState();
  ui.setBusy('還原中…');
  try {
    const r = await restoreBackup(file, { onProgress: (t) => useUI.getState().setBusy(t) });
    const renamed = r.restored.filter((x) => x.renamed).length;
    toast(
      `已還原 ${r.restored.length} 個專案` +
        (renamed ? `（${renamed} 個本來就有，另存成「（還原）」）` : '') +
        (r.fonts ? `、${r.fonts} 個字體` : ''),
    );
    return r.restored.length;
  } catch (e) {
    toast(`還原失敗：${(e as Error).message}`);
    return 0;
  } finally {
    useUI.getState().setBusy(null);
  }
}
