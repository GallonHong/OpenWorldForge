import { expect, type Page } from '@playwright/test';

export async function verifyFacadeFlow(
  page: Page,
  image: string,
  texture: 'none' | 'vanilla' | 'pack' = 'none',
) {
  const open = () => page.getByRole('button', { name: '素材库', exact: true }).click();
  await open();
  const drawer = page.getByLabel('本地素材库');
  const part = {
    schema: 'owf-part-v1',
    id: 'grocer',
    source_format: 'schem',
    bucket: 'small_buildings',
    size: [6, 5, 4],
    front_axis: '+Z',
    part_role: 'house',
    expert: 'none',
    style_tags: ['urban'],
    quality_score: 4,
    front_facing_visible: 'uncertain',
    issues: [],
    roof_type: 'flat',
    text: { zh: '街边商店', en_short: 'Corner shop', en_detailed: 'Brick corner shop' },
    palette: [
      { id: 'minecraft:air', properties: {} },
      { id: 'minecraft:oak_planks', properties: {} },
    ],
    blocks: Array.from({ length: 30 }, (_, i) => [i % 6, Math.floor(i / 6), 3, 1]),
  };
  await drawer.getByLabel('添加素材到素材库').setInputFiles({
    name: 'shop.owfpart.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(part)),
  });
  const cards = drawer.getByRole('listbox', { name: '素材库列表' }).getByRole('option');
  await expect(cards).toHaveCount(1);
  const review = page.getByRole('dialog', { name: '建筑立面复核' });
  const inspect = () => drawer.getByRole('button', { name: '识别与复核立面' }).click();
  await inspect();
  await expect(review).toBeVisible();
  const save = review.getByRole('button', { name: '确认并保存标注' });
  const copy = review.getByRole('button', { name: '另存为新素材' });
  await expect(copy).toBeDisabled();
  const mask = review.getByLabel(/立面格点/);
  if (texture !== 'none') {
    await expect(mask).toHaveAttribute('data-textured', '30');
    const oak = review.locator('.facade-palette button').filter({ hasText: '橡木木板' }).first();
    await expect(oak.locator('svg image')).toHaveCount(3);
    await expect(oak.locator('svg title')).toContainText('oak_planks.png');
  }
  if (texture === 'pack') {
    await page.setViewportSize({ width: 780, height: 520 });
    await page.screenshot({ path: image.replace('.png', '-compact.png') });
  }
  await mask.focus();
  await mask.press('ArrowDown');
  await mask.press('Delete');
  await expect(review.getByRole('button', { name: /外墙/ })).toContainText('23 格');
  await review.getByRole('button', { name: '标记入口' }).click();
  await mask.press('Enter');
  await expect(review.getByRole('button', { name: /清除入口/ })).toContainText('+Z');
  await save.click();
  await expect(copy).toBeEnabled();
  await page.reload();
  await open();
  await cards.first().click();
  await inspect();
  await expect(review).toContainText('替换 23 格');
  await expect(review.getByRole('button', { name: /清除入口/ })).toContainText('(0,3,3)');
  if (texture === 'vanilla') {
    await expect(mask).toHaveAttribute('data-textured', '30');
    await expect(review.locator('.facade-palette svg image')).toHaveCount(27);
  }
  await page.screenshot({ path: image });
  await review.getByRole('button', { name: '原貌', exact: true }).click();
  // The white hover outline is drawn into the same canvas as the blocks.
  // Moving between the toolbar and palette can cross different cells on a
  // hosted desktop. Compare all three frames at the same local position.
  const alignPointer = () => mask.hover({ position: { x: 8, y: 8 } });
  const pixelsOfMask = () => mask.evaluate((el) => (el as HTMLCanvasElement).toDataURL());
  await expect(mask).toHaveAttribute('data-mode', 'original');
  await alignPointer();
  const pixels = await pixelsOfMask();
  const before = await mask.screenshot();
  await review.getByRole('button', { name: '红砖', exact: true }).click();
  await expect(mask).toHaveAttribute('data-mode', 'preview');
  await alignPointer();
  await expect.poll(pixelsOfMask).not.toBe(pixels);
  await expect.poll(async () => (await mask.screenshot()).equals(before)).toBe(false);
  await review.getByRole('button', { name: '原貌', exact: true }).click();
  await expect(mask).toHaveAttribute('data-mode', 'original');
  await alignPointer();
  await expect.poll(pixelsOfMask).toBe(pixels);
  // WebView2 can present the previous composited frame just after a canvas draw.
  await expect.poll(async () => (await mask.screenshot()).equals(before)).toBe(true);
  await copy.click();
  await expect(review.getByRole('status')).toContainText('原件未改');
  await page.keyboard.press('Escape');
  await expect(review).not.toBeVisible();
  await expect(cards).toHaveCount(2);
}
