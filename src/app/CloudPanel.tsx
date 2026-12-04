import { useEffect, useState } from 'react';
import { backupAll, runCloudJob } from '../storage/cloudBackup';
import { isFolderPublic } from '../storage/drive';
import { parseDriveFolderId } from '../storage/appState';
import { signOut } from '../storage/googleAuth';
import { pickFolder } from '../storage/googlePicker';
import { patchBackup, useApp } from '../store/appStore';
import { useCloud } from '../store/cloudStore';
import { toast } from '../store/uiStore';
import { CloudRestoreSheet } from './CloudRestoreSheet';
import { useGoogleAuth, useGoogleLogin } from './useGoogleLogin';
import { loadGis } from '../storage/googleAuth';

const fmt = (t: number) => new Date(t).toLocaleString('zh-TW', { hour12: false });

/** 設定頁：Google 雲端備份（登入、資料夾、自動備份、立刻備份、還原） */
export function CloudPanel() {
  const backup = useApp((s) => s.state.backup);
  const { loggedIn, minutesLeft } = useGoogleAuth();
  const { login, redirect, busy: loginBusy, popupFailed } = useGoogleLogin();
  const cloud = useCloud();
  const [driveUrl, setDriveUrl] = useState(backup.driveFolderUrl ?? '');
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [isPublic, setIsPublic] = useState(false);
  const auto = backup.cloudAuto !== false;
  const media = backup.cloudMedia !== false;
  const driveId = parseDriveFolderId(driveUrl);

  // 先把登入腳本載好，按〔登入〕時彈出視窗比較不會被擋
  useEffect(() => {
    void loadGis().catch(() => {});
  }, []);

  // 資料夾是公開的要警告（登入後才查得到）
  useEffect(() => {
    if (!loggedIn || !backup.driveFolderId) return;
    let alive = true;
    isFolderPublic(backup.driveFolderId)
      .then((p) => alive && setIsPublic(p))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [loggedIn, backup.driveFolderId]);

  const ctx = () => ({
    media,
    rootId: backup.driveFolderId,
    onRoot: (id: string, name: string) => void patchBackup({ driveFolderId: id, driveFolderName: name }),
  });

  const backupNow = async () => {
    try {
      const n = await runCloudJob((progress) => backupAll({ ...ctx(), onProgress: progress }));
      await patchBackup({ lastCloudBackup: Date.now() });
      toast(`已備份 ${n} 個專案到 Google 雲端`);
    } catch {
      /* 失敗原因顯示在狀態列 */
    }
  };

  const changeFolder = async () => {
    try {
      const f = await pickFolder(driveId ?? undefined);
      if (!f) return;
      await patchBackup({
        driveFolderId: f.id,
        driveFolderName: f.name,
        driveFolderUrl: driveUrl.trim() || undefined,
      });
      setIsPublic(false);
      toast(`備份資料夾：${f.name}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <div data-testid="cloud-panel">
      <p className="hint" data-testid="cloud-status">
        {loggedIn ? `● 已登入 Google（約 ${minutesLeft} 分鐘後要再登入）` : '○ 尚未登入 Google'}
      </p>
      {loggedIn ? (
        <button
          className="btn"
          data-testid="cloud-logout"
          onClick={() => void signOut().then(() => toast('已登出 Google'))}
        >
          登出
        </button>
      ) : (
        <>
          <button
            className="btn primary big"
            data-testid="cloud-login"
            disabled={loginBusy}
            onClick={() => void login()}
          >
            登入 Google
          </button>
          {popupFailed && (
            <button className="btn big" data-testid="cloud-login-redirect" onClick={redirect}>
              改用整頁登入
            </button>
          )}
        </>
      )}
      {cloud.needLogin && !loggedIn && <p className="hint warn">雲端備份暫停了：登入過期，請再登入一次。</p>}

      <p className="hint" data-testid="cloud-folder">
        備份資料夾：{backup.driveFolderName ?? '第一次備份時會自動建立「VideoClip 備份」'}
      </p>
      {isPublic && (
        <p className="hint warn" data-testid="cloud-public-warn">
          ⚠ 這個資料夾是公開的，別人可能看得到你的影片。請到 Google 雲端硬碟把它改成「限制」。
        </p>
      )}
      <label className="field">
        <span>想用自己的資料夾？貼網址，再按〔換資料夾〕（選填）</span>
        <input
          className="text-input"
          aria-label="Google 雲端資料夾網址"
          value={driveUrl}
          placeholder="https://drive.google.com/drive/folders/…"
          onChange={(e) => setDriveUrl(e.target.value)}
          onBlur={() => void patchBackup({ driveFolderUrl: driveUrl.trim() })}
        />
        {driveUrl.trim() && (
          <small className={driveId ? 'ok' : 'warn'}>{driveId ? '已讀到資料夾' : '這不像資料夾網址'}</small>
        )}
      </label>
      <button
        className="btn"
        data-testid="cloud-pick"
        disabled={!loggedIn}
        onClick={() => void changeFolder()}
      >
        換資料夾
      </button>

      <label className="check-row">
        <input
          type="checkbox"
          data-testid="cloud-auto"
          checked={auto}
          onChange={(e) => void patchBackup({ cloudAuto: e.target.checked })}
        />
        <span>專案變更後自動備份（約 30 秒後；登入過期時會暫停）</span>
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          data-testid="cloud-media"
          checked={media}
          onChange={(e) => void patchBackup({ cloudMedia: e.target.checked })}
        />
        <span>上傳影片、照片原檔（檔案很大，會用到行動網路）</span>
      </label>

      <button
        className="btn big"
        data-testid="cloud-backup-all"
        disabled={!loggedIn || cloud.running}
        onClick={() => void backupNow()}
      >
        立刻備份全部專案
      </button>
      <button
        className="btn big"
        data-testid="cloud-restore"
        disabled={!loggedIn || cloud.running}
        onClick={() => setRestoreOpen(true)}
      >
        從雲端還原…
      </button>
      <p className="hint" data-testid="cloud-result">
        {cloud.running
          ? cloud.text || '處理中…'
          : cloud.error
            ? `上一次失敗：${cloud.error}`
            : backup.lastCloudBackup
              ? `最後備份：${fmt(backup.lastCloudBackup)}`
              : ''}
      </p>
      <p className="hint">
        只有登入才能寫入雲端；就算資料夾設成「知道連結的人可以編輯」也一樣。App
        只看得到它自己建立的檔案，看不到你雲端上的其他東西。
      </p>
      <CloudRestoreSheet open={restoreOpen} onClose={() => setRestoreOpen(false)} />
    </div>
  );
}
