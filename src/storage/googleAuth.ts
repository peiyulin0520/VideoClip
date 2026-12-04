import { DRIVE_SCOPE, GOOGLE_CLIENT_ID, redirectUri } from './googleConfig';

// Google 登入（純前端）：優先用 Google Identity Services 的彈出視窗；
// 彈窗被擋（例如 iPhone 主畫面 App）就改用整頁轉址（implicit flow）。
// 權杖約 1 小時過期，只放 sessionStorage；過期要使用者再按一次登入（純前端沒有長期 refresh token）。

const TOKEN_KEY = 'vc-gtoken';
const STATE_KEY = 'vc-oauth-state';
const GIS_URL = 'https://accounts.google.com/gsi/client';

type Token = { token: string; exp: number };
const listeners = new Set<() => void>();
let memory: Token | null = null;

function readStore(): Token | null {
  try {
    const raw = sessionStorage.getItem(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as Token) : null;
  } catch {
    return null;
  }
}

function setToken(t: Token | null) {
  memory = t;
  try {
    if (t) sessionStorage.setItem(TOKEN_KEY, JSON.stringify(t));
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 無痕模式等寫不進去：只留在記憶體 */
  }
  listeners.forEach((f) => f());
}

/** 目前有效的權杖（過期或沒登入回 null） */
export function getToken(now = Date.now()): string | null {
  const t = memory ?? readStore();
  if (!t || t.exp <= now) return null;
  memory = t;
  return t.token;
}

/** 權杖還有幾毫秒過期（沒登入回 0） */
export function tokenRemainingMs(now = Date.now()): number {
  const t = memory ?? readStore();
  return t ? Math.max(0, t.exp - now) : 0;
}

export function onAuthChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** 權杖失效（401）時呼叫：清掉並通知畫面 */
export function expireToken() {
  setToken(null);
}

/** 存權杖。提早 60 秒視為過期，避免上傳到一半失效 */
export function storeToken(token: string, expiresInSec: number, now = Date.now()) {
  setToken({ token, exp: now + Math.max(0, expiresInSec - 60) * 1000 });
}

// ── Google Identity Services ──────────────────────────────

type TokenResponse = { access_token?: string; expires_in?: number | string; error?: string };
type TokenClient = { requestAccessToken: (o?: { prompt?: string }) => void };
type GisApi = {
  accounts: {
    oauth2: {
      initTokenClient: (c: {
        client_id: string;
        scope: string;
        callback: (r: TokenResponse) => void;
        error_callback?: (e: { type?: string }) => void;
      }) => TokenClient;
      revoke: (token: string, done?: () => void) => void;
    };
  };
};
const gis = () => (window as unknown as { google?: GisApi }).google;

let gisLoading: Promise<void> | null = null;
/** 載入 Google 的登入腳本（設定頁一打開就先載好，按鈕按下去時才不用等，彈窗比較不會被擋） */
export function loadGis(): Promise<void> {
  if (gis()?.accounts?.oauth2) return Promise.resolve();
  gisLoading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_URL;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisLoading = null;
      s.remove();
      reject(new Error('連不上 Google（請檢查網路）'));
    };
    document.head.appendChild(s);
  });
  return gisLoading;
}

/** 彈出視窗登入。失敗丟出 Error，code 是 popup_failed_to_open／popup_closed／access_denied 等 */
export class SignInError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function signIn(): Promise<void> {
  await loadGis();
  const api = gis()!.accounts.oauth2;
  await new Promise<void>((resolve, reject) => {
    const client = api.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: DRIVE_SCOPE,
      callback: (r) => {
        if (r.access_token) {
          storeToken(r.access_token, Number(r.expires_in ?? 3600));
          resolve();
        } else reject(new SignInError(r.error ?? 'unknown', `登入失敗：${r.error ?? '沒有拿到權杖'}`));
      },
      error_callback: (e) =>
        reject(new SignInError(e.type ?? 'unknown', '沒有登入成功（視窗被擋住或關掉了）')),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

// ── 整頁轉址登入（彈窗不能用時的退路） ───────────────────

/** 整頁轉到 Google 登入，回來時網址帶 #access_token=…（由 takeRedirectToken 接手） */
export function signInRedirect(route = '#/settings') {
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  try {
    sessionStorage.setItem(STATE_KEY, nonce);
  } catch {
    /* 沒辦法驗證 state 就沒辦法安全登入 */
    throw new Error('這個瀏覽器不能暫存登入資料（無痕模式？）');
  }
  const q = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: DRIVE_SCOPE,
    include_granted_scopes: 'true',
    state: `${nonce}.${encodeURIComponent(route)}`,
  });
  location.href = `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** 純函式：解析轉址回來的 hash。state 不符、沒有權杖都回 null */
export function parseRedirectHash(
  hash: string,
  expectedNonce: string | null,
): { token: string; expiresIn: number; route: string } | null {
  if (!hash.startsWith('#') || !hash.includes('access_token=')) return null;
  const q = new URLSearchParams(hash.slice(1));
  const token = q.get('access_token');
  const state = q.get('state') ?? '';
  const dot = state.indexOf('.');
  if (!token || !expectedNonce || dot < 0 || state.slice(0, dot) !== expectedNonce) return null;
  let route = '#/settings';
  try {
    route = decodeURIComponent(state.slice(dot + 1)) || route;
  } catch {
    /* 用預設路由 */
  }
  if (!route.startsWith('#/')) route = '#/settings';
  return { token, expiresIn: Number(q.get('expires_in') ?? 3600), route };
}

/**
 * 開機時（在 HashRouter 之前）呼叫：如果是從 Google 轉址回來，存權杖並把網址改回原本的路由。
 * 回傳 true 表示剛登入完成。
 */
export function takeRedirectToken(): boolean {
  const hash = location.hash;
  if (!hash.includes('access_token=') && !hash.includes('error=')) return false;
  let nonce: string | null = null;
  try {
    nonce = sessionStorage.getItem(STATE_KEY);
    sessionStorage.removeItem(STATE_KEY);
  } catch {
    /* 讀不到就當驗證失敗 */
  }
  const r = parseRedirectHash(hash, nonce);
  history.replaceState(null, '', location.pathname + location.search + (r?.route ?? '#/settings'));
  if (!r) return false;
  storeToken(r.token, r.expiresIn);
  return true;
}

export async function signOut(): Promise<void> {
  const token = getToken();
  setToken(null);
  if (token && gis()?.accounts?.oauth2) {
    await new Promise<void>((res) => gis()!.accounts.oauth2.revoke(token, () => res()));
  }
}
