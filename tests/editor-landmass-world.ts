import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { landmassFixture } from './editor-landmass-fixtures';

// Operate on two complete, synthetic source directories via the public UI.
// The native test landmass_world.rs independently reads these same records.
export async function verifyLandmassWorld(page: Page, root: string, bedrock: boolean) {
  page.setDefaultTimeout(15000);
  await landmassFixture(root, bedrock);
  const original = join(root, bedrock ? 'db/000004.log' : 'region/r.0.0.mca');
  const untouched = await readFile(original);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const region = (name: string) => page.getByRole('region', { name, exact: true });
  const proc = region('程序化地形'),
    sculpt = region('地形图层与雕刻'),
    ecology = region('生态与林区');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const canvas = region('三维视口').locator(':scope > canvas');
  const first = await canvas.elementHandle();
  const jump = async (x: number) => {
    await expect(field('主世界地图')).toBeVisible();
    await field('世界 X').fill(String(x));
    await field('世界 Z').fill('0');
    await button('进入三维').click();
    await expect(page.locator('.wb-editing .wb-name')).toContainText('X ' + x + ' · Z 0');
    await expect(button('建造')).toBeEnabled();
    await expect(page.locator('.wb-editing .wb-error')).toHaveCount(0);
    expect(await first!.evaluate((el) => el.isConnected)).toBe(true);
    await field('切换视角').selectOption('top');
  };
  await button('浏览完整世界').click();
  await page.locator('[data-world-folder]').setInputFiles(root);
  await jump(0);
  const area = async (
    kind: string,
    title: string,
    coords: number[],
    settings: Record<string, number>,
  ) => {
    await proc.getByRole('button', { name: '新建圈地', exact: true }).click();
    await proc.getByRole('button', { name: kind, exact: true }).click();
    const start = field('圈地最小 X');
    if (!(await start.isVisible())) await proc.getByText('按坐标圈地', { exact: true }).click();
    for (const [i, name] of ['最小 X', '最小 Z', '最大 X', '最大 Z'].entries())
      await field('圈地' + name).fill(String(coords[i]));
    await button('使用坐标范围').click();
    await field('区域名称').fill(title);
    for (const [name, n] of Object.entries({ ...settings, 边缘过渡: 1 }))
      await field(name).fill(String(n));
    await button('预览圈地').click();
  };
  let rev = 0;
  async function apply() {
    await button('应用修改').click();
    await expect(proc).toContainText('r' + ++rev);
  }
  await button('程序化').click();
  await button('圈区域').click();
  await area('林区', '缺页', [29, 5, 35, 10], { '密度 %': 100 });
  await expect(proc.getByRole('alert')).toContainText('32');
  await expect(proc).toContainText('r0');
  await expect(button('应用修改')).toHaveCount(0);
  await area('山脉', '北山', [-7, -6, 6, 2], { 山高: 2 });
  await button('取消预览').click();
  await expect(button('应用修改')).toHaveCount(0);
  await expect(proc).toContainText('r0');
  await area('山脉', '北山', [-7, -6, 6, 2], { 山高: 2 });
  await apply();
  await area('林区', '松林', [-7, 5, 5, 11], { 种子: 401, '密度 %': 100 });
  await apply();
  await area('湖泊', '南湖', [-6, 15, 6, 22], { '水面 Y': 70, 湖深: 2 });
  await apply();
  await expect(proc).toContainText('已有区域 · 3');
  await button('地形').click();
  const ridge = async (mode: string, dx: number, dy: number) => {
    await sculpt.getByRole('button', { name: mode, exact: true }).click();
    const b = (await canvas.boundingBox())!;
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 7 });
    await page.mouse.up();
    await sculpt.getByRole('button', { name: '应用', exact: true }).click();
    await expect(sculpt).toContainText('r' + ++rev);
  };
  await ridge('画山脊', 35, 0);
  await ridge('拉动山峰', 0, -8);
  await expect(sculpt.locator('[data-ridge-id]')).toContainText('抬高 5 格');
  await button('程序化').click();
  await button('画路径').click();
  const road = async (x: number, fresh: boolean) => {
    if (!(await field('锚点 1 X').isVisible())) await proc.getByText('精调路径坐标').click();
    if (fresh) await button('按窗口建立两点').click();
    for (const i of [1, 2]) {
      await field('锚点 ' + i + ' X').fill(String(x));
      await field('锚点 ' + i + ' Z').fill(i === 1 ? '-9' : '21');
    }
    await button(fresh ? '预览街道' : '预览改线').click();
    await apply();
  };
  await road(13, true);
  await road(16, false);
  await expect(proc).toContainText('起点 16 / -9');
  await page.screenshot({ path: root + '-landmass.png' });
  await button('地图').click();
  await jump(128);
  await button('地形').click();
  await canvas.click();
  await expect(sculpt).toContainText('r' + ++rev);
  await button('地图').click();
  await jump(0);
  await button('程序化').click();
  await button('画路径').click();
  await expect(proc).toContainText('起点 16 / -9');
  await button('圈区域').click();
  await expect(proc).toContainText('已有区域 · 3');
  await button('另存工程').click();
  const save = page.getByRole('dialog', { name: '保存世界工程' });
  await save.getByRole('button', { name: '保存工程', exact: true }).click();
  const project = await page.locator('.saved-path').innerText();
  const saved = await readFile(project);
  expect(saved.subarray(8, 12).toString()).toBe('OWM1');
  await button('关闭').click();
  await button('返回小屋').click();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  await field('选择世界文件').setInputFiles(project);
  await expect(page.locator('.world-recovery')).toContainText('工程备份区域');
  await expect(page.locator('.world-recovery')).toContainText('2 个备份位置');
  await button('生态').click();
  await ecology.getByRole('button', { name: '松林 · 林区' }).click();
  await field('密度 %').fill('0');
  await button('预览修改').click();
  await button('应用修改').click();
  await expect(ecology).toContainText('r' + ++rev);
  await ecology.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(ecology).toContainText('r' + ++rev);
  await ecology.getByRole('button', { name: '松林 · 林区' }).click();
  await expect(field('密度 %')).toHaveValue('100');
  await button('地形').click();
  await expect(sculpt.locator('[data-ridge-id]')).toContainText('抬高 5 格');
  await button('程序化').click();
  await button('画路径').click();
  await road(14, false);
  await proc.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(proc).toContainText('起点 16 / -9');
  await page.screenshot({ path: root + '-offline.png' });
  expect((await readFile(original)).equals(untouched)).toBe(true);
  expect((await readFile(project)).equals(saved)).toBe(true);
  expect(errors).toEqual([]);
}
