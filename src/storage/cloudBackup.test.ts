import { createProject } from '../model/defaults';
import { createFakeDrive } from '../test/fakeDrive';
import { useCloud } from '../store/cloudStore';
import {
  AUTO_DELAY_MS,
  backupAll,
  backupProject,
  DEFAULT_FOLDER,
  ensureFolders,
  listCloudProjects,
  resetCloudCache,
  restoreFromCloud,
  setupCloudAuto,
} from './cloudBackup';
import { AuthExpiredError, CHUNK, SMALL_MAX } from './drive';
import { expireToken, getToken, storeToken } from './googleAuth';
import { getProject, listProjects, saveProject, deleteProject } from './projects';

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

let drive: ReturnType<typeof createFakeDrive>;
beforeEach(() => {
  drive = createFakeDrive();
  resetCloudCache();
  storeToken('test-token', 3600);
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const body = init?.body
      ? new Uint8Array(await new Blob([init.body as BlobPart]).arrayBuffer())
      : new Uint8Array();
    const r = drive.handle(
      init?.method ?? 'GET',
      String(input),
      (init?.headers ?? {}) as Record<string, string>,
      body,
    );
    return new Response(r.status === 308 ? null : (r.body as BodyInit), {
      status: r.status,
      headers: r.headers,
    });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  expireToken();
  files.clear();
});

async function seed(name: string, media?: { id: string; text: string | Blob }) {
  const p = createProject(name);
  if (media) {
    p.assets.push({
      id: media.id,
      kind: 'image',
      name: '圖',
      mime: 'image/png',
      width: 4,
      height: 4,
      duration: 0,
    } as never);
    files.set(
      `${p.id}/${media.id}`,
      typeof media.text === 'string' ? new Blob([media.text], { type: 'image/png' }) : media.text,
    );
  }
  await saveProject(p);
  return p;
}

describe('雲端備份', () => {
  it('第一次備份建立預設資料夾與三個子資料夾；再備份不重建', async () => {
    const ids: string[] = [];
    const f1 = await ensureFolders({ onRoot: (id) => ids.push(id) });
    const f2 = await ensureFolders({ rootId: f1.root });
    expect(f2).toEqual(f1);
    expect(ids).toEqual([f1.root]);
    const folders = drive.all().filter((f) => f.mimeType.includes('folder'));
    expect(folders.map((f) => f.name).sort()).toEqual([DEFAULT_FOLDER, 'fonts', 'media', 'projects'].sort());
  });

  it('記住的資料夾被刪掉：重建並回報新的 id', async () => {
    const seen: string[] = [];
    const f = await ensureFolders({ rootId: 'gone', onRoot: (id) => seen.push(id) });
    expect(f.root).not.toBe('gone');
    expect(seen).toEqual([f.root]);
  });

  it('同一個專案備份兩次：雲端只有一份 project.json（第二次是覆寫）', async () => {
    const p = await seed('山頂看日出測試');
    await backupProject(p, { media: false });
    await backupProject({ ...p, updatedAt: p.updatedAt + 5 }, { media: false });
    const js = drive.all().filter((f) => f.appProperties.vc === 'project');
    expect(js).toHaveLength(1);
    expect(drive.calls.some((c) => c.method === 'PATCH')).toBe(true);
    expect(JSON.parse(js[0]!.description!).name).toBe('山頂看日出測試');
  });

  it('素材：上傳一次，大小一樣不重傳，變了才重傳（覆寫同一檔）', async () => {
    const p = await seed('海邊散步測試', { id: 'a1', text: 'ABCDEF' });
    await backupProject(p, { media: true });
    const uploads = () =>
      drive.calls.filter((c) => c.path.startsWith('/upload/') && c.path.includes('files')).length;
    const n1 = uploads();
    await backupProject(p, { media: true });
    expect(uploads() - n1).toBe(1); // 只有 project.json 又傳一次
    files.set(`${p.id}/a1`, new Blob(['ABCDEFGH'], { type: 'image/png' }));
    await backupProject(p, { media: true });
    const media = drive.all().filter((f) => f.appProperties.vc === 'media');
    expect(media).toHaveLength(1);
    expect(new TextDecoder().decode(media[0]!.content)).toBe('ABCDEFGH');
  });

  it('不含原檔：不傳素材', async () => {
    const p = await seed('只備份內容測試', { id: 'a1', text: 'X' });
    await backupProject(p, { media: false });
    expect(drive.all().some((f) => f.appProperties.vc === 'media')).toBe(false);
  });

  it('大檔分段上傳：每段 8MB、最後內容完整', async () => {
    const big = new Blob([new Uint8Array(CHUNK * 2 + 1000).fill(7)], { type: 'video/mp4' });
    expect(big.size).toBeGreaterThan(SMALL_MAX);
    const p = await seed('大影片測試', { id: 'v1', text: big });
    const progress: number[] = [];
    await backupProject(p, { media: true, onProgress: (t) => progress.push(t.length) });
    const puts = drive.calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(3);
    const m = drive.all().find((f) => f.appProperties.vc === 'media')!;
    expect(m.content.length).toBe(big.size);
    expect(m.content[m.content.length - 1]).toBe(7);
  });

  it('還原：列出雲端專案 → 刪掉手機上的 → 還原回來（同 id、素材在）；原本就有的另存（還原）', async () => {
    const p = await seed('夜市小吃測試', { id: 'a1', text: 'PICDATA' });
    await backupAll({ media: true });
    // 同一個測試檔裡前面的測試也留了專案在本機，只看這一個
    const cloud = (await listCloudProjects()).filter((c) => c.id === p.id);
    expect(cloud).toHaveLength(1);
    expect(cloud[0]).toMatchObject({ id: p.id, name: '夜市小吃測試', assets: 1, media: true });

    await deleteProject(p.id);
    files.clear();
    const r1 = await restoreFromCloud(cloud);
    expect(r1.restored[0]).toMatchObject({ id: p.id, renamed: false });
    expect(r1.media).toBe(1);
    expect(await files.get(`${p.id}/a1`)!.text()).toBe('PICDATA');
    expect((await getProject(p.id))!.name).toBe('夜市小吃測試');

    const r2 = await restoreFromCloud(cloud);
    expect(r2.restored[0]!.renamed).toBe(true);
    expect(r2.restored[0]!.name).toBe('夜市小吃測試（還原）');
    expect((await listProjects()).length).toBeGreaterThanOrEqual(2);
  });

  it('沒登入：丟 AuthExpiredError；權杖被 Google 退回（401）：清掉登入並丟 AuthExpiredError', async () => {
    const p = await seed('登入測試');
    expireToken();
    await expect(backupProject(p, { media: false })).rejects.toBeInstanceOf(AuthExpiredError);
    storeToken('t', 3600);
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    await expect(backupProject(p, { media: false })).rejects.toBeInstanceOf(AuthExpiredError);
    expect(getToken()).toBeNull();
  });
});

describe('自動備份', () => {
  afterEach(() => {
    vi.useRealTimers();
    useCloud.getState().set({ running: false, text: '', error: null, needLogin: false });
  });

  it('連續存檔只在最後一次的 30 秒後備份一次；沒開自動就不傳；沒登入顯示要登入', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let on = true;
    const done: number[] = [];
    const stop = setupCloudAuto({
      get: () => ({ on, media: false }),
      onRoot: () => {},
      onDone: (t) => done.push(t),
    });
    const p = await seed('自動備份測試');
    await saveProject({ ...p, updatedAt: p.updatedAt + 1 });
    await vi.advanceTimersByTimeAsync(AUTO_DELAY_MS - 1000);
    expect(drive.all()).toHaveLength(0);
    await saveProject({ ...p, updatedAt: p.updatedAt + 2 }); // 重新計時
    await vi.advanceTimersByTimeAsync(AUTO_DELAY_MS - 1000);
    expect(drive.all()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(done).toHaveLength(1));
    expect(drive.all().filter((f) => f.appProperties.vc === 'project')).toHaveLength(1);

    on = false;
    await saveProject({ ...p, updatedAt: p.updatedAt + 3 });
    await vi.advanceTimersByTimeAsync(AUTO_DELAY_MS + 1000);
    expect(done).toHaveLength(1);

    on = true;
    expireToken();
    await saveProject({ ...p, updatedAt: p.updatedAt + 4 });
    await vi.advanceTimersByTimeAsync(AUTO_DELAY_MS + 1000);
    expect(useCloud.getState().needLogin).toBe(true);
    stop();
  });
});
