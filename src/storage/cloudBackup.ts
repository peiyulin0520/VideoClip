import { useCloud } from '../store/cloudStore';
import type { Project } from '../model/types';
import { importProject, usedFontIds } from './backup';
import {
  AuthExpiredError,
  download,
  findOrCreateFolder,
  createFolder,
  getFile,
  listFiles,
  qEscape,
  uploadFile,
  type DriveFile,
} from './drive';
import { getDB, type UserFontRecord } from './db';
import { getToken } from './googleAuth';
import { getMedia } from './media';
import { getProject, listProjects, onProjectSaved } from './projects';

// Google 雲端備份。雲端的檔案結構（在選定資料夾裡）：
//   projects/<專案id>.json            專案內容（小；每次變更覆寫同一個檔案）
//   media/…                           素材原檔（大；上傳一次，大小一樣就不再傳）
//   fonts/…                           個人字體
// 用 appProperties 標記與查找（vc=project|media|font、vcId、vcProject），不靠檔名；
// 專案名稱、更新時間等放 description（appProperties 有很短的長度限制，中文名字放不下）。

export const DEFAULT_FOLDER = 'VideoClip 備份';

export type CloudCtx = {
  /** 使用者選的（或之前建立的）備份資料夾 id；沒有就在「我的雲端硬碟」建立預設資料夾 */
  rootId?: string;
  /** 用到新的資料夾（剛建立）時回報，讓呼叫端記起來 */
  onRoot?: (id: string, name: string) => void;
  onProgress?: (text: string) => void;
};

type Folders = { root: string; projects: string; media: string; fonts: string };
const folderCache = new Map<string, Folders>();
/** 測試用：清掉記住的資料夾 id */
export const resetCloudCache = () => folderCache.clear();

/** 確保備份資料夾與三個子資料夾都在 */
export async function ensureFolders(ctx: CloudCtx): Promise<Folders> {
  let rootId = ctx.rootId;
  if (rootId && !(await getFile(rootId))) rootId = undefined; // 被刪掉或沒權限：重建預設資料夾
  if (!rootId) {
    const found = await listFiles(
      `name='${qEscape(DEFAULT_FOLDER)}' and mimeType='application/vnd.google-apps.folder' and 'root' in parents and trashed=false`,
    );
    const root = found[0] ?? (await createFolder(DEFAULT_FOLDER, 'root'));
    rootId = root.id;
    ctx.onRoot?.(root.id, root.name);
  }
  const cached = folderCache.get(rootId);
  if (cached) return cached;
  const [projects, media, fonts] = await Promise.all(
    ['projects', 'media', 'fonts'].map((n) => findOrCreateFolder(n, rootId!)),
  );
  const f = { root: rootId, projects: projects!.id, media: media!.id, fonts: fonts!.id };
  folderCache.set(rootId, f);
  return f;
}

const byProp = (key: string, value: string, parent?: string) =>
  `appProperties has { key='${key}' and value='${qEscape(value)}' }` +
  (parent ? ` and '${qEscape(parent)}' in parents` : '') +
  ' and trashed=false';

type ProjectInfo = { name: string; updatedAt: number; assets: number; media: boolean };

export type BackupOptions = CloudCtx & { media: boolean };

/** 備份一個專案：先傳 project.json，再補傳還沒上傳的素材與個人字體 */
export async function backupProject(project: Project, opts: BackupOptions): Promise<void> {
  const folders = await ensureFolders(opts);
  const info: ProjectInfo = {
    name: project.name,
    updatedAt: project.updatedAt,
    assets: project.assets.length,
    media: opts.media,
  };
  opts.onProgress?.(`備份「${project.name}」`);
  const existing = (await listFiles(byProp('vcId', project.id, folders.projects)))[0];
  await uploadFile(
    {
      name: `${project.id}.json`,
      mimeType: 'application/json',
      description: JSON.stringify(info),
      parents: [folders.projects],
      appProperties: { vc: 'project', vcId: project.id },
    },
    new Blob([JSON.stringify(project)], { type: 'application/json' }),
    existing?.id,
  );

  if (opts.media) {
    const cloud = new Map<string, DriveFile>();
    for (const f of await listFiles(byProp('vcProject', project.id, folders.media)))
      cloud.set(f.appProperties?.vcId ?? '', f);
    let i = 0;
    for (const a of project.assets) {
      i++;
      let blob: Blob;
      try {
        blob = await getMedia(project.id, a.id, a.mime);
      } catch {
        continue; // 這台手機上本來就沒有這個素材檔
      }
      const prev = cloud.get(a.id);
      if (prev && prev.appProperties?.size === String(blob.size)) continue;
      await uploadFile(
        {
          name: `${project.id}_${a.id}`,
          parents: [folders.media],
          appProperties: { vc: 'media', vcProject: project.id, vcId: a.id, size: String(blob.size) },
        },
        blob,
        prev?.id,
        (fr) =>
          opts.onProgress?.(
            `「${project.name}」上傳素材 ${i}/${project.assets.length}（${Math.round(fr * 100)}%）`,
          ),
      );
    }
  }
  await syncFontsUp(project, folders);
}

async function syncFontsUp(project: Project, folders: Folders) {
  const ids = usedFontIds([project]);
  if (!ids.size) return;
  const db = await getDB();
  const cloud = new Set(
    (
      await listFiles(
        `appProperties has { key='vc' and value='font' } and '${folders.fonts}' in parents and trashed=false`,
      )
    ).map((f) => f.appProperties?.vcId),
  );
  for (const id of ids) {
    if (cloud.has(id)) continue;
    const rec = (await db.get('userFonts', id)) as UserFontRecord | undefined;
    if (!rec) continue;
    await uploadFile(
      {
        name: `font_${id}`,
        description: rec.name,
        parents: [folders.fonts],
        appProperties: { vc: 'font', vcId: id },
      },
      rec.file,
    );
  }
}

/** 備份全部專案；回傳備份了幾個 */
export async function backupAll(opts: BackupOptions): Promise<number> {
  const all = await listProjects();
  await ensureFolders(opts); // 沒有專案也先把備份資料夾建好，使用者才看得到
  for (const [i, p] of all.entries()) {
    opts.onProgress?.(`備份「${p.name}」（${i + 1}/${all.length}）`);
    await backupProject(p, opts);
  }
  return all.length;
}

export type CloudProject = {
  fileId: string;
  id: string;
  name: string;
  updatedAt: number;
  assets: number;
  media: boolean;
};

/** 雲端上有哪些專案（這個 Google 帳號、這個 App 建立的；同一個專案有多份時取最新的） */
export async function listCloudProjects(): Promise<CloudProject[]> {
  const files = await listFiles(byProp('vc', 'project'));
  const best = new Map<string, { f: DriveFile; t: number }>();
  for (const f of files) {
    const id = f.appProperties?.vcId;
    if (!id) continue;
    const t = Date.parse(f.modifiedTime ?? '') || 0;
    if (!best.has(id) || best.get(id)!.t < t) best.set(id, { f, t });
  }
  return [...best.entries()]
    .map(([id, { f }]) => {
      let info: Partial<ProjectInfo> = {};
      try {
        info = JSON.parse(f.description ?? '{}') as ProjectInfo;
      } catch {
        /* 描述壞了就用預設 */
      }
      return {
        fileId: f.id,
        id,
        name: info.name ?? id,
        updatedAt: info.updatedAt ?? 0,
        assets: info.assets ?? 0,
        media: !!info.media,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 從雲端還原選取的專案（原本就有的另存成「（還原）」），回傳還原結果 */
export async function restoreFromCloud(
  list: CloudProject[],
  onProgress?: (text: string) => void,
): Promise<{ restored: { id: string; name: string; renamed: boolean }[]; fonts: number; media: number }> {
  const existing = new Set((await listProjects()).map((p) => p.id));
  const out = { restored: [] as { id: string; name: string; renamed: boolean }[], fonts: 0, media: 0 };
  const db = await getDB();
  for (const [i, c] of list.entries()) {
    onProgress?.(`從雲端還原「${c.name}」（${i + 1}/${list.length}）`);
    const raw = JSON.parse(await (await download(c.fileId)).text()) as Project;
    // 個人字體：手機上沒有的才下載
    for (const fid of usedFontIds([raw])) {
      if (await db.get('userFonts', fid)) continue;
      const f = (await listFiles(byProp('vcId', fid)))[0];
      if (!f || f.appProperties?.vc !== 'font') continue;
      const blob = await download(f.id);
      await db.put('userFonts', {
        id: fid,
        name: f.description ?? fid,
        file: blob,
        bytes: blob.size,
        createdAt: Date.now(),
      });
      out.fonts++;
    }
    const cloudMedia = new Map<string, DriveFile>();
    if (c.media)
      for (const f of await listFiles(byProp('vcProject', c.id)))
        cloudMedia.set(f.appProperties?.vcId ?? '', f);
    let n = 0;
    const r = await importProject(
      raw,
      async (aid) => {
        const f = cloudMedia.get(aid);
        if (!f) return null;
        n++;
        onProgress?.(`「${c.name}」下載素材 ${n}/${raw.assets.length}`);
        return download(f.id);
      },
      existing,
    );
    out.media += r.media;
    out.restored.push({ id: r.id, name: r.name, renamed: r.renamed });
  }
  return out;
}

// ── 自動備份 ──────────────────────────────────────────────

export const AUTO_DELAY_MS = 30_000;

type AutoConfig = {
  get: () => { on: boolean; media: boolean; rootId?: string };
  onRoot: (id: string, name: string) => void;
  onDone: (at: number) => void;
};
let auto: AutoConfig | null = null;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let queue: Promise<unknown> = Promise.resolve();

/** 一次只做一件雲端工作（手動備份與自動備份排隊），並更新畫面上的狀態 */
export function runCloudJob<T>(job: (progress: (t: string) => void) => Promise<T>): Promise<T> {
  const st = useCloud.getState();
  const p = queue.then(async () => {
    st.set({ running: true, text: '', error: null });
    try {
      const r = await job((text) => useCloud.getState().set({ text }));
      useCloud.getState().set({ running: false, text: '', error: null, needLogin: false });
      return r;
    } catch (e) {
      const needLogin = e instanceof AuthExpiredError;
      useCloud.getState().set({
        running: false,
        text: '',
        needLogin,
        error: needLogin ? '登入過期，請再登入一次' : (e as Error).message,
      });
      throw e;
    }
  });
  queue = p.catch(() => {});
  return p;
}

/** App 開機時設定一次：之後專案存檔就會（在雲端模式、已登入、開啟自動備份時）排程上傳 */
export function setupCloudAuto(cfg: AutoConfig): () => void {
  auto = cfg;
  const off = onProjectSaved((id) => {
    const c = auto?.get();
    if (!c?.on) return;
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        void runAuto(id);
      }, AUTO_DELAY_MS),
    );
  });
  return () => {
    off();
    timers.forEach(clearTimeout);
    timers.clear();
    auto = null;
  };
}

async function runAuto(id: string) {
  const c = auto?.get();
  if (!auto || !c?.on) return;
  if (!getToken()) {
    useCloud.getState().set({ needLogin: true });
    return;
  }
  const project = await getProject(id);
  if (!project) return;
  try {
    await runCloudJob((progress) =>
      backupProject(project, {
        media: c.media,
        rootId: c.rootId,
        onRoot: auto?.onRoot,
        onProgress: progress,
      }),
    );
    auto?.onDone(Date.now());
  } catch {
    /* 狀態已經記在 cloudStore，設定頁會顯示 */
  }
}
