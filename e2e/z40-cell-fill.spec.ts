import { expect, test, type Page } from '@playwright/test';
import {
  createProjectWith,
  finishLayout,
  fixture,
  isBlue,
  openTab,
  project,
  samplePreview,
  seekTo,
  waitHook,
} from './helpers';

// Z40：版型的格子裡素材往下移，上面空出來的地方要有格子的底色，不能透出下面的主軌影片
type It = {
  id: string;
  type: string;
  transform: Record<string, number>;
  cell?: { x: number; y: number; w: number; h: number };
  group?: string;
  layoutPlay?: string;
  gapMode?: string;
};
type Tr = { id: string; groupRole?: string; items: It[] };
const tracks = async (page: Page) => (await project(page)).tracks as unknown as Tr[];
const patch = async (page: Page, id: string, p: object) => {
  await waitHook(page);
  await page.evaluate(
    ([i, v]) =>
      (
        window as unknown as { __videoclip: { patchItem: (i: string, p: object) => void } }
      ).__videoclip.patchItem(i as string, v as object),
    [id, p],
  );
};

test('格子素材往下移：上方空出來的地方是格子底色；空檔設〔透明〕才透出下面', async ({ page }) => {
  test.setTimeout(120_000);
  await createProjectWith(page, ['solid-blue.webm']);
  await openTab(page, '版型');
  await page.getByRole('button', { name: '版型 上下雙格', exact: true }).tap();
  await finishLayout(page, [fixture('solid-red.webm'), fixture('solid-green.webm')]);
  const cell2 = (await tracks(page)).filter((t) => t.groupRole === 'cell')[1]!.items[0]!;
  const frame = (await tracks(page)).flatMap((t) => t.items).find((i) => i.group && !i.cell && i.layoutPlay)!;
  const c = cell2.cell!;
  await seekTo(page, 1);
  // 素材縮小並往下移（移動過的格子 cellEdit：不被拉回洞裡），上方空出一條
  await patch(page, cell2.id, {
    cellEdit: true,
    transform: { ...cell2.transform, scale: cell2.transform.scale * 0.4, y: cell2.transform.y + 0.12 },
  });
  await patch(page, frame.id, { gapMode: 'fill' });
  const top = [c.x + c.w / 2, c.y + c.h * 0.06] as const;
  await expect.poll(async () => isBlue(await samplePreview(page, top[0], top[1]))).toBe(false);
  // 空檔〔透明〕：照舊透出下面的主軌影片（藍）
  await patch(page, frame.id, { gapMode: 'none' });
  await seekTo(page, 1.2);
  await expect.poll(async () => isBlue(await samplePreview(page, top[0], top[1]))).toBe(true);
});
