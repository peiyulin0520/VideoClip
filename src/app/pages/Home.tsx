import { Film, MoreHorizontal, Plus, Settings, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { importFiles } from '../../engine/importMedia';
import {
  baseMediaTrack,
  formatTime,
  mediaItems,
  placeSequential,
  totalDuration,
} from '../../engine/timeline';
import {
  ASPECTS,
  aspectLabel,
  assignAspect,
  createProject,
  nextProjectName,
  pickAspect,
} from '../../model/defaults';
import type { Aspect, Project } from '../../model/types';
import { backupProject, runCloudJob } from '../../storage/cloudBackup';
import { useGoogleAuth } from '../useGoogleLogin';
import { runBackup } from '../../storage/backupActions';
import { requestPersistence } from '../../storage/media';
import {
  deleteProject,
  duplicateProject,
  listProjects,
  renameProject,
  saveProject,
  setProjectCover,
} from '../../storage/projects';
import { coverFromBlob, coverFromDataUrl } from '../../engine/cover';
import { useFonts } from '../../fonts/fontStore';
import { patchBackup, useApp } from '../../store/appStore';
import { toast, useUI } from '../../store/uiStore';
import { ConfirmSheet, Sheet } from '../../ui/Sheet';

function coverOf(p: Project): string | undefined {
  if (p.cover) return p.cover;
  const first = mediaItems(p)[0];
  return first ? p.assets.find((a) => a.id === first.assetId)?.thumbs[0] : undefined;
}

const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone =
  window.matchMedia?.('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true;

function safeGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}

export function Home() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [aspect, setAspect] = useState<Aspect | 'auto'>('auto');
  const [menuFor, setMenuFor] = useState<Project | null>(null);
  const [renameFor, setRenameFor] = useState<Project | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [deleteFor, setDeleteFor] = useState<Project | null>(null);
  const [coverFor, setCoverFor] = useState<Project | null>(null);
  const coverFileRef = useRef<HTMLInputElement>(null);
  /** 更換封面：先選（草稿），按「套用」才真的換；按 ✕ 就不換 */
  const [coverDraft, setCoverDraft] = useState<{ key: string; cover: string | undefined } | null>(null);
  const [tipHidden, setTipHidden] = useState(() => safeGet('tip-ios-a2hs') === '1');
  const pickRef = useRef<HTMLInputElement>(null);
  const fontCount = useFonts((st) => st.installed.size + st.userFonts.length);
  const fontsReady = useFonts((st) => st.ready);
  const bannerDismissed = useApp((st) => st.state.fontsBannerDismissed);
  const backupMode = useApp((st) => st.state.backup.mode);
  const cloudAuto = useApp((st) => st.state.backup.cloudAuto !== false);
  const { loggedIn } = useGoogleAuth();
  const appLoaded = useApp((st) => st.loaded);

  const refresh = useCallback(async () => setProjects(await listProjects()), []);
  const setCover = async (p: Project, cover: string | undefined) => {
    await setProjectCover(p, cover);
    await refresh();
    toast(cover ? '封面已更換' : '封面恢復預設');
  };
  useEffect(() => {
    let alive = true;
    void listProjects().then((list) => alive && setProjects(list));
    void requestPersistence();
    return () => {
      alive = false;
    };
  }, []);

  const createAndOpen = async (files: File[]) => {
    const { setBusy } = useUI.getState();
    const auto = aspect === 'auto';
    const p = createProject(
      nextProjectName((projects ?? []).map((x) => x.name)),
      auto ? '9:16' : aspect,
      Date.now(),
      auto,
    );
    setNewOpen(false);
    if (files.length === 0) {
      await saveProject(p);
      navigate(`/p/${p.id}`);
      return;
    }
    setBusy(`匯入中… 0/${files.length}`);
    try {
      const res = await importFiles(p.id, files, (d, n, detail) =>
        setBusy(`匯入中… ${d}/${n}${detail ? `（${detail}）` : ''}`),
      );
      p.assets = res.assets;
      baseMediaTrack(p)!.items = placeSequential(res.clips);
      // 自動：照第一個素材的形狀決定專案比例（之後在編輯器還可以改）
      const first = res.assets[0];
      if (auto && first) assignAspect(p, pickAspect(first.width, first.height), true);
      await saveProject(p);
      if (res.failed.length)
        toast(`無法匯入：${res.failed.map((f) => `${f.name}（${f.reason}）`).join('、')}`, 9000);
      if (res.warnings.length) toast(res.warnings.join('；'), 9000);
      navigate(`/p/${p.id}`);
    } finally {
      setBusy(null);
    }
  };

  const hideTip = () => {
    setTipHidden(true);
    try {
      localStorage.setItem('tip-ios-a2hs', '1');
    } catch {
      /* 無痕模式等情況存不了，沒關係 */
    }
  };

  return (
    <main className="page">
      <header className="topbar">
        <h1>VideoClip 剪輯</h1>
        <Link className="icon-btn" to="/settings" aria-label="設定">
          <Settings size={22} />
        </Link>
      </header>

      {appLoaded && fontsReady && fontCount === 0 && !bannerDismissed && (
        <div className="banner" role="note" data-testid="fonts-banner">
          <span>還沒下載字體，字卡只能用系統字體。</span>
          <Link to="/settings">去下載</Link>
          <button
            className="icon-btn"
            aria-label="關閉提示"
            onClick={() => void useApp.getState().update({ fontsBannerDismissed: true })}
          >
            <X size={18} />
          </button>
        </div>
      )}

      {appLoaded && backupMode === 'cloud' && cloudAuto && !loggedIn && (
        <div className="banner" role="note" data-testid="cloud-banner">
          <span>雲端備份暫停中：還沒登入 Google（或登入過期了）。</span>
          <Link to="/settings">去登入</Link>
        </div>
      )}

      {isIOS && !isStandalone && !tipHidden && (
        <div className="tip" role="note">
          <span>iPhone 請按 Safari 的「分享」→「加入主畫面」，專案才不會被 Safari 定期清掉。</span>
          <button className="icon-btn" aria-label="關閉提示" onClick={hideTip}>
            <X size={18} />
          </button>
        </div>
      )}

      {projects && projects.length === 0 && (
        <section className="empty">
          <Film size={40} />
          <p className="empty-title">還沒有專案</p>
          <p className="empty-note">按右下角的「＋」開始第一個剪輯專案。專案只存在這台裝置上。</p>
        </section>
      )}

      <section className="grid" aria-label="專案列表">
        {projects?.map((p) => {
          const cover = coverOf(p);
          return (
            <article key={p.id} className="card" data-testid="project-card">
              <Link to={`/p/${p.id}`} className="card-link" aria-label={`開啟 ${p.name}`}>
                <div className="cover" style={cover ? { backgroundImage: `url(${cover})` } : undefined}>
                  {!cover && <Film size={28} />}
                  <span className="badge">{formatTime(totalDuration(p))}</span>
                </div>
                <div className="card-name">{p.name}</div>
                <div className="card-sub">
                  {aspectLabel(p)} ·{' '}
                  {new Date(p.updatedAt).toLocaleString('zh-TW', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })}
                </div>
              </Link>
              <button
                className="icon-btn card-menu"
                aria-label={`${p.name} 的選單`}
                onClick={() => setMenuFor(p)}
              >
                <MoreHorizontal size={20} />
              </button>
            </article>
          );
        })}
      </section>

      <button className="fab" aria-label="新增專案" onClick={() => setNewOpen(true)}>
        <Plus size={28} />
      </button>

      <Sheet open={newOpen} title="新專案" onClose={() => setNewOpen(false)}>
        <div className="chips" role="radiogroup" aria-label="畫面比例">
          <button
            role="radio"
            aria-checked={aspect === 'auto'}
            className={`chip${aspect === 'auto' ? ' active' : ''}`}
            onClick={() => setAspect('auto')}
          >
            自動（跟第一支影片）
          </button>
          {(Object.keys(ASPECTS) as Aspect[]).map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={aspect === a}
              className={`chip${aspect === a ? ' active' : ''}`}
              onClick={() => setAspect(a)}
            >
              {ASPECTS[a].label}
            </button>
          ))}
        </div>
        <div className="sheet-row">
          <button className="btn" onClick={() => void createAndOpen([])}>
            建立空白專案
          </button>
          <button className="btn primary" onClick={() => pickRef.current?.click()}>
            選擇素材並建立
          </button>
        </div>
      </Sheet>
      <input
        ref={pickRef}
        type="file"
        accept="video/*,image/*"
        multiple
        hidden
        data-testid="new-project-files"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length) void createAndOpen(files);
        }}
      />

      <Sheet open={!!menuFor} title={menuFor?.name ?? ''} onClose={() => setMenuFor(null)}>
        <button
          className="menu-item"
          onClick={() => {
            if (!menuFor) return;
            setNameDraft(menuFor.name);
            setRenameFor(menuFor);
            setMenuFor(null);
          }}
        >
          改名
        </button>
        <button
          className="menu-item"
          onClick={() => {
            setCoverDraft(null);
            setCoverFor(menuFor);
            setMenuFor(null);
          }}
        >
          更換封面
        </button>
        <button
          className="menu-item"
          onClick={async () => {
            const p = menuFor;
            setMenuFor(null);
            if (!p) return;
            useUI.getState().setBusy('複製中…');
            try {
              await duplicateProject(p.id);
              await refresh();
              toast('已複製專案');
            } catch {
              toast('複製失敗（可能是儲存空間不足）');
            } finally {
              useUI.getState().setBusy(null);
            }
          }}
        >
          複製
        </button>
        <button
          className="menu-item"
          data-testid="menu-backup"
          onClick={() => {
            const p = menuFor;
            setMenuFor(null);
            if (p) void runBackup({ projectIds: [p.id], includeMedia: true });
          }}
        >
          備份這個專案（.zip）
        </button>
        {backupMode === 'cloud' && (
          <button
            className="menu-item"
            data-testid="menu-cloud-backup"
            onClick={() => {
              const p = menuFor;
              setMenuFor(null);
              if (!p) return;
              if (!loggedIn) {
                toast('請先到「設定」登入 Google');
                return;
              }
              const b = useApp.getState().state.backup;
              toast('開始備份到 Google 雲端…');
              void runCloudJob((progress) =>
                backupProject(p, {
                  media: b.cloudMedia !== false,
                  rootId: b.driveFolderId,
                  onRoot: (id, name) => void patchBackup({ driveFolderId: id, driveFolderName: name }),
                  onProgress: progress,
                }),
              )
                .then(() => {
                  toast('已備份到 Google 雲端');
                  void patchBackup({ lastCloudBackup: Date.now() });
                })
                .catch((e: Error) => toast(`雲端備份失敗：${e.message}`));
            }}
          >
            備份到 Google 雲端
          </button>
        )}
        <button
          className="menu-item danger"
          onClick={() => {
            setDeleteFor(menuFor);
            setMenuFor(null);
          }}
        >
          刪除
        </button>
      </Sheet>

      <Sheet open={!!coverFor} title="更換封面" onClose={() => setCoverFor(null)}>
        <p className="hint">選一張當封面，按「套用」才會換；按 ✕ 關閉就不換。</p>
        {coverFor && (
          <div className="cover-strip" data-testid="cover-strip">
            {coverFor.assets
              .filter((a) => a.kind !== 'audio' && a.thumbs[0])
              .map((a) => (
                <button
                  key={a.id}
                  className={`cover-pick${coverDraft?.key === a.id ? ' active' : ''}`}
                  aria-label={`用 ${a.name} 當封面`}
                  aria-pressed={coverDraft?.key === a.id}
                  style={{ backgroundImage: `url(${a.thumbs[0]})` }}
                  onClick={async () =>
                    setCoverDraft({ key: a.id, cover: await coverFromDataUrl(a.thumbs[0]!) })
                  }
                />
              ))}
          </div>
        )}
        <button
          className={`menu-item${coverDraft?.key === 'file' ? ' active' : ''}`}
          onClick={() => coverFileRef.current?.click()}
        >
          從相簿選照片{coverDraft?.key === 'file' ? '（已選）' : ''}
        </button>
        <button
          className={`menu-item${coverDraft?.key === 'default' ? ' active' : ''}`}
          aria-pressed={coverDraft?.key === 'default'}
          onClick={() => setCoverDraft({ key: 'default', cover: undefined })}
        >
          恢復預設（第一個素材）
        </button>
        <div className="sheet-row">
          <button
            className="btn primary grow"
            data-testid="cover-apply"
            disabled={!coverDraft}
            onClick={async () => {
              const p = coverFor;
              const d = coverDraft;
              if (!p || !d) return;
              await setCover(p, d.cover);
              setCoverDraft(null); // 套用過了：之後按 ✕ 不會撤銷
            }}
          >
            套用
          </button>
        </div>
      </Sheet>
      <input
        ref={coverFileRef}
        type="file"
        accept="image/*"
        hidden
        data-testid="cover-file"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f || !coverFor) return;
          try {
            setCoverDraft({ key: 'file', cover: await coverFromBlob(f) });
          } catch {
            toast('這張圖片讀不出來');
          }
        }}
      />

      <Sheet open={!!renameFor} title="專案改名" onClose={() => setRenameFor(null)}>
        <input
          className="text-input"
          aria-label="新名稱"
          value={nameDraft}
          maxLength={40}
          onChange={(e) => setNameDraft(e.target.value)}
          autoFocus
        />
        <div className="sheet-row">
          <button
            className="btn primary"
            onClick={async () => {
              const n = nameDraft.trim();
              if (renameFor && n) {
                await renameProject(renameFor.id, n);
                await refresh();
                setRenameFor({ ...renameFor, name: n });
                toast('已儲存');
              }
            }}
          >
            儲存
          </button>
        </div>
      </Sheet>

      <ConfirmSheet
        open={!!deleteFor}
        title="刪除專案"
        message={`確定要刪除「${deleteFor?.name ?? ''}」嗎？影片素材也會一起從這台裝置刪掉，無法復原。`}
        confirmText="刪除"
        onClose={() => setDeleteFor(null)}
        onConfirm={async () => {
          if (deleteFor) {
            await deleteProject(deleteFor.id);
            await refresh();
            toast('已刪除');
          }
        }}
      />
    </main>
  );
}
