import { expect, type Page } from '@playwright/test';
import { writeWorldFixture } from './world-browser-fixtures';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
type Run = (profile: string, play: (page: Page) => Promise<void>) => Promise<void>;
const hash = async (file: string) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
const controls = (page: Page) => {
  page.setDefaultTimeout(15000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const folder = (path: string) => page.locator('[data-world-folder]').setInputFiles(path);
  const drafts = async (n: number) => {
    await button('文件').click();
    await page.getByRole('menuitem', { name: '最近工程与草稿…' }).click();
    const box = page.locator('.project-draft-list article');
    await expect(box).toHaveCount(n);
    return box;
  };
  return { button, field, folder, drafts };
};
// The three WebView2 launches reuse one disposable native profile. No draft
// key, IPC result or world state is injected into the application.
export async function verifyDraftAndSync(run: Run, root: string) {
  await mkdir(root, { recursive: true });
  const profile = join(root, 'recovery-profile');
  const origin = join(root, 'original'),
    offline = join(root, 'moved-original'),
    latest = join(root, 'newer');
  const source = 'region/r.0.0.mca';
  await writeWorldFixture(origin, 1024);
  const originalHash = await hash(join(origin, source));
  await run(profile, async (page) => {
    const { button, field, folder } = controls(page);
    await button('打开世界').click();
    await folder(origin);
    await expect(field('主世界地图')).toBeVisible();
    await button('进入三维').click();
    await expect(page.locator('.wb-editing')).toBeVisible();
    await field('方块世界视口').click();
    for (const point of ['起点', '终点'])
      for (const [axis, n] of [
        ['X', 0],
        ['Y', 64],
        ['Z', 0],
      ] as const) {
        const cell = field(point + axis);
        await cell.fill(String(n));
        await cell.blur();
      }
    await field('编辑方式').selectOption('fill');
    await field('编辑材质').selectOption({ label: '石砖' });
    await button('预览').click();
    await expect(page.getByText('预览 · 1 格')).toBeVisible();
    await button('应用修改').click();
    await expect(page.locator('.readonly')).toContainText('r1');
    // The test harness requests a normal native close immediately after
    // publication, without waiting for an explicit save or manual export.
  });
  expect(await hash(join(origin, source))).toBe(originalHash);
  const native = join(profile, 'project-drafts-v1');
  const first = (await readdir(native)).filter((n) => n.endsWith('.draft'));
  expect(first).toHaveLength(1);
  const previous = join(native, first[0]!);
  const firstHash = await hash(previous);
  await rename(origin, offline);
  await writeWorldFixture(latest, 1024);
  // Both names have the same NBT string length. Only the marker at
  // (0,64,0) in this generated terrain source is replaced.
  const region = join(latest, source);
  const data = await readFile(region);
  const marker = data.indexOf('minecraft:diamond_block');
  expect(marker).toBeGreaterThan(8192);
  expect(data.lastIndexOf('minecraft:diamond_block')).toBe(marker);
  data.write('minecraft:emerald_block', marker);
  await writeFile(region, data);
  const newerHash = await hash(region);
  await run(profile, async (page) => {
    const { button, folder, drafts } = controls(page);
    const rows = await drafts(1);
    await rows.getByRole('button', { name: '恢复' }).click();
    await expect(page.locator('.world-recovery')).toContainText('工程备份区域');
    await expect(page.locator('.readonly')).toContainText('r1');
    await expect(button('撤销')).toBeEnabled();
    await button('关联原存档').click();
    await folder(latest);
    await expect(page.getByText(/原存档已变化，当前工程已保留/)).toBeVisible();
    await button('返回').click();
    await expect(page.locator('.readonly')).toContainText('r1');
    const sync = async () => {
      await button('同步新版存档…').click();
      await folder(latest);
      const panel = page.getByLabel('同步复核');
      await expect(panel).toContainText('需复核 1 格');
      await expect(panel).toContainText('0, 64, 0');
      for (const state of ['diamond_block', 'stone_bricks', 'emerald_block'])
        await expect(panel).toContainText(state);
      await expect(button('生成独立工程')).toBeDisabled();
    };
    await sync();
    await button('取消同步').click();
    await expect(page.locator('.world-recovery')).toContainText('1 格改动');
    expect(await hash(previous)).toBe(firstHash);
    await sync();
    await button('采用工程修改').click();
    await button('生成独立工程').click();
    await expect(page.locator('.wb-editing')).toBeVisible();
    await expect(page.locator('.world-recovery')).toContainText('原存档已关联');
    await expect(page.locator('.draft-status')).toContainText('已保留本机草稿');
    await button('撤销').click();
    await expect(page.locator('.world-recovery')).toContainText('0 格改动');
    await button('重做').click();
    await expect(page.locator('.world-recovery')).toContainText('1 格改动');
  });
  expect(await hash(previous)).toBe(firstHash);
  expect(await hash(join(offline, source))).toBe(originalHash);
  expect(await hash(region)).toBe(newerHash);
  await run(profile, async (page) => {
    const { drafts } = controls(page);
    const rows = await drafts(2);
    await expect(rows.nth(0)).toContainText('3 次修订');
    await expect(rows.nth(1)).toContainText('1 次修订');
    await rows.first().getByRole('button', { name: '丢弃' }).click();
    await rows.first().getByRole('button', { name: '确认丢弃' }).click();
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole('button', { name: '恢复' }).click();
    await expect(page.locator('.world-recovery')).toContainText('1 格改动');
    await expect(page.locator('.readonly')).toContainText('r1');
  });
  expect(await hash(previous)).toBe(firstHash);
}
