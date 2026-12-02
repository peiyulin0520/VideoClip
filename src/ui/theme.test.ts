import { applyTheme, iconFile } from './theme';

describe('桌面圖示跟著主題', () => {
  beforeEach(() => {
    document.head.innerHTML =
      '<meta name="theme-color" content="#111111" /><link rel="apple-touch-icon" href="/VideoClip/icons/apple-touch-icon.png" />';
  });
  const href = () => document.querySelector('link[rel="apple-touch-icon"]')!.getAttribute('href')!;
  it('溫暖 → apple-touch-icon-warm.png；換回暗黑 → 沒有後綴', () => {
    applyTheme('warm');
    expect(href()).toBe('/VideoClip/icons/apple-touch-icon-warm.png');
    applyTheme('mono');
    expect(href()).toBe('/VideoClip/icons/apple-touch-icon-mono.png');
    applyTheme('dark');
    expect(href()).toBe('/VideoClip/icons/apple-touch-icon.png');
  });
  it('檔名對照', () => {
    expect(iconFile('dark')).toBe('apple-touch-icon.png');
    expect(iconFile('fresh')).toBe('apple-touch-icon-fresh.png');
  });
});
