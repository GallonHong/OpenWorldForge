import { expect, type Page } from '@playwright/test';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';

export async function verifyRepairAndMotion(page: Page) {
  page.setDefaultTimeout(10000);
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const f = (text: string) => page.getByLabel(text, { exact: true });
  const toolbar = page.locator('.editor-context');
  const owner = page.getByRole('combobox', { name: '操作对象', exact: true });
  const action = async (name: string) => {
    const button = toolbar.getByRole('button', { name, exact: true });
    if (!(await button.isVisible()) && (await b('更多').isVisible())) await b('更多').click();
    return button.click();
  };
  const cells = [];
  for (let x = 0; x < 23; x++)
    for (let z = 0; z < 23; z++) cells.push({ x, y: 0, z, state: 'minecraft:stone' });
  cells.push(
    { x: 11, y: 1, z: 11, state: 'minecraft:glass' },
    { x: 12, y: 1, z: 11, state: 'minecraft:glass' },
  );
  const input = await encodeSchematic(
    createSchematic({ width: 23, height: 5, length: 23 }, 3465),
    cells,
  );
  await f('选择世界文件').setInputFiles({
    name: '修复与移动.schem',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(input),
  });
  const canvas = f('方块世界视口');
  await f('切换视角').selectOption('top');
  await expect(canvas).toBeVisible();
  await canvas.click();
  await expect(page.locator('.state-title')).toContainText('minecraft:glass');
  await f('编辑材质').selectOption({ label: '金块' });
  await action('换成金块');
  await expect(page.locator('.readonly')).toContainText('r1');
  await expect(b('应用修改')).toHaveCount(0);
  await canvas.click();
  await expect(page.locator('.state-title')).toContainText('minecraft:gold_block');
  await action('取样');
  await expect(page.getByText(/已吸取 minecraft:gold_block/)).toBeVisible();
  await b('智能选择').click();
  const manual = page.locator('section[aria-label="智能选择"]');
  await manual.getByRole('button', { name: '单选', exact: true }).click();
  await canvas.click();
  const status = page.locator('.editor-selection-actions [role="status"]').first();
  await expect(status).toHaveText(/^1 格/);
  const pos = (await canvas.boundingBox())!;
  const x = pos.x + pos.width / 2,
    y = pos.y + pos.height / 2;
  const drag = async (direction: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + pos.height * direction, y, { steps: 8 });
    await page.mouse.up();
  };
  await action('移动选区');
  await drag(-0.135);
  await expect(b('应用修改')).toBeEnabled();
  await b('取消预览').click();
  await expect(page.locator('.readonly')).toContainText('r1');
  await expect(owner).toHaveValue('0');
  await action('移动选区');
  await drag(-0.135);
  await b('应用修改').click();
  await expect(owner).toHaveValue('2');
  await expect(page.locator('.readonly')).toContainText('r2');
  await b('撤销').click();
  await expect(owner).toHaveValue('0');
  await expect(status).toContainText('已恢复原选区');
  await action('复制到…');
  await drag(0.135);
  await b('应用修改').click();
  await expect(page.locator('.readonly')).toContainText('r4');
  await expect(page.getByText('532 个方块', { exact: true }).first()).toBeVisible();
  await b('撤销').click();
  await expect(page.getByText('531 个方块', { exact: true }).first()).toBeVisible();
}
