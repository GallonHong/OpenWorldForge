import { expect, type Page } from '@playwright/test';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';
export async function verifySelectionJourney(page: Page, root: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const canvas = page.getByLabel('方块世界视口', { exact: true });
  const blocks = [];
  for (let y = 1; y <= 6; y++)
    for (let z = 1; z <= 9; z++)
      for (let x = 1; x <= 11; x++) {
        if (
          y === 1 ||
          y === 6 ||
          x === 1 ||
          x === 6 ||
          x === 11 ||
          z === 9 ||
          (z === 1 && !(x % 5 === 3 && y < 4))
        )
          blocks.push({
            x,
            y,
            z,
            state: y === 6 ? 'minecraft:oak_planks' : 'minecraft:stone_bricks',
          });
      }
  const bytes = await encodeSchematic(
    { ...createSchematic({ width: 13, height: 9, length: 11 }, 3465), offset: [-19, 63, -5] },
    blocks,
  );
  await page.getByLabel('选择世界文件').setInputFiles({
    name: '双店.schem',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(bytes),
  });
  await expect(canvas).toBeVisible();
  await b('智能选择').click();
  const zone = page.locator('section[aria-label="智能选择"]');
  const within = (name: string) => zone.getByRole('button', { name, exact: true });
  const status = page.locator('.editor-selection-actions [role="status"]').first();
  const rect = (await canvas.boundingBox())!;
  const pixel = (u: number, v: number) => ({ x: rect.width * u, y: rect.height * v });
  const drag = async (a: number, c: number, d: number, e: number) => {
    await page.mouse.move(rect.x + rect.width * a, rect.y + rect.height * c);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * d, rect.y + rect.height * e, { steps: 8 });
    await page.mouse.up();
  };
  await within('可见面框选').click();
  // Looking straight down at the two storefronts, only the 11 × 9
  // roof cells are visible. The floors and wall behind it must be excluded.
  const camera = page.getByLabel('切换视角', { exact: true });
  await camera.selectOption('top');
  await drag(0.09, 0.135, 0.93, 0.83);
  await expect(status).toHaveText(/^99 格 · /);
  await page.screenshot({ path: root + '/visible.png' });
  await within('单选').click();
  await within('替换选区').click();
  await canvas.click();
  await expect(status).toHaveText(/^1 格 · /);
  await within('补选').click();
  await canvas.click({ position: pixel(0.59, 0.5) });
  await expect(status).toHaveText(/^2 格 · /);
  await within('三维框选').click();
  await within('替换选区').click();
  await canvas.click();
  await expect(status).toContainText('第一角');
  await camera.selectOption('iso');
  await canvas.click({ position: pixel(0.43, 0.63) });
  await expect(status).toHaveText(/^[1-9]\d+ 格 · 替换选区/);
  await page.screenshot({ path: root + '/corners.png' });
  await within('清空选区').click();
  await within('建筑').click();
  await canvas.click();
  const summary = page.locator('section[aria-label="智能选择"] .editor-selection-summary');
  await expect(status).toContainText('选中建筑');
  await expect(status).toContainText('366 格');
  await b('选区详情').last().click();
  const detail = page.locator('.editor-selection-detail');
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: '单选', exact: true }).click();
  await detail.getByRole('button', { name: '扣除', exact: true }).click();
  await detail.locator('canvas').click();
  await expect(summary).toContainText('扣除 1');
  await expect(detail.locator('.editor-selection-summary')).toContainText('扣除 1');
  await detail.getByRole('button', { name: '详情撤销' }).click();
  await expect(summary).toContainText('扣除 0');
  await detail.getByRole('button', { name: '详情重做' }).click();
  await expect(summary).toContainText('扣除 1');

  // WebView2 may retire the temporary about:blank CDP target immediately.
  // Inspect the adopted panel's ownerDocument, not the transient target.
  const held = await detail.elementHandle();
  if (!held) throw Error('选区详情未挂载');
  const floating = () =>
    held.evaluate((el) => {
      const doc = el.ownerDocument;
      return {
        detached: doc !== document && doc.defaultView?.closed === false,
        title: doc.title,
        width: el.getBoundingClientRect().width,
        summary: el.querySelector('.editor-selection-summary')?.textContent,
      };
    });
  await b('移到独立窗口 · 选区详情').click();
  await expect
    .poll(floating, { timeout: 4000 })
    .toMatchObject({ detached: true, title: '选区详情 · OpenWorldForge' });
  expect((await floating()).width).toBeGreaterThan(0);
  await b('正点').click();
  await canvas.click({ position: pixel(0.45, 0.44) });
  await expect(summary).toContainText('正点 1');
  await expect(summary).toContainText('扣除 1');
  await expect.poll(async () => (await floating()).summary).toContain('正点 1');
  await expect.poll(async () => (await floating()).summary).toContain('扣除 1');
  await b('窗口').click();
  await page.getByText('收回全部独立窗口', { exact: true }).click();
  await expect(detail).toBeVisible();
  await expect(detail.locator('.editor-selection-summary')).toContainText('正点 1');
  await held.dispose();
  await b('收起详情').click();
  await b('撤销').click();
  await expect(summary).toContainText('正点 0');
  await expect(summary).toContainText('扣除 1');
  await b('重做').click();
  await expect(summary).toContainText('正点 1');
  await expect(status).toContainText('209 格');
  await page.screenshot({ path: root + '/point.png' });
  await b('确认选区').click();
  const groups = page.getByRole('region', { name: '独立分组', exact: true });
  const move = async (n: number) => {
    await groups.getByLabel('沿 Y 移动').fill(String(n));
    await groups.getByRole('button', { name: '预览移动或旋转' }).click();
    await b('应用修改').click();
    await expect(status).toContainText('已按独立组更新选区');
    await expect(groups.getByLabel('操作对象')).toHaveValue('1');
    await expect(status).toContainText('209 格');
  };
  await move(-1);
  await move(1);
  await b('撤销').click();
  await expect(status).toContainText('已恢复原选区和手动修正');
  await b('撤销').click();
  await expect(summary).toContainText('正点 1');
  await expect(summary).toContainText('扣除 1');
  await expect(groups.getByLabel('操作对象')).toHaveValue('0');
  await b('重做').click();
  await expect(groups.getByLabel('操作对象')).toHaveValue('1');
  await b('撤销').click();
  await expect(summary).toContainText('正点 1');
  await expect(summary).toContainText('扣除 1');
  await b('加入素材库').click();
  await expect(status).toContainText('已加入素材库');
  await b('在素材库中查看').click();
  const drawer = page.getByLabel('本地素材库');
  const card = drawer.getByRole('listbox', { name: '素材库列表' }).getByRole('option');
  await card.click();
  await drawer.getByRole('button', { name: '放置', exact: true }).click();
  await expect(b('取消预览')).toBeEnabled();
  await b('取消预览').click();
  await expect(b('取消预览')).toHaveCount(0);
  await b('返回小屋').click();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  const furniture = [];
  for (let z = 0; z < 11; z++)
    for (let x = 0; x < 11; x++) furniture.push({ x, y: 0, z, state: 'minecraft:oak_planks' });
  furniture.push({ x: 5, y: 1, z: 5, state: 'minecraft:potted_fern' });
  const desk = await encodeSchematic(
    createSchematic({ width: 11, height: 4, length: 11 }, 3465),
    furniture,
  );
  await page.getByLabel('选择世界文件').setInputFiles({
    name: '花盆.schem',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(desk),
  });
  await expect(canvas).toBeVisible();
  await b('智能选择').click();
  await within('内饰').click();
  await page.getByLabel('切换视角', { exact: true }).selectOption('top');
  await canvas.click();
  await expect(status).toHaveText(/^1 格 · 选中内饰/);
  await page.screenshot({ path: root + '/object.png' });
  await within('可见面框选').click();
  await within('替换选区').click();
  await drag(0.09, 0.12, 0.91, 0.84);
  await expect(
    page.locator('.editor-selection-actions').getByText(/文件里没有剩余部分/),
  ).toBeVisible();
  await expect(b('扩框补读')).toHaveCount(0);
  await expect(b('加入素材库')).toBeDisabled();
  await b('作为局部素材').click();
  await b('确认选区').click();
  await expect(b('加入素材库')).toBeEnabled();
  expect(errors).toEqual([]);
}
