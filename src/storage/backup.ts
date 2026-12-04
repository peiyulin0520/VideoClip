import { Unzip, UnzipInflate, Zip, ZipPassThrough, strFromU8, strToU8 } from 'fflate';
import { newId } from '../model/defaults';
import { migrateProject } from '../model/migrate';
import type { Project } from '../model/types';
import { getDB, type UserFontRecord } from './db';
import { getMedia, putMedia } from './media';
import { getProject, listProjects, saveProject } from './projects';

// 備份檔（.zip）：manifest.json＋每個專案一個資料夾。素材原檔預設不放（很大）；個人字體放 fonts/。
//   manifest.json                     { app, format, exportedAt, projects:[{id,name,assets,media}], fonts:[{id,name}] }
//   projects/<id>/project.json
//   projects/<id>/media/<assetId>     （選擇「包含影片、照片原檔」才有）
//   fonts/<fontId>                    個人字體原檔（manifest.fonts 有名字）
// 還原時：同一個專案 id 已經在這台裝置上＝另存成新專案（不覆蓋）。

export const BACKUP_FORMAT = 1;

export type BackupManifest = {
  app: 'VideoClip';
  format: number;
  exportedAt: number;
  projects: { id: string; name: string; assets: number; media: boolean }[];
  fonts: { id: string; name: string }[];
};

export type BackupOptions = {
  /** 要備份哪些專案（沒給＝全部） */
  projectIds?: string[];
  /** 包含素材原檔（檔案可能很大） */
  includeMedia?: boolean;
  onProgress?: (text: string) => void;
};

const CHUNK = 4 * 1024 * 1024;

/** 把一個 Blob 一段一段推進 zip（不整個讀進記憶體） */
async function pushBlob(zip: Zip, name: string, blob: Blob) {
  const f = new ZipPassThrough(name); // 影片、照片本來就壓縮過，不再壓
  zip.add(f);
  for (let o = 0; o < blob.size; o += CHUNK) {
    f.push(new Uint8Array(await blob.slice(o, o + CHUNK).arrayBuffer()), o + CHUNK >= blob.size);
  }
  if (blob.size === 0) f.push(new Uint8Array(0), true);
}

function pushText(zip: Zip, name: string, text: string) {
  const f = new ZipPassThrough(name);
  zip.add(f);
  f.push(strToU8(text), true);
}

/** 專案用到的個人字體 id（專案裡的 fontId 是 u:<id>） */
export function usedFontIds(projects: Project[]): Set<string> {
  const used = new Set<string>();
  for (const p of projects)
    JSON.stringify(p, (_, v) => {
      if (typeof v === 'string' && v.startsWith('u:')) used.add(v.slice(2));
      return v;
    });
  return used;
}

/**
 * 把一份專案資料放進這台裝置（zip 還原與雲端還原共用）。
 * 同一個專案 id 已經在（existing）＝另存成新專案「名稱（還原）」，絕不覆蓋；素材用 getAsset 取，沒有就跳過。
 */
export async function importProject(
  raw: Project,
  getAsset: (assetId: string) => Promise<Blob | null>,
  existing: Set<string>,
): Promise<{ id: string; name: string; renamed: boolean; media: number }> {
  const migrated = migrateProject(raw).project;
  const renamed = existing.has(migrated.id);
  const id = renamed ? newId('p_') : migrated.id;
  const project: Project = renamed
    ? { ...migrated, id, name: `${migrated.name}（還原）`, updatedAt: Date.now() }
    : migrated;
  let media = 0;
  for (const a of project.assets) {
    const blob = await getAsset(a.id);
    if (!blob) continue;
    await putMedia(id, a.id, new Blob([blob], { type: a.mime }));
    media++;
  }
  await saveProject(project);
  existing.add(id);
  return { id, name: project.name, renamed, media };
}

/** 產生備份檔。回傳 Blob（zip） */
export async function buildBackup(opts: BackupOptions = {}): Promise<Blob> {
  const all = await listProjects();
  const chosen = opts.projectIds ? all.filter((p) => opts.projectIds!.includes(p.id)) : all;
  const db = await getDB();
  const usedFonts = usedFontIds(chosen);
  const userFonts = ((await db.getAll('userFonts')) as UserFontRecord[]).filter((f) => usedFonts.has(f.id));

  const manifest: BackupManifest = {
    app: 'VideoClip',
    format: BACKUP_FORMAT,
    exportedAt: Date.now(),
    projects: chosen.map((p) => ({
      id: p.id,
      name: p.name,
      assets: p.assets.length,
      media: !!opts.includeMedia,
    })),
    fonts: userFonts.map((f) => ({ id: f.id, name: f.name })),
  };

  const parts: BlobPart[] = [];
  let failed: unknown = null;
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else parts.push(chunk as unknown as BlobPart);
  });
  pushText(zip, 'manifest.json', JSON.stringify(manifest));
  for (const [i, p] of chosen.entries()) {
    opts.onProgress?.(`備份「${p.name}」（${i + 1}/${chosen.length}）`);
    pushText(zip, `projects/${p.id}/project.json`, JSON.stringify(p));
    if (opts.includeMedia) {
      for (const a of p.assets) {
        try {
          await pushBlob(zip, `projects/${p.id}/media/${a.id}`, await getMedia(p.id, a.id, a.mime));
        } catch {
          /* 這個素材檔找不到（本來就沒了）就跳過，還原時會顯示找不到素材 */
        }
      }
    }
  }
  for (const f of userFonts) await pushBlob(zip, `fonts/${f.id}`, f.file);
  zip.end();
  if (failed) throw failed;
  return new Blob(parts, { type: 'application/zip' });
}

export type RestoreResult = {
  restored: { id: string; name: string; renamed: boolean }[];
  fonts: number;
  media: number;
};

/** 從備份檔還原。回傳還原了哪些專案 */
export async function restoreBackup(
  file: Blob,
  opts: { onProgress?: (text: string) => void } = {},
): Promise<RestoreResult> {
  // 讀 zip：小檔（json）收成文字、大檔收成 Blob（瀏覽器會放在磁碟上，不佔記憶體）
  const files = new Map<string, Blob>();
  const uz = new Unzip();
  uz.register(UnzipInflate);
  let error: unknown = null;
  uz.onfile = (f) => {
    const chunks: BlobPart[] = [];
    f.ondata = (err, data, final) => {
      if (err) {
        error = err;
        return;
      }
      chunks.push(data as unknown as BlobPart);
      if (final) files.set(f.name, new Blob(chunks));
    };
    f.start();
  };
  const reader = file.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      uz.push(new Uint8Array(0), true);
      break;
    }
    uz.push(value);
    if (error) throw error;
  }
  if (error) throw error;

  const mfBlob = files.get('manifest.json');
  if (!mfBlob) throw new Error('這不是 VideoClip 的備份檔（找不到 manifest.json）');
  const manifest = JSON.parse(strFromU8(new Uint8Array(await mfBlob.arrayBuffer()))) as BackupManifest;
  if (manifest.app !== 'VideoClip') throw new Error('這不是 VideoClip 的備份檔');
  if (manifest.format > BACKUP_FORMAT) throw new Error('這個備份檔是比較新的版本做的，請先更新 App');

  const existing = new Set((await listProjects()).map((p) => p.id));
  const out: RestoreResult = { restored: [], fonts: 0, media: 0 };

  const db = await getDB();
  for (const f of manifest.fonts) {
    const blob = files.get(`fonts/${f.id}`);
    if (!blob || (await db.get('userFonts', f.id))) continue;
    await db.put('userFonts', {
      id: f.id,
      name: f.name,
      file: blob,
      bytes: blob.size,
      createdAt: Date.now(),
    });
    out.fonts++;
  }

  for (const [i, m] of manifest.projects.entries()) {
    const pj = files.get(`projects/${m.id}/project.json`);
    if (!pj) continue;
    opts.onProgress?.(`還原「${m.name}」（${i + 1}/${manifest.projects.length}）`);
    const raw = JSON.parse(strFromU8(new Uint8Array(await pj.arrayBuffer()))) as Project;
    const r = await importProject(
      raw,
      async (aid) => files.get(`projects/${m.id}/media/${aid}`) ?? null,
      existing,
    );
    out.media += r.media;
    out.restored.push({ id: r.id, name: r.name, renamed: r.renamed });
  }
  return out;
}

/** 備份檔名：VideoClip備份-2026-12-02.zip */
export function backupFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `VideoClip備份-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.zip`;
}

/** 交給使用者：能分享檔案就開分享選單（可「儲存到檔案」），不行就下載 */
export async function deliverBackup(
  blob: Blob,
  name = backupFileName(),
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], name, { type: 'application/zip' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: name });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
      /* 分享失敗就改下載 */
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}

/** 單一專案的備份 */
export async function backupOne(id: string, includeMedia: boolean) {
  const p = await getProject(id);
  if (!p) throw new Error('找不到這個專案');
  return buildBackup({ projectIds: [id], includeMedia });
}
