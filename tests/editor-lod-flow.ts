import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { writeLodFixture } from './editor-lod-fixtures';
import { verifyLodRoof } from './editor-lod-roof';
import { profileEditorLod } from './editor-lod-profile';

const mib = 1024 * 1024;
const p95 = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(0.95 * values.length) - 1)] ?? null;
export function nativeUsage() {
  if (process.platform !== 'win32') return null;
  const target = resolve(process.env.CARGO_TARGET_DIR ?? 'target', 'release/openworldforge.exe');
  const result = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$owned=@(Get-Process -Name openworldforge -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $env:OWF_VALIDATION_EXE})
       if($owned.Count -eq 1){
         $app=$owned[0]
         $io=Get-CimInstance Win32_Process -Filter ("ProcessId="+$app.Id) -Property ReadTransferCount,WriteTransferCount -ErrorAction SilentlyContinue
         $scratch=Get-ChildItem -LiteralPath $env:TEMP -File -Filter ("owf-world-"+$app.Id+"-*.tmp") -ErrorAction SilentlyContinue | Measure-Object Length -Sum
         [pscustomobject]@{peak=$app.PeakWorkingSet64;read=$io.ReadTransferCount;written=$io.WriteTransferCount;stage=$scratch.Sum}|ConvertTo-Json -Compress
       }`,
    ],
    {
      windowsHide: true,
      env: { ...process.env, OWF_VALIDATION_EXE: target },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  return result.trim()
    ? (JSON.parse(result) as {
        peak: number;
        read: number | null;
        written: number | null;
        stage: number | null;
      })
    : null;
}
const ticks = (page: Page, n = 2) =>
  page.evaluate(async (count) => {
    while (count-- > 0) await new Promise<void>((done) => requestAnimationFrame(() => done()));
  }, n);

/** Black-box test through the regular world input and the existing editor canvas.
 * All test data are freshly generated. Never click an operating-system file dialog. */
export async function verifyEditorLodFlow(page: Page, root: string, only?: string) {
  page.setDefaultTimeout(12000);
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'lod-'));
  const errors: string[] = [];
  const error = (e: Error) => errors.push(e.message);
  page.on('pageerror', error);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const map = field('主世界地图'),
    surface = page.locator('[data-surface-done]');
  const viewport = page.getByRole('region', { name: '三维视口', exact: true });
  const canvas = viewport.locator(':scope > canvas');
  const stats = page.locator('.wb-editing [data-stacked-columns]');
  const name = page.locator('.wb-editing .wb-name');
  const mapButton = page.locator('.wb-editing').getByRole('button', { name: '地图', exact: true });
  const first = await canvas.elementHandle();
  const output: unknown[] = [];
  const cdp = await page.context().newCDPSession(page);
  async function measure(bedrock: boolean, side: 1024 | 4096) {
    const kind = (bedrock ? 'bedrock' : 'java') + '-' + side;
    const source = join(dir, kind);
    const fixture = await writeLodFixture(source, bedrock, side);
    console.log('LOD start', kind, fixture.chunks);
    let heapPeak = 0,
      arrayBufferPeak = 0;
    async function sampleHeap() {
      const s = await cdp.send('Runtime.getHeapUsage');
      heapPeak = Math.max(heapPeak, s.usedSize);
      arrayBufferPeak = Math.max(arrayBufferPeak, s.backingStorageSize ?? 0);
    }
    const start = Date.now();
    await button('浏览完整世界').click();
    await page.locator('[data-world-folder]').setInputFiles(source);
    await expect(map).toBeVisible({ timeout: 30000 });
    await expect(surface).toHaveAttribute('data-first-map-ms', /\d+/);
    const mapMs = Date.now() - start;
    await expect
      .poll(async () => Number(await surface.getAttribute('data-hd-tiles')))
      .toBeGreaterThan(0);
    const initial = await surface.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
    console.log('LOD map', kind, initial);
    for (const text of ['区块网格', '地图标注', '显示建筑热区']) await button(text).click();
    const rgb = await map.evaluate((el) => {
      const c = el as HTMLCanvasElement,
        g = c.getContext('2d')!;
      const sample = (x: number, z: number) => [
        ...g.getImageData(
          Math.round(c.width / 2 + (x * 8 * c.width) / c.clientWidth),
          Math.round(c.height / 2 + (z * 8 * c.height) / c.clientHeight),
          1,
          1,
        ).data,
      ];
      return { ground: sample(0, 0), deck: sample(0, 4), water: sample(0, 9) };
    });
    console.log('LOD pixels', rgb);
    expect(new Set(Object.values(rgb).map((c) => c.join(','))).size).toBe(3);
    expect(rgb.water[2]).toBeGreaterThan(rgb.water[0]!);
    await sampleHeap();
    const monitor = await page.evaluateHandle(() => {
      const durations: number[] = [];
      let previous = performance.now(),
        raf = 0;
      function frame(now: number) {
        if (now > previous) durations.push(now - previous);
        previous = now;
        raf = requestAnimationFrame(frame);
      }
      raf = requestAnimationFrame(frame);
      const peaks = { cache: 0, projectedGpu: 0, hd: 0, missedLimit: 0 };
      const actions: number[] = [];
      let eventAt = 0;
      const buttonClick = (event: MouseEvent) => {
        const button = (event.target as Element)?.closest('button');
        if (button?.textContent?.trim() === '进入三维') eventAt = performance.now();
      };
      document.addEventListener('click', buttonClick, true);
      const observer = new MutationObserver(() => {
        const stats = document.querySelector<HTMLElement>(
          '.wb-editing [data-stacked-columns]',
        )?.dataset;
        const hd = document.querySelector<HTMLElement>('[data-hd-bytes]')?.dataset;
        if (stats) {
          if (eventAt && Number(stats.near) > 0) {
            actions.push(Math.round(performance.now() - eventAt));
            eventAt = 0;
          }
          peaks.cache = Math.max(peaks.cache, Number(stats.cacheBytes));
          peaks.projectedGpu = Math.max(peaks.projectedGpu, Number(stats.gpuEstimate));
          if (Number(stats.cacheBytes) > Number(stats.cacheLimit)) peaks.missedLimit++;
        }
        if (hd) peaks.hd = Math.max(peaks.hd, Number(hd.hdBytes));
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-cache-bytes', 'data-hd-bytes', 'data-gpu-estimate', 'data-near'],
      });
      return {
        stop() {
          observer.disconnect();
          document.removeEventListener('click', buttonClick, true);
          cancelAnimationFrame(raf);
          durations.sort((a, b) => a - b);
          return {
            ...peaks,
            actions,
            frames: durations.length,
            frameP95: Math.round(durations[Math.ceil(durations.length * 0.95) - 1]!),
            worstFrameMs: Math.round(durations.at(-1)!),
          };
        },
      };
    });
    const entering = Date.now();
    await map.dblclick();
    await expect(name).toContainText('X 0 · Z 0', { timeout: 22000 });
    await expect(field('方块世界视口')).toBeVisible();
    await expect(stats).toHaveAttribute('data-center', '0,0', { timeout: 20000 });
    await expect.poll(async () => Number(await stats.getAttribute('data-near'))).toBeGreaterThan(0);
    expect(await first!.evaluate((el) => el.isConnected)).toBe(true);
    const first3d = Date.now() - entering;
    const details = page.locator('.world-lod-panel');
    await details.locator('summary').click();
    await field('远景视距').selectOption('4');
    await field('远景缓存预算').selectOption('16');
    await details.locator('summary').click();
    const settle = async (center: string) => {
      await expect(stats).toHaveAttribute('data-center', center, { timeout: 25000 });
      await expect(stats).toHaveAttribute('data-loaded', '81', { timeout: 25000 });
      await expect(stats).toHaveAttribute('data-pending', '0', { timeout: 15000 });
      return stats.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
    };
    const middle = await settle('0,0');
    console.log('LOD near', kind, middle);
    expect(Number(middle.stackedColumns)).toBeGreaterThan(0);
    expect(Number(middle.sideFaces)).toBeGreaterThan(0);
    expect(Number(middle.underFaces)).toBeGreaterThan(0);
    expect(Number(middle.highestY)).toBe(79);
    expect(Number(middle.lowestY)).toBe(64);
    expect(Number(middle.cacheBytes)).toBeLessThanOrEqual(16 * mib);
    expect(Number(middle.middle)).toBeGreaterThan(0);
    await canvas.click();
    const state = page.locator('.state-title').first();
    await expect(state).toContainText('minecraft:');
    const picked = await state.innerText();
    await details.locator('summary').click();
    await details.getByRole('button', { name: '自动 LOD' }).click();
    await details.locator('summary').click();
    await canvas.click();
    await expect(state).toHaveText(picked);
    await details.locator('summary').click();
    await details.getByRole('button', { name: '自动 LOD' }).click();
    await details.locator('summary').click();
    await sampleHeap();
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 3700);
    await expect.poll(async () => Number(await stats.getAttribute('data-far'))).toBeGreaterThan(0);
    const far = await settle('0,0');
    console.log('LOD far', kind, far);
    await details.locator('summary').click();
    await details.getByRole('button', { name: '自动 LOD' }).click();
    await expect(stats).toHaveAttribute('data-far', '0');
    await details.getByRole('button', { name: '自动 LOD' }).click();
    await details.locator('summary').click();
    await expect.poll(async () => Number(await stats.getAttribute('data-far'))).toBeGreaterThan(0);
    await field('切换视角').selectOption('top');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let n = 0; n < 6 && !(await map.isVisible()); n++) {
      await page.mouse.wheel(0, 1800);
      await ticks(page, 4);
    }
    await expect(map).toBeVisible();
    const scene = async (x: number) => {
      await field('世界 X').fill(String(x));
      await field('世界 Z').fill('0');
      const start = Date.now();
      await button('进入三维').click();
      await page.waitForFunction(
        (center) => {
          const s = document.querySelector<HTMLElement>(
            '.wb-editing [data-stacked-columns]',
          )?.dataset;
          return s?.center === center && Number(s.near) > 0;
        },
        x + ',0',
        { timeout: 25000 },
      );
      const elapsed = Date.now() - start;
      await expect(name).toContainText('X ' + x + ' · Z 0');
      await sampleHeap();
      return elapsed;
    };
    const jumps: number[] = [];
    const warmReads: number[] = [];
    if (side === 4096) {
      for (let trip = 0; trip < 10; trip++)
        for (const x of [2048, 0]) {
          jumps.push(await scene(x));
          const sample = await settle(x + ',0');
          warmReads.push(Number(sample.reads));
          expect(Number(sample.cacheBytes)).toBeLessThanOrEqual(16 * mib);
          if (trip !== 9 || x !== 0) await mapButton.click();
        }
    } else await scene(0);
    const beforeFlight = await settle('0,0');
    await expect(field('切换视角')).toHaveValue('perspective');
    // In the default MC preset Shift means descend, not boost. Holding it
    // while waiting for a slow horizon batch enters the underground slice,
    // which intentionally unmounts the surface LOD controls. Fly level.
    const floor = field('楼层显示');
    await expect(floor).toHaveValue('auto');
    const speed = field('飞行速度');
    const originalSpeed = await speed.inputValue();
    await speed.selectOption('5');
    await canvas.hover();
    await canvas.focus();
    await expect(canvas).toBeFocused();
    await expect(speed).toHaveValue('5');
    let flight;
    try {
      await page.mouse.down({ button: 'right' });
      try {
        // Confirm the long press actually reached the perspective canvas
        // before moving. Never hold a movement key through a locator timeout.
        await expect(viewport).toHaveAttribute('data-flight', 'true');
        await page.keyboard.down('d');
        // The installed 3x3 window is reported before the async horizon batch.
        // Bound this single continuous key press in the same frame-time units
        // as stepFlight (100 ms cap), even on a very slow software renderer.
        await page.evaluate(async () => {
          let previous = performance.now(),
            elapsed = 0;
          while (elapsed < 650) {
            const now = await new Promise<number>((done) => requestAnimationFrame(done));
            elapsed += Math.max(0, Math.min(100, now - previous));
            previous = now;
            const label = document.querySelector('.wb-editing .wb-name')?.textContent;
            if (Number(label?.match(/^X (-?\d+)/)?.[1]) >= 22) break;
          }
        });
      } finally {
        await page.keyboard.up('d');
        await page.mouse.up({ button: 'right' });
      }
      await expect(viewport).toHaveAttribute('data-flight', 'false');
      // Wait at rest for the same *installed* window and its rendered LOD.
      // Query both atomically: a transiently missing control must not nest a
      // 12 s locator wait inside the flight observation deadline.
      const settled = await page.waitForFunction(
        () => {
          const host = document.querySelector('.wb-editing');
          const center = host
            ?.querySelector('.wb-name')
            ?.textContent?.match(/^X (-?\d+) · Z (-?\d+)$/);
          const data = host?.querySelector<HTMLElement>('[data-stacked-columns]')?.dataset;
          if (
            !center ||
            Number(center[1]) < 22 ||
            !data ||
            data.center !== center.slice(1).join(',') ||
            !Number(data.near) ||
            data.loaded !== '81' ||
            data.pending !== '0' ||
            host?.querySelector('.wb-progress')
          )
            return undefined;
          return { ...data };
        },
        undefined,
        { timeout: 20000 },
      );
      flight = await settled.jsonValue();
      await settled.dispose();
    } catch (error) {
      console.log(
        'LOD flight failed',
        kind,
        await page
          .evaluate(() => ({
            host: document.querySelector('.wb-host')?.className,
            window: document.querySelector('.wb-name')?.textContent,
            progress: document.querySelector('.wb-progress')?.textContent,
            floor: document.querySelector('[aria-label="楼层显示"] option:checked')?.textContent,
            view: document.querySelector('[aria-label="切换视角"] option:checked')?.textContent,
            flight: document.querySelector('[data-flight]')?.getAttribute('data-flight'),
            stats: document.querySelector<HTMLElement>('[data-stacked-columns]')?.dataset,
          }))
          .catch(() => null),
        errors,
      );
      throw error;
    }
    if (!flight) throw Error('Missing settled flight window');
    expect(Number(flight.center?.split(',')[0])).toBeGreaterThanOrEqual(22);
    expect(Number(flight.cacheBytes)).toBeLessThanOrEqual(16 * mib);
    await speed.selectOption(originalSpeed);
    await expect(floor.locator('option:checked')).toHaveText('自动 · 地表');
    expect(flight.center).not.toBe(beforeFlight.center);
    await mapButton.click();
    await expect(map).toBeVisible();
    const end = await surface.evaluate((el) => ({ ...(el as HTMLElement).dataset }));
    const measured = await monitor.evaluate((m) => m.stop());
    await monitor.dispose();
    expect(measured.missedLimit).toBe(0);
    const native = nativeUsage();
    const storage = await cdp
      .send('Storage.getUsageAndQuota', { origin: new URL(page.url()).origin })
      .catch(() => undefined);
    const summary = {
      kind,
      sourceBytes: fixture.bytes,
      mapMs,
      first3d,
      rgb,
      picked,
      middle,
      far,
      flight,
      warmReads,
      jumpMs: jumps,
      p95: p95(jumps),
      eventToNearP95: p95(measured.actions),
      end,
      measured,
      heapPeak,
      arrayBufferPeak,
      nativePeak: native?.peak ?? null,
      native,
      profileBytes: storage?.usage ?? null,
      indexedBytes:
        storage?.usageBreakdown.find((part) => part.storageType === 'indexeddb')?.usage ?? null,
      roof: await verifyLodRoof(page),
    };
    console.log('EditorLOD', JSON.stringify(summary));
    output.push(summary);
    await writeFile(join(root, 'editor-lod.json'), JSON.stringify(output, null, 2));
    await button('退出浏览').click();
    await expect(map).toHaveCount(0);
    expect(errors).toEqual([]);
  }
  try {
    for (const bedrock of [false, true])
      for (const side of [1024, 4096] as const) {
        const kind = (bedrock ? 'bedrock' : 'java') + '-' + side;
        if (!only || only === kind)
          await profileEditorLod(page, root, kind, () => measure(bedrock, side));
      }
    expect(output.length).toBe(only ? 1 : 4);
  } finally {
    page.off('pageerror', error);
    await cdp.detach().catch(() => {});
    const owned = await realpath(dir);
    if (dirname(owned) !== (await realpath(root)) || !basename(owned).startsWith('lod-'))
      throw Error('Unexpected test output directory');
    await rm(owned, { recursive: true, maxRetries: 4 });
  }
}
