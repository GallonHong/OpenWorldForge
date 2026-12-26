import { expect, type Page } from '@playwright/test';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { decodeSchematic } from '../packages/client/src/archivox';

// Called by the isolated desktop suite. This deliberately uses only the editor UI
// to create the native city + terrain preview and its independent Sponge copy.
export async function verifyNatureFlow(page: Page, output: string) {
  const plan = page.getByRole('dialog', { name: '世界规划', exact: true });
  const scene = page.getByRole('dialog', { name: '三维规划预览', exact: true });
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  const click = async (name: string) => button(name).click();
  const report = plan.locator('.tn-report');
  const ready = async () => expect(button('三维预览')).toBeEnabled({ timeout: 30000 });
  const metric = async (name: string) => Number(await report.getAttribute('data-nature-' + name));
  const open = async () => {
    await page.getByRole('button', { name: '场景', exact: true }).click();
    await page.getByRole('menuitem', { name: '世界规划…' }).click();
    await ready();
  };
  const reopen = async () => {
    await click('保存草稿');
    await expect(plan.getByText('已保存到本机')).toBeVisible();
    await click('关闭');
    await expect(plan).toHaveCount(0);
    await open();
    await click('地形生态');
  };
  await open();
  await click('城市生成');
  await click('跨河商街');
  await ready();
  await click('地形生态');
  await click('载入西岸练习');
  await ready();
  await expect(report).toHaveAttribute('data-nature-conflicts', '0');
  const original = await metric('reeds');
  expect(original).toBeGreaterThan(0);
  await click('保留附近树');
  await ready();
  await expect(report).toHaveAttribute('data-nature-pinned', '1');
  const fixedRoot = await plan.getByText(/^保留树 · /).innerText();
  await click('西移 32 格');
  await ready();
  await expect(plan.getByText(/随山偏移 X -32/)).toBeVisible();
  const moved = await metric('reeds');
  expect(moved).not.toBe(original);
  await click('向北扩湖 8 格');
  await ready();
  const expanded = await metric('reeds');
  expect(expanded).not.toBe(moved);
  await expect(plan.locator('[data-north]')).toHaveAttribute('data-north', '0');
  await click('撤销');
  await ready();
  expect(await metric('reeds')).toBe(moved);
  await click('重做');
  await ready();
  await reopen();
  await expect(plan.getByText(/随山偏移 X -32/)).toBeVisible();
  await expect(plan.locator('[data-north]')).toHaveAttribute('data-north', '0');
  await expect(plan.getByText(fixedRoot, { exact: true })).toBeVisible();
  expect(await metric('reeds')).toBe(expanded);
  const level = plan.getByLabel('湖面高度 Y', { exact: true });
  await level.fill('119');
  await level.press('Enter');
  const risk = plan.locator('.tn-risk');
  await expect(risk).toContainText('岸线风险', { timeout: 30000 });
  const first = await risk.getAttribute('data-risk-index');
  await click('下一处岸线风险');
  await expect(risk).not.toHaveAttribute('data-risk-index', first!);
  await page.screenshot({ path: output.replace(/\.png$/, '-risk.png') });
  await click('撤销');
  await ready();
  await expect(risk).toHaveCount(0);
  await expect(level).toHaveValue('66');
  await click('锁定湖滨广场');
  await expect(report).toContainText('锁定广场', { timeout: 30000 });
  await expect(button('三维预览')).toBeDisabled();
  await click('解锁湖滨广场');
  await ready();
  await click('东移 32 格');
  await ready();
  await expect(report).toHaveAttribute('data-nature-pinned', '1');
  await click('建议填筑');
  await ready();
  expect(await metric('filled')).toBeGreaterThan(0);
  await click('恢复基底');
  await ready();
  expect(await metric('filled')).toBe(0);
  await click('建议隧道');
  await ready();
  const cut = await metric('cut');
  expect(cut).toBeGreaterThan(0);
  const coordinate = plan.getByLabel('控制点1X', { exact: true });
  const start = Number(await coordinate.inputValue());
  await click('西移一格');
  await ready();
  await expect(coordinate).toHaveValue(String(start - 1));
  await click('撤销');
  await ready();
  await expect(coordinate).toHaveValue(String(start));
  expect(await metric('cut')).toBe(cut);
  await reopen();
  await expect(report).toHaveAttribute('data-nature-cut', String(cut));
  await expect(report).toHaveAttribute('data-nature-pinned', '1');
  await page.screenshot({ path: output });
  await click('三维预览');
  await expect(scene).toBeVisible({ timeout: 30000 });
  const copy = scene.getByRole('button', { name: '保存草稿并打开副本' });
  await expect(copy).toBeEnabled();
  await expect(scene.getByLabel('远景细节统计')).toContainText('页', { timeout: 30000 });
  await page.screenshot({ path: output.replace(/\.png$/, '-3d.png') });
  await copy.click();
  await expect(scene).toHaveCount(0, { timeout: 60000 });
  await expect(page.getByText('河谷规划.schem', { exact: false }).first()).toBeVisible();
  const action = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(action('另存工程')).toBeEnabled();
  await action('导出蓝图').click();
  const saved = await page.locator('.saved-path').innerText({ timeout: 45000 });
  expect(saved).toMatch(/OpenWorldForge[\\/]Exports[\\/]blueprint-\d+\.schem$/);
  const bytes = await readFile(saved);
  await action('关闭').click();
  const result = await decodeSchematic(new Uint8Array(bytes));
  expect(result.size.width).toBe(128);
  expect(result.size.length).toBe(128);
  expect(result.size.height).toBeLessThanOrEqual(61);
  // Reopen the actual exported structure, allowing for its vertical offset.
  const channel = new Map(
    result.blocks
      .filter((b) => b.x + result.offset[0] === 0 && b.z + result.offset[2] === 0)
      .map((b) => [b.y + result.offset[1], b.state]),
  );
  expect(channel.get(62)).toBe('minecraft:water[level=0]');
  expect(channel.has(63)).toBe(false);
  expect(channel.has(64)).toBe(false);
  expect(channel.get(65)).toBe('minecraft:stone_bricks');
  for (const id of [
    'minecraft:oak_planks',
    'minecraft:oak_log',
    'minecraft:sugar_cane',
    'minecraft:water',
  ])
    expect(
      result.blocks.some((b) => b.state.startsWith(id)),
      id,
    ).toBe(true);
  await writeFile(output.replace(/\.png$/, '.schem'), bytes, { flag: 'wx' });
  if ((await readFile(saved)).equals(bytes)) await unlink(saved);
  console.log('West bank + east street copy', {
    cut,
    initialReeds: original,
    afterMove: moved,
    afterExpansion: expanded,
    dimensions: result.size,
  });
}
