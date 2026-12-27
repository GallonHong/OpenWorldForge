import { expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';

// Called by the desktop harness using an isolated working copy.
async function loadLandscapeFixture(page: Page, root: string, river: boolean) {
  await mkdir(root, { recursive: true });
  const doc = {
    ...createSchematic({ width: 45, height: 16, length: 45 }, 3465),
    offset: [-22, 60, -22] as const,
  };
  const blocks = [];
  for (let x = 0; x < 45; x++)
    for (let z = 0; z < 45; z++)
      for (let y = 0; y < (river && z >= 20 && z <= 23 ? 5 : 4); y++)
        blocks.push({
          x,
          y,
          z,
          state:
            y === 4
              ? 'minecraft:water'
              : y === 3
                ? 'minecraft:grass_block'
                : y === 0
                  ? 'minecraft:bedrock'
                  : 'minecraft:dirt',
        });
  await page.getByLabel('选择世界文件').setInputFiles({
    name: river ? 'terrain-bridge.schem' : 'terrain-street.schem',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await encodeSchematic(doc, blocks)),
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('导出蓝图')).toBeEnabled();
  await page.getByLabel('切换视角').selectOption('top');
  return button;
}

export async function verifyEditorBridgeFlow(page: Page, root: string) {
  const button = await loadLandscapeFixture(page, root, true);
  await button('程序化').click();
  const panel = page.getByRole('region', { name: '程序化地形' });
  const route = async (a: number[], b: number[], fresh: boolean) => {
    await panel.getByText('精调路径坐标').click();
    if (fresh) await button('按窗口建立两点').click();
    for (const [i, p] of [a, b].entries()) {
      await panel.getByLabel('锚点 ' + (i + 1) + ' X').fill(String(p[0]));
      await panel.getByLabel('锚点 ' + (i + 1) + ' Z').fill(String(p[1]));
    }
  };
  const undo = async (n: number) => {
    await panel.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(panel).toContainText('r' + n);
  };
  await route([-14, -11], [14, -11], true);
  await button('炉火酒馆').click();
  await panel.getByLabel('预览门前踏步').check();
  await button('预览街道').click();
  await expect(panel).toContainText('补一格石砖踏步');
  const view = page.getByLabel('方块世界视口', { exact: true });
  await view.focus();
  await page.keyboard.press('Shift+1');
  const door = panel.getByRole('button', { name: '定位店门', exact: true });
  const address = (await door.getAttribute('title'))!.split(' · ')[1]!;
  await door.click();
  await expect(page.getByText('已定位到店门 · ' + address, { exact: true })).toBeVisible();
  await expect(page.getByLabel('切换视角', { exact: true })).toHaveValue('top');
  await expect(panel).toContainText('r0');
  await expect(button('取消预览')).toBeEnabled();
  await view.focus();
  await page.keyboard.press('1');
  await button('应用修改').click();
  await expect(panel).toContainText('r1');
  await undo(2);
  await route([0, -15], [0, 15], true);
  await panel.getByLabel('过河桥').check();
  await button('预览街道').click();
  await expect(panel).toContainText('桥面 Y 67');
  await expect(panel).toContainText('保留 12 列水体');
  await button('应用修改').click();
  await expect(panel).toContainText('r3');
  await route([9, 15], [9, -15], false);
  await button('预览改线').click();
  await expect(panel).toContainText('起点 9 / 15');
  await expect(panel).toContainText('桥下 2 格净空');
  await page.screenshot({ path: join(root, 'street-bridge.png') });
  await button('应用修改').click();
  await expect(panel).toContainText('r4');
  await undo(5);
  await expect(panel).toContainText('起点 0 / -15');
}

export async function verifyEditorLandscapeFlow(page: Page, root: string) {
  const button = await loadLandscapeFixture(page, root, false);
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
  for (const revision of [7, 8]) {
    await street.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(street).toContainText('r' + revision);
  }
  await button('地形').click();
  const dragRidge = async (action: string, dx: number, dy: number, revision: number) => {
    await panel.getByRole('button', { name: action, exact: true }).click();
    const rect = (await page.locator('canvas').first().boundingBox())!;
    const x = rect.x + rect.width * 0.48,
      y = rect.y + rect.height * 0.5;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
    await panel.getByRole('button', { name: '应用', exact: true }).click();
    await expect(panel).toContainText('r' + revision);
  };
  await dragRidge('画山脊', 42, 0, 9);
  await expect(panel.locator('[data-ridge-id]')).toContainText('抬高 4 格');
  await dragRidge('拉动山峰', 0, -24, 10);
  await expect(panel.locator('[data-ridge-id]')).toContainText('抬高 7 格');
  await page.screenshot({ path: join(root, 'landmass-ridge.png') });
  for (const revision of [11, 12]) {
    await panel.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(panel).toContainText('r' + revision);
  }
  await button('程序化').click();
  await button('圈街区').click();
  await street.getByText('精调路径坐标').click();
  await button('按窗口圈地').click();
  await button('预览街区').click();
  await expect(button('应用修改')).toBeEnabled();
  await expect(street).toContainText('1 个围合地块');
  await button('应用修改').click();
  await expect(street).toContainText('r13');
  await street.getByText('节点蓝图', { exact: true }).click();
  const graph = street.getByRole('group', { name: '生成图节点列表' });
  await expect(graph.getByRole('button')).toHaveCount(6);
  await graph.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(root, 'street-zone.png') });
  await street.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(street).toContainText('r14');
  await button('画路径').click();
  await street.getByText('精调路径坐标').click();
  await button('按窗口建立两点').click();
  await route(0);
  await button('预览街道').click();
  await button('应用修改').click();
  await expect(street).toContainText('r15');
  await button('地形').click();
  await button('画山脊').click();
  const canvas = (await page.locator('canvas').first().boundingBox())!;
  const center = [canvas.x + canvas.width / 2, canvas.y + canvas.height / 2] as const;
  await page.mouse.move(center[0] - 25, center[1]);
  await page.mouse.down();
  await page.mouse.move(center[0] + 25, center[1], { steps: 8 });
  await page.mouse.up();
  await expect(panel.getByLabel('山路联动预览')).toContainText('一起核对');
  await page.screenshot({ path: join(root, 'landmass-street.png') });
  await panel.getByRole('button', { name: '应用', exact: true }).click();
  await expect(panel).toContainText('r16');
  await expect(panel.locator('[data-ridge-id]')).toHaveCount(1);
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(panel).toContainText('r17');
  await expect(panel.locator('[data-ridge-id]')).toHaveCount(0);
  await button('程序化').click();
  await expect(button('预览改线')).toBeEnabled();
}
