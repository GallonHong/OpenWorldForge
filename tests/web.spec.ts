import { expect, test } from '@playwright/test';

test('preview opens, redraws the scene and resets the camera', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  const canvas = page.locator('canvas');
  const grid = page.getByRole('button', { name: '网格' });
  const wire = page.getByRole('button', { name: '线框' });
  await expect(canvas).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('viewport.png') });
  const home = await canvas.screenshot();
  await page.getByLabel('切换视角').selectOption('top');
  expect((await canvas.screenshot()).equals(home)).toBe(false);
  await page.getByRole('button', { name: '复位视角' }).click();
  await expect(page.getByLabel('切换视角')).toHaveValue('iso');
  await grid.click();
  await expect(grid).toHaveAttribute('aria-pressed', 'false');
  await wire.click();
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 810, height: 540 });
  await expect(canvas).toHaveJSProperty('clientWidth', 810);
  expect(errors).toEqual([]);
});
