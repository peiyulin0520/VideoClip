import { Blob as NodeBlob } from 'node:buffer';
import { strFromU8, unzipSync } from 'fflate';
import { createProject } from '../model/defaults';
import { getDB } from './db';
import { buildBackup, restoreBackup, backupFileName, type BackupManifest } from './backup';
import { getMedia, putMedia } from './media';
import { deleteProject, getProject, listProjects, saveProject } from './projects';

const buf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
// 素材原檔：jsdom 沒有 OPFS、IndexedDB 又複製不了 Blob，這裡用記憶體代替
const files = new Map<string, Blob>();
vi.mock('./media', async (orig) => ({
  ...(await orig<typeof import('./media')>()),
  putMedia: async (p: string, a: string, b: Blob) => {
    files.set(`${p}/${a}`, b);
    return 'memory';
  },
  getMedia: async (p: string, a: string) => {
    const b = files.get(`${p}/${a}`);
    if (!b) throw new Error('沒有素材');
    return b;
  },
}));

const blobOf = (text: string, type = '') => new Blob([text], { type });

async function seed(name: string, withMedia: boolean) {
  const p = createProject(name);
  if (withMedia) {
    p.assets.push({
      id: 'a1',
      kind: 'image',
      name: '圖',
      mime: 'image/png',
      width: 4,
      height: 4,
      duration: 0,
    } as never);
    await putMedia(p.id, 'a1', blobOf('PNGDATA', 'image/png'));
  }
  await saveProject(p);
  return p;
}

describe('備份檔（.zip）', () => {
  it('備份：manifest＋project.json；不含原檔時沒有 media；含原檔時有', async () => {
    const p = await seed('週末一起出遊', true);
    const slim = unzipSync(await buf(await buildBackup({ projectIds: [p.id] })));
    const mf = JSON.parse(strFromU8(slim['manifest.json']!)) as BackupManifest;
    expect(mf.projects).toEqual([{ id: p.id, name: '週末一起出遊', assets: 1, media: false }]);
    expect(Object.keys(slim).some((k) => k.includes('/media/'))).toBe(false);
    expect(JSON.parse(strFromU8(slim[`projects/${p.id}/project.json`]!)).name).toBe('週末一起出遊');
    const full = unzipSync(await buf(await buildBackup({ projectIds: [p.id], includeMedia: true })));
    expect(strFromU8(full[`projects/${p.id}/media/a1`]!)).toBe('PNGDATA');
  });

  it('還原：原專案還在＝另存新專案（不覆蓋）、素材放新 id；刪掉後還原＝同一個 id', async () => {
    const p = await seed('環島公路 一路向南', true);
    const zip = await buildBackup({ projectIds: [p.id], includeMedia: true });
    const r1 = await restoreBackup(zip);
    expect(r1.restored).toHaveLength(1);
    expect(r1.restored[0]!.renamed).toBe(true);
    expect(r1.restored[0]!.name).toBe('環島公路 一路向南（還原）');
    expect(r1.restored[0]!.id).not.toBe(p.id);
    expect(r1.media).toBe(1);
    const copy = r1.restored[0]!;
    expect(await (await getMedia(copy.id, 'a1', 'image/png')).text()).toBe('PNGDATA');
    expect((await getProject(p.id))!.name).toBe('環島公路 一路向南'); // 原本的沒被動
    await deleteProject(p.id);
    const r2 = await restoreBackup(zip);
    expect(r2.restored[0]).toMatchObject({ id: p.id, renamed: false });
    expect((await listProjects()).some((x) => x.id === p.id)).toBe(true);
  });

  it('個人字體：用到的才放進去，還原時補回', async () => {
    const p = createProject('字體測試');
    const db = await getDB();
    await db.put('userFonts', {
      id: 'zz1',
      name: '我的字',
      // fake-indexeddb 複製不了 jsdom 的 Blob（會變空物件），字體檔用 Node 的 Blob
      file: new NodeBlob(['FONT']) as unknown as Blob,
      bytes: 4,
      createdAt: 1,
    });
    (p as unknown as { note: string }).note = 'u:zz1';
    await saveProject(p);
    const zip = await buildBackup({ projectIds: [p.id] });
    const files = unzipSync(await buf(zip));
    expect(strFromU8(files['fonts/zz1']!)).toBe('FONT');
    await db.delete('userFonts', 'zz1');
    const r = await restoreBackup(zip);
    expect(r.fonts).toBe(1);
    expect((await db.get('userFonts', 'zz1'))!.name).toBe('我的字');
  });

  it('壞檔、不是 VideoClip 的檔：丟出看得懂的錯誤', async () => {
    await expect(restoreBackup(new Blob([new Uint8Array([1, 2, 3, 4])]))).rejects.toThrow();
  });

  it('檔名帶日期', () => {
    expect(backupFileName(new Date(2026, 11, 2))).toBe('VideoClip備份-2026-12-02.zip');
  });
});
