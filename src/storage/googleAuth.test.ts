import { expireToken, getToken, parseRedirectHash, storeToken, tokenRemainingMs } from './googleAuth';

describe('Google 登入權杖', () => {
  afterEach(() => expireToken());

  it('存起來就拿得到；提早 60 秒視為過期', () => {
    storeToken('abc', 3600, 1000);
    expect(getToken(1000 + 3000 * 1000)).toBe('abc');
    expect(getToken(1000 + 3540 * 1000)).toBeNull();
    expect(tokenRemainingMs(1000 + 3000 * 1000)).toBe(540 * 1000);
  });

  it('expireToken 之後就沒有了', () => {
    storeToken('abc', 3600);
    expireToken();
    expect(getToken()).toBeNull();
    expect(tokenRemainingMs()).toBe(0);
  });
});

describe('整頁轉址回來的 hash', () => {
  const hash = (state: string) => `#access_token=ya29.xyz&token_type=Bearer&expires_in=3599&state=${state}`;

  it('state 對得上：取出權杖與原本的路由', () => {
    const r = parseRedirectHash(hash(`n123.${encodeURIComponent('#/settings')}`), 'n123');
    expect(r).toEqual({ token: 'ya29.xyz', expiresIn: 3599, route: '#/settings' });
  });

  it('state 不符或沒存過 nonce：丟掉（防偽造）', () => {
    expect(parseRedirectHash(hash('bad.%23%2Fsettings'), 'n123')).toBeNull();
    expect(parseRedirectHash(hash('n123.%23%2Fsettings'), null)).toBeNull();
  });

  it('路由不是 #/ 開頭一律改成設定頁；沒有權杖回 null', () => {
    expect(parseRedirectHash(hash('n1.http%3A%2F%2Fevil'), 'n1')!.route).toBe('#/settings');
    expect(parseRedirectHash('#/settings', 'n1')).toBeNull();
    expect(parseRedirectHash('#error=access_denied&state=n1.x', 'n1')).toBeNull();
  });
});
