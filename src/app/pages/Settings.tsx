import { APP_VERSION, checkForUpdate, shortVersion } from '../pwa';
import { isPerfOn, setPerfOn } from '../editor/PerfOverlay';
import { QUALITY_LABELS, type PreviewQuality } from '../../engine/previewQuality';
import { useQuality } from '../../store/qualityStore';
import { Segmented } from '../../ui/Segmented';
import { getTheme, setTheme, THEMES, type ThemeId } from '../../ui/theme';
import { GiphyKeySetup } from '../editor/GiphyPanel';
import { ChevronLeft, Download, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CATALOG, formatMB, packBytes, packFonts, PACKS, PERSONAL_FONTS } from '../../fonts/catalog';
import { importUserFont, removeFont, removeUserFont, useFonts } from '../../fonts/fontStore';
import { parseDriveFolderId, type BackupMode } from '../../storage/appState';
import { runBackup, runRestore } from '../../storage/backupActions';
import { storageEstimate } from '../../storage/media';
import { useApp } from '../../store/appStore';
import { toast, useUI } from '../../store/uiStore';
import { percent, usePackInstall } from '../fonts/usePackInstall';

const isApple =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const MODES: { mode: BackupMode; label: string }[] = [
  { mode: 'files', label: '存在手機檔案（匯出 .zip）' },
  { mode: 'cloud', label: 'Google 雲端（之後開放，先記下選擇）' },
  { mode: 'none', label: '先不要備份' },
];

export function Settings() {
  const installed = useFonts((s) => s.installed);
  const userFonts = useFonts((s) => s.userFonts);
  const backup = useApp((s) => s.state.backup);
  const update = useApp((s) => s.update);
  const install = usePackInstall();
  const fileRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<HTMLInputElement>(null);
  const [withMedia, setWithMedia] = useState(true);
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [driveUrl, setDriveUrl] = useState(backup.driveFolderUrl ?? '');
  const [openLicenses, setOpenLicenses] = useState(false);
  const [perf, setPerf] = useState(isPerfOn);
  const [checking, setChecking] = useState(false);
  const quality = useQuality((st) => st.q);
  const setQuality = useQuality((st) => st.set);
  const [theme, setThemeState] = useState<ThemeId>(getTheme);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const e = await storageEstimate();
      const p = (await navigator.storage?.persisted?.()) ?? null;
      if (alive) {
        setUsage(e);
        setPersisted(p);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [installed, userFonts]);

  const packs = Object.keys(PACKS).filter((p) => packFonts(p).length > 0);
  const driveId = parseDriveFolderId(driveUrl);

  return (
    <main className="page settings">
      <header className="topbar">
        <Link className="icon-btn" to="/" aria-label="回首頁">
          <ChevronLeft />
        </Link>
        <h1>設定</h1>
      </header>

      <section aria-label="介面主題">
        <h2>介面主題</h2>
        <div className="theme-grid" role="radiogroup" aria-label="介面主題">
          {THEMES.map((t) => (
            <button
              key={t.id}
              role="radio"
              aria-checked={theme === t.id}
              aria-label={`主題 ${t.name}`}
              data-theme-id={t.id}
              className="theme-card"
              onClick={() => {
                setTheme(t.id);
                setThemeState(t.id);
              }}
            >
              <span className="theme-swatches" aria-hidden="true">
                {t.colors.map((c) => (
                  <i key={c} style={{ background: c }} />
                ))}
              </span>
              <b>{t.name}</b>
              <small className="hint">{t.desc}</small>
            </button>
          ))}
        </div>
        <p className="hint">只改操作介面的顏色，影片預覽和匯出的畫面不受影響。存在這台手機。</p>
        {isApple && (
          <p className="hint" data-testid="icon-hint">
            想讓主畫面的圖示也變成這個主題的顏色：先選好主題，再把舊的圖示刪掉，重新〔分享〕→〔加入主畫面〕。
          </p>
        )}
      </section>

      <section aria-label="字體">
        <h2>字體</h2>
        <p className="hint">
          已下載 {installed.size} / {CATALOG.length} 款。字體存在這台裝置，用到時才會載入。
        </p>
        {install.running && (
          <div className="install-box">
            <div className="progress">
              <div style={{ width: `${percent(install.progress)}%` }} />
            </div>
            <p className="hint">
              {install.progress
                ? `${install.progress.finished}/${install.progress.total} · ${install.progress.current}`
                : '準備中…'}
            </p>
            <button className="btn" onClick={install.cancel}>
              停止
            </button>
          </div>
        )}
        {packs.map((p) => {
          const fonts = packFonts(p);
          const have = fonts.filter((f) => installed.has(f.key)).length;
          const all = have === fonts.length;
          return (
            <div key={p} className="pack-block" data-testid="pack-block" data-pack={p}>
              <div className="pack-head">
                <div>
                  <b>{PACKS[p]}</b>
                  <small>
                    {have}/{fonts.length} 款已下載 · 全部 {formatMB(packBytes(p))}
                  </small>
                </div>
                {all ? (
                  <button
                    className="btn sm"
                    aria-label={`移除 ${PACKS[p]}`}
                    onClick={async () => {
                      for (const f of fonts) await removeFont(f.key);
                      toast('已移除（重新整理後生效，用到時會自動再下載）');
                    }}
                  >
                    <Trash2 size={16} /> 移除
                  </button>
                ) : (
                  <button
                    className="btn sm primary"
                    aria-label={`下載 ${PACKS[p]}`}
                    disabled={install.running}
                    onClick={async () => {
                      const r = await install.run([p]);
                      toast(r.failed.length ? `有 ${r.failed.length} 個沒下載成功，再試一次` : '下載完成');
                    }}
                  >
                    <Download size={16} /> 下載
                  </button>
                )}
              </div>
            </div>
          );
        })}

        <h3>我的字體（只存在這台裝置）</h3>
        {userFonts.length === 0 && <p className="hint">還沒有匯入的字體。</p>}
        {userFonts.map((u) => (
          <div key={u.id} className="pack-head">
            <div>
              <b style={{ fontFamily: `vcu-${u.id}, system-ui` }}>{u.name}</b>
              <small>{formatMB(u.bytes)}</small>
            </div>
            <button
              className="btn sm"
              aria-label={`刪除 ${u.name}`}
              onClick={() => void removeUserFont(u.id)}
            >
              <Trash2 size={16} /> 刪除
            </button>
          </div>
        ))}
        <button className="btn" onClick={() => fileRef.current?.click()}>
          <Plus size={18} /> 匯入字體檔
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".ttf,.otf,.woff,.woff2,font/*"
          multiple
          hidden
          data-testid="settings-font-input"
          onChange={async (e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            const { setBusy } = useUI.getState();
            for (const f of files) {
              setBusy(`匯入 ${f.name}…`);
              try {
                const uf = await importUserFont(f);
                toast(`已匯入「${uf.name}」`);
              } catch {
                toast(`「${f.name}」不是瀏覽器能讀的字體檔`);
              }
            }
            setBusy(null);
          }}
        />

        <button
          className="link-btn"
          onClick={() => setOpenLicenses(!openLicenses)}
          aria-expanded={openLicenses}
        >
          字體授權與來源 {openLicenses ? '▲' : '▼'}
        </button>
        {openLicenses && (
          <div className="licenses">
            {CATALOG.map((f) => (
              <p key={f.key}>
                <b>{f.label}</b> {f.license}
                <br />
                <small>{f.source}</small>
              </p>
            ))}
            <p className="hint">以下字體的授權不允許放在公開網站，請自己匯入：</p>
            {PERSONAL_FONTS.map((f) => (
              <p key={f.label}>
                <b>{f.label}</b> {f.license}
                <br />
                <small>{f.how}</small>
              </p>
            ))}
          </div>
        )}
      </section>

      <section aria-label="備份位置">
        <h2>專案備份位置</h2>
        <div className="chips" role="radiogroup" aria-label="備份位置">
          {MODES.map((m) => (
            <button
              key={m.mode}
              role="radio"
              aria-checked={backup.mode === m.mode}
              className={`chip${backup.mode === m.mode ? ' active' : ''}`}
              onClick={() => void update({ backup: { ...backup, mode: m.mode } })}
            >
              {m.label}
            </button>
          ))}
        </div>
        {backup.mode === 'cloud' && (
          <label className="field">
            <span>Google 雲端資料夾網址（選填）</span>
            <input
              className="text-input"
              aria-label="Google 雲端資料夾網址"
              value={driveUrl}
              placeholder="https://drive.google.com/drive/folders/…"
              onChange={(e) => setDriveUrl(e.target.value)}
              onBlur={() =>
                void update({
                  backup: { ...backup, driveFolderUrl: driveUrl.trim(), driveFolderId: driveId ?? undefined },
                })
              }
            />
            {driveUrl.trim() && (
              <small className={driveId ? 'ok' : 'warn'}>
                {driveId ? '已讀到資料夾' : '這不像資料夾網址'}
              </small>
            )}
          </label>
        )}
        <p className="hint">Google 雲端備份會在之後的版本開放；現在可以用下面的「手機檔案備份」。</p>
      </section>

      <section aria-label="備份與還原">
        <h2>備份與還原（.zip 檔案）</h2>
        <label className="check-row">
          <input
            type="checkbox"
            data-testid="backup-media"
            checked={withMedia}
            onChange={(e) => setWithMedia(e.target.checked)}
          />
          <span>包含影片、照片原檔（檔案會比較大；不勾就只備份剪輯內容）</span>
        </label>
        <button
          className="btn big"
          data-testid="backup-all"
          onClick={() => void runBackup({ includeMedia: withMedia })}
        >
          備份全部專案
        </button>
        <button className="btn big" data-testid="restore-zip" onClick={() => zipRef.current?.click()}>
          從備份檔還原
        </button>
        <input
          ref={zipRef}
          type="file"
          accept=".zip,application/zip"
          hidden
          data-testid="restore-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void runRestore(f);
          }}
        />
        <p className="hint">
          備份檔會交給「檔案」App，請存在 iCloud 或我的
          iPhone。還原時，本來就有的專案不會被蓋掉，會另存成「（還原）」。
        </p>
      </section>

      <section aria-label="儲存空間">
        <h2>儲存空間</h2>
        <p className="hint" data-testid="storage-usage">
          {usage ? `已用 ${formatMB(usage.usage)} / 可用約 ${formatMB(usage.quota)}` : '無法讀取'}
          <br />
          {persisted === true && '瀏覽器已承諾不會自動清掉這些資料。'}
          {persisted === false && '瀏覽器可能在空間不足時清掉資料。iPhone 請「加入主畫面」，並定期備份。'}
        </p>
      </section>

      <section aria-label="預覽畫質">
        <h2>預覽畫質</h2>
        <Segmented
          label="預覽畫質"
          options={(['auto', 'clear', 'smooth'] as const).map((q) => QUALITY_LABELS[q])}
          value={QUALITY_LABELS[quality]}
          onChange={(name) => {
            const q = (Object.keys(QUALITY_LABELS) as PreviewQuality[]).find(
              (k) => QUALITY_LABELS[k] === name,
            )!;
            setQuality(q);
          }}
        />
        <p className="hint">
          預覽卡、會跳格時選「流暢」：預覽畫面的解析度減半，播放順很多。「自動」＝同時播 3
          支以上影片、或偵測到播放太吃力時才改成流暢。
          <b>匯出的影片不受影響</b>，畫質照你選的輸出設定。
        </p>
      </section>

      <section aria-label="播放效能">
        <h2>播放效能</h2>
        <label className="check-row">
          <input
            type="checkbox"
            data-testid="perf-toggle"
            checked={perf}
            onChange={(e) => {
              setPerfOn(e.target.checked);
              setPerf(e.target.checked);
            }}
          />
          顯示播放效能（在預覽左上角）
        </label>
        <p className="hint">
          播放卡的時候打開，錄一段播放給我們看：會顯示每秒幾格、每格花多少毫秒、慢在哪一段，還有影片的大小與編碼。
          大的影片（4K、HDR）匯入後，會在背景自動做一份預覽用的輕量影片，播放比較順；匯出時仍用原檔。
        </p>
      </section>

      <section aria-label="GIPHY 貼圖">
        <h2>GIPHY 貼圖</h2>
        <GiphyKeySetup />
      </section>

      <section aria-label="素材授權">
        <h2>素材授權</h2>
        <p className="hint">
          貼圖：Microsoft Fluent Emoji（MIT 授權，
          <a href={`${import.meta.env.BASE_URL}stickers/LICENSE.txt`} target="_blank" rel="noreferrer">
            授權全文
          </a>
          ）。圖形庫與裝飾是本 App 自己畫的。
        </p>
      </section>

      <section aria-label="版本">
        <h2>版本</h2>
        <p className="hint" data-testid="app-version">
          {APP_VERSION}
          <br />
          網站更新後，打開網頁或切回這個分頁時會自動換成新版。如果版本沒變，按下面的「檢查更新」。
        </p>
        <button
          className="btn"
          data-testid="check-update"
          disabled={checking}
          onClick={() => {
            setChecking(true);
            void checkForUpdate()
              .then((r) =>
                toast(
                  r === 'latest'
                    ? '已經是最新版'
                    : r === 'offline'
                      ? '連不上網路，晚一點再試'
                      : r === 'dev'
                        ? '開發版沒有更新檢查'
                        : r === 'updating'
                          ? '找到新版，更新中…'
                          : '找到新版本，請點畫面下方的「點一下更新」',
                  4000,
                ),
              )
              .finally(() => setChecking(false));
          }}
        >
          {checking ? '檢查中…' : '檢查更新'}
        </button>
        <p className="hint">目前版本日期：{shortVersion()}</p>
      </section>
    </main>
  );
}
