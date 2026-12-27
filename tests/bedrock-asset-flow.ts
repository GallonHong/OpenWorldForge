import { expect, type Page } from '@playwright/test';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Int8, Int32, read } from '../packages/client/node_modules/nbtify/dist/index.js';
import {
  nbt,
  persistent,
  sized,
  u32,
  wal,
  writeBedrockExportFixture,
} from './world-export-fixtures';

const version = new Int32(18087969);
const label = 'W05 Synthetic Pier';
const marker = 'W05 Cargo';
// A 5×6×5 warehouse spanning four chunks. The rooftop chest has no
// block-entity data. The glass above the roof has water in the second layer.
// The valid chest and sign are separate, fully populated source entities.
const block = (x: number, y: number, z: number) => {
  if (x === 1 && z === 513 && y === 69) return 3;
  if (x === 0 && z === 512 && y === 70) return 2;
  if (x === -2 && z === 511 && y === 65) return 3;
  if (x === 0 && z === 510 && y === 67) return 4;
  if (x < -2 || x > 2 || z < 510 || z > 514 || y < 64 || y > 69) return 0;
  if (y === 64 || y === 69) return 1;
  if (z === 510 && x === 0 && y <= 66) return 0;
  return x === -2 || x === 2 || z === 510 || z === 514 ? 1 : 0;
};
async function world(root: string, source: boolean) {
  await writeBedrockExportFixture(root);
  const db = join(root, 'db');
  const records: [Buffer, Buffer][] = [];
  const palette = await Promise.all(
    [
      { name: 'air', states: {} },
      { name: 'cobblestone', states: {} },
      { name: 'glass', states: {} },
      { name: 'chest', states: { facing_direction: new Int32(2) } },
      { name: 'wall_sign', states: { facing_direction: new Int32(2) } },
    ].map(({ name, states }) => nbt({ name: 'minecraft:' + name, states, version })),
  );
  for (const cx of source ? [-1, 0] : [0])
    for (const cz of source ? [31, 32] : [0]) {
      const key = Buffer.concat([u32(cx), u32(cz)]);
      let primary: Buffer;
      if (source) {
        const bits = Buffer.alloc(2048);
        for (let i = 0; i < 4096; i++) {
          const id = block(cx * 16 + (i >> 8), 64 + (i & 15), cz * 16 + ((i >> 4) & 15));
          bits[i >> 1] = bits[i >> 1]! | (id << (4 * (i % 2)));
        }
        primary = Buffer.concat([Buffer.from([8]), bits, u32(palette.length), ...palette]);
      } else
        primary = await persistent(['air', 'gold_block'], (x, y, z) =>
          x === 3 && y === 5 && z === 3 ? 1 : 0,
        );
      const water =
        source && cx === 0 && cz === 32
          ? await persistent(['air', 'water'], (x, y, z) => (x === 0 && y === 6 && z === 0 ? 1 : 0))
          : undefined;
      records.push([
        Buffer.concat([key, Buffer.from([47, 4])]),
        Buffer.concat([Buffer.from([9, water ? 2 : 1, 4]), primary, ...(water ? [water] : [])]),
      ]);
      if (source)
        records.push([
          Buffer.concat([key, Buffer.from([47, 3])]),
          Buffer.concat([Buffer.from([9, 1, 3]), await persistent(['air'], () => 0)]),
        ]);
      if (source && cz === 31) {
        const entity =
          cx === -1
            ? await nbt({
                id: 'Chest',
                x: new Int32(-2),
                y: new Int32(65),
                z: new Int32(511),
                CustomName: marker,
                Items: [{ Slot: new Int8(3), Name: 'minecraft:stone', Count: new Int8(2) }],
              })
            : await nbt({
                id: 'Sign',
                x: new Int32(0),
                y: new Int32(67),
                z: new Int32(510),
                FrontText: { Text: label, SignTextColor: new Int32(123), TextOwner: 'synthetic' },
              });
        records.push([Buffer.concat([key, Buffer.from([49])]), entity]);
      }
    }
  const batch = Buffer.concat([
    u32(10),
    u32(0),
    u32(records.length),
    ...records.flatMap(([k, v]) => [Buffer.from([1]), sized(k), sized(v)]),
  ]);
  await writeFile(
    join(db, 'MANIFEST-000001'),
    wal(Buffer.from([2, 4, 9, 0, 3, 6, 4, 9 + records.length])),
  );
  await writeFile(join(db, '000004.log'), wal(batch));
}
async function digest(root: string) {
  const hash = createHash('sha256');
  for (const key of ['level.dat', 'db/CURRENT', 'db/MANIFEST-000001', 'db/000004.log'])
    hash.update(await readFile(join(root, key)));
  return hash.digest('hex');
}
type XYZ = [number, number, number];
const names = ['air', 'cobblestone', 'glass', 'chest', 'wall_sign'];
const originals = [
  {
    id: 'Chest',
    x: -2,
    y: 65,
    z: 511,
    CustomName: marker,
    Items: [{ Slot: 3, Name: 'minecraft:stone', Count: 2 }],
  },
  {
    id: 'Sign',
    x: 0,
    y: 67,
    z: 510,
    FrontText: { Text: label, SignTextColor: 123, TextOwner: 'synthetic' },
  },
];
async function decoded(bytes: number[]) {
  // Read the persisted binary independently, never a preview or candidate mask.
  const nbt = await read(Uint8Array.from(bytes), {
    endian: 'little',
    compression: null,
    bedrockLevel: false,
    rootName: true,
  });
  return JSON.parse(JSON.stringify(nbt.data));
}

async function checkAsset(asset: number[]) {
  const doc = await decoded(asset);
  expect(doc.size).toEqual([5, 6, 5]);
  const [primary, secondary] = doc.structure.block_indices as [number[], number[]];
  const { block_palette: palette, block_position_data: positions } = doc.structure.palette.default;
  expect(primary).toHaveLength(150);
  expect(secondary).toEqual(Array(150).fill(-1));
  expect(Object.keys(positions).sort()).toEqual(['6', '75']);
  expect(positions[6].block_entity_data).toEqual(originals[0]);
  expect(positions[75].block_entity_data).toEqual(originals[1]);
  const expected = new Map<string, string>();
  for (let x = 0; x < 5; x++)
    for (let y = 0; y < 6; y++)
      for (let z = 0; z < 5; z++) {
        const index = (x * 6 + y) * 5 + z;
        const id = x === 3 && y === 5 && z === 3 ? 0 : block(x - 2, y + 64, z + 510);
        if (!id) expect(primary[index]).toEqual(-1);
        else {
          const name = 'minecraft:' + names[id];
          expect(palette[primary[index]!]).toMatchObject({
            name,
            version: 18087969,
            states: id === 1 ? {} : { facing_direction: 2 },
          });
          expected.set([x, 64 + y, z].join(','), name);
        }
      }
  expect(expected.size).toBe(111);
  return expected;
}

async function checkHistory(project: Buffer, expected: Map<string, string>) {
  expect(project.subarray(0, 4).toString()).toBe('OWE1');
  expect(project.subarray(8, 12).toString()).toBe('OWM1');
  const history = JSON.parse(project.subarray(8 + project.readUInt32LE(4)).toString('utf8'));
  expect(history.cursor).toBe(1);
  expect(history.steps).toHaveLength(2);
  const [placed, repair] = history.steps;
  expect(placed.writes).toHaveLength(expected.size);
  const actual = new Map<string, string>();
  for (const [x, y, z, k] of placed.writes) actual.set([x, y, z].join(','), placed.palette[k].id);
  expect(actual).toEqual(expected);
  expect(actual.has('3,69,3')).toBe(false);
  expect(placed.entity_writes).toHaveLength(2);
  for (const [at, payload] of placed.entity_writes as [
    XYZ,
    { platform: string; nbt: number[] },
  ][]) {
    expect(payload.platform).toBe('bedrock');
    const entity = await decoded(payload.nbt);
    const original = originals.find((o) => o.id === entity.id)!;
    expect(at).toEqual([original.x + 2, original.y, original.z - 510]);
    expect(entity).toEqual({ ...original, x: at[0], y: at[1], z: at[2] });
  }
  expect(repair).toMatchObject({
    min: [2, 69, 2],
    max: [2, 69, 2],
    brush: { id: 'minecraft:gold_block' },
  });
  expect(history.memberships[0].add).toHaveLength(expected.size);
}

export async function verifyBedrockAssetFlow(page: Page, root: string) {
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const target = root + '-destination',
    moved = root + '-moved';
  await world(root, true);
  await world(target, false);
  const hash = await digest(root),
    dest = await digest(target);
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const f = (name: string) => page.getByLabel(name, { exact: true });
  const canvas = f('方块世界视口');
  async function jump(folder: string, x: number, z: number) {
    await b('打开世界').click();
    await page.locator('[data-world-folder]').setInputFiles(folder);
    await expect(f('主世界地图')).toBeVisible();
    await f('世界 X').fill(String(x));
    await f('世界 Z').fill(String(z));
    await b('进入三维').click();
    await expect(canvas).toBeVisible();
    await f('切换视角').selectOption('top');
  }
  await jump(root, 0, 512);
  await b('智能选择').click();
  const zone = page.locator('section[aria-label="智能选择"]');
  const tool = (name: string) => zone.getByRole('button', { name, exact: true });
  const status = page.locator('.editor-selection-actions [role="status"]').first();
  const hit = async (dx: number, dz: number) => {
    const r = (await canvas.boundingBox())!;
    const scale = Math.hypot(5, 7, 5) / 23;
    const px = r.height / (2 * Math.max(13.4, (16.6 * r.height) / r.width) * scale);
    await canvas.click({ position: { x: r.width / 2 + dx * px, y: r.height / 2 + dz * px } });
  };
  await tool('正点').click();
  await hit(-1, -1);
  await expect(zone.locator('.editor-selection-summary')).toContainText('正点 1');
  await expect(status).toContainText('113 格 · 添加正点');
  await expect(page.getByText(/缺少可无损迁移的方块实体.*1,69,513/).first()).toBeVisible();
  await expect(b('加入素材库')).toBeDisabled();
  await tool('单选').click();
  await tool('扣除').click();
  await hit(1, 1);
  await expect(zone.locator('.editor-selection-summary')).toContainText('扣除 1');
  await expect(status).toContainText('112 格 · 扣除方块');
  await expect(page.getByText(/基岩附加层尚不能无损提取.*0,70,512/).first()).toBeVisible();
  await expect(b('加入素材库')).toBeDisabled();
  await hit(0, 0);
  await expect(zone.locator('.editor-selection-summary')).toContainText('扣除 2');
  await expect(status).toContainText('111 格 · 扣除方块');
  await b('确认选区').click();
  await b('加入素材库').click();
  await expect(status).toContainText('已加入素材库');
  const asset = await page.evaluate(
    async () =>
      new Promise<number[]>((resolve, reject) => {
        const req = indexedDB.open('owf-asset-library');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('blobs', 'readonly');
          const blobs = tx.objectStore('blobs').getAll();
          tx.oncomplete = () => {
            db.close();
            if (blobs.result.length !== 1) {
              reject(Error('Expected only the synthetic warehouse'));
              return;
            }
            resolve(Array.from(new Uint8Array(blobs.result[0])));
          };
          tx.onabort = () => reject(tx.error);
        };
      }),
  );
  const expected = await checkAsset(asset);
  await b('在素材库中查看').click();
  const drawer = f('本地素材库');
  await drawer.getByRole('button', { name: '收起', exact: true }).click();
  await b('返回小屋').click();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  await rename(root, moved);
  expect(await digest(moved)).toBe(hash);
  await jump(target, 0, 0);
  await b('素材库').click();
  const card = drawer.getByRole('listbox', { name: '素材库列表' }).getByRole('option');
  await card.click();
  await expect(drawer.locator('.lib-size').first()).toContainText('5×6×5');
  await drawer.getByRole('button', { name: '放置', exact: true }).click();
  await b('应用修改').click();
  await expect(page.locator('.readonly')).toContainText('r1');
  await drawer.getByRole('button', { name: '收起', exact: true }).click();
  await f('切换视角').selectOption('front');
  await f('切换视角').selectOption('top');
  await canvas.click();
  await expect(page.locator('.state-title')).toContainText('minecraft:cobblestone');
  await f('编辑材质').selectOption({ label: '金块' });
  const change = page
    .locator('.editor-context')
    .getByRole('button', { name: '换成金块', exact: true });
  if (!(await change.isVisible()) && (await b('更多').isVisible())) await b('更多').click();
  await change.click();
  await expect(page.locator('.readonly')).toContainText('r2');
  await canvas.click();
  await expect(page.locator('.state-title')).toContainText('minecraft:gold_block');
  await b('撤销').click();
  await expect(page.locator('.readonly')).toContainText('r3');
  await canvas.click();
  await expect(page.locator('.state-title')).toContainText('minecraft:cobblestone');
  await b('另存工程').click();
  const save = page.getByRole('dialog', { name: '保存世界工程' });
  await save.getByRole('button', { name: '保存工程', exact: true }).click();
  const path = await page.locator('.saved-path').innerText();
  const project = await readFile(path);
  await checkHistory(project, expected);
  await b('关闭').click();
  await b('返回小屋').click();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  await rename(target, target + '-offline');
  await f('选择世界文件').setInputFiles(path);
  await expect(page.locator('.world-recovery')).toContainText('工程备份区域');
  await b('重做').click();
  await expect(page.locator('.readonly')).toContainText('r4');
  await f('切换视角').selectOption('top');
  await canvas.click();
  await expect(page.locator('.state-title')).toContainText('minecraft:gold_block');
  await b('撤销').click();
  await b('撤销').click();
  await expect(page.locator('.readonly')).toContainText('r6');
  await expect(page.getByText('1 个方块', { exact: true })).toBeVisible();
  await f('切换视角').selectOption('front');
  await f('切换视角').selectOption('top');
  await canvas.click();
  await expect(page.locator('.state-title')).toContainText('minecraft:gold_block');
  expect(await digest(moved)).toEqual(hash);
  expect(await digest(target + '-offline')).toEqual(dest);
  expect(errors).toEqual([]);
  if ((await readFile(path)).equals(project)) await unlink(path);
}
