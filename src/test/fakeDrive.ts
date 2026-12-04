// 測試用的假 Google Drive（只在單元測試與 e2e 用）：吃 fetch 的方法／網址／標頭／內容，回傳狀態／標頭／內容。
// 只實作 App 會用到的幾種請求，查詢字串用小型解析器處理。

export type FakeFile = {
  id: string;
  name: string;
  mimeType: string;
  description?: string;
  parents: string[];
  appProperties: Record<string, string>;
  modifiedTime: string;
  content: Uint8Array;
  trashed?: boolean;
};

export type FakeRes = { status: number; headers: Record<string, string>; body: Uint8Array | string };

const un = (s: string) => s.replace(/\\(.)/g, '$1');
const enc = new TextEncoder();
const dec = new TextDecoder();

function indexOfSub(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** 解析 multipart/related（第一段 JSON metadata、第二段檔案內容） */
export function parseMultipart(body: Uint8Array, contentType: string) {
  const boundary = /boundary=(.+)$/.exec(contentType)![1]!;
  const sep = enc.encode(`--${boundary}`);
  const parts: Uint8Array[] = [];
  const mimes: string[] = [];
  let pos = indexOfSub(body, sep);
  while (pos >= 0) {
    const next = indexOfSub(body, sep, pos + sep.length);
    if (next < 0) break;
    // 一段 = 標頭 \r\n\r\n 內容 \r\n
    const seg = body.slice(pos + sep.length + 2, next - 2);
    const hEnd = indexOfSub(seg, enc.encode('\r\n\r\n'));
    parts.push(seg.slice(hEnd + 4));
    mimes.push(/Content-Type: ([^\r]+)/i.exec(dec.decode(seg.slice(0, hEnd)))?.[1] ?? '');
    pos = next;
  }
  return {
    meta: JSON.parse(dec.decode(parts[0]!)) as Record<string, unknown>,
    content: parts[1] ?? new Uint8Array(0),
    mime: mimes[1] ?? '',
  };
}

export function createFakeDrive() {
  const files = new Map<string, FakeFile>();
  const sessions = new Map<
    string,
    { id?: string; meta: Record<string, unknown>; mime: string; chunks: Uint8Array[] }
  >();
  const publicFolders = new Set<string>();
  const calls: { method: string; path: string }[] = [];
  let seq = 0;
  let clock = Date.parse('2026-12-04T00:00:00Z');
  files.set('root', {
    id: 'root',
    name: '我的雲端硬碟',
    mimeType: 'application/vnd.google-apps.folder',
    parents: [],
    appProperties: {},
    modifiedTime: new Date(clock).toISOString(),
    content: new Uint8Array(),
  });

  const pub = (f: FakeFile) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    description: f.description,
    appProperties: f.appProperties,
    modifiedTime: f.modifiedTime,
    size: String(f.content.length),
    trashed: !!f.trashed,
  });

  function match(f: FakeFile, q: string): boolean {
    const props: [string, string][] = [];
    const rest = q.replace(
      /appProperties has \{ key='((?:[^'\\]|\\.)*)' and value='((?:[^'\\]|\\.)*)' \}/g,
      (_, k, v) => {
        props.push([un(k), un(v)]);
        return '';
      },
    );
    for (const [k, v] of props) if (f.appProperties[k] !== v) return false;
    for (const c of rest
      .split(/\s+and\s+/)
      .map((x) => x.trim())
      .filter(Boolean)) {
      let m: RegExpExecArray | null;
      if ((m = /^name='((?:[^'\\]|\\.)*)'$/.exec(c))) {
        if (f.name !== un(m[1]!)) return false;
      } else if ((m = /^mimeType='(.+)'$/.exec(c))) {
        if (f.mimeType !== m[1]) return false;
      } else if ((m = /^'((?:[^'\\]|\\.)*)' in parents$/.exec(c))) {
        if (!f.parents.includes(un(m[1]!))) return false;
      } else if (c === 'trashed=false') {
        if (f.trashed) return false;
      } else throw new Error(`假 Drive 不懂這個查詢：${c}`);
    }
    return true;
  }

  const json = (status: number, v: unknown): FakeRes => ({
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(v),
  });

  function store(meta: Record<string, unknown>, content: Uint8Array, mime: string, id?: string): FakeFile {
    clock += 1000;
    const prev = id ? files.get(id) : undefined;
    const f: FakeFile = {
      id: id ?? `f${++seq}`,
      name: (meta.name as string) ?? prev?.name ?? 'untitled',
      mimeType: mime || prev?.mimeType || 'application/octet-stream',
      description: (meta.description as string | undefined) ?? prev?.description,
      parents: (meta.parents as string[] | undefined) ?? prev?.parents ?? ['root'],
      appProperties: (meta.appProperties as Record<string, string> | undefined) ?? prev?.appProperties ?? {},
      modifiedTime: new Date(clock).toISOString(),
      content,
    };
    files.set(f.id, f);
    return f;
  }

  function handle(
    method: string,
    rawUrl: string,
    headers: Record<string, string>,
    body: Uint8Array,
  ): FakeRes {
    const url = new URL(rawUrl);
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ method, path: url.pathname + url.search });
    if (!h.authorization?.startsWith('Bearer ')) return json(401, { error: { message: 'no token' } });
    const p = url.pathname;
    const q = url.searchParams;

    // 分段上傳的後續段
    const sess = /^\/upload\/session\/(.+)$/.exec(p);
    if (sess && method === 'PUT') {
      const s = sessions.get(sess[1]!);
      if (!s) return json(404, { error: { message: 'no session' } });
      s.chunks.push(body);
      const total = Number(/\/(\d+)$/.exec(h['content-range'] ?? '')?.[1] ?? 0);
      const got = s.chunks.reduce((n, c) => n + c.length, 0);
      if (got < total) return { status: 308, headers: {}, body: '' };
      const all = new Uint8Array(got);
      let o = 0;
      for (const c of s.chunks) {
        all.set(c, o);
        o += c.length;
      }
      sessions.delete(sess[1]!);
      return json(200, pub(store(s.meta, all, s.mime, s.id)));
    }

    if (p === '/drive/v3/files' && method === 'GET') {
      const list = [...files.values()].filter((f) => f.id !== 'root' && match(f, q.get('q') ?? ''));
      return json(200, { files: list.map(pub) });
    }
    if (p === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(dec.decode(body)) as Record<string, unknown>;
      return json(200, pub(store(meta, new Uint8Array(), meta.mimeType as string)));
    }
    const one = /^\/drive\/v3\/files\/([^/]+)(\/permissions)?$/.exec(p);
    if (one && method === 'GET') {
      const f = files.get(decodeURIComponent(one[1]!));
      if (!f) return json(404, { error: { message: 'not found' } });
      if (one[2])
        return json(200, {
          permissions: publicFolders.has(f.id) ? [{ type: 'anyone' }, { type: 'user' }] : [{ type: 'user' }],
        });
      if (q.get('alt') === 'media')
        return { status: 200, headers: { 'content-type': f.mimeType }, body: f.content };
      return json(200, pub(f));
    }

    const up = /^\/upload\/drive\/v3\/files(?:\/([^/]+))?$/.exec(p);
    if (up && (method === 'POST' || method === 'PATCH')) {
      const id = up[1] ? decodeURIComponent(up[1]) : undefined;
      if (id && !files.has(id)) return json(404, { error: { message: 'not found' } });
      if (q.get('uploadType') === 'multipart') {
        const { meta, content, mime } = parseMultipart(body, h['content-type'] ?? '');
        return json(200, pub(store(meta, content, mime, id)));
      }
      if (q.get('uploadType') === 'resumable') {
        const sid = `s${++seq}`;
        sessions.set(sid, {
          id,
          meta: JSON.parse(dec.decode(body)) as Record<string, unknown>,
          mime: h['x-upload-content-type'] ?? '',
          chunks: [],
        });
        return {
          status: 200,
          headers: { location: `https://www.googleapis.com/upload/session/${sid}` },
          body: '',
        };
      }
    }
    return json(400, { error: { message: `假 Drive 不懂：${method} ${p}` } });
  }

  return {
    files,
    calls,
    handle,
    setPublic: (id: string) => publicFolders.add(id),
    /** 直接放一個檔案進去（測試事先準備雲端內容） */
    put: (meta: Record<string, unknown>, content: Uint8Array, mime = 'application/json') =>
      store(meta, content, mime),
    all: () => [...files.values()].filter((f) => f.id !== 'root'),
  };
}
