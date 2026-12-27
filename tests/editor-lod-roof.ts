import { expect, type Page } from '@playwright/test';

// Operate on the generated east tower through normal map, editor and undo UI.
// Keep this separate from the timed cold-open and 20-jump sample.
export async function verifyLodRoof(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const canvas = field('方块世界视口'),
    map = field('主世界地图');
  const stats = page.locator('.wb-editing [data-stacked-columns]');
  const mapButton = page.locator('.wb-editing').getByRole('button', { name: '地图', exact: true });
  const state = page.locator('.state-title').first();
  const at = [41, 24] as const;
  const visit = async (x: number, z: number) => {
    await field('世界 X').fill(String(x));
    await field('世界 Z').fill(String(z));
    await button('进入三维').click();
    await expect(stats).toHaveAttribute('data-center', x + ',' + z, { timeout: 20000 });
    await expect(stats).toHaveAttribute('data-pending', '0', { timeout: 20000 });
  };
  const pixel = () =>
    map.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return [
        ...c.getContext('2d')!.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1)
          .data,
      ];
    });
  const pick = async (id: string) => {
    await canvas.click();
    await expect(state).toContainText('minecraft:' + id);
    await expect(page.locator('.block-panel code').first()).toHaveText('41, 79, 24');
  };
  await visit(...at);
  await pick('oak_planks');
  await mapButton.click();
  await expect(map).toBeVisible();
  const before = await pixel();
  await visit(...at);
  await pick('oak_planks');
  await field('编辑方式').selectOption('fill');
  await field('编辑材质').selectOption({ label: '金块' });
  await button('预览').click();
  await button('应用修改').click();
  await expect(page.locator('.readonly')).toContainText('r1');
  await pick('gold_block');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 3700);
  await expect.poll(async () => Number(await stats.getAttribute('data-far'))).toBeGreaterThan(0);
  await mapButton.click();
  await expect(map).toBeVisible();
  await expect
    .poll(async () => {
      const p = await pixel();
      return p[0]! > 220 && p[1]! > 175 && p[2]! < 100;
    })
    .toBe(true);
  const modified = await pixel();
  expect(modified[0]!).toBeGreaterThan(modified[2]!);
  await visit(0, 0);
  await expect(stats).toHaveAttribute('data-highest-y', '79');
  await expect(stats).toHaveAttribute('data-edited-columns', '1');
  const remote = await stats.evaluate((e) => ({ ...(e as HTMLElement).dataset }));
  // The 3×3 window around the origin covers [-16,31] and is centred on
  // (8,8). Pick the actual roof at (41.5,24.5) from outside loaded voxels.
  // A successful pick must first move the exact window and preserve the ray.
  const prior = remote.pixelsPerBlock;
  await field('切换视角').selectOption('top');
  await expect
    .poll(async () => await stats.getAttribute('data-pixels-per-block'))
    .not.toEqual(prior);
  const scale = Number(await stats.getAttribute('data-pixels-per-block'));
  const rect = (await canvas.boundingBox())!;
  const offset = {
    x: Math.round(rect.width / 2 + 33.5 * scale),
    y: Math.round(rect.height / 2 + 16.5 * scale),
  };
  await canvas.click({ position: offset });
  await expect(stats).toHaveAttribute('data-center', '41,24');
  await expect(state).toContainText('minecraft:gold_block');
  await expect(page.locator('.block-panel code').first()).toHaveText('41, 79, 24');
  const remotePick = await page.locator('.block-panel code').first().textContent();
  await mapButton.click();
  await visit(...at);
  await pick('gold_block');
  await button('撤销').click();
  await expect(page.locator('.readonly')).toContainText('r2');
  await pick('oak_planks');
  if (process.env.OWF_LOD_PROFILE === 'edits') {
    // Three further edits on the same roof. Frame gaps keep the changing
    // buttons and their following render stages separate in the trace.
    const settle = () =>
      page.evaluate(async () => {
        for (let i = 0; i < 4; i++)
          await new Promise<void>((r) => requestAnimationFrame(() => r()));
      });
    for (let i = 1; i < 4; i++) {
      await field('编辑方式').selectOption('fill');
      await field('编辑材质').selectOption({ label: '金块' });
      await button('预览').click();
      await expect(button('应用修改')).toBeEnabled();
      await settle();
      await button('应用修改').click();
      await expect(page.locator('.readonly')).toContainText('r' + (i * 2 + 1));
      await settle();
      await pick('gold_block');
      await button('撤销').click();
      await expect(page.locator('.readonly')).toContainText('r' + (i * 2 + 2));
      await settle();
      await pick('oak_planks');
    }
  }
  await mapButton.click();
  await expect(map).toBeVisible();
  await expect.poll(pixel).toEqual(before);
  return {
    before,
    modified,
    restored: await pixel(),
    remoteHeight: remote.highestY,
    remoteTriangles: remote.triangles,
    remoteEdited: remote.editedColumns,
    remotePick,
  };
}
