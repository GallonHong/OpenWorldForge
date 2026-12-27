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
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByRole('menuitem', { name: '世界规划…' }).click();
    await ready();
  };
  const close = async () => {
    await click('关闭');
    await expect(plan).toHaveCount(0);
  };
  async function stats() {
    await ready();
    const [painted, trees, recomputed, reused] = await report.evaluate((node) =>
      ['painted', 'trees', 'recomputed', 'reused'].map((key) =>
        Number((node as HTMLElement).dataset[key]),
      ),
    );
    await expect(report).toContainText('全图覆盖 ' + painted + ' 格');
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
  await click('跳过坡度筛选');
  const bypass = await stats();
  expect(bypass.painted).toBeGreaterThan(steep.painted);
  await click('跳过坡度筛选');
  expect((await stats()).painted).toBe(steep.painted);

  const input = '按比例混合方块 输入 · 组合范围';
  await click(input);
  await expect(report).toContainText(/按比例混合方块.*组合范围/, { timeout: 30000 });
  await expect(button('三维预览')).toBeDisabled();
  await click('定位错误');
  await expect(button('按比例混合方块')).toHaveAttribute('aria-pressed', 'true');
  await click('适应画布');
  await click('圈选区域 输出');
  await click(input);
  await expect(button('跳过坡度筛选')).toBeDisabled();
  expect((await stats()).painted).toBe(bypass.painted);
  await click('恢复连线');
  expect((await stats()).painted).toBe(steep.painted);
  await click('跳过坡度筛选');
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
  await expect(button('跳过坡度筛选')).toHaveAttribute('aria-pressed', 'true');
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
  await expect(button('跳过坡度筛选')).toHaveAttribute('aria-pressed', 'true');
  expect((await stats()).painted).toBe(moved.painted);

  // Upgrade the same bypassed graph without changing its effective connection.
  await click('升级为可编辑图');
  await expect(button('跳过筛选')).toHaveAttribute('aria-pressed', 'true');
  expect((await stats()).painted).toBe(moved.painted);
  const add = field('添加节点');
  await add.selectOption('noise');
  await expect(field('斑块稀疏度')).toHaveValue('50');
  await click('地面高度 输出 · 高度');
  await click('按比例混合方块 输入 · 范围');
  await expect(plan.locator('.mg-tip')).toContainText('不能连接');
  await click('随机斑块 输出 · 范围');
  await click('按比例混合方块 输入 · 范围');
  await expect(field('范围输入来源')).toHaveValue('noise1');
  await click('随机斑块');
  const threshold = async (value: string) => {
    await field('斑块稀疏度').fill(value);
    await field('斑块稀疏度').press('Enter');
    return stats();
  };
  const empty = await threshold('100');
  const full = await threshold('0');
  expect(full.painted).toBeGreaterThan(empty.painted);
  await click('删除节点');
  await expect(button('三维预览')).toBeDisabled();
  await expect(plan.locator('.mg-tip')).toContainText('缺少输入');
  await click('撤销');
  expect((await stats()).painted).toBe(full.painted);
  await click('跳过筛选');
  expect((await stats()).painted).toBe(moved.painted);
  await click('撤销');
  await click('随机斑块');
  await threshold('43');
  await click('复位布局');
  await click('按比例混合方块');
  await field('材质 1').selectOption('minecraft:grass_block');
  const mix = plan.locator('.mg-mix-preview').first();
  // The icon's SVG title describes source textures and is not part of the visible ratio.
  await expect(mix.locator('b')).toHaveText(['3 份', '1 份'], { useInnerText: true });
  expect(
    await mix.evaluate((node) => {
      const [a, b] = Array.from(node.children, (el) => el.getBoundingClientRect());
      const bounds = node.getBoundingClientRect();
      return (
        a!.width > 20 && a!.right < b!.left && a!.left >= bounds.left && b!.right <= bounds.right
      );
    }),
  ).toBe(true);
  if (process.env.OWF_VERIFY_VANILLA === '1') {
    await expect(plan.locator('.mg-pool').first().locator('svg image')).toHaveCount(3);
    await expect(plan.locator('.mg-mix-preview').first().locator('svg image')).toHaveCount(6);
    await page.screenshot({ path: output.replace(/\.png$/, '-blocks.png') });
  }
  await click('植物与装饰');
  await expect(button('地表植物')).toHaveAttribute('aria-pressed', 'false');
  await expect(button('地表装饰')).toHaveAttribute('aria-pressed', 'false');
  await click('地表植物');
  await click('地表装饰');
  for (const label of ['植物密度 %', '装饰密度 %']) {
    await field(label).fill('100');
    await field(label).press('Enter');
  }
  await click('地表植物');
  await expect(field('植物密度 %')).toHaveCount(0);
  await click('地表植物');
  await expect(field('植物密度 %')).toHaveValue('100');
  await ready();
  await expect(report).toContainText(/植物 [1-9]\d* · 装饰 [1-9]\d*/);
  const terrainBrush = '斑块笔刷 ' + Date.now();
  await field('笔刷名称').fill(terrainBrush);
  await click('保存为笔刷');
  await expect(plan.getByText('已保存，可在其他区域套用')).toBeVisible();
  await click('返回地图');
  await plan.locator('.wp-region[data-kind="mountain"] button').last().click();
  await click('材质图');
  await field('选择材质预设').selectOption({ label: terrainBrush });
  await expect(field('斑块稀疏度')).toHaveValue('43');
  await click('生成结果');
  await expect(field('植物密度 %')).toHaveValue('100');
  await expect(field('装饰密度 %')).toHaveValue('100');
  const applied = await stats();
  const details = await report.locator('.mg-coverage').innerText();
  await click('保存草稿');
  await expect(plan.getByText('已保存到本机')).toBeVisible();
  await click('返回地图');
  await close();
  await open();
  await click('材质图');
  await click('随机斑块');
  await expect(field('斑块稀疏度')).toHaveValue('43');
  expect((await stats()).painted).toBe(applied.painted);
  await click('植物与装饰');
  await expect(field('植物密度 %')).toHaveValue('100');
  await expect(field('装饰密度 %')).toHaveValue('100');
  await expect(report.locator('.mg-coverage')).toHaveText(details);
  await page.screenshot({ path: output.replace(/\.png$/, '-v2.png') });
  await click('返回地图');
  await close();
}
