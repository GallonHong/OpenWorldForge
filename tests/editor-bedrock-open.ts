import { expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeLodFixture } from './editor-lod-fixtures';
import { sized, u32, wal, writeBedrockExportFixture } from './world-export-fixtures';

// A legal, checksum-protected WAL full of opaque non-terrain keys. The same
// seed and bytes are used in both versions. This is not a compressed SST.
async function noiseFixture(source: string) {
  await writeBedrockExportFixture(source);
  const log = Buffer.alloc(640 * 32768);
  let state = 1369922131;
  for (let i = 0; i < 640; i++) {
    const body = Buffer.alloc(32700);
    for (let j = 0; j < body.length; j += 4) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      body.writeUInt32LE(state >>> 0, j);
    }
    const key = Buffer.from('owf/testing/noise/' + i);
    wal(
      Buffer.concat([u32(20 + i), u32(0), u32(1), Buffer.from([1]), sized(key), sized(body)]),
    ).copy(log, i * 32768);
  }
  await writeFile(join(source, 'db', '000005.log'), log, { flag: 'wx' });
  return log.length;
}

// Opt-in Windows WebView2 probe. Never collect file names, file contents or
// IPC responses. The normal isolated desktop driver owns the output folder.
export async function verifyBedrockOpen(
  page: Page,
  root: string,
  variant: 'wal' | 'noise' = 'wal',
) {
  await mkdir(root, { recursive: true });
  const source = join(root, 'synthetic-source');
  const fixtureBytes =
    variant === 'noise'
      ? await noiseFixture(source)
      : (await writeLodFixture(source, true, 4096)).bytes;
  const probe = await page.evaluateHandle(() => {
    const original = window.fetch;
    const timings: { bytes: number; ms: number }[] = [];
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/world_db_stage')) return original.call(this, input, init);
      const body = init?.body;
      const bytes = body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? body.byteLength : 0;
      const start = performance.now();
      try {
        return await original.call(this, input, init);
      } finally {
        timings.push({ bytes, ms: performance.now() - start });
      }
    };
    return {
      timings,
      restore: () => {
        window.fetch = original;
      },
    };
  });
  try {
    const start = Date.now();
    await page.getByRole('button', { name: '浏览完整世界', exact: true }).click();
    await page.locator('[data-world-folder]').setInputFiles(source);
    const filesAt = Date.now();
    await expect(page.getByLabel('主世界地图', { exact: true })).toBeVisible({ timeout: 30000 });
    const visible = Date.now();
    const surface = page.locator('[data-surface-done]');
    await expect(surface).toHaveAttribute('data-first-map-ms', /\d+/);
    const mapMs = Date.now() - start;
    const frames = await probe.evaluate((v) => v.timings);
    const commit = frames.at(-1);
    if (!commit || frames.length < 3 || frames.some((f) => !f.bytes))
      throw Error('未观测到 WebView2 分段传输，不能据此评估导入');
    const metrics = {
      variant,
      fixtureBytes,
      mapMs,
      afterFilesMs: visible - filesAt,
      firstMapMs: Number(await surface.getAttribute('data-first-map-ms')),
      stageRequests: frames.length,
      stageBytes: frames.reduce((sum, f) => sum + f.bytes, 0),
      largestRequest: Math.max(...frames.map((f) => f.bytes)),
      stageBeforeCommitMs: frames.slice(0, -1).reduce((sum, f) => sum + f.ms, 0),
      commitMs: commit.ms,
    };
    console.log('BedrockOpen', JSON.stringify(metrics));
    await writeFile(join(root, 'bedrock-open.json'), JSON.stringify(metrics, null, 2));
    expect(metrics.largestRequest).toBeLessThanOrEqual(4 * 1024 * 1024 + 4096);
    expect(metrics.stageRequests).toBe(variant === 'noise' ? 10 : 16);
    if (variant === 'noise') expect(metrics.stageBytes).toBeGreaterThanOrEqual(fixtureBytes);
    else expect(metrics.stageBytes).toBeLessThan(fixtureBytes / 2);
    await page.getByRole('button', { name: '退出浏览', exact: true }).click();
  } finally {
    await probe.evaluate((v) => v.restore());
    await probe.dispose();
  }
}
