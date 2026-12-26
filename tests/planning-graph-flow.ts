import { expect, type Page } from '@playwright/test';

// Runs in the isolated withDesktop profile. Only the editor UI requests native projections.
export async function verifyGraphFlow(page: Page, output: string) {
  const plan = page.getByRole('dialog', { name: '世界规划', exact: true });
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  const field = (name: string) => plan.getByLabel(name, { exact: true });
  const click = (name: string) => button(name).click();
  const report = plan.locator('.mg-report');
  const ready = () => expect(button('三维预览')).toBeEnabled({ timeout: 30000 });
  const open = async () => {
    await page.getByRole('button', { name: '场景', exact: true }).click();
    await page.getByRole('menuitem', { name: '世界规划…' }).click();
    await ready();
  };
  const close = async () => {
    await click('关闭');
    await expect(plan).toHaveCount(0);
  };
  async function stats() {
    await ready();
    const text = await report.innerText();
    const values = /材质 (\d+) 列 · 树位 (\d+) · 重算 (\d+) 页 · 复用 (\d+) 页/.exec(text);
    if (!values) throw new Error('缺少原生材质统计 · ' + text);
    const [painted, trees, recomputed, reused] = values.slice(1).map(Number);
    expect(recomputed! + reused!).toBe(64);
    return { painted: painted!, trees: trees!, recomputed: recomputed!, reused: reused! };
  }
  async function mapPoint(x: number, z: number): Promise<[number, number]> {
    const b = await field('河谷规划图').boundingBox();
    if (!b) throw new Error('河谷规划图不可见');
    return [b.x + ((x + 64) * b.width) / 128, b.y + ((z + 64) * b.height) / 128];
  }
  async function draw(tool: string, x: number, z: number, right: number, bottom: number) {
    await click(tool);
    for (const [u, v] of [
      [x, z],
      [right, z],
      [right, bottom],
      [x, bottom],
      [x, z],
    ] as const)
      await page.mouse.click(...(await mapPoint(u, v)));
    await expect(button('取消绘制')).toHaveCount(0);
    await ready();
  }

  await open();
  await click('河谷示例');
  await ready();
  await expect(field('区域名称')).toHaveValue('北部山脉');
  await click('材质图');
  await click('启用材质图');
  const first = await stats();
  expect(first.painted).toBeGreaterThan(0);
  await field('最小坡度 °').fill('80');
  await field('最小坡度 °').press('Enter');
  const steep = await stats();
  expect(steep.painted).toBeLessThan(first.painted);
  expect(steep.trees).toBe(first.trees);
  await click('旁路坡度');
  const bypass = await stats();
  expect(bypass.painted).toBeGreaterThan(steep.painted);
  await click('旁路坡度');
  expect((await stats()).painted).toBe(steep.painted);

  const input = '加权选块 输入 · 范围蒙版';
  await click(input);
  await expect(report).toContainText(/palette.*mask/, { timeout: 30000 });
  await expect(button('三维预览')).toBeDisabled();
  await click('定位错误');
  await expect(button('加权选块')).toHaveAttribute('aria-pressed', 'true');
  await click('适应画布');
  await click('区域范围 输出');
  await click(input);
  await expect(button('旁路坡度')).toBeDisabled();
  expect((await stats()).painted).toBe(bypass.painted);
  await click('恢复连线');
  expect((await stats()).painted).toBe(steep.painted);
  await click('旁路坡度');
  await ready();
  const brush = '河岸岩层 ' + Date.now();
  await field('笔刷名称').fill(brush);
  await click('保存为笔刷');
  await expect(plan.getByText('已保存，可在其他区域套用')).toBeVisible();
  await click('返回地图');

  await draw('道路避让', -61, 16, -19, 21);
  await expect(field('区域用途')).toHaveValue('road');
  await page.mouse.move(...(await mapPoint(-45, 19)));
  await expect(plan.locator('.wp-readout')).toContainText('道路避让');
  await draw('材质笔刷', 23, 23, 43, 43);
  await expect(field('区域用途')).toHaveValue('material');
  await click('材质图');
  await field('选择材质预设').selectOption({ label: brush });
  await expect(field('最小坡度 °')).toHaveValue('80');
  await expect(button('旁路坡度')).toHaveAttribute('aria-pressed', 'true');
  const before = await stats();
  expect(before.trees).toBeLessThanOrEqual(first.trees);
  await click('返回地图');
  const selected = plan.locator('.wp-boundary[data-selected="true"]');
  const oldPath = await selected.getAttribute('d');
  await page.mouse.move(...(await mapPoint(33, 33)));
  await page.mouse.down();
  await page.mouse.move(...(await mapPoint(15, 33)), { steps: 6 });
  await page.mouse.up();
  await ready();
  const newPath = await selected.getAttribute('d');
  expect(newPath).not.toBe(oldPath);
  await click('材质图');
  const moved = await stats();
  expect(moved.recomputed).toBeGreaterThan(0);
  expect(moved.reused).toBeGreaterThan(0);
  expect(moved.trees).toBe(before.trees);
  console.log('Native material graph', { first, steep, bypass, before, moved });
  await page.screenshot({ path: output });
  await click('返回地图');
  await click('保存草稿');
  await expect(plan.getByText('已保存到本机')).toBeVisible();
  await close();

  await open();
  await expect(plan.locator('.wp-region[data-kind="road"]')).toHaveCount(1);
  await plan.locator('.wp-region[data-kind="material"] button').last().click();
  expect(await selected.getAttribute('d')).toBe(newPath);
  await click('材质图');
  await expect(field('最小坡度 °')).toHaveValue('80');
  await expect(button('旁路坡度')).toHaveAttribute('aria-pressed', 'true');
  expect((await stats()).painted).toBe(moved.painted);
  await click('返回地图');
  await close();
}
