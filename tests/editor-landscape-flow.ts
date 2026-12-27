import { expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';

// Called by the desktop harness using an isolated working copy.
export async function verifyEditorLandscapeFlow(page: Page, root: string) {
  await mkdir(root, { recursive: true });
  const doc = {
    ...createSchematic({ width: 45, height: 16, length: 45 }, 3465),
    offset: [-22, 60, -22] as const,
  };
  const blocks = [];
  for (let x = 0; x < 45; x++)
    for (let z = 0; z < 45; z++)
      for (let y = 0; y < 4; y++)
        blocks.push({
          x,
          y,
          z,
          state:
            y === 3 ? 'minecraft:grass_block' : y === 0 ? 'minecraft:bedrock' : 'minecraft:dirt',
        });
  await page
    .getByLabel('选择世界文件')
    .setInputFiles({
      name: 'terrain-street.schem',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await encodeSchematic(doc, blocks)),
    });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('导出蓝图')).toBeEnabled();
  await page.getByLabel('切换视角').selectOption('top');
  await button('地形').click();
  const panel = page.getByRole('region', { name: '地形图层与雕刻' });
  await expect(panel).toBeVisible();
  const b = (await page.locator('canvas').first().boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.48, b.y + b.height * 0.52);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.54, b.y + b.height * 0.5, { steps: 7 });
  await page.mouse.move(b.x + b.width * 0.54, b.y + b.height * 0.56, { steps: 6 });
  await page.mouse.up();
  await expect(panel).toContainText('r1');
  await expect(button('应用修改')).toHaveCount(0);
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(panel).toContainText('r2');
  await button('程序化').click();
  const street = page.getByRole('region', { name: '程序化地形' });
  await street.getByText('精调路径坐标').click();
  await button('按窗口建立两点').click();
  const route = async (x: number) => {
    for (const i of [1, 2]) {
      await street.getByLabel('锚点 ' + i + ' X').fill(String(x));
      await street.getByLabel('锚点 ' + i + ' Z').fill(i === 1 ? '-13' : '15');
    }
  };
  await route(0);
  await button('炉火酒馆').click();
  await button('潮汐鱼市').click();
  await button('预览街道').click();
  await expect(button('应用修改')).toBeEnabled();
  await expect(street).toContainText('2 栋建筑');
  await button('应用修改').click();
  await expect(street).toContainText('r3');
  await street.getByLabel('改线时锁定位置').nth(1).check();
  await street.getByText('精调路径坐标').click();
  await route(10);
  await button('预览改线').click();
  await expect(button('应用修改')).toBeEnabled();
  await expect(street.locator('.terrain-item').first()).toContainText('→');
  await expect(street.locator('.terrain-item').nth(1)).not.toContainText('→');
  await page.screenshot({ path: join(root, 'street-reroute.png') });
  await button('应用修改').click();
  await expect(street).toContainText('r4');
  await street.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(street).toContainText('r5');
  await street.getByRole('button', { name: '重做', exact: true }).click();
  await expect(street).toContainText('r6');
}
