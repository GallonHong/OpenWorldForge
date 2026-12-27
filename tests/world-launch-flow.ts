import { expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';
import { writeWorldFixture } from './world-browser-fixtures';

export async function verifyWorldLaunch(page: Page, root: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const label = (name: string) => page.getByLabel(name, { exact: true });
  await mkdir(root, { recursive: true });
  const saves = join(root, 'saves');
  await mkdir(saves);
  await writeWorldFixture(join(saves, 'town'), 1024);
  await mkdir(join(saves, 'incomplete'));
  await writeFile(join(saves, 'incomplete', 'level.dat'), Buffer.from('bad'));
  const original = join(saves, 'town', 'region', 'r.-1.-1.mca');
  const front = await readFile(original);
  const bytes = await encodeSchematic(createSchematic({ width: 3, height: 3, length: 3 }, 3465), [
    { x: 1, y: 1, z: 1, state: 'minecraft:stone' },
  ]);
  await button('打开世界').click();
  await label('打开工程或结构文件').setInputFiles({
    name: '测试蓝图.schem',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(bytes),
  });
  await expect(button('导出蓝图')).toBeEnabled();
  const canvas = label('方块世界视口');
  const element = await canvas.elementHandle();
  await canvas.click();
  await label('编辑材质').selectOption({ label: '玻璃' });
  await button('预览').click();
  await button('应用修改').click();
  await expect(page.locator('.readonly')).toContainText('r1');
  await button('素材库').click();
  await button('＋ 添加').click();
  await button('世界存档').click();
  await expect(page.getByRole('heading', { name: '从世界存档提取素材' })).toBeVisible();
  await page.locator('[data-world-folder]').setInputFiles(saves);
  const choose = label('选择存档');
  await expect(choose).toContainText('2 个世界');
  await expect(choose.getByRole('button', { name: '打开世界' })).toHaveCount(2);
  await expect(
    choose.locator('.world-launch-row').filter({ hasText: 'incomplete' }).getByRole('button'),
  ).toBeDisabled();
  await choose
    .locator('.world-launch-row')
    .filter({ hasText: 'OWF W04' })
    .getByRole('button')
    .click();
  await expect(label('主世界地图')).toBeVisible({ timeout: 16000 });
  await expect(label('只读世界浏览')).toBeVisible();
  await label('世界 X').fill('-1');
  await label('世界 Z').fill('-1');
  await button('进入三维').click();
  await expect(page.locator('[data-world-pick]')).toContainText('minecraft:gold_block', {
    timeout: 16000,
  });
  await button('提取建筑').click();
  await button('核对选区').click();
  await button('送入单栋工作台').click();
  const studio = page.getByRole('dialog', { name: '单栋提取工作台' });
  await expect(studio).toBeVisible();
  await studio.getByRole('button', { name: '确认归属', exact: true }).click();
  await studio.getByRole('button', { name: '加入素材库', exact: true }).click();
  await expect(studio.locator('.ex-foot output')).toContainText('已加入本机素材库');
  await page.keyboard.press('Escape');
  await expect(studio).toHaveCount(0);
  await button('退出浏览').click();
  await expect(label('本地素材库')).toBeVisible();
  await expect(
    label('素材库列表').getByRole('option').filter({ hasText: 'OWF W04 1024' }),
  ).toBeVisible({ timeout: 2000 });
  await expect(page.locator('.readonly')).toContainText('r1');
  expect(await element!.evaluate((c) => c.isConnected)).toBe(true);
  await label('本地素材库').getByRole('button', { name: '收起', exact: true }).click();
  await button('打开世界').click();
  const recent = label('最近世界');
  await expect(recent).toContainText('X -1 · Z -1');
  await expect(recent.locator('img')).toHaveCount(1);
  await label('仅浏览和提取，保留当前工程').check();
  await button('回到上次位置').click();
  await expect(label('世界 X')).toHaveValue('-1');
  await expect(label('世界 Z')).toHaveValue('-1');
  await button('退出浏览').click();
  await button('打开世界').click();
  await page.locator('[data-world-root]').setInputFiles(saves);
  await expect(label('常用存档目录')).toContainText('2 个世界');
  await page.screenshot({ path: join(root, 'world-start.png') });
  const [refresh] = await Promise.all([
    page.waitForEvent('filechooser'),
    button('刷新目录').click(),
  ]);
  await refresh.setFiles(saves);
  await expect(label('常用存档目录').locator('.world-launch-row')).toHaveCount(2);
  await button('移除目录').click();
  await expect(button('刷新目录')).toHaveCount(0);
  await button('移除记录').click();
  await expect(recent).toHaveCount(0);
  await button('返回').click();
  await expect(page.locator('.readonly')).toContainText('r1');
  await button('撤销').click();
  await expect(page.locator('.readonly')).toContainText('r2');
  expect((await readFile(original)).equals(front)).toBe(true);
  expect(errors).toEqual([]);
}
