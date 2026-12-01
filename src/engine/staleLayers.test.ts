import { staleKeep } from './staleLayers';

describe('合成器的舊圖層：留還是刪（Z39）', () => {
  it('全部準備好 → 舊圖層都刪', () => {
    const r = staleKeep({ stale: ['a'], layers: [{ id: 'b', ready: true, hasPicture: true }] });
    expect(r).toEqual({ keep: [], destroy: ['a'] });
  });
  it('新圖層沒準備好但已經有貼圖（轉場用過預解圖）→ 舊圖層刪，不蓋住它', () => {
    const r = staleKeep({ stale: ['a'], layers: [{ id: 'b', ready: false, hasPicture: true }] });
    expect(r).toEqual({ keep: [], destroy: ['a'] });
  });
  it('新圖層沒準備好、也沒有任何畫面 → 留舊圖層頂著', () => {
    const r = staleKeep({ stale: ['a'], layers: [{ id: 'b', ready: false, hasPicture: false }] });
    expect(r).toEqual({ keep: ['a'], destroy: [] });
  });
  it('drop 裡的（剛結束轉場的 A）一定刪', () => {
    const r = staleKeep({
      stale: ['a', 'z'],
      layers: [{ id: 'b', ready: false, hasPicture: false }],
      drop: new Set(['a']),
    });
    expect(r).toEqual({ keep: ['z'], destroy: ['a'] });
  });
});
