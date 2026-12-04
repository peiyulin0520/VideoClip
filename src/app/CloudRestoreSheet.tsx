import { useEffect, useState } from 'react';
import { listCloudProjects, restoreFromCloud, runCloudJob, type CloudProject } from '../storage/cloudBackup';
import { toast } from '../store/uiStore';
import { Sheet } from '../ui/Sheet';

const fmt = (t: number) => (t ? new Date(t).toLocaleString('zh-TW', { hour12: false }) : '');

/** 雲端上的專案清單：勾選後還原到這台手機（原本就有的專案不會被蓋掉，另存成「（還原）」） */
export function CloudRestoreSheet({
  open,
  onClose,
  onRestored,
}: {
  open: boolean;
  onClose: () => void;
  onRestored?: (count: number) => void;
}) {
  const [list, setList] = useState<CloudProject[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState('');

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void (async () => {
      setList(null);
      setError(null);
      try {
        const l = await runCloudJob(() => listCloudProjects());
        if (!alive) return;
        setList(l);
        setPicked(new Set(l.map((c) => c.id)));
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open]);

  const restore = async () => {
    const chosen = (list ?? []).filter((c) => picked.has(c.id));
    if (!chosen.length) return;
    setWorking('還原中…');
    try {
      const r = await runCloudJob((progress) =>
        restoreFromCloud(chosen, (t) => {
          progress(t);
          setWorking(t);
        }),
      );
      const renamed = r.restored.filter((x) => x.renamed).length;
      toast(
        `已從雲端還原 ${r.restored.length} 個專案` +
          (renamed ? `（${renamed} 個本來就有，另存成「（還原）」）` : '') +
          (r.fonts ? `、${r.fonts} 個字體` : ''),
      );
      onRestored?.(r.restored.length);
      onClose();
    } catch (e) {
      toast(`還原失敗：${(e as Error).message}`);
    } finally {
      setWorking('');
    }
  };

  return (
    <Sheet open={open} title="從 Google 雲端還原" onClose={onClose}>
      {error && <p className="hint warn">{error}</p>}
      {!error && list === null && <p className="hint">讀取雲端上的專案…</p>}
      {list?.length === 0 && <p className="hint">雲端上還沒有 VideoClip 的備份。</p>}
      {list?.map((c) => (
        <label key={c.id} className="check-row" data-testid="cloud-project">
          <input
            type="checkbox"
            checked={picked.has(c.id)}
            onChange={(e) => {
              const n = new Set(picked);
              if (e.target.checked) n.add(c.id);
              else n.delete(c.id);
              setPicked(n);
            }}
          />
          <span>
            {c.name}
            <small>
              {' '}
              {fmt(c.updatedAt)}・{c.media ? '含影片、照片原檔' : '只有剪輯內容'}
            </small>
          </span>
        </label>
      ))}
      {!!list?.length && (
        <div className="sheet-row">
          <button
            className="btn primary"
            data-testid="cloud-restore-go"
            disabled={!picked.size || !!working}
            onClick={() => void restore()}
          >
            {working || `還原選取的（${picked.size}）`}
          </button>
        </div>
      )}
    </Sheet>
  );
}
