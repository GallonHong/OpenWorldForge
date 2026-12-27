import { Int8, Int32, write } from '../packages/client/node_modules/nbtify/dist/index.js';
import { writeWorldFixture } from './world-browser-fixtures';

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, type Page } from '@playwright/test';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';
export async function verifySelectionJourney(page: Page, root: string) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const canvas = page.getByLabel('方块世界视口', { exact: true });
  const bytes = await twinStore();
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

async function longShop(known: boolean) {
  const chunks = new Map<string, Buffer>();
  for (let cx = -2; cx <= 1; cx++)
    for (let cz = -1; cz <= 1; cz++) {
      const data = new BigInt64Array(256);
      for (let local = 0; local < 16; local++)
        for (let z = 0; z < 16; z++)
          for (let y = 0; y <= 6; y++) {
            const x = 16 * cx + local;
            const solid =
              cz === 0 &&
              Math.abs(x) <= 18 &&
              z >= 4 &&
              z <= 12 &&
              (y === 6 || Math.abs(x) === 18 || z === 4 || z === 12) &&
              !(z === 4 && x === 0 && y <= 2);
            const id = y === 0 ? 1 : solid ? 2 : 0;
            if (id) data[16 * y + z] = data[16 * y + z]! | (BigInt(id) << BigInt(4 * local));
          }
      const payload = await write(
        {
          DataVersion: new Int32(3465),
          Status: 'minecraft:full',
          xPos: new Int32(cx),
          zPos: new Int32(cz),
          sections: [
            ...(known
              ? [
                  { Y: new Int8(3), block_states: { palette: [{ Name: 'minecraft:air' }] } },
                  { Y: new Int8(5), block_states: { palette: [{ Name: 'minecraft:air' }] } },
                ]
              : []),
            {
              Y: new Int8(4),
              block_states: {
                palette: ['air', 'stone', 'oak_planks'].map((id) => ({ Name: 'minecraft:' + id })),
                data,
              },
            },
          ],
          block_entities: [],
        },
        { endian: 'big', rootName: '', compression: 'deflate' },
      );
      const record = Buffer.alloc(payload.length + 5);
      record.writeUInt32BE(payload.length + 1);
      record[4] = 2;
      record.set(payload, 5);
      chunks.set(cx + ',' + cz, record);
    }
  return chunks;
}
// Thirty-seven blocks across X=-18..18. The west wall lies outside
// the published CX=-1..1 foreground. The spare sections can be omitted
// to verify automatic context trimming without inventing missing air.
export async function verifyWorldSelection(page: Page, root: string, known = true) {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const original = async () => {
    const h = createHash('sha256');
    for (const name of ['level.dat', 'region/r.-1.0.mca', 'region/r.0.0.mca'])
      h.update(await readFile(join(root, name)));
    return h.digest('hex');
  };
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const f = (name: string) => page.getByLabel(name, { exact: true });
  await writeWorldFixture(root, 1024, await longShop(known));
  const hash = await original();
  await b('打开世界').click();
  await page.locator('[data-world-folder]').setInputFiles(root);
  await expect(f('主世界地图')).toBeVisible();
  await f('世界 X').fill('0');
  await f('世界 Z').fill('8');
  await b('进入三维').click();
  await expect(f('方块世界视口')).toBeVisible();
  await b('智能选择').click();
  await f('切换视角').selectOption('top');
  await f('方块世界视口').click();
  const status = page.locator('.editor-selection-actions [role="status"]').first();
  await expect(status).toContainText('已补读', { timeout: 5000 });
  await expect(status).toContainText('1104 格');
  await expect(b('确认选区')).toBeEnabled({ timeout: 5000 });
  await b('确认选区').click();
  await b('选区成组并编辑').click();
  const groups = page.getByRole('region', { name: '独立分组', exact: true });
  await expect(groups).toContainText('退出组编辑', { timeout: 10000 });
  await expect(groups.getByLabel('操作对象')).toHaveValue('1');
  await groups.getByLabel('沿 Y 移动').fill('1');
  await groups.getByRole('button', { name: '预览移动或旋转' }).click();
  await b('应用修改').click();
  await expect(status).toContainText('已按独立组更新选区');
  await expect(status).toContainText('1104 格');
  await b('撤销').click();
  await expect(status).toContainText('已恢复原选区和手动修正');
  await expect(groups.getByLabel('操作对象')).toHaveValue('1');
  await b('撤销').click();
  await expect(groups.getByLabel('操作对象')).toHaveValue('0');
  await b('重做').click();
  await expect(groups.getByLabel('操作对象')).toHaveValue('1');
  if (!known) {
    // Ownership edits do not erase the selected roof cell. It can be
    // rejoined immediately without placing a new block.
    const zone = page.locator('section[aria-label="智能选择"]');
    await zone.getByRole('button', { name: '单选', exact: true }).click();
    await zone.getByRole('button', { name: '替换选区', exact: true }).click();
    await f('方块世界视口').click();
    await expect(status).toContainText('1 格 · 替换选区');
    const picker = groups.getByLabel('操作对象');
    if (await picker.isEnabled()) await picker.selectOption('1');
    const chosen = picker.locator('option:checked');
    await expect(chosen).toContainText('1104 格');
    await groups.getByRole('button', { name: '移出组', exact: true }).click();
    await expect(chosen).toContainText('1103 格');
    await expect(status).toContainText('1 格 · 已更新分组归属');
    await b('撤销').click();
    await expect(chosen).toContainText('1104 格');
    await b('重做').click();
    await expect(chosen).toContainText('1103 格');
    await groups.getByRole('button', { name: '加入组', exact: true }).click();
    await expect(chosen).toContainText('1104 格');
    await expect(status).toContainText('1 格 · 已更新分组归属');
  }
  expect(await original()).toBe(hash);
  expect(errors).toEqual([]);
}

export function twinStoreBlocks() {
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
  return blocks;
}

async function twinStore() {
  return encodeSchematic(
    { ...createSchematic({ width: 13, height: 9, length: 11 }, 3465), offset: [-19, 63, -5] },
    twinStoreBlocks(),
  );
}

// Run these two phases in separate native processes with the same isolated
// profile. Neither opens an existing .owfedit or applies a voxel edit.
export async function verifySelectionRestart(page: Page, root: string, phase: 'mark' | 'restore') {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const f = (name: string) => page.getByLabel(name, { exact: true });
  if (phase === 'mark') {
    await writeFile(root + '.schem', Buffer.from(await twinStore()), { flag: 'wx' });
    await writeWorldFixture(root, 1024, await longShop(false));
  }
  const canvas = f('方块世界视口');
  const smart = page.locator('section[aria-label="智能选择"]');
  const summary = smart.locator('.editor-selection-summary');
  const status = page.locator('.editor-selection-actions [role="status"]').first();
  for (const format of ['schem', 'world']) {
    if (format === 'schem') {
      await f('选择世界文件').setInputFiles(root + '.schem');
    } else {
      await b('打开世界').click();
      await page.locator('[data-world-folder]').setInputFiles(root);
      await expect(f('主世界地图')).toBeVisible();
      await f('世界 X').fill('0');
      await f('世界 Z').fill('8');
      await b('进入三维').click();
    }
    await expect(canvas).toBeVisible();
    await b('智能选择').click();
    if (phase === 'mark') {
      await f('切换视角').selectOption('top');
      await smart.getByRole('button', { name: '正点', exact: true }).click();
      const rect = (await canvas.boundingBox())!;
      await canvas.click({
        position: { x: rect.width * (format === 'world' ? 0.5 : 0.45), y: rect.height * 0.44 },
      });
      await expect(summary).toContainText('正点 1');
      if (format === 'schem') {
        await smart.getByRole('button', { name: '单选', exact: true }).click();
        await smart.getByRole('button', { name: '扣除', exact: true }).click();
        await canvas.click({ position: { x: rect.width * 0.39, y: rect.height * 0.5 } });
        await expect(summary).toContainText('扣除 1');
      }
    } else {
      await expect(status).toContainText('已复核并恢复本机选区草稿', { timeout: 10000 });
      await expect(summary).toContainText('正点 1');
      await expect(summary).toContainText(format === 'schem' ? '扣除 1' : '扣除 0');
    }
    if (format === 'schem') {
      await b('返回小屋').click();
      await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    }
  }
  expect(errors).toEqual([]);
}
