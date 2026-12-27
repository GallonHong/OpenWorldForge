// Explicit local trial only. No source name, blocks or fixed target coordinates
// in the test report. The only edit is an isolated, reversible OWF draft.
import { expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { writeLodFixture } from './editor-lod-fixtures';
import { nativeUsage } from './editor-lod-flow';

type Pair = [number, number];
type Run = (profile: string, check: (page: Page) => Promise<void>) => Promise<void>;
const rank = (list: number[]) => [...list].sort((a, b) => a - b)[Math.ceil(0.95 * list.length) - 1];
async function metadata(root: string) {
  const hash = createHash('sha256');
  let files = 0,
    bytes = 0;
  async function add(file: string) {
    const info = await lstat(file);
    if (info.isSymbolicLink())
      throw Error('Trial expects a standalone folder or archive without links');
    if (info.isDirectory()) {
      for (const item of (await readdir(file)).sort()) await add(join(file, item));
    } else if (info.isFile()) {
      hash.update(JSON.stringify([file.slice(root.length), info.size, info.mtimeMs]));
      bytes += info.size;
      files++;
    }
  }
  await add(root);
  return { digest: hash.digest('hex'), files, bytes };
}

export async function verifyWorldTrial(run: Run, dir: string, source?: string) {
  // Trial artifacts and drafts belong to the dedicated test profile, never
  // under the selected world. An unset path runs the very same steps on a
  // self-contained synthetic city to verify the harness before sign-off.
  await mkdir(dir, { recursive: true });
  const root = source ?? join(dir, 'self-test');
  if (!source) await writeLodFixture(root, false, 4096);
  const original = await metadata(root);
  const isDir = (await lstat(root)).isDirectory();
  const profile = join(dir, 'isolated-trial');
  let edits = 0;
  try {
    await run(profile, async (page) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.name));
      const cdp = await page.context().newCDPSession(page);
      const times: number[] = [];
      let heap = 0,
        backend = 0,
        cache = 0,
        geometry = 0,
        firstPickMs = 0;
      const b = (name: string) => page.getByRole('button', { name, exact: true });
      const f = (name: string) => page.getByLabel(name, { exact: true });
      const map = f('主世界地图'),
        canvas = f('方块世界视口');
      const stats = page.locator('.wb-editing [data-stacked-columns]');
      const initial = await page.locator('canvas').elementHandle();
      const overview = page.locator('[data-surface-done]');
      const waitMap = async () => await expect(map).toBeVisible({ timeout: 120000 });
      const goBack = async () => {
        if (await map.isVisible()) return;
        await page
          .locator('.wb-editing')
          .getByRole('button', { name: '地图', exact: true })
          .click();
        await waitMap();
      };
      const inspect = async () => {
        const mem = await cdp.send('Runtime.getHeapUsage');
        heap = Math.max(heap, mem.usedSize);
        backend = Math.max(backend, mem.backingStorageSize ?? 0);
        const summary = await stats.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
        expect(Number(summary.cacheBytes)).toBeLessThanOrEqual(Number(summary.cacheLimit));
        cache = Math.max(cache, Number(summary.cacheBytes));
        geometry = Math.max(geometry, Number(summary.gpuEstimate));
      };
      const jump = async ([x, z]: Pair) => {
        await f('世界 X').fill(String(x));
        await f('世界 Z').fill(String(z));
        const start = Date.now();
        await b('进入三维').click();
        try {
          await page.waitForFunction(
            (wanted) => {
              const visible = document.querySelector<HTMLElement>(
                '.wb-editing [data-stacked-columns]',
              );
              if (visible?.dataset.center === wanted && Number(visible.dataset.near) > 0)
                return true;
              return (
                !document.querySelector('.wb-progress') &&
                !!document.querySelector('.wb-error[role=alert]')
              );
            },
            x + ',' + z,
            { timeout: 35000 },
          );
        } catch {
          if (await map.isVisible()) return 0;
          throw Error('The foreground window did not become editable');
        }
        if (await map.isVisible()) return 0;
        if ((await stats.getAttribute('data-center')) !== x + ',' + z) return 0;
        const elapsed = Date.now() - start;
        await expect(canvas).toBeVisible();
        expect(await initial!.evaluate((el) => el.isConnected)).toBe(true);
        await inspect();
        return elapsed;
      };
      const chooseCell = async () => {
        await f('切换视角').selectOption('top');
        const box = (await canvas.boundingBox())!;
        for (const [x, z] of [
          [0.5, 0.5],
          [0.43, 0.5],
          [0.5, 0.42],
          [0.55, 0.56],
          [0.47, 0.57],
        ] as const) {
          await page.mouse.click(box.x + x * box.width, box.y + z * box.height);
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              ),
          );
          const detail = page.locator('.state-title').first();
          if (!(await detail.isVisible()) || !(await f('编辑方式').isVisible())) continue;
          const originalState = await detail.innerText();
          if (
            !originalState.includes('minecraft:') ||
            /(water|lava|chest|sign|banner|barrel|portal|bedrock)/.test(originalState)
          )
            continue;
          await f('编辑方式').selectOption('fill');
          const options = await f('编辑材质').locator('option').allTextContents();
          const replacement = options.find(
            (t) =>
              ['金块', '石砖', '圆石'].includes(t) &&
              !originalState.includes(
                (
                  { 金块: 'gold_block', 石砖: 'stone_bricks', 圆石: 'cobblestone' } as Record<
                    string,
                    string
                  >
                )[t]!,
              ),
          );
          if (!replacement) continue;
          await f('编辑材质').selectOption({ label: replacement });
          const preview = b('预览');
          if (!(await preview.isEnabled())) continue;
          await preview.click();
          const apply = b('应用修改');
          if (!(await apply.isVisible())) {
            const done = await apply.waitFor({ state: 'visible', timeout: 3500 }).then(
              () => true,
              () => false,
            );
            if (!done) {
              const close = page.getByRole('alert').getByRole('button', { name: '关闭' }).first();
              if (await close.isVisible()) await close.click();
              continue;
            }
          }
          await apply.click();
          await expect(page.locator('.readonly')).toContainText('r' + (edits + 1), {
            timeout: 35000,
          });
          edits++;
          await expect(page.locator('.draft-status')).toContainText('已保留本机草稿', {
            timeout: 25000,
          });
          return true;
        }
        return false;
      };
      await b('浏览完整世界').click();
      const started = Date.now();
      await page
        .locator(isDir ? '[data-world-folder]' : '[data-mcworld]')
        .setInputFiles(root, { timeout: 180000 });
      await waitMap();
      const mapMs = Date.now() - started;
      await expect(overview).toHaveAttribute('data-first-map-ms', /\d+/);
      const integer = async (name: string) => Number(await f(name).inputValue());
      const spawn: Pair = [await integer('世界 X'), await integer('世界 Z')];
      const regions = await f('已发现区域').locator('option').allTextContents();
      const places: Pair[] = regions.flatMap((entry) => {
        const m = /区域 (-?\d+), (-?\d+)/.exec(entry);
        return m ? [[Number(m[1]) * 512 + 256, Number(m[2]) * 512 + 256] as Pair] : [];
      });
      const counters = await overview.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
      console.log(
        'WorldTrial open',
        JSON.stringify({
          files: original.files,
          bytes: original.bytes,
          mapMs,
          firstMapMs: counters.firstMapMs,
          firstWindowMs: counters.firstWindowMs,
          regions: Number(regions[0]?.split(' ')[1]),
        }),
      );
      const known: Pair[] = [];
      const visited = new Set<string>();
      let failed = 0;
      const tryPoint = async (q: Pair) => {
        if (
          visited.has(q.join()) ||
          !q.every((n) => Number.isSafeInteger(n) && Math.abs(n) <= 29999984)
        )
          return false;
        visited.add(q.join());
        const t = await jump(q);
        if (t && (await chooseCell())) {
          if (!firstPickMs) firstPickMs = t;
          known.push(q);
          await goBack();
          return true;
        }
        failed++;
        await goBack();
        return false;
      };
      for (const q of [spawn, ...places.slice(0, 6)]) if (await tryPoint(q)) break;
      if (known.length === 0)
        throw Error('No editable first point among the default and observed locations');
      const home = known[0]!;
      const distant: Pair[] = [
        [home[0] + 2048, home[1]],
        [home[0] - 2048, home[1]],
        [home[0], home[1] + 2048],
        [home[0], home[1] - 2048],
      ];
      const separation = ([x, z]: Pair) => Math.hypot(x - home[0], z - home[1]);
      distant.push(
        ...places
          .filter((p) => separation(p) >= 2048)
          .sort((a, b) => separation(a) - separation(b))
          .slice(0, 8),
      );
      for (const q of distant) if (await tryPoint(q)) break;
      if (known.length !== 2)
        throw Error('No editable second point two thousand forty-eight blocks away');
      const away = known[1]!;
      for (let round = 0; round < 10; round++) {
        for (const target of [home, away]) {
          const t = await jump(target);
          expect(t).toBeGreaterThan(0);
          times.push(t);
          await expect(page.locator('.world-recovery')).toContainText('2 格改动');
          await goBack();
        }
      }
      const final = await overview.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
      const memory = nativeUsage();
      const disk = await page.evaluate(() => navigator.storage.estimate().then((s) => s.usage));
      console.log(
        'WorldTrial navigation',
        JSON.stringify({
          first3dMs: firstPickMs,
          edits,
          failed,
          roundTrips: 10,
          separation: Math.round(separation(away)),
          p95: rank(times),
          heap,
          backend,
          cache,
          geometry,
          native: memory?.peak,
          webStorage: disk,
          done: final.surfaceDone,
          hd: Number(final.hdBytes),
        }),
      );
      expect(errors).toEqual([]);
    });
    await run(profile, async (page) => {
      const b = (name: string) => page.getByRole('button', { name, exact: true });
      await b('文件').click();
      await page.getByRole('menuitem', { name: '最近工程与草稿…' }).click();
      const draft = page.locator('.project-draft-list article');
      await expect(draft).toHaveCount(1);
      await draft.getByRole('button', { name: '恢复' }).click();
      const changed = page.locator('.world-recovery');
      await expect(changed).toContainText('2 格改动');
      for (const [action, count] of [
        ['撤销', 1],
        ['撤销', 0],
        ['重做', 1],
        ['重做', 2],
      ] as const) {
        await b(action).click();
        await expect(changed).toContainText(count + ' 格改动');
      }
      console.log(
        'WorldTrial offline: two changes reopened in an isolated profile, two undo and two redo verified',
      );
    });
  } finally {
    expect(await metadata(root)).toEqual(original);
    console.log('WorldTrial source file list, sizes and modification times unchanged');
  }
}
