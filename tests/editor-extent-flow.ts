import { expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Int8, Int32, write } from '../packages/client/node_modules/nbtify/dist/index.js';
import {
  ZipWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
} from '../packages/client/node_modules/@zip.js/zip.js/index.js';
import { writeWorldFixture } from './world-browser-fixtures';

// A folded band of measured roofs beyond the active profile area, not a
// screenshot or fixed skyline. All source bytes are made inside this test.
async function districts(root: string) {
  const rows = new Map<string, Buffer>();
  for (let z = -8; z <= 8; z++)
    for (let x = -8; x <= 8; x++) {
      if (Math.max(Math.abs(x), Math.abs(z)) !== 6) continue;
      const data = new BigInt64Array(256);
      const top = 7 + ((x + z) & 7);
      for (let h = 0; h <= top; h++)
        for (let v = 0; v < 16; v++)
          for (let u = 0; u < 16; u++) {
            if (
              !h ||
              (u > 1 &&
                u < 14 &&
                v > 1 &&
                v < 14 &&
                (u === 2 || u === 13 || v === 2 || v === 13 || h === top))
            ) {
              const k = h * 16 + v;
              data[k] = data[k]! | (1n << BigInt(u * 4));
            }
          }
      const raw = Buffer.from(
        await write(
          {
            DataVersion: new Int32(3465),
            Status: 'minecraft:full',
            xPos: new Int32(x),
            zPos: new Int32(z),
            sections: [
              {
                Y: new Int8(4),
                block_states: {
                  palette: [{ Name: 'minecraft:air' }, { Name: 'minecraft:oak_planks' }],
                  data,
                },
              },
            ],
            block_entities: [],
          },
          { endian: 'big', compression: null, rootName: '' },
        ),
      );
      const part = Buffer.alloc(raw.length + 5);
      part.writeUInt32BE(raw.length + 1, 0);
      part[4] = 3;
      raw.copy(part, 5);
      rows.set(x + ',' + z, part);
    }
  await writeWorldFixture(root, 1024, rows);
  const zip = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 0 });
  for (const path of [
    'level.dat',
    ...(await readdir(join(root, 'region'))).map((n) => 'region/' + n),
  ]) {
    await zip.add('区块归档/城镇/' + path, new Uint8ArrayReader(await readFile(join(root, path))));
  }
  await writeFile(root + '.zip', await zip.close(), { flag: 'wx' });
}
export async function verifyCityExtent(page: Page, root: string) {
  page.setDefaultTimeout(15000);
  await districts(root);
  const archive = root + '.zip';
  const sha = async () =>
    createHash('sha256')
      .update(await readFile(archive))
      .digest('hex');
  const before = await sha(),
    failures: string[] = [];
  page.on('pageerror', (err) => failures.push(err.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await button('打开世界').click();
  await page.locator('[data-mcworld]').setInputFiles(archive);
  await expect(field('主世界地图')).toBeVisible();
  if (await field('后台补图速度').isVisible()) await field('后台补图速度').selectOption('fast');
  await button('进入三维').click();
  const canvas = field('方块世界视口'),
    summary = page.locator('.world-lod-panel summary'),
    stats = page.locator('[data-skyline-faces]');
  await expect(canvas).toBeVisible();
  await summary.click();
  await field('远景视距').selectOption('4');
  await field('远景缓存预算').selectOption('16');
  await summary.click();
  await canvas.click();
  const selected = page.locator('.state-title').first();
  await expect(selected).toContainText('minecraft:');
  const id = await selected.innerText();
  await button('全城远景').click();
  await expect
    .poll(async () => Number(await stats.getAttribute('data-skyline-faces')), { timeout: 40000 })
    .toBeGreaterThan(0);
  await expect
    .poll(async () => Number(await stats.getAttribute('data-skyline-height')), { timeout: 45000 })
    .toBeGreaterThanOrEqual(71);
  await expect
    .poll(async () => Number(await stats.getAttribute('data-skyline-sides')), { timeout: 20000 })
    .toBeGreaterThan(0);
  const values = await stats.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
  console.log(
    'city panorama',
    values.skylineFaces,
    values.skylineSides,
    values.skylineHeight,
    values.skylineReach,
    values.cacheBytes,
  );
  expect(Number(values.skylineReach)).toBeGreaterThanOrEqual(512);
  expect(Number(values.cacheBytes)).toBeLessThanOrEqual(16 * 1024 * 1024);
  await button('回到街区').click();
  await expect.poll(async () => Number(await stats.getAttribute('data-skyline-faces'))).toBe(0);
  await canvas.click();
  await expect(selected).toHaveText(id);
  await field('编辑材质').selectOption({ label: '金块' });
  await button('换成金块').click();
  await expect(page.locator('.readonly')).toContainText('r1');
  await button('撤销').click();
  await expect(page.locator('.readonly')).toContainText('r2');
  expect(await sha()).toBe(before);
  expect(failures).toEqual([]);
}
