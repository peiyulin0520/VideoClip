// 合成器換片時「沒出現在這一格的舊圖層」要留還是刪（Z39）。
// 以前：只要有任何圖層沒準備好就全部留著，而且舊圖層被擠到最上面——轉場一結束，B 的 <video> 還沒準備好，
// 前一段 A 就整個蓋在最上面（看起來跳回前一段、靜止一陣子）。
// 現在：只有「沒準備好、而且還沒有任何畫面可以顯示」的新圖層才需要留舊圖層頂著（避免閃黑）；
// 沒準備好但已經有上一格貼圖的（轉場裡用過預解圖、<video> 之前上傳過）照上一格畫，舊圖層照常刪；
// drop 裡的（剛結束轉場的 A）一定刪；留著的舊圖層一律放最下面，不准蓋在別人上面。

export type StaleInput = {
  /** 這一格沒出現、但合成器還留著的舊圖層 id */
  stale: string[];
  /** 這一格要畫的圖層：ready＝來源準備好了；hasPicture＝這個圖層已經有貼圖可以顯示 */
  layers: { id: string; ready: boolean; hasPicture: boolean }[];
  /** 不管怎樣都要刪的（剛結束轉場的前一段） */
  drop?: ReadonlySet<string>;
};

export function staleKeep(i: StaleInput): { keep: string[]; destroy: string[] } {
  const blocking = i.layers.some((l) => !l.ready && !l.hasPicture);
  const keep: string[] = [];
  const destroy: string[] = [];
  for (const id of i.stale) (blocking && !i.drop?.has(id) ? keep : destroy).push(id);
  return { keep, destroy };
}
