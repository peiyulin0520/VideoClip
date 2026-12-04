import { expireToken, getToken } from './googleAuth';

// Google Drive REST（v3）的薄封裝：只用 fetch，方便測試時換成假的。
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
export const FOLDER_MIME = 'application/vnd.google-apps.folder';
/** 小於這個大小一次傳完，超過用分段上傳（大影片不整個讀進記憶體） */
export const SMALL_MAX = 5 * 1024 * 1024;
/** 分段上傳每段大小，Google 規定要是 256 KB 的倍數 */
export const CHUNK = 8 * 1024 * 1024;

/** 權杖過期或被撤銷（401）：要使用者再登入一次 */
export class AuthExpiredError extends Error {
  constructor() {
    super('Google 登入已過期，請再登入一次');
  }
}

export class DriveError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export type DriveFile = {
  id: string;
  name: string;
  mimeType?: string;
  description?: string;
  appProperties?: Record<string, string>;
  modifiedTime?: string;
  size?: string;
};

export type FileMeta = {
  name: string;
  mimeType?: string;
  description?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
};

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  const token = getToken();
  if (!token) throw new AuthExpiredError();
  const res = await fetch(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    expireToken();
    throw new AuthExpiredError();
  }
  return res;
}

async function ok(res: Response): Promise<Response> {
  if (res.ok) return res;
  let msg = '';
  try {
    msg = ((await res.json()) as { error?: { message?: string } }).error?.message ?? '';
  } catch {
    /* 沒有內容 */
  }
  throw new DriveError(res.status, `Google 雲端錯誤 ${res.status}${msg ? `：${msg}` : ''}`);
}

/** 查詢字串裡的單引號與反斜線要跳脫 */
export const qEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const FIELDS = 'id,name,mimeType,description,appProperties,modifiedTime,size';

export async function listFiles(q: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken = '';
  do {
    const u = new URL(`${API}/files`);
    u.searchParams.set('q', q);
    u.searchParams.set('fields', `nextPageToken,files(${FIELDS})`);
    u.searchParams.set('pageSize', '200');
    u.searchParams.set('spaces', 'drive');
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const j = (await (await ok(await call(u.toString()))).json()) as {
      files?: DriveFile[];
      nextPageToken?: string;
    };
    out.push(...(j.files ?? []));
    pageToken = j.nextPageToken ?? '';
  } while (pageToken);
  return out;
}

/** 讀一個檔案／資料夾的資訊；不存在或沒權限回 null */
export async function getFile(id: string): Promise<DriveFile | null> {
  const res = await call(`${API}/files/${encodeURIComponent(id)}?fields=${FIELDS},trashed`);
  if (res.status === 404 || res.status === 403) return null;
  const f = (await (await ok(res)).json()) as DriveFile & { trashed?: boolean };
  return f.trashed ? null : f;
}

export async function createFolder(name: string, parent?: string): Promise<DriveFile> {
  const res = await call(`${API}/files?fields=${FIELDS}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}) }),
  });
  return (await ok(res)).json();
}

/** 在 parent 底下找同名資料夾，沒有就建立 */
export async function findOrCreateFolder(name: string, parent: string): Promise<DriveFile> {
  const found = await listFiles(
    `name='${qEscape(name)}' and mimeType='${FOLDER_MIME}' and '${qEscape(parent)}' in parents and trashed=false`,
  );
  return found[0] ?? createFolder(name, parent);
}

/**
 * 上傳檔案（fileId 有值＝覆寫那個檔案，沒有＝新增）。小檔一次傳完；大檔分段上傳並回報進度。
 */
export async function uploadFile(
  meta: FileMeta,
  blob: Blob,
  fileId?: string,
  onProgress?: (fraction: number) => void,
): Promise<DriveFile> {
  const mime = blob.type || 'application/octet-stream';
  const body: FileMeta = { ...meta };
  if (fileId) delete body.parents; // 覆寫時不能再指定資料夾
  if (blob.size <= SMALL_MAX) {
    const b = `vcb${Math.random().toString(36).slice(2)}`;
    const head = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(body)}\r\n--${b}\r\nContent-Type: ${mime}\r\n\r\n`;
    const url = fileId
      ? `${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${FIELDS}`
      : `${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`;
    const res = await call(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${b}` },
      body: new Blob([head, blob, `\r\n--${b}--`]),
    });
    const f = (await (await ok(res)).json()) as DriveFile;
    onProgress?.(1);
    return f;
  }
  // 分段上傳：先開一個上傳工作（拿到 Location），再一段一段 PUT
  const startUrl = fileId
    ? `${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=resumable&fields=${FIELDS}`
    : `${UPLOAD}/files?uploadType=resumable&fields=${FIELDS}`;
  const start = await ok(
    await call(startUrl, {
      method: fileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mime,
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify(body),
    }),
  );
  const session = start.headers.get('Location');
  if (!session) throw new DriveError(0, 'Google 雲端沒有回傳上傳位置');
  for (let o = 0; o < blob.size; o += CHUNK) {
    const end = Math.min(o + CHUNK, blob.size);
    const res = await call(session, {
      method: 'PUT',
      headers: { 'Content-Range': `bytes ${o}-${end - 1}/${blob.size}` },
      body: blob.slice(o, end),
    });
    onProgress?.(end / blob.size);
    if (end >= blob.size) return (await ok(res)).json() as Promise<DriveFile>;
    if (res.status !== 308) await ok(res); // 中間段應該回 308；其他狀態如果是錯誤就丟出去
  }
  throw new DriveError(0, '上傳沒有完成');
}

export async function download(fileId: string): Promise<Blob> {
  const res = await ok(await call(`${API}/files/${encodeURIComponent(fileId)}?alt=media`));
  return new Blob([await res.arrayBuffer()], { type: res.headers.get('content-type') ?? '' });
}

/** 資料夾是不是公開（任何人／整個網域都能看）。查不到（沒權限）回 false */
export async function isFolderPublic(id: string): Promise<boolean> {
  const res = await call(`${API}/files/${encodeURIComponent(id)}/permissions?fields=permissions(type)`);
  if (!res.ok) return false;
  const j = (await res.json()) as { permissions?: { type: string }[] };
  return !!j.permissions?.some((p) => p.type === 'anyone' || p.type === 'domain');
}
