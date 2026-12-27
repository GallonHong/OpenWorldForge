import { expect, type Page } from '@playwright/test';
import { readFile, unlink } from 'node:fs/promises';
import { collectWorldExport } from './collect-world-export';
import { join, dirname, basename } from 'node:path';
import { writeWorldFixture } from './world-browser-fixtures';
import { writeBedrockExportFixture } from './world-export-fixtures';

// Runs against the foreground editor in the ordinary desktop binary. Do not
// inject a synthetic Editor, invent a hit or rely on a research map's layout.
export async function verifyLiveWorld(page: Page, root: string, bedrock: boolean) {
  page.setDefaultTimeout(12000);
  if (bedrock) await writeBedrockExportFixture(root);
  else await writeWorldFixture(root, 1024);
  const original = join(root, bedrock ? 'db/000004.log' : 'region/r.0.0.mca');
  const bytes = await readFile(original);
  const buttons = (name: string) => page.getByRole('button', { name, exact: true });
  const label = (name: string) => page.getByLabel(name, { exact: true });
  const viewport = page.getByRole('region', { name: '三维视口', exact: true });
  const canvas = viewport.locator(':scope > canvas');
  const first = await canvas.elementHandle();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
  const started = Date.now();
  await buttons('浏览完整世界').click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.locator('[data-world-folder]').setInputFiles(root);
  await expect(label('主世界地图')).toBeVisible({ timeout: 15000 });
  const map = Date.now();
  async function jump(x: number, z: number) {
    await label('世界 X').fill(String(x));
    await label('世界 Z').fill(String(z));
    await buttons('进入三维').click();
    await expect(page.locator('.wb-editing .wb-name')).toContainText('X ' + x + ' · Z ' + z, {
      timeout: 15000,
    });
    await expect(buttons('建造')).toBeEnabled();
    await expect(page.locator('.wb-editing .wb-error')).toHaveCount(0);
    await expect(label('方块世界视口')).toBeVisible();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    expect(await first!.evaluate((el) => el.isConnected)).toBe(true);
  }
  await jump(0, 0);
  console.log('inline world(ms)', { bedrock, map: map - started, edit: Date.now() - map });
  const editOne = async (n: number) => {
    await canvas.click();
    await expect(label('编辑方式')).toBeVisible();
    await label('编辑方式').selectOption('fill');
    await label('编辑材质').selectOption({ label: bedrock ? '金块' : '石砖' }, { timeout: 6000 });
    await buttons('预览').click();
    await buttons('应用修改').click();
    await expect(page.locator('.readonly')).toContainText('r' + n);
    await expect(page.locator('.draft-status')).toContainText('已保留本机草稿');
  };
  await editOne(1);
  if (!bedrock) {
    await buttons('地图').click();
    await expect(label('主世界地图')).toBeVisible();
    await jump(-475, -479);
    await editOne(2);
    await buttons('地图').click();
    await jump(0, 0);
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('stone_bricks');
  }
  const rev = bedrock ? 1 : 2;
  await buttons('导出新世界').click();
  const output = page.getByRole('dialog', { name: '新世界已导出' });
  await expect(output).toBeVisible({ timeout: 45000 });
  await expect(output).toContainText('回读核对 ' + rev + ' 格修改');
  const target = await output.locator('.saved-path').innerText();
  expect(basename(target)).toBe(bedrock ? 'copy.mcworld' : 'Java');
  expect(basename(dirname(target))).toMatch(/^World-\d+-\d+$/);
  expect(basename(dirname(dirname(target)))).toBe('Exports');
  if (bedrock) expect((await readFile(target)).subarray(0, 2).toString()).toBe('PK');
  else {
    expect(
      (await readFile(join(target, 'level.dat'))).equals(await readFile(join(root, 'level.dat'))),
    ).toBe(true);
    expect((await readFile(join(target, 'region/r.0.0.mca'))).equals(bytes)).toBe(false);
  }
  await output.getByRole('button', { name: '关闭' }).click();
  // Keep this newly generated export beside its own test fixture for inspection.
  await collectWorldExport(target, root);
  await buttons('另存工程').click();
  const save = page.getByRole('dialog', { name: '保存世界工程' });
  await save.getByRole('button', { name: '保存工程', exact: true }).click();
  const path = await page.locator('.saved-path').innerText();
  const copy = await readFile(path);
  expect(copy.subarray(0, 4).toString()).toBe('OWE1');
  expect(copy.subarray(8, 12).toString()).toBe('OWM1');
  await buttons('关闭').click();
  await buttons('返回小屋').click();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  await label('选择世界文件').setInputFiles(path);
  await expect(page.locator('.readonly')).toContainText('r' + rev);
  await expect(page.locator('.world-recovery')).toContainText('工程备份区域');
  await buttons('撤销').click();
  await expect(page.locator('.readonly')).toContainText('r' + (rev + 1));
  await buttons('重做').click();
  await expect(page.locator('.readonly')).toContainText('r' + (rev + 2));
  expect((await readFile(original)).equals(bytes)).toBe(true);
  if ((await readFile(path)).equals(copy)) await unlink(path);
  expect(errors).toEqual([]);
}
