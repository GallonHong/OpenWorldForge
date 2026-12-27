import { expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
const shopPlan: typeof import('../contracts/world-city.example.json') = JSON.parse(
  readFileSync(new URL('../contracts/world-city.example.json', import.meta.url), 'utf8'),
);
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';

// Isolated WebView2 profile. Import a real Java structure and confirm its threshold through P1-37.
async function importCityShop(page: Page) {
  const source = shopPlan.city.assets[0]!;
  const doc = createSchematic({ width: 5, height: 4, length: 5 }, 3465);
  const bytes = await encodeSchematic(
    doc,
    source.blocks.map(([x, y, z, p]) => ({ x: x!, y: y!, z: z!, state: source.palette[p!]! })),
  );
  const name = '东岸木铺' + Date.now();
  await page.getByRole('button', { name: '素材库', exact: true }).click();
  const drawer = page.getByLabel('本地素材库', { exact: true });
  await drawer.getByLabel('添加素材到素材库').setInputFiles({
    name: name + '.schem',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(bytes),
  });
  await drawer.getByRole('option').filter({ hasText: name }).first().click();
  await drawer.getByRole('button', { name: '识别与复核立面' }).click();
  const review = page.getByRole('dialog', { name: '建筑立面复核' });
  const mask = review.getByLabel(/立面格点/);
  await review.getByRole('button', { name: '标记入口' }).click();
  // Start in the upper left, step to the south threshold (2,0,4).
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'])
    await mask.press(key);
  await expect(review.getByRole('button', { name: /清除入口/ })).toContainText('(2,0,4)');
  await review.getByRole('button', { name: '确认并保存标注' }).click();
  await expect(review.getByRole('status')).toContainText('标注已保存到此版本');
  await page.keyboard.press('Escape');
  await expect(review).not.toBeVisible();
  await drawer.getByRole('button', { name: '收起', exact: true }).click();
  return name;
}

export async function verifyCityFlow(page: Page, output: string) {
  const name = await importCityShop(page);
  const plan = page.getByRole('dialog', { name: '世界规划', exact: true });
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  const click = (name: string) => button(name).click();
  const field = (name: string) => plan.getByLabel(name, { exact: true });
  const summary = plan.locator('.city-summary');
  const ready = async () => {
    await expect(button('三维预览')).toBeEnabled({ timeout: 30000 });
    await expect(summary).toHaveAttribute('data-valid', 'true');
  };
  const open = async () => {
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByRole('menuitem', { name: '世界规划…' }).click();
    await click('城市生成');
  };
  await open();
  await click('跨河商街');
  await ready();
  await expect(field('设为桥梁 1')).toBeChecked();
  await expect(field('手绘路宽 1')).toHaveValue('13');
  await expect(field('手绘路宽 1')).toBeDisabled();
  const bridgeMap = await field('河谷规划图').boundingBox();
  if (!bridgeMap) throw Error('缺少跨河地图');
  await page.mouse.move(
    bridgeMap.x + (bridgeMap.width * 64.5) / 128,
    bridgeMap.y + (bridgeMap.height * 64.5) / 128,
  );
  await expect(plan.locator('.wp-readout')).toContainText('路面 Y');
  await page.screenshot({ path: output.replace(/\.png$/, '-bridge.png') });
  await click('商街示例');
  await ready();
  const count = async (kind: string) => Number(await summary.getAttribute('data-' + kind));
  const stores = await count('buildings');
  expect(stores).toBeGreaterThan(0);
  expect(await count('lots')).toBeGreaterThan(stores);
  await expect(plan.locator('.city-building')).toHaveCount(stores);
  await expect(plan.locator('.city-door')).toHaveCount(stores);
  await click('生成流程');
  await expect(button('生成路网 输入 · 城镇分区')).toBeDisabled();
  await click('摆放商铺 输入 · 商铺素材');
  await expect(button('应用预览')).toBeDisabled();
  await click('试算流程');
  await expect(summary).toHaveAttribute('data-buildings', '0', { timeout: 30000 });
  await expect(button('保存草稿')).toBeDisabled();
  await click('商铺素材 输出');
  await click('摆放商铺 输入 · 商铺素材');
  await click('试算流程');
  await expect(button('应用预览')).toBeEnabled({ timeout: 30000 });
  expect(await count('buildings')).toBe(stores);
  await click('核对入口');
  await page.screenshot({ path: output.replace(/\.png$/, '-workflow.png') });
  await click('看阶段地图');
  await click('应用预览');
  await ready();
  await click('查看空地');
  await expect(field('地块详情')).toContainText(/高差|越界|留空|占地/);
  await plan.locator('.city-building').first().click();
  await expect(field('地块详情')).toContainText('入口');
  await click('保留这栋');
  await ready();
  await expect(button('这块留空')).toBeDisabled();
  await expect(plan.locator('.city-building[data-pinned="true"]')).toHaveCount(1);
  await click('取消保留');
  await ready();
  await click('这块留空');
  await ready();
  expect(await count('buildings')).toBe(stores - 1);
  await click('恢复这块商铺');
  await ready();
  expect(await count('buildings')).toBe(stores);
  await click('移除商铺 1');
  await click('生成城市');
  await ready();
  expect(await count('buildings')).toBe(0);
  await field('商铺素材').selectOption({ label: name });
  await expect(field('商铺版本')).toHaveValue('1');
  await click('绑定这个版本');
  await expect(plan.locator('.city-line').filter({ hasText: name })).toBeVisible();
  await click('生成城市');
  await ready();
  await plan.locator('.city-building').first().click();
  await expect(field('地块详情')).toContainText(name);
  const streets = await count('streets');
  await click('手绘');
  await expect(summary).toHaveAttribute('data-streets', String(streets));
  await expect(button('保存草稿')).toBeDisabled();
  await click('绘制道路');
  const rect = await field('河谷规划图').boundingBox();
  if (!rect) throw Error('缺少规划地图');
  for (const [x, z] of [
    [15, -48],
    [54, -48],
    [54, 50],
    [15, 50],
    [15, -48],
  ] as const)
    await page.mouse.click(
      rect.x + ((x + 64.5) * rect.width) / 128,
      rect.y + ((z + 64.5) * rect.height) / 128,
    );
  await click('完成路线');
  await click('生成城市');
  await ready();
  expect(await count('streets')).toBe(1);
  expect(await count('buildings')).toBeGreaterThan(0);
  await click('撤销');
  await ready();
  expect(await count('streets')).toBe(streets);
  await click('重做');
  await ready();
  await expect(button('手绘')).toHaveAttribute('aria-pressed', 'true');
  await expect(plan.locator('.city-fixed')).toHaveCount(1);
  await click('半自动');
  await field('路面材料').selectOption('brick');
  await click('生成城市');
  await ready();
  expect(await count('streets')).toBeGreaterThan(1);
  const applied = await count('buildings');
  await click('保存草稿');
  await expect(plan.getByText('已保存到本机')).toBeVisible();
  await click('关闭');
  await expect(plan).toHaveCount(0);
  await open();
  await ready();
  await expect(button('半自动')).toHaveAttribute('aria-pressed', 'true');
  await expect(field('路面材料')).toHaveValue('brick');
  await expect(plan.locator('.city-fixed')).toHaveCount(1);
  await expect(plan.locator('.city-line').filter({ hasText: name })).toBeVisible();
  expect(await count('buildings')).toBe(applied);
  await plan.locator('.city-building').first().click();
  await expect(field('地块详情')).toContainText(name);
  await page.screenshot({ path: output });
  await click('关闭');
  await expect(plan).toHaveCount(0);
}
