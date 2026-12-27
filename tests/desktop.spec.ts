import { decodeExtra, encodeExtra } from '../packages/client/src/archivox/extra';
import { chromium, expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve, basename, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readFile, unlink, rmdir, writeFile } from 'node:fs/promises';
import { structureFixture, regionFixture } from './voxel-inputs';
import { createSchematic, decodeSchematic, encodeSchematic } from '../packages/client/src/archivox';
import { textureArchive } from './material-inputs';
import { writeWorldFixture, writeDistrictFixture } from './world-browser-fixtures';
import { verifyGraphFlow } from './planning-graph-flow';
import { verifyFacadeFlow } from './facade-flow';
import { verifyCityFlow } from './city-flow';
import { verifyTownFlow } from './town-flow';
import { verifyPlanMcpFlow } from './plan-mcp-flow';
import { verifyMcpEntry } from './mcp-entry-flow';
import { verifyNatureFlow } from './nature-flow';
import { writeExtractionFixture } from './world-extraction-fixture';
import { verifyLiveWorld } from './editor-world-flow';
import { verifyLandmassWorld } from './editor-landmass-world';
import { verifyAuthorJourney } from './editor-author-journey';
import { verifyTwoWindows } from './editor-two-windows';
import { verifyEditorLodFlow } from './editor-lod-flow';
import { verifyWorldTrial } from './editor-world-trial';
import { verifyBedrockOpen } from './editor-bedrock-open';
import {
  verifySelectionJourney,
  verifyWorldSelection,
  verifySelectionRestart,
} from './selection-journey';
import { verifyEditorInteractions, verifyPanelReturn } from './editor-interaction-flow';
import { verifyDraftAndSync, verifyInterruptedDraft } from './editor-recovery-flow';
import { verifyRepairAndMotion } from './editor-repair-motion';
import { verifyCityExtent } from './editor-extent-flow';
import { verifyEditorLandscapeFlow, verifyEditorBridgeFlow } from './editor-landscape-flow';
import { verifyJointCityFlow } from './joint-city-flow';
import { verifyWorldLaunch } from './world-launch-flow';
import { verifyBedrockAssetFlow } from './bedrock-asset-flow';

test('editor productization · correct and transfer a Bedrock selection across worlds', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(200000);
  await withDesktop(info.outputPath('bedrock-library-profile'), (page) =>
    verifyBedrockAssetFlow(page, info.outputPath('bedrock-warehouse')),
  );
});

test('editor productization · nested ZIP city overview and exact return', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(175000);
  await withDesktop(info.outputPath('profile'), (page) =>
    verifyCityExtent(page, info.outputPath('measured')),
  );
});

test('editor productization · repair one brick and drag exact group in main view', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(120000);
  await withDesktop(info.outputPath('profile'), (page) => verifyRepairAndMotion(page));
});
test('editor productization · resume point annotations on the same unchanged source', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(170000);
  for (const phase of ['mark', 'restore'] as const)
    await withDesktop(info.outputPath('profile'), (page) =>
      verifySelectionRestart(page, info.outputPath('restart-world'), phase),
    );
});

test('editor productization · offline drafts across restarts and non-destructive version sync', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(200000);
  await verifyDraftAndSync(withDesktop, info.outputDir);
});

test('editor productization · two windows share terrain and selection history', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(185000);
  await withDesktop(info.outputPath('editor-profile'), (page) =>
    verifyTwoWindows(page, info.outputPath('two-windows')),
  );
});

test('editor productization · narrow viewport, keyboard, pointer focus and spectator', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await withDesktop(info.outputPath('profile'), (page) =>
    verifyEditorInteractions(page, info.outputPath('input')),
  );
  await withDesktop(info.outputPath('profile'), verifyPanelReturn);
});
for (const known of [false, true]) {
  test(
    'editor productization · cross-window building selection and groups ' +
      (known ? 'known air' : 'sparse pages'),
    async ({}, info) => {
      test.skip(process.platform !== 'win32', 'Windows desktop only');
      test.setTimeout(150000);
      await withDesktop(info.outputPath('profile'), (page) =>
        verifyWorldSelection(page, info.outputPath('cross-window-world'), known),
      );
    },
  );
}
test('editor productization · unified launcher, library and reconnect', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await withDesktop(info.outputPath('profile'), (page) =>
    verifyWorldLaunch(page, info.outputPath('source')),
  );
});

test('main MCP entry starts planning in an empty project and grants only the selected extraction input', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await withDesktop(info.outputPath('mcp-entry'), verifyMcpEntry);
});

test('P1-56 · joint town with MCP frames, replacement review and street alternatives', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(300000);
  await withDesktop(info.outputPath('joint-profile'), (page) =>
    verifyJointCityFlow(page, info.outputPath('joint-city.png')),
  );
});

test('editor productization · smart and manual selection with detached details', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(150000);
  await withDesktop(info.outputPath('profile'), (page) =>
    verifySelectionJourney(page, info.outputPath('selection')),
  );
});
test('editor productization · terrain, forest and existing streets', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(175000);
  await withDesktop(info.outputPath('profile'), (page) =>
    verifyEditorLandscapeFlow(page, info.outputPath('landscape')),
  );
});
test('editor productization · street thresholds and movable cross-river bridge', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(160000);
  await withDesktop(info.outputPath('profile'), (page) =>
    verifyEditorBridgeFlow(page, info.outputPath('waterway')),
  );
});

test('editor productization · interrupted draft and changed source with identical file metadata', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await verifyInterruptedDraft(withDesktop, info.outputPath('interrupted-draft'));
});

if (
  !process.env.CI &&
  (process.env.OWF_LOCAL_WORLD_TRIAL || process.env.OWF_TRIAL_SELFTEST === '1')
) {
  test('W04 · independent local world trial', async ({}, info) => {
    test.skip(process.platform !== 'win32', 'Windows desktop only');
    test.setTimeout(600000);
    await verifyWorldTrial(withDesktop, info.outputDir, process.env.OWF_LOCAL_WORLD_TRIAL);
  });
}

if (process.env.OWF_PROFILE_BEDROCK_OPEN === '1') {
  for (const kind of ['wal', 'noise'] as const)
    test('W04 · Bedrock open ' + kind, async ({}, info) => {
      test.skip(process.platform !== 'win32', 'Windows desktop only');
      test.setTimeout(180000);
      await withDesktop(info.outputPath('profile'), (page) =>
        verifyBedrockOpen(page, info.outputPath('bedrock-' + kind), kind),
      );
    });
}

test('editor productization · four LOD scenes and repeated jumps', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(300000);
  await withDesktop(info.outputPath('lod-profile'), (page) =>
    verifyEditorLodFlow(page, info.outputPath('lod-scenes')),
  );
});

for (const bedrock of [false, true])
  test('W10 · author journey ' + (bedrock ? 'Bedrock' : 'Java'), async ({}, info) => {
    test.skip(process.platform !== 'win32', 'Windows desktop only');
    test.setTimeout(300000);
    await withDesktop(info.outputPath('profile'), (page) =>
      verifyAuthorJourney(page, info.outputPath('journey'), bedrock),
    );
  });

for (const bedrock of [false, true])
  test(
    'editor productization · landmass saved world ' + (bedrock ? 'Bedrock' : 'Java'),
    async ({}, info) => {
      test.skip(process.platform !== 'win32', 'Windows desktop only');
      test.setTimeout(240000);
      await withDesktop(info.outputPath('profile'), (page) =>
        verifyLandmassWorld(page, info.outputPath('landmass'), bedrock),
      );
    },
  );

for (const bedrock of [false, true])
  test(
    'editor productization · live ' + (bedrock ? 'Bedrock' : 'Java') + ' journey',
    async ({}, info) => {
      test.skip(process.platform !== 'win32', 'Windows desktop only');
      test.setTimeout(125000);
      await withDesktop(info.outputPath('profile'), (page) =>
        verifyLiveWorld(page, info.outputPath('editable'), bedrock),
      );
    },
  );

// Select a fresh loopback port per launch. WebView2 does not consistently
// publish DevToolsActivePort on hosted Windows runners.
async function testPort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('Missing loopback port');
  return address.port;
}

async function withDesktop(
  profile: string,
  check: (page: Page, requestClose: () => void) => Promise<void>,
) {
  const port = await testPort();
  const endpoint = 'http://127.0.0.1:' + port;
  // A GitHub-hosted job already has a disposable Windows VM. Local and
  // self-hosted runs must never fall back to a foreground application.
  const hosted =
    process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
  const child = spawn(
    hosted
      ? resolve(process.env.CARGO_TARGET_DIR ?? 'target', 'release/openworldforge.exe')
      : 'powershell.exe',
    hosted
      ? []
      : [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-File',
          resolve('tools/desktop-tests/isolated-window.ps1'),
        ],
    {
      env: {
        ...process.env,
        WEBVIEW2_USER_DATA_FOLDER: profile,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          '--remote-debugging-port=' +
          port +
          ' --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling' +
          (!hosted && process.env.OWF_TEST_GPU === 'system'
            ? ''
            : ' --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader'),
      },
      windowsHide: true,
    },
  );
  const requestClose = () => {
    if (hosted) {
      if (!child.pid) throw Error('No editor process to close');
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-File',
          resolve('tools/desktop-tests/isolated-window.ps1'),
          '-CloseHosted',
          String(child.pid),
        ],
        { windowsHide: true },
      );
    } else child.stdin.write('close\n');
  };
  let startupError: Error | undefined;
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.stdout.resume();
  child.on('error', (err) => {
    startupError = err;
  });
  try {
    const ready = async () => {
      if (startupError) throw startupError;
      if (child.exitCode !== null) throw new Error('Desktop exited: ' + child.exitCode);
      return fetch(endpoint + '/json/version', {
        signal: AbortSignal.timeout(1000),
        redirect: 'error',
      })
        .then((response) => response.ok)
        .catch(() => false);
    };
    await expect
      .poll(ready, {
        timeout: 35000,
        message: 'WebView2 did not answer on its test-only loopback port.',
      })
      .toBe(true);
    const browser = await chromium.connectOverCDP(endpoint);
    try {
      const context = browser.contexts()[0]!;
      const page = context.pages()[0] ?? (await context.waitForEvent('page'));
      page.on('console', (entry) => {
        if (entry.type() === 'error') console.error('WebView2:', entry.text().slice(0, 300));
      });
      await expect(page.locator('[data-source=desktop]')).toHaveText('Rust 引擎已连接');
      await expect(page.getByText('浏览器模拟数据')).toHaveCount(0);
      await expect(page.locator('canvas')).toBeVisible();
      if (!hosted && process.env.OWF_TEST_GPU === 'system') {
        const renderer = await page.locator('canvas').evaluate((el) => {
          const gl = (el as HTMLCanvasElement).getContext('webgl2');
          const info = gl?.getExtension('WEBGL_debug_renderer_info');
          return gl && info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unreported';
        });
        console.log('WebView2 GL renderer', renderer);
      }
      await check(page, requestClose);
      // Keep the renderer attached until the native close handler has answered.
      // Close only this test window normally so WebView2 can flush its profile.
      if (child.pid && child.exitCode === null) {
        requestClose();
        await expect.poll(() => child.exitCode, { timeout: 8000 }).not.toBeNull();
        expect(child.exitCode).toBe(0);
      }
    } finally {
      if (browser.isConnected()) await browser.close();
    }
  } finally {
    // EOF also cleans up the exact child owned by the launcher if an assertion threw.
    if (child.pid && child.exitCode === null) {
      const closed = once(child, 'close');
      if (hosted) child.kill();
      else child.stdin.end();
      await closed;
    }
  }
}

test('Tauri IPC and dock restore', async ({}, testInfo) => {
  test.skip(process.platform !== 'win32', 'Windows desktop smoke test');
  test.setTimeout(110000);
  const profile = testInfo.outputPath('wv');
  await withDesktop(profile, async (page) => {
    await page.screenshot({ path: testInfo.outputPath('desktop.png') });
    const before = await page.locator('canvas').screenshot();
    await page.getByLabel('切换视角').selectOption('front');
    expect((await page.locator('canvas').screenshot()).equals(before)).toBe(false);
    await page.getByLabel('切换视角').selectOption('perspective');
    const canvas = page.locator('canvas');
    const bounds = (await canvas.boundingBox())!;
    const viewport = page.getByRole('region', { name: '三维视口' });
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    // Compare the model, outside the compass and changing flight hints.
    const shot = () => page.screenshot({ clip: { x: x - 96, y: y - 96, width: 192, height: 192 } });
    await page.mouse.move(x, y);
    const initial = await shot();
    // Native WebView2 can lose the first capture as the new window gains focus.
    // Retry only an interrupted gesture, never an unchanged render.
    await expect
      .poll(
        async () => {
          await page.mouse.down({ button: 'right' });
          try {
            await page.keyboard.down('w');
            return await viewport.evaluate(async (el) => {
              for (let n = 0; n < 5; n++) {
                await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
                if (el.getAttribute('data-flight') !== 'true') return false;
              }
              return true;
            });
          } finally {
            await page.keyboard.up('w');
            await page.mouse.up({ button: 'right' });
          }
        },
        { message: 'Right-button flight should hold capture across movement frames' },
      )
      .toBe(true);
    await expect(viewport).toHaveAttribute('data-flight', 'false');
    expect((await shot()).equals(initial)).toBe(false);
    await page.keyboard.press('Shift+1');
    await page.keyboard.press('Home');
    await expect(page.getByLabel('切换视角')).toHaveValue('iso');
    await page.keyboard.press('1');
    await expect(page.getByLabel('切换视角')).toHaveValue('perspective');
    await page.getByRole('button', { name: '池塘', exact: true }).click();
    await expect(page.getByRole('region', { name: '细节' })).toContainText('池塘');
    await page.getByRole('button', { name: '隐藏池塘' }).click();
    await expect(page.getByText('6 / 7 部件可见')).toBeVisible();
    await page.getByRole('button', { name: '窗口', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: '停靠左侧' }).click();
    const left = page.getByRole('separator', { name: '左栏宽度' });
    await left.press('Home');
    await expect(left).toHaveAttribute('aria-valuenow', '276');
    await expect(page.getByRole('region', { name: '细节' })).toContainText('池塘');
    await expect(page.getByText('6 / 7 部件可见')).toBeVisible();
  });
  await withDesktop(profile, async (page) => {
    const left = page.getByRole('separator', { name: '左栏宽度' });
    await expect(left).toHaveAttribute('aria-valuenow', '276');
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    await page.getByLabel('切换视角').selectOption('perspective');
    await page.mouse.move(8, 62);
    await page.screenshot({ path: testInfo.outputPath('navigation.png') });
    if (await page.evaluate(() => window.innerWidth >= 990)) {
      await page.getByRole('button', { name: '窗口', exact: true }).click();
      await page.getByRole('menuitemcheckbox', { name: '两侧分栏' }).click();
      await expect(page.getByRole('separator', { name: '右栏宽度' })).toBeVisible();
      await page.mouse.move(10, 65);
      await page.screenshot({ path: testInfo.outputPath('workspace.png') });
    }
    const picker = page.getByLabel('选择世界文件');
    const canvas = page.locator('canvas');
    const details = page.getByRole('region', { name: '方块细节' });
    const send = (name: string, buffer: Buffer) =>
      picker.setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '打开世界', exact: true }).click();
    await page.getByRole('button', { name: '打开工程、结构或区域', exact: true }).click();
    await (
      await chooser
    ).setFiles({
      name: 'oak.mcstructure',
      mimeType: 'application/octet-stream',
      buffer: structureFixture(),
    });
    await expect(page.getByText('3 个方块', { exact: true })).toBeVisible();
    await canvas.click();
    await expect(details).toContainText('minecraft:oak_log');
    await expect(details).toContainText('0, 7, -1');
    await expect(details).toContainText('"y"');
    await send('cut.mcstructure', structureFixture().subarray(0, 50));
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(details).toContainText('minecraft:oak_log');
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await send('r.-1.0.mca', regionFixture());
    await expect(page.getByText('256 个方块', { exact: true })).toBeVisible();
    await expect(page.getByLabel('中心区块')).toHaveValue('31');
    await canvas.click();
    await expect(details).toContainText('minecraft:stone');
    await expect(details).toContainText('-13');
    await page.getByRole('button', { name: '帮助', exact: true }).click();
    await page.getByRole('menuitem', { name: '体素示例 · 石门遗址' }).click();
    await expect(page.getByText('260 个方块', { exact: true })).toBeVisible();
    await page.getByLabel('结束高度').fill('62');
    await page.getByRole('button', { name: '应用', exact: true }).click();
    await expect(page.getByText('117 个方块', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '显示全部高度' }).click();
    await expect(page.getByText('260 个方块', { exact: true })).toBeVisible();
    await page.getByLabel('切换视角').selectOption('top');
    await canvas.click();
    await expect(details).toContainText('0, 71, 0');
    const packs = page.getByRole('button', { name: '资源包', exact: true });
    await packs.click();
    const importPack = page.getByLabel('选择资源包文件');
    await expect(page.getByRole('button', { name: '导入资源包' })).toBeEnabled();
    await importPack.setInputFiles({
      name: 'test.mcpack',
      mimeType: 'application/zip',
      buffer: textureArchive('textures/blocks/stonebrick.png', 1),
    });
    await expect(page.locator('.texture-source')).toContainText('test.mcpack');
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await expect(details).toContainText('0, 71, 0');
    await expect(details.locator('img.block-swatch')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('voxel.png') });
    await page.getByRole('button', { name: '返回小屋' }).click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  });
});

test('draw a box, preview, cancel, commit, undo, redo and reopen an independent file', async ({}, testInfo) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(testInfo.outputPath('edit'), async (page) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (e) => {
      if (e.type() === 'error') errors.push(e.text().slice(0, 240));
    });
    await button('帮助').click();
    await page.getByRole('menuitem', { name: '体素示例 · 石门遗址' }).click();
    await expect(button('框选')).toBeVisible();
    await page.getByLabel('切换视角').selectOption('top');
    await button('坐标框选').click();
    const canvas = page.locator('canvas');
    const rect = (await canvas.boundingBox())!;
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2;
    const cell =
      rect.height /
      (2 * Math.max(13.4, (16.6 * rect.height) / rect.width) * (Math.hypot(13, 10, 9) / 23));
    await page.mouse.move(x - 2 * cell, y);
    await page.mouse.down();
    await page.mouse.move(x + 2 * cell, y, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByLabel('起点X')).toHaveValue('-2');
    await expect(page.getByLabel('终点X')).toHaveValue('2');
    await expect(page.getByText('5 × 1 × 1 格')).toBeVisible();
    const brush = page.getByLabel('编辑材质');
    await brush.selectOption({ label: '玻璃' });
    await button('预览').click();
    await expect(page.getByText('预览 · 5 格')).toBeVisible();
    await expect(button('另存工程')).toBeDisabled();
    await button('取消预览').click();
    await expect(button('撤销')).toBeDisabled();
    await expect(brush).toBeVisible();
    await brush.selectOption({ label: '橡木楼梯 · 北' });
    await button('预览').click();
    await button('应用修改').click();
    await expect(button('撤销')).toBeEnabled();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await button('撤销').click();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await button('重做').click();
    await expect(page.getByText('未保存 · r3')).toBeVisible();
    await button('选择').click();
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:oak_stairs');
    await page.getByLabel('切换视角').selectOption('perspective');
    await page.screenshot({ path: testInfo.outputPath('stairs.png') });
    await button('另存工程').click();
    const saved = await page.locator('.saved-path').innerText();
    expect(saved).toMatch(/OpenWorldForge[\\/]Projects[\\/]world-\d+\.owfedit$/);
    const data = await readFile(saved);
    expect(data.subarray(0, 4).toString()).toBe('OWE1');
    await button('关闭').click();
    await button('返回小屋').click();
    await page.locator('input[aria-label="选择世界文件"]').setInputFiles(saved);
    await expect(page.getByText('工作副本 · r3')).toBeVisible();
    await page.getByLabel('切换视角').selectOption('top');
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:oak_stairs');
    await expect(button('撤销')).toBeEnabled();
    if ((await readFile(saved)).equals(data)) await unlink(saved);
    expect(errors).toEqual([]);
  });
});
test('edit imported Bedrock and negative Y Java cells, enforce protection and known bounds', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(100000);
  await withDesktop(info.outputPath('native-edits'), async (page) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const input = page.locator('input[aria-label="选择世界文件"]');
    const open = (name: string, buffer: Buffer) =>
      input.setInputFiles({ name, buffer, mimeType: 'application/octet-stream' });
    const canvas = page.locator('canvas');
    await open('oak.mcstructure', structureFixture());
    await expect(page.getByText('3 个方块', { exact: true })).toBeVisible();
    await page.getByLabel('切换视角').selectOption('top');
    await canvas.click();
    await button('锁定选区').click();
    await expect(button('解除保护')).toBeEnabled();
    await button('预览删除').click();
    await expect(page.getByRole('alert')).toContainText('受保护');
    await button('关闭').click();
    await button('解除保护').click();
    await expect(button('锁定选区')).toBeEnabled();
    const end = page.getByLabel('终点X');
    await end.fill('2');
    await end.blur();
    await button('预览删除').click();
    await expect(page.getByRole('alert')).toContainText('未载入');
    await button('关闭').click();
    await end.fill('0');
    await end.blur();
    await page.getByLabel('编辑材质').selectOption({ label: '淡蓝玻璃' });
    await button('预览').click();
    await button('应用修改').click();
    await expect(page.getByText('未保存 · r3')).toBeVisible();
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:light_blue_stained_glass');
    await page.getByLabel('切换视角').selectOption('perspective');
    await page.screenshot({ path: info.outputPath('glass.png') });
    await expect(page.getByText('已保留本机草稿', { exact: true })).toBeVisible();
    await expect(page.getByText('未保存 · r3')).toBeVisible();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await open('r.-1.0.mca', regionFixture());
    await expect(page.getByText('256 个方块', { exact: true })).toBeVisible();
    await page.getByLabel('切换视角').selectOption('top');
    await canvas.click();
    await page.getByLabel('编辑材质').selectOption({ label: '圆石' });
    await page.getByLabel('编辑方式').selectOption('place');
    await button('预览').click();
    await button('应用修改').click();
    await expect(page.getByText('257 个方块', { exact: true })).toBeVisible();
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:cobblestone');
    await expect(page.getByRole('region', { name: '方块细节' })).toContainText('-12');
    await button('撤销').click();
    await expect(page.getByText('256 个方块', { exact: true })).toBeVisible();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await button('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  });
});
test('selection tools preserve the clipboard, transform, array and flood as undoable edits', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(130000);
  await withDesktop(info.outputPath('tools'), async (page) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const set = async (name: string, n: number) => {
      await field(name).fill(String(n));
      await field(name).blur();
    };
    const preview = async (n: number) => {
      await button('预览').click();
      await expect(page.getByText('预览 · ' + n + ' 格')).toBeVisible();
    };
    const apply = async (revision: number) => {
      await button('应用修改').click();
      await expect(page.getByText('未保存 · r' + revision, { exact: true })).toBeVisible();
    };
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await button('帮助').click();
    await page.getByRole('menuitem', { name: '体素示例 · 石门遗址' }).click();
    await expect(button('框选')).toBeVisible();
    await field('切换视角').selectOption('top');
    const canvas = page.locator('canvas');
    await canvas.click();
    await set('起点X', -2);
    await set('终点X', 2);
    await canvas.focus();
    await page.keyboard.press('Control+c');
    await expect(page.getByText('已复制 5 × 1 × 1', { exact: true })).toBeVisible();
    await expect(button('撤销')).toBeDisabled();
    await canvas.click();
    await page.keyboard.press('Control+v');
    await expect(page.getByText('预览 · 2 格')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(field('目标X')).toHaveValue('0');
    // Cancel in the first DOM turn after a paste. No sleeps or focus changes
    // between the preview becoming available and this keyboard event.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const preview = document.querySelector('.confirm-edit');
        if (!preview) return;
        observer.disconnect();
        preview.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
        document.documentElement.dataset.rapidCancel = 'sent';
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await page.keyboard.press('Control+v');
    await expect(page.locator('html')).toHaveAttribute('data-rapid-cancel', 'sent');
    await expect(field('目标X')).toHaveValue('0');
    await expect(button('撤销')).toBeDisabled();
    await set('目标X', -1);
    await set('目标Y', 72);
    await set('目标Z', -2);
    await button('镜像 X').click();
    await field('旋转角度').selectOption('90');
    await page.getByLabel('仅填空位').check();
    await preview(5);
    await apply(1);
    const mode = field('编辑方式');
    await mode.selectOption('move');
    await expect(field('起点Z')).toHaveValue('-2');
    await expect(field('终点Z')).toHaveValue('2');
    await set('位移X', 0);
    await set('位移Z', 1);
    await preview(2);
    await button('取消预览').click();
    await expect(field('起点Z')).toHaveValue('-2');
    await preview(2);
    await apply(2);
    await mode.selectOption('transform');
    await button('镜像 Z').click();
    await preview(8);
    await apply(3);
    await mode.selectOption('array');
    await set('步距X', 0);
    await set('步距Z', 2);
    await expect(field('新增副本数')).toHaveValue('2');
    await field('切换视角').selectOption('perspective');
    await preview(10);
    await page.screenshot({ path: info.outputPath('array.png') });
    await apply(4);
    await mode.selectOption('flood');
    await field('编辑材质').selectOption({ label: '淡蓝玻璃' });
    await field('填充连通性').selectOption('26');
    await page.getByLabel('触边拒绝').check();
    await button('预览').click();
    await expect(page.getByRole('alert')).toContainText('触及选区边界');
    await button('关闭').click();
    await page.getByLabel('触边拒绝').uncheck();
    await preview(5);
    await apply(5);
    await page.screenshot({ path: info.outputPath('flood.png') });
    await button('另存工程').click();
    const path = await page.locator('.saved-path').innerText();
    expect(path).toMatch(/OpenWorldForge[\\/]Projects[\\/]world-\d+\.owfedit$/);
    const data = await readFile(path);
    expect(data.subarray(0, 4).toString()).toBe('OWE1');
    expect(
      JSON.parse(data.subarray(9).toString()).steps.map(
        (s: { writes: unknown[] }) => s.writes.length,
      ),
    ).toEqual([5, 2, 8, 10, 5]);
    await button('关闭').click();
    await button('返回小屋').click();
    await page.locator('input[aria-label="选择世界文件"]').setInputFiles(path);
    await expect(page.getByText('工作副本 · r5')).toBeVisible();
    if ((await readFile(path)).equals(data)) await unlink(path);
    await button('撤销').click();
    await expect(page.getByText('未保存 · r6')).toBeVisible();
    await expect(
      page.locator('.material-row').filter({ hasText: 'light_blue_stained_glass' }),
    ).toHaveCount(0);
    await button('重做').click();
    await expect(
      page.locator('.material-row').filter({ hasText: 'light_blue_stained_glass' }),
    ).toContainText('5');
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await button('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
test('export a separate verified mcstructure from a saved tool edit', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('structure'), async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    const open = page.locator('input[aria-label="选择世界文件"]');
    const send = (buffer: Buffer) =>
      open.setInputFiles({
        name: 'sample.mcstructure',
        buffer,
        mimeType: 'application/octet-stream',
      });
    const canvas = page.locator('canvas');
    const pathFromDialog = async () => {
      const file = await page.locator('.saved-path').innerText();
      await btn('关闭').click();
      return file;
    };
    const original = structureFixture(18100737);
    await send(original);
    await expect(btn('导出结构')).toBeEnabled();
    await canvas.click();
    await page.getByLabel('编辑方式').selectOption('flood');
    await page.getByLabel('编辑材质').selectOption({ label: '玻璃' });
    await btn('预览').click();
    await expect(btn('应用修改')).toBeVisible();
    await expect(btn('导出结构')).toBeDisabled();
    await btn('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await btn('另存工程').click();
    const project = await pathFromDialog();
    expect(project).toMatch(/OpenWorldForge[\\/]Projects[\\/]world-\d+\.owfedit$/);
    const archive = await readFile(project);
    expect(archive.subarray(8, 8 + original.length).equals(original)).toBe(true);
    await btn('返回小屋').click();
    await open.setInputFiles(project);
    await expect(page.getByText('工作副本 · r1')).toBeVisible();
    await btn('导出结构').click();
    await expect(page.getByText(/已回读验证 · 1 格净修改/)).toBeVisible();
    const file = await pathFromDialog();
    expect(file).toMatch(/OpenWorldForge[\\/]Exports[\\/]structure-\d+\.mcstructure$/);
    const output = await readFile(file);
    expect(output[0]).toBe(10);
    expect(output.includes(Buffer.from('minecraft:glass'))).toBe(true);
    await btn('返回小屋').click();
    await open.setInputFiles(file);
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:glass');
    await page.getByLabel('编辑材质').selectOption({ label: '橡木楼梯 · 北' });
    await btn('预览').click();
    await btn('应用修改').click();
    await btn('导出结构').click();
    await expect(page.getByRole('alert')).toContainText('minecraft:oak_stairs');
    await btn('关闭').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    if ((await readFile(file)).equals(output)) await unlink(file);
    if ((await readFile(project)).equals(archive)) await unlink(project);
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await btn('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  });
});
test('use Archivox to open, edit, save, reopen and export a Sponge blueprint', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  const wood = 'minecraft:oak_log[axis=y]';
  const source = await encodeSchematic(
    { ...createSchematic({ width: 3, height: 1, length: 1 }, 3700), offset: [-17, 70, -3] },
    [0, 1, 2].map((x) => ({ x, y: 0, z: 0, state: wood })),
  );
  await withDesktop(info.outputPath('sponge'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const picker = page.locator('input[aria-label="选择世界文件"]');
    const canvas = page.locator('canvas');
    const dialogPath = async () => {
      const path = await page.locator('.saved-path').innerText();
      expect(path).toMatch(
        /OpenWorldForge[\\/](Projects|Exports)[\\/](world|blueprint)-\d+\.(owfedit|schem)$/,
      );
      await b('关闭').click();
      return path;
    };
    await picker.setInputFiles({
      name: 'arch.schem',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(source),
    });
    await expect(page.getByText('Java · Sponge 蓝图')).toBeVisible();
    await expect(page.getByText('Sponge v3 · Java 3700')).toBeVisible();
    await expect(b('导出结构')).toHaveCount(0);
    await page.getByLabel('切换视角').selectOption('top');
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:oak_log');
    await expect(page.getByText('-16, 70, -3', { exact: true })).toBeVisible();
    await page.getByLabel('编辑材质').selectOption({ label: '橡木楼梯 · 东' });
    await b('预览').click();
    await expect(b('应用修改')).toBeVisible();
    await expect(b('导出蓝图')).toBeDisabled();
    await b('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await b('另存工程').click();
    const project = await dialogPath();
    const archive = await readFile(project);
    expect(archive.readUInt32LE(4)).toBe(source.length);
    expect(archive.subarray(8, 8 + source.length).equals(source)).toBe(true);
    await b('返回小屋').click();
    await picker.setInputFiles(project);
    await expect(page.getByText('工作副本 · r1')).toBeVisible();
    if ((await readFile(project)).equals(archive)) await unlink(project);
    await b('撤销').click();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await b('重做').click();
    await expect(page.getByText('未保存 · r3')).toBeVisible();
    await b('导出蓝图').click();
    await expect(page.getByText('Java 蓝图已导出')).toBeVisible();
    const file = await dialogPath();
    const output = await readFile(file);
    const result = await decodeSchematic(new Uint8Array(output));
    expect(result.offset).toEqual([-17, 70, -3]);
    expect(result.dataVersion).toBe(3700);
    expect(result.blocks.map((b) => b.state)).toEqual([
      wood,
      'minecraft:oak_stairs[facing=east,half=bottom,shape=straight]',
      wood,
    ]);
    await expect(page.getByText('未保存 · r3')).toBeVisible();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b('返回小屋').click();
    await picker.setInputFiles(file);
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:oak_stairs');
    await expect(page.locator('.block-swatch').first()).toBeVisible();
    await page.screenshot({ path: info.outputPath('sponge.png') });
    if ((await readFile(file)).equals(output)) await unlink(file);
    await picker.setInputFiles({
      name: 'broken.schem',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(source.subarray(0, 18)),
    });
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('.state-title')).toContainText('minecraft:oak_stairs');
  });
});
for (const format of ['nbt', 'litematic'] as const) {
  test('desktop same-format edit and project replay for ' + format, async ({}, info) => {
    test.skip(process.platform !== 'win32', 'Windows desktop only');
    test.setTimeout(95000);
    const state = 'minecraft:oak_log[axis=y]';
    const source = await encodeExtra(
      format,
      createSchematic({ width: 3, height: 1, length: 1 }, 3465),
      [0, 1, 2].map((x) => ({ x, y: 0, z: 0, state })),
    );
    await withDesktop(info.outputPath(format), async (page) => {
      const picker = page.locator('input[aria-label="选择世界文件"]');
      const b = (name: string) => page.getByRole('button', { name, exact: true });
      const path = async () => {
        const status = page.locator('.saved-path').or(page.getByRole('alert'));
        await expect(status).toBeVisible();
        if (await page.getByRole('alert').count()) throw new Error(await status.innerText());
        const file = await status.innerText();
        expect(file).toMatch(
          /OpenWorldForge[\\/](Projects|Exports)[\\/](world|blueprint)-\d+\.(owfedit|litematic|nbt)$/,
        );
        await b('关闭').click();
        return file;
      };
      await picker.setInputFiles({
        name: 'three.' + format,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(source.bytes),
      });
      await expect(
        page.getByText(format === 'nbt' ? 'Java · 结构模板' : 'Java · Litematica', { exact: true }),
      ).toBeVisible();
      await page.locator('canvas').click();
      await page.getByLabel('编辑材质').selectOption({ label: '玻璃' });
      await b('预览').click();
      await b('应用修改').click();
      await expect(page.getByText('未保存 · r1')).toBeVisible();
      await b('另存工程').click();
      const project = await path(),
        data = await readFile(project);
      expect(data.subarray(13, 13 + source.bytes.length).equals(source.bytes)).toBe(true);
      await b('返回小屋').click();
      await picker.setInputFiles(project);
      await expect(page.getByText('工作副本 · r1')).toBeVisible();
      if ((await readFile(project)).equals(data)) await unlink(project);
      await b('导出蓝图').click();
      const file = await path(),
        out = await readFile(file);
      expect(file.endsWith('.' + format)).toBe(true);
      expect((await decodeExtra(format, new Uint8Array(out))).blocks.map((v) => v.state)).toEqual([
        state,
        'minecraft:glass',
        state,
      ]);
      await b('返回小屋').click();
      await picker.setInputFiles(file);
      await expect(page.getByText('工作副本 · r0')).toBeVisible();
      await page.locator('canvas').click();
      await expect(page.locator('.state-title')).toContainText('minecraft:glass');
      if ((await readFile(file)).equals(out)) await unlink(file);
    });
  });
}

test('bridge placement preserves water and skipped cells through OWE1 and both exports', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  const slab = 'minecraft:oak_slab[type=top,waterlogged=true]';
  const log = 'minecraft:oak_log[axis=z]';
  const blueprint = async (states: string[]) =>
    Buffer.from(
      await encodeSchematic(
        { ...createSchematic({ width: 3, height: 1, length: 1 }, 3465), offset: [-12, 5, 7] },
        states.map((state, x) => ({ x, y: 0, z: 0, state })),
      ),
    );
  const input = (name: string, buffer: Buffer) => ({
    name,
    buffer,
    mimeType: 'application/octet-stream',
  });
  await withDesktop(info.outputPath('bridge'), async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    const world = page.getByLabel('选择世界文件');
    const asset = page.getByLabel('选择蓝图素材文件');
    const panel = page.getByLabel('素材导入与放置', { exact: true });
    const saved = async (label: string) => {
      await btn(label).click();
      const file = await page.locator('.saved-path').innerText();
      expect(file).toMatch(
        /OpenWorldForge[\\/](Projects|Exports)[\\/](world|structure|blueprint)-\d+\.(owfedit|mcstructure|schem)$/,
      );
      await btn('关闭').click();
      return { file, data: await readFile(file) };
    };
    await world.setInputFiles(input('glass.mcstructure', structureFixture(18087969, 'glass')));
    await expect(btn('导出结构')).toBeEnabled();
    await asset.setInputFiles(
      input('mixed.schem', await blueprint([slab, log, 'example:unknown'])),
    );
    await expect(panel).toContainText('Java → 基岩');
    await panel.getByLabel('仅填空位').uncheck();
    await btn('预览放置').click();
    await expect(page.getByRole('alert')).toContainText('严格模式拒绝');
    await btn('关闭').click();
    await expect(btn('应用修改')).toHaveCount(0);
    await panel.getByLabel(/仅放置可靠部分/).check();
    await btn('预览放置').click();
    await expect(panel.locator('.placement-stats')).toContainText('替换 2');
    await expect(panel.locator('.placement-stats')).toContainText('跳过 1');
    await btn('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await btn('移除素材 mixed.schem').click();
    await expect(panel).toContainText('0 / 16');
    await btn('撤销').click();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await btn('重做').click();
    await expect(page.getByText('未保存 · r3')).toBeVisible();
    const project = await saved('另存工程');
    await btn('返回小屋').click();
    await world.setInputFiles(project.file);
    await expect(page.getByText('工作副本 · r3')).toBeVisible();
    const structure = await saved('导出结构');
    await btn('返回小屋').click();
    await world.setInputFiles(
      input('target.schem', await blueprint(Array(3).fill('minecraft:stone'))),
    );
    await expect(btn('导出蓝图')).toBeEnabled();
    await asset.setInputFiles(structure.file);
    await expect(panel).toContainText('基岩 → Java');
    await panel.getByLabel('仅填空位').uncheck();
    await expect(panel.getByLabel(/仅放置可靠部分/)).not.toBeChecked();
    await btn('预览放置').click();
    await expect(panel.locator('.placement-stats')).toContainText('替换 3');
    await btn('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    const output = await saved('导出蓝图');
    const result = await decodeSchematic(new Uint8Array(output.data));
    expect(result.offset).toEqual([-12, 5, 7]);
    expect(result.blocks.map((b) => b.state)).toEqual([slab, log, 'minecraft:glass']);
    // Exporting a blueprint leaves the test workspace dirty.
    page.once('dialog', async (dialog) => {
      await dialog.accept();
    });
    await btn('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    for (const { file, data } of [output, structure, project]) {
      if ((await readFile(file)).equals(data)) await unlink(file);
    }
  });
});

test('block entity migration preserves chest items and sign text and blocks unsafe payloads', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  const leInt = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeInt32LE(n);
    return b;
  };
  const leStr = (s: string) => {
    const data = Buffer.from(s);
    const len = Buffer.alloc(2);
    len.writeUInt16LE(data.length);
    return Buffer.concat([len, data]);
  };
  const tag = (kind: number, name: string, ...parts: Buffer[]) =>
    Buffer.concat([Buffer.from([kind]), leStr(name), ...parts]);
  const end = Buffer.from([0]);
  const list = (kind: number, ...items: Buffer[]) =>
    Buffer.concat([Buffer.from([kind]), leInt(items.length), ...items]);
  const makeBedrock = (paletteItems: Buffer[], posData: Buffer[], origin = [0, 0, 0]) =>
    tag(
      10,
      '',
      tag(3, 'format_version', leInt(1)),
      tag(9, 'size', list(3, leInt(paletteItems.length), leInt(1), leInt(1))),
      tag(9, 'structure_world_origin', list(3, ...origin.map(leInt))),
      tag(
        10,
        'structure',
        tag(
          9,
          'block_indices',
          list(
            9,
            list(3, ...paletteItems.map((_, i) => leInt(i))),
            list(3, ...paletteItems.map(() => leInt(-1))),
          ),
        ),
        tag(
          10,
          'palette',
          tag(
            10,
            'default',
            tag(9, 'block_palette', list(10, ...paletteItems)),
            ...(posData.length ? [tag(10, 'block_position_data', ...posData, end)] : []),
            end,
          ),
          end,
        ),
        end,
      ),
      end,
    );
  const palEntry = (name: string, states: Buffer[] = []) =>
    Buffer.concat([
      tag(8, 'name', leStr(name)),
      tag(10, 'states', ...states, end),
      tag(3, 'version', leInt(18087969)),
      end,
    ]);
  const assetBytes = makeBedrock(
    [
      palEntry('minecraft:chest', [tag(3, 'facing_direction', leInt(2))]),
      palEntry('minecraft:standing_sign', [tag(3, 'ground_sign_direction', leInt(0))]),
    ],
    [
      tag(
        10,
        '0',
        tag(
          10,
          'block_entity_data',
          tag(8, 'id', leStr('Chest')),
          tag(3, 'x', leInt(0)),
          tag(3, 'y', leInt(0)),
          tag(3, 'z', leInt(0)),
          tag(8, 'CustomName', leStr('桌面箱')),
          tag(
            9,
            'Items',
            list(
              10,
              Buffer.concat([
                tag(1, 'Slot', Buffer.from([1])),
                tag(8, 'Name', leStr('minecraft:diamond')),
                tag(1, 'Count', Buffer.from([6])),
                tag(2, 'Damage', Buffer.from([0, 0])),
                end,
              ]),
            ),
          ),
          end,
        ),
        end,
      ),
      tag(
        10,
        '1',
        tag(
          10,
          'block_entity_data',
          tag(8, 'id', leStr('Sign')),
          tag(3, 'x', leInt(1)),
          tag(3, 'y', leInt(0)),
          tag(3, 'z', leInt(0)),
          tag(10, 'FrontText', tag(8, 'Text', leStr('桌面告示\n"引号" 🧱')), end),
          end,
        ),
        end,
      ),
    ],
  );
  const cmdBytes = makeBedrock(
    [palEntry('minecraft:command_block')],
    [
      tag(
        10,
        '0',
        tag(
          10,
          'block_entity_data',
          tag(8, 'id', leStr('CommandBlock')),
          tag(8, 'Command', leStr('say unsafe')),
          end,
        ),
        end,
      ),
    ],
  );
  const targetBytes = makeBedrock(
    [palEntry('minecraft:air'), palEntry('minecraft:air')],
    [],
    [-17, 7, -3],
  );
  const input = (name: string, buffer: Buffer) => ({
    name,
    buffer,
    mimeType: 'application/octet-stream',
  });
  await withDesktop(info.outputPath('entities'), async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    const world = page.getByLabel('选择世界文件');
    const asset = page.getByLabel('选择蓝图素材文件');
    const panel = page.getByLabel('素材导入与放置', { exact: true });
    const saved = async (label: string) => {
      await btn(label).click();
      const file = await page.locator('.saved-path').innerText();
      expect(file).toMatch(
        /OpenWorldForge[\\/](Projects|Exports)[\\/](world|structure)-\d+\.(owfedit|mcstructure)$/,
      );
      await btn('关闭').click();
      return { file, data: await readFile(file) };
    };
    await world.setInputFiles(input('target.mcstructure', targetBytes));
    await expect(btn('导出结构')).toBeEnabled();
    await asset.setInputFiles(input('ent.mcstructure', assetBytes));
    await btn('预览放置').click();
    const details = panel.getByLabel('方块实体迁移详情');
    await expect(details).toContainText('实体可迁移 2');
    await details.locator('summary').click();
    await expect(details).toContainText('目标 -17,7,-3');
    await expect(details).toContainText('#1 minecraft:diamond×6');
    await expect(details).toContainText('桌面告示 / "引号" 🧱');
    await btn('应用修改').click();
    await btn('移除素材 ent.mcstructure').click();
    await btn('撤销').click();
    await btn('重做').click();
    const project = await saved('另存工程');
    await btn('返回小屋').click();
    await world.setInputFiles(project.file);
    await expect(page.getByText('工作副本 · r3')).toBeVisible();
    const exported = await saved('导出结构');
    expect(exported.data.includes(tag(8, 'CustomName', leStr('桌面箱')))).toBe(true);
    expect(exported.data.includes(tag(8, 'Text', leStr('桌面告示\n"引号" 🧱')))).toBe(true);
    for (const x of [-17, -16]) expect(exported.data.includes(tag(3, 'x', leInt(x)))).toBe(true);
    // Parse the exported file as a new asset. The saved source's strings alone
    // cannot prove that the migrated inventory and sign stayed on the right cells.
    await btn('返回小屋').click();
    await world.setInputFiles(input('fresh.mcstructure', targetBytes));
    await expect(btn('导出结构')).toBeEnabled();
    await asset.setInputFiles(exported.file);
    await btn('预览放置').click();
    await details.locator('summary').click();
    const rows = details.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    const chest = rows.filter({ hasText: '桌面箱' });
    await expect(chest).toContainText('目标 -17,7,-3');
    await expect(chest).toContainText('#1 minecraft:diamond×6');
    const sign = rows.filter({ hasText: '桌面告示' });
    await expect(sign).toContainText('目标 -16,7,-3');
    await expect(sign).toContainText('桌面告示 / "引号" 🧱');
    await btn('取消预览').click();
    await expect(btn('预览放置')).toBeEnabled();

    // CommandBlock is hard-blocked even when allow_partial is checked.
    await asset.setInputFiles(input('cmd.mcstructure', cmdBytes));
    await panel.getByLabel(/仅放置可靠部分/).check();
    await btn('预览放置').click();
    await expect(page.getByRole('alert')).toContainText('安全拒绝');
    await btn('关闭').click();
    for (const { file, data } of [exported, project]) {
      if ((await readFile(file)).equals(data)) await unlink(file);
    }
  });
});

test('local asset library persists across desktop restarts in one profile and places into another project', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(140000);
  const profile = info.outputPath('library-profile');
  const assetBytes = Buffer.from(
    await encodeSchematic(createSchematic({ width: 2, height: 1, length: 1 }, 3465), [
      { x: 0, y: 0, z: 0, state: 'minecraft:stone_bricks' },
    ]),
  );
  const targetA = Buffer.from(
    await encodeSchematic(createSchematic({ width: 1, height: 1, length: 1 }, 3465), [
      { x: 0, y: 0, z: 0, state: 'minecraft:stone' },
    ]),
  );
  const targetB = Buffer.from(
    await encodeSchematic(createSchematic({ width: 3, height: 2, length: 3 }, 3465), [
      { x: 1, y: 0, z: 1, state: 'minecraft:stone' },
      { x: 0, y: 0, z: 0, state: 'minecraft:cobblestone' },
    ]),
  );
  const input = (name: string, buffer: Buffer) => ({
    name,
    buffer,
    mimeType: 'application/octet-stream',
  });

  // Launch 1: open target A, make an unsaved edit, add & favorite asset, confirm history untouched.
  await withDesktop(profile, async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByLabel('选择世界文件').setInputFiles(input('a.schem', targetA));
    await expect(btn('导出蓝图')).toBeEnabled();
    await page.locator('canvas').click();
    await page.getByLabel('编辑材质').selectOption({ label: '玻璃' });
    await btn('预览').click();
    await btn('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const drawer = page.getByLabel('本地素材库');
    const cards = drawer.getByRole('listbox', { name: '素材库列表' }).getByRole('option');
    await drawer.getByLabel('添加素材到素材库').setInputFiles(input('砖库.schem', assetBytes));
    const card = cards.filter({ hasText: '砖库' });
    await expect(card).toBeInViewport({ ratio: 0.95 });
    const handle = drawer.getByRole('separator', { name: '素材库高度' });
    const grip = (await handle.boundingBox())!;
    const center = grip.x + grip.width / 2;
    await page.mouse.move(center, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(center, grip.y - 84, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await handle.boundingBox())!.y).toBeLessThan(grip.y - 35);
    await expect(btn('素材库')).toBeInViewport({ ratio: 1 });
    await card.click();
    await expect(drawer.getByLabel('素材详情')).toBeInViewport({ ratio: 0.95 });
    await page.screenshot({ path: info.outputPath('library-expanded.png') });
    await drawer.getByLabel('收藏 砖库').click();
    await expect(drawer.getByLabel('取消收藏 砖库')).toBeVisible();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await drawer.getByRole('button', { name: '收起' }).click();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await btn('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  });

  // Launch 2 (same isolated profile): open different project B, find favorite, place/cancel/place/commit/undo/redo/remove/save/reopen.
  await withDesktop(profile, async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    const world = page.getByLabel('选择世界文件');
    await world.setInputFiles(input('b.schem', targetB));
    await expect(btn('导出蓝图')).toBeEnabled();
    await page.getByRole('button', { name: '素材库', exact: true }).click();
    const drawer = page.getByLabel('本地素材库');
    const cards = drawer.getByRole('listbox', { name: '素材库列表' }).getByRole('option');
    await drawer.getByRole('tab', { name: '我的收藏' }).click();
    const card = cards.filter({ hasText: '砖库' });
    await expect(card).toBeVisible();
    await card.click();
    await drawer.getByRole('button', { name: '放置', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('没有匹配的放置变化');
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    await page.getByRole('alert').getByText('关闭').click();
    await page.getByLabel('切换视角').selectOption('top');
    const canvas = page.locator('canvas');
    await card.dragTo(canvas);
    await expect(btn('应用修改')).toBeVisible();
    await btn('取消预览').click();
    for (const axis of 'XYZ') await expect(page.getByLabel('放置目标' + axis)).toHaveValue('1');
    const panel = page.getByLabel('素材导入与放置', { exact: true });
    await expect(panel).toContainText('1 / 16');
    await expect(panel.getByLabel('仅填空位')).toBeChecked();
    await btn('预览放置').click();
    await btn('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await btn('撤销').click();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await btn('重做').click();
    await expect(page.getByText('未保存 · r3')).toBeVisible();

    // Remove library record; saved project still opens and undoes independently.
    await drawer.getByRole('button', { name: '移除', exact: true }).click();
    await expect(cards).toHaveCount(0);
    await drawer.getByRole('button', { name: '收起' }).click();
    await btn('另存工程').click();
    const project = await page.locator('.saved-path').innerText();
    expect(project).toMatch(/OpenWorldForge[\\/]Projects[\\/]world-\d+\.owfedit$/);
    await btn('关闭').click();
    const archive = await readFile(project);
    await btn('返回小屋').click();
    await world.setInputFiles(project);
    await expect(page.getByText('工作副本 · r3')).toBeVisible();
    await btn('撤销').click();
    await expect(page.getByText('未保存 · r4')).toBeVisible();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await btn('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    if ((await readFile(project)).equals(archive)) await unlink(project);
  });
});

test('P1-17 linked placements keep A locked while B upgrades, detaches and reopens without its library', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(100000);
  await withDesktop(info.outputPath('links'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const load = (name: string, data: Uint8Array) => ({
      name,
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(data),
    });
    const kit = async (state: string) =>
      load(
        'harbor.schem',
        await encodeSchematic(createSchematic({ width: 2, height: 1, length: 1 }), [
          { x: 0, y: 0, z: 0, state },
          { x: 1, y: 0, z: 0, state: 'minecraft:sea_lantern' },
        ]),
      );
    const world = f('选择世界文件');
    await world.setInputFiles(
      load(
        'map.schem',
        await encodeSchematic(createSchematic({ width: 8, height: 3, length: 3 }), [
          { x: 0, y: 0, z: 0, state: 'minecraft:stone' },
        ]),
      ),
    );
    const library = f('本地素材库');
    const card = library.getByRole('option').filter({ hasText: 'harbor' });
    await expect(b('导出蓝图')).toBeEnabled();
    await b('素材库').click();
    await f('添加素材到素材库').setInputFiles(await kit('minecraft:stone_bricks'));
    await card.click();
    await b('载入母版').click();
    const set = async (name: string, v: number) => {
      await f(name).fill(String(v));
      await f(name).blur();
    };
    const apply = async (rev: number) => {
      await b('应用修改').click();
      await expect(page.getByText('未保存 · r' + rev, { exact: true })).toBeVisible();
    };
    const inst = f('选择关联实例');
    for (const [x, rev] of [
      [1, 1],
      [5, 2],
    ] as const) {
      await set('放置目标X', x);
      await set('放置目标Y', 1);
      await set('放置目标Z', 1);
      await b('关联放置').click();
      await apply(rev);
    }
    await expect(inst.locator('option')).toHaveCount(2);
    await inst.selectOption('1');
    await b('选中实例范围').click();
    await set('终点X', 1);
    await f('实例构件名称').fill('主塔顶');
    await b('标注选中范围').click();
    await b('锁定 主塔顶').click();
    await expect(b('解锁 主塔顶')).toBeVisible();
    await set('终点X', 2);
    await set('起点X', 2);
    await f('构件用途').selectOption('lamp');
    await f('实例构件名称').fill('岸灯');
    await b('标注选中范围').click();
    await b('锁定 岸灯').click();
    await expect(b('解锁 岸灯')).toBeVisible();
    await set('起点X', 1);
    await set('终点X', 1);
    await f('编辑材质').selectOption({ label: '金块' });
    await b('预览').click();
    await apply(7);
    await b('素材库').click();
    await card.click();
    await f('上传新版本文件').setInputFiles(await kit('minecraft:glass'));
    await expect(f('选择素材版本')).toHaveValue('2');
    await b('载入母版').click();
    await inst.selectOption('2');
    await b('预览升级至 v2').click();
    await b('取消预览').click();
    await expect(inst.locator('option:checked')).toContainText('v1');
    await b('预览升级至 v2').click();
    await apply(8);
    await expect(inst.locator('option:checked')).toContainText('v2');
    await b('解除关联').click();
    await expect(inst.locator('option')).toHaveCount(1);
    await b('撤销').click();
    await expect(inst.locator('option')).toHaveCount(2);
    await b('素材库').click();
    await card.click();
    await library.getByRole('button', { name: '移除', exact: true }).click();
    await expect(card).toHaveCount(0);
    await b('收起').click();
    const save = async (label: string) => {
      await b(label).click();
      const file = await page.locator('.saved-path').innerText();
      expect(file).toMatch(
        /OpenWorldForge[\\/](Projects|Exports)[\\/](world|blueprint)-\d+\.(owfedit|schem)$/,
      );
      await b('关闭').click();
      return { file, bytes: await readFile(file) };
    };
    const project = await save('另存工程');
    await b('返回小屋').click();
    await world.setInputFiles(project.file);
    await expect(inst.locator('option')).toHaveText([/#1 .*v1/, /#2 .*v2/]);
    await inst.selectOption('1');
    await expect(b('解锁 岸灯')).toBeVisible();
    await expect(b('解锁 主塔顶')).toBeVisible();
    await b('撤销').click();
    await expect(inst.locator('option').nth(1)).toContainText('v1');
    await b('重做').click();
    await expect(inst.locator('option').nth(1)).toContainText('v2');
    const exported = await save('导出蓝图');
    const { blocks } = await decodeSchematic(exported.bytes);
    const row = blocks
      .filter((x) => x.y === 1)
      .sort((a, b) => a.x - b.x)
      .map((x) => [x.x, x.state]);
    expect(row).toEqual([
      [1, 'minecraft:gold_block'],
      [2, 'minecraft:sea_lantern'],
      [5, 'minecraft:glass'],
      [6, 'minecraft:sea_lantern'],
    ]);
    // Move A after its library was removed. Keep the hand-built roof at its old location.
    await b('选中实例范围').click();
    await set('终点X', 4);
    await set('起点X', 3);
    await page.getByText('移动关联实例', { exact: true }).click();
    await b('预览移动实例').click();
    await expect(page.getByText(/实例含手改.*1, 1, 1/)).toBeVisible();
    await page.getByLabel('手改留在原位，新址用母版').check();
    await b('预览移动实例').click();
    await b('应用修改').click();
    await expect(page.getByText(/目标 3, 1, 1 ·/)).toBeVisible();
    const moved = await save('导出蓝图');
    const after = (await decodeSchematic(moved.bytes)).blocks
      .filter((c) => c.y === 1)
      .sort((a, b) => a.x - b.x);
    expect(after.map((c) => [c.x, c.state])).toEqual([
      [1, 'minecraft:gold_block'],
      [3, 'minecraft:stone_bricks'],
      [4, 'minecraft:sea_lantern'],
      [5, 'minecraft:glass'],
      [6, 'minecraft:sea_lantern'],
    ]);
    await b('撤销').click();
    await expect(page.getByText(/目标 1, 1, 1 ·/)).toBeVisible();
    if ((await readFile(moved.file)).equals(moved.bytes)) await unlink(moved.file);
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    for (const item of [project, exported])
      if ((await readFile(item.file)).equals(item.bytes)) await unlink(item.file);
  });
});

test.describe('P1-16 terrain acceptance', () => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  const makeField = async (width: number, depth: number, minX: number, minZ: number) => {
    const doc = {
      ...createSchematic({ width, height: 16, length: depth }, 3465),
      offset: [minX, 60, minZ] as const,
    };
    const blocks: { x: number; y: number; z: number; state: string }[] = [];
    for (let x = 0; x < width; x++)
      for (let z = 0; z < depth; z++)
        for (let y = 0; y < 4; y++)
          blocks.push({
            x,
            y,
            z,
            state:
              y === 3 ? 'minecraft:grass_block' : y === 0 ? 'minecraft:bedrock' : 'minecraft:dirt',
          });
    return {
      name: 'flat.schem',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(await encodeSchematic(doc, blocks)),
    };
  };
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  const panel = (page: Page) => page.getByRole('region', { name: '地形图层与雕刻' });
  const op = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });
  async function leave(page: Page) {
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await button(page, '返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  }
  async function openTerrain(page: Page) {
    await expect(button(page, '导出蓝图')).toBeEnabled();
    await page.getByLabel('切换视角').selectOption('top');
    await button(page, '地形').click();
    await expect(panel(page)).toBeVisible();
  }
  async function drag(page: Page, cancel = false) {
    const b = (await page.locator('canvas').boundingBox())!;
    await page.mouse.move(b.x + b.width * 0.48, b.y + b.height * 0.52);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.54, b.y + b.height * 0.5, { steps: 6 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(panel(page)).toContainText(cancel ? 'r0' : 'r1');
    await expect(panel(page).getByRole('region', { name: '地形候选预览' })).toHaveCount(0);
  }
  async function save(page: Page, name: string) {
    await button(page, name).click();
    const file = await page.locator('.saved-path').innerText();
    await button(page, '关闭').click();
    expect(file).toMatch(
      /OpenWorldForge[\\/](Projects|Exports)[\\/](world|blueprint)-\d+\.(owfedit|schem)$/,
    );
    return { file, bytes: await readFile(file) };
  }
  test('desktop brush preview, cancel, undo, redo, reopen and deep bedrock preservation', async ({}, info) => {
    await withDesktop(info.outputPath('work'), async (page) => {
      const world = page.getByLabel('选择世界文件');
      await world.setInputFiles(await makeField(25, 25, -12, -12));
      await openTerrain(page);
      await drag(page, true);
      // Cancelling before mouse-up must leave no terrain stroke in history.
      await expect(panel(page).getByRole('region', { name: '地形候选预览' })).toHaveCount(0);
      await expect(panel(page)).toContainText('r0');
      await drag(page);
      await expect(panel(page)).toContainText('r1');
      await op(page, '撤销').click();
      await expect(panel(page)).toContainText('r2');
      await op(page, '重做').click();
      await expect(panel(page)).toContainText('r3');
      const project = await save(page, '另存工程');
      await leave(page);
      await world.setInputFiles(project.file);
      await expect(button(page, '导出蓝图')).toBeEnabled();
      if (!(await panel(page).isVisible())) await button(page, '地形').click();
      await expect(panel(page)).toContainText('r3');
      await expect(
        panel(page).getByRole('list', { name: '地形图层列表' }).locator('li'),
      ).toHaveCount(1);
      const output = await save(page, '导出蓝图');
      const decoded = await decodeSchematic(output.bytes);
      const floor = decoded.blocks.filter(
        (b) => b.y === 0 && b.state === 'minecraft:bedrock',
      ).length;
      expect(decoded.blocks.some((b) => b.y > 3)).toBe(true);
      await leave(page);
      for (const o of [output, project])
        if ((await readFile(o.file)).equals(o.bytes)) await unlink(o.file);
      expect(floor).toBe(625);
    });
  });
  test('desktop undo lock keeps its stroke', async ({}, info) => {
    await withDesktop(info.outputPath('lock'), async (page) => {
      await page.getByLabel('选择世界文件').setInputFiles(await makeField(25, 25, -12, -12));
      await openTerrain(page);
      await drag(page);
      await expect(panel(page)).toContainText('r1');
      await op(page, '锁定 抬高笔触').click();
      await expect(panel(page)).toContainText('r2');
      await op(page, '撤销').click();
      await expect(panel(page)).toContainText('r3');
      const count = await panel(page)
        .getByRole('list', { name: '地形图层列表' })
        .locator('li')
        .count();
      await leave(page);
      expect(count).toBe(1);
    });
  });
  test('desktop edits a ridge outside the world origin and keeps the new parameters after reopening', async ({}, info) => {
    await withDesktop(info.outputPath('ridge-params'), async (page) => {
      const world = page.getByLabel('选择世界文件');
      await world.setInputFiles(await makeField(41, 33, 200, -180));
      await openTerrain(page);
      await panel(page).getByLabel('图层或山脊名称').fill('河岸');
      await op(page, '新建山脊').click();
      await op(page, '应用').click();
      await op(page, '编辑参数 河岸').click();
      const params = panel(page).getByRole('region', { name: '已选地形参数' });
      await expect(params.getByLabel('起点 X')).toHaveValue('212');
      await params.getByLabel('起点 X').fill('214');
      await params.getByLabel('参数半径').fill('4.5');
      await params.getByLabel('参数强度').fill('0.85');
      await op(page, '更新参数').click();
      await op(page, '应用').click();
      await expect(panel(page)).toContainText('r2');
      await params.getByLabel('位移 ΔX').fill('-3');
      await params.getByLabel('位移 ΔZ').fill('4');
      await op(page, '应用位移').click();
      await op(page, '应用').click();
      await expect(panel(page)).toContainText('r3');
      const project = await save(page, '另存工程');
      await leave(page);
      await world.setInputFiles(project.file);
      await expect(button(page, '导出蓝图')).toBeEnabled();
      if (!(await panel(page).isVisible())) await button(page, '地形').click();
      await op(page, '编辑参数 河岸').click();
      await expect(params.getByLabel('起点 X')).toHaveValue('211');
      await expect(params.getByLabel('起点 Z')).toHaveValue('-162');
      await expect(params.getByLabel('参数半径')).toHaveValue('4.5');
      await expect(params.getByLabel('参数强度')).toHaveValue('0.85');
      await leave(page);
      if ((await readFile(project.file)).equals(project.bytes)) await unlink(project.file);
    });
  });
  test('desktop ridge can move past an untouched manual porch', async ({}, info) => {
    await withDesktop(info.outputPath('porch'), async (page) => {
      await page.getByLabel('选择世界文件').setInputFiles(await makeField(112, 24, -56, -12));
      await expect(button(page, '导出蓝图')).toBeEnabled();
      const source = info.outputPath('porch.glb');
      const blueprint = info.outputPath('porch.schem');
      const convert = (args: string[]) =>
        execFileSync(process.execPath, ['tools/voxel-import/cli.mjs', ...args], {
          windowsHide: true,
        });
      convert(['fixture', 'porch', '--format', 'glb', '--out', source]);
      convert([
        'convert',
        source,
        '--out',
        blueprint,
        '--offset',
        '-17,64,-1',
        '--style',
        'harbor_stone',
      ]);
      await page.getByLabel('切换视角').selectOption('top');
      await button(page, '素材库').click();
      const library = page.getByLabel('本地素材库');
      await library.getByLabel('添加素材到素材库').setInputFiles(blueprint);
      const card = library.getByRole('option').filter({ hasText: 'porch' });
      await expect(card).toBeInViewport({ ratio: 0.95 });
      await card.dragTo(page.locator('canvas'));
      await button(page, '取消预览').click();
      await expect(page.getByText('工作副本 · r0')).toBeVisible();
      if (await library.isVisible()) await button(page, '素材库').click();
      await expect(page.getByLabel('已导入素材列表')).toContainText('3×2×5');
      for (const [i, v] of ['-17', '64', '-1'].entries()) {
        const field = page.getByLabel('放置目标' + 'XYZ'[i]);
        await field.fill(v);
        await field.blur();
      }
      await button(page, '预览放置').click();
      await button(page, '应用修改').click();
      await expect(page.getByText('未保存 · r1')).toBeVisible();
      await button(page, '撤销').click();
      await expect(page.getByText('未保存 · r2')).toBeVisible();
      await button(page, '重做').click();
      await expect(page.getByText('未保存 · r3')).toBeVisible();
      await openTerrain(page);
      await panel(page).getByLabel('图层或山脊名称').fill('东坡');
      await op(page, '新建山脊').click();
      await op(page, '应用').click();
      await expect(panel(page)).toContainText('r4');
      await op(page, '西移32格 东坡').click();
      await expect(op(page, '应用').or(page.getByRole('alert')).first()).toBeVisible();
      expect(await page.getByRole('alert').allTextContents()).toEqual([]);
      await expect(op(page, '应用')).toBeVisible();
      await op(page, '应用').click();
      await expect(panel(page)).toContainText('r5');
      const result = await save(page, '导出蓝图');
      const actual = await decodeSchematic(result.bytes);
      const porch = await decodeSchematic(await readFile(blueprint));
      const byPosition = new Map(actual.blocks.map((b) => [[b.x, b.y, b.z].join(','), b.state]));
      for (const b of porch.blocks) {
        expect(byPosition.get([b.x + 39, b.y + 4, b.z + 11].join(','))).toEqual(b.state);
      }
      await leave(page);
      if ((await readFile(result.file)).equals(result.bytes)) await unlink(result.file);
    });
  });
});

test('P1-18 road preview uses real slices, keeps a locked lamp and exports the applied profile', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(100000);
  await withDesktop(info.outputPath('road'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const cells = Array.from({ length: 13 * 33 }, (_, i) => ({
      x: i % 13,
      y: 0,
      z: Math.floor(i / 13),
      state: i % 13 < 2 ? 'minecraft:smooth_sandstone' : 'minecraft:stone_bricks',
    }));
    cells.push({ x: 1, y: 1, z: 16, state: 'minecraft:lantern[hanging=false]' });
    const bytes = await encodeSchematic(
      createSchematic({ width: 13, height: 2, length: 33 }),
      cells,
    );
    await f('选择世界文件').setInputFiles({
      name: 'road.schem',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(bytes),
    });
    await b('道路与桥面').click();
    await f('道路预设').selectOption('modern');
    await f('引道长度北').fill('7');
    await expect(b('预览道路')).toBeDisabled();
    await f('引道长度北').fill('8');
    await expect(b('解锁灯具')).toBeVisible();
    await b('预览道路').click();
    await expect(page.getByText(/会话断面 · 383 格 · .*保留 1 格/)).toBeVisible();
    await b('取消预览').click();
    await expect(b('撤销')).toBeDisabled();
    await b('预览道路').click();
    await b('应用修改').click();
    await b('撤销').click();
    await b('重做').click();
    await b('导出蓝图').click();
    const file = await page.locator('.saved-path').innerText();
    await b('关闭').click();
    const data = await readFile(file);
    const { blocks } = await decodeSchematic(data);
    expect(blocks.filter((c) => c.state === 'minecraft:gray_concrete')).toHaveLength(251);
    expect(blocks.filter((c) => c.state === 'minecraft:smooth_stone')).toHaveLength(132);
    expect(blocks.some((c) => c.state.startsWith('minecraft:lantern'))).toBe(true);
    expect(blocks.some((c) => c.state.includes('white_concrete'))).toBe(false);
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    if ((await readFile(file)).equals(data)) await unlink(file);
  });
});

test('P1-19 bridge measures the live channel, refuses a dry level, blends landings and repairs only a selected cable gap', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(100000);
  await withDesktop(info.outputPath('crossing'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const cells = Array.from({ length: 13 * 33 }, (_, i) => ({
      x: i % 13,
      y: 8,
      z: Math.floor(i / 13),
      state: 'minecraft:stone_bricks',
    }));
    for (let x = 1; x <= 11; x++)
      for (let z = 8; z <= 24; z++) cells.push({ x, y: 0, z, state: 'minecraft:water[level=0]' });
    for (const z of [15, 17]) cells.push({ x: 3, y: 11, z, state: 'minecraft:chain[axis=z]' });
    const data = await encodeSchematic(
      createSchematic({ width: 13, height: 13, length: 33 }),
      cells,
    );
    await f('选择世界文件').setInputFiles({
      name: 'crossing.schem',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(data),
    });
    await b('道路与桥面').click();
    await f('桥面中心Y').fill('8');
    await f('桥梁接驳').check();
    await f('接驳水位').fill('1');
    await b('检查桥头与净空').click();
    await expect(page.getByText(/桥下净空不足七格/)).toBeVisible();
    await f('接驳水位').fill('0');
    await b('检查桥头与净空').click();
    await expect(page.getByText('187 格（未知列 0）', { exact: true })).toBeVisible();
    await expect(page.getByText('7 格', { exact: true })).toBeVisible();
    await expect(page.getByText('已匹配 · 落脚 Y 8', { exact: true })).toHaveCount(2);
    await expect(b('撤销')).toBeDisabled();
    await b('预览桥梁接驳').click();
    await expect(page.getByText(/会话断面 · [0-9]+ 格/)).toBeVisible();
    await b('应用修改').click();
    await expect(b('撤销')).toBeEnabled();
    const set = async (label: string, v: number) => {
      await f(label).fill(String(v));
      await f(label).blur();
    };
    for (const [i, c] of ['X', 'Y', 'Z'].entries()) {
      await set('起点' + c, [3, 11, 15][i]!);
      await set('终点' + c, [3, 11, 17][i]!);
    }
    await f('检查选中索段').check();
    await b('检查桥头与净空').click();
    await expect(b('生成修复预览')).toBeEnabled();
    await b('生成修复预览').click();
    await b('取消预览').click();
    await b('检查桥头与净空').click();
    await b('生成修复预览').click();
    await b('应用修改').click();
    await b('导出蓝图').click();
    const file = await page.locator('.saved-path').innerText();
    await b('关闭').click();
    const bytes = await readFile(file);
    const { blocks } = await decodeSchematic(bytes);
    expect(blocks.filter((c) => c.state.startsWith('minecraft:chain'))).toHaveLength(3);
    expect(blocks.filter((c) => c.state.startsWith('minecraft:water'))).toHaveLength(187);
    expect(blocks.some((c) => c.y > 0 && c.y < 8)).toBe(false);
    expect(blocks.find((c) => c.x === 6 && c.y === 8 && c.z === 0)?.state).toBe(
      'minecraft:stone_bricks',
    );
    expect(blocks.find((c) => c.x === 6 && c.y === 8 && c.z === 32)?.state).toBe(
      'minecraft:gray_concrete',
    );
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    if ((await readFile(file)).equals(bytes)) await unlink(file);
  });
});

test('P1-20 Riverbend reconciles manual and node changes, preserves inventories and reopens both histories', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('riverbend'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const save = async (label: string) => {
      await b(label).click();
      const file = await page.locator('.saved-path').innerText();
      await b('关闭').click();
      return { file, bytes: await readFile(file) };
    };
    await b('帮助').click();
    await page.getByRole('menuitem', { name: '街区示例 · 河湾镇' }).click();
    await b('街区联动').click();
    const before = await save('导出蓝图');
    await f('街区修改上限').fill('226');
    await b('预览街区').click();
    await expect(page.getByText(/街区净变化超过预算/)).toBeVisible();
    await expect(b('撤销')).toBeDisabled();
    await f('街区修改上限').fill('4096');
    for (const [order, button] of [
      ['forward', '预览街区'],
      ['reverse', '运行道路节点'],
      ['whole', '预览街区'],
    ] as const) {
      await f('分区顺序').selectOption(order);
      await b(button).click();
      await expect(page.getByText('d627119383735367', { exact: true })).toBeVisible();
      await expect(page.getByText('4 页（去重 11 格）', { exact: true })).toBeVisible();
      if (order !== 'whole') {
        await b('取消预览').click();
        await expect(b('撤销')).toBeDisabled();
      }
    }
    await b('应用修改').click();
    await expect(page.getByText(/已应用 · 227 格 · d627119383735367/)).toBeVisible();
    const project = await save('另存工程');
    await b('返回小屋').click();
    await f('选择世界文件').setInputFiles(project.file);
    await b('街区联动').click();
    await expect(page.getByText(/已应用 · 227 格 · d627119383735367/)).toBeVisible();
    await b('撤销').click();
    await b('重做').click();
    const after = await save('导出蓝图');
    const docs = await Promise.all([before, after].map((a) => decodeSchematic(a.bytes)));
    const index = (doc: (typeof docs)[number]) =>
      new Map(
        doc.blocks.map((c) => [
          [c.x + doc.offset[0], c.y + doc.offset[1], c.z + doc.offset[2]].join(','),
          c,
        ]),
      );
    const a = index(docs[0]!),
      z = index(docs[1]!);
    expect(a.size).toBe(z.size);
    const changes = [...z].filter(([k, c]) => a.get(k)?.state !== c.state);
    expect(changes).toHaveLength(227);
    expect(
      changes.every(([k, c]) => k.split(',')[1] === '68' && c.state === 'minecraft:gray_concrete'),
    ).toBe(true);
    const inv = '-16,65,-10';
    expect(a.get(inv)?.entity?.length).toBeGreaterThan(10);
    expect(z.get(inv)?.entity).toEqual(a.get(inv)?.entity);
    for (const k of ['18,65,-18', '-16,66,-9', '-5,69,-8', '5,69,8'])
      expect(z.get(k)).toEqual(a.get(k));
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    for (const it of [before, after, project])
      if ((await readFile(it.file)).equals(it.bytes)) await unlink(it.file);
  });
});

test('P1-21 stone gate additive selection, subtraction, drag cancel and sparse history', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(100000);
  await withDesktop(info.outputPath('gate'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await b('帮助').click();
    await page.getByRole('menuitem', { name: '体素示例 · 石门遗址' }).click();
    await expect(b('框选')).toBeVisible();
    await f('切换视角').selectOption('front');
    await b('坐标框选').click();
    await f('仅非空气').check();
    const canvas = page.locator('canvas');
    const rect = (await canvas.boundingBox())!;
    const cell =
      rect.height /
      (2 * Math.max(13.4, (16.6 * rect.height) / rect.width) * (Math.hypot(13, 10, 9) / 23));
    const point = (x: number, y = 70) =>
      page.mouse.move(
        rect.x + rect.width / 2 + x * cell,
        rect.y + rect.height / 2 - (y - 66.5) * cell,
      );
    const count = (n: number) =>
      expect(f('选区计数')).toHaveText('已选 ' + n + ' 格 · 非空气 ' + n + ' 格');
    async function click(x: number, y = 70) {
      await point(x, y);
      await page.mouse.down();
      await page.mouse.up();
    }
    await point(-4);
    await page.mouse.down();
    await point(2, 71);
    await page.mouse.up();
    await count(12);
    await page.keyboard.down('Control');
    await point(3);
    await page.mouse.down();
    await point(4);
    await expect(f('选区计数')).toContainText('将添加 2 格');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.keyboard.up('Control');
    await count(12);
    await point(4);
    await page.mouse.down();
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
    });
    await page.mouse.up();
    await count(12);
    await page.keyboard.down('Control');
    await click(3);
    await page.keyboard.up('Control');
    await count(13);
    await b('添加').click();
    await click(4);
    await count(14);
    await click(4);
    await count(14);
    await expect(f('活动框').locator('option')).toHaveCount(4);
    await page.keyboard.down('Alt');
    await click(0);
    await page.keyboard.up('Alt');
    await count(13);
    await expect(b('添加')).toHaveAttribute('aria-pressed', 'true');
    await expect(f('终点X')).toHaveValue('0');
    await page.keyboard.down('Shift');
    await click(1);
    await page.keyboard.up('Shift');
    await count(12);
    await expect(f('活动框').locator('option')).toHaveCount(5);
    await f('终点X').fill('0');
    await f('终点X').blur();
    await count(13);
    await expect(f('编辑方式').locator('option[value="array"]')).toBeDisabled();
    await f('切换视角').selectOption('iso');
    await count(13);
    await f('编辑材质').selectOption({ label: '玻璃' });
    await page.screenshot({ path: info.outputPath('holes.png') });
    await b('预览').click();
    await expect(page.getByText('预览 · 13 格')).toBeVisible();
    await page.keyboard.press('Escape');
    await count(13);
    await b('预览').click();
    await b('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await count(13);
    await b('撤销').click();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await count(13);
    await b('清空选区').click();
    await expect(f('选区计数')).toHaveCount(0);
    page.once('dialog', async (dialog) => {
      await dialog.accept();
    });
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test('P1-22 offline catalog and typed slots survive project reload and resampling', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('catalog'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const search = f('搜索方块（中英文或 ID）');
    const cards = page.locator('.bc-card');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await b('帮助').click();
    await page.getByRole('menuitem', { name: '体素示例 · 石门遗址' }).click();
    await expect(b('方块库')).toBeEnabled();
    await b('方块库').click();
    await expect(page.getByText('目录 1003 ID', { exact: true })).toBeVisible();
    for (const query of [
      '云杉木板',
      'spruce planks',
      'minecraft:spruce_planks',
      '深板岩砖',
      '蓝色羊毛',
    ]) {
      await search.fill(query);
      await expect(cards.first()).toBeVisible();
    }
    await search.fill('minecraft:oak_stairs');
    await expect(cards).toHaveCount(1);
    await cards.click();
    await f('facing').selectOption('east');
    await b('收藏此方块').click();
    await f('目标快捷槽').selectOption('8');
    await b('放入槽 9').click();
    await expect(page.getByRole('button', { name: /调用槽 9 .*橡木楼梯/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath('catalog.png') });
    await b('使用此方块').click();
    await b('另存工程').click();
    const path = await page.locator('.saved-path').innerText();
    const bytes = await readFile(path);
    await b('关闭').click();
    await b('返回小屋').click();
    await f('选择世界文件').setInputFiles(path);
    await expect(page.getByText('工作副本 · r1')).toBeVisible();
    await b('方块库').click();
    await page.getByRole('button', { name: /调用槽 9 .*橡木楼梯/ }).click();
    await expect(f('facing')).toHaveValue('east');
    await expect(b('取消收藏')).toBeVisible();
    await b('使用此方块').click();
    await f('切换视角').selectOption('top');
    await page.locator('canvas').click();
    await b('预览').click();
    await b('应用修改').click();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await page.locator('canvas').click();
    await expect(page.locator('.state-title')).toContainText('oak_stairs');
    await b('吸取方块').click();
    await expect(page.getByText(/已吸取 minecraft:oak_stairs/)).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator('.edit-panel')
          .filter({ has: f('编辑材质') })
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBe(0);
    await b('方块库').click();
    await expect(f('facing')).toHaveValue('east');
    await search.fill('minecraft:chest');
    await f('显示全部').check();
    await cards.filter({ hasText: '箱' }).first().click();
    await expect(b('使用此方块')).toBeDisabled();
    await expect(page.locator('.bc-verdict')).toContainText('仅可查看');
    await b('关闭').click();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    if ((await readFile(path)).equals(bytes)) await unlink(path);
    expect(errors).toEqual([]);
  });
});

test('P1-22 Bedrock material writes its native palette row and reads it back', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('native-catalog'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const search = f('搜索方块（中英文或 ID）');
    const input = f('选择世界文件');
    await input.setInputFiles({
      name: 'native.mcstructure',
      mimeType: 'application/octet-stream',
      buffer: structureFixture(18087969, 'glass'),
    });
    await expect(b('方块库')).toBeEnabled();
    await b('方块库').click();
    await expect(page.getByText('目录 696 ID', { exact: true })).toBeVisible();
    await search.fill('云杉木板');
    const row = page.locator('.bc-card').filter({ hasText: '云杉木板' });
    await row.first().click();
    await expect(f('wood_type')).toHaveValue('spruce');
    await expect(page.locator('.bc-verdict')).toContainText('可导出');
    await b('使用此方块').click();
    await f('切换视角').selectOption('top');
    await page.locator('canvas').click();
    await b('预览').click();
    await b('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await b('导出结构').click();
    await expect(page.getByText(/已回读验证 · 1 格净修改/)).toBeVisible();
    const file = await page.locator('.saved-path').innerText(),
      output = await readFile(file);
    expect(output.includes(Buffer.from('minecraft:planks'))).toBe(true);
    expect(output.includes(Buffer.from('spruce'))).toBe(true);
    await b('关闭').click();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b('返回小屋').click();
    await input.setInputFiles(file);
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    await f('切换视角').selectOption('top');
    await page.locator('canvas').click();
    await expect(page.locator('.state-title')).toContainText('minecraft:planks');
    await b('吸取方块').click();
    await expect(page.getByText(/已吸取 minecraft:planks/)).toBeVisible();
    await b('方块库').click();
    await expect(f('wood_type')).toHaveValue('spruce');
    await b('关闭').click();
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    if ((await readFile(file)).equals(output)) await unlink(file);
  });
});

test('P1-22 pack changes refresh thumbnails without changing the active material', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('catalog-packs'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    await b('帮助').click();
    await page.getByRole('menuitem', { name: '体素示例 · 石门遗址' }).click();
    await expect(b('方块库')).toBeEnabled();
    await b('资源包').click();
    await expect(b('导入资源包')).toBeEnabled();
    const enabled = page.locator('.pack-check[aria-pressed=true]');
    while (await enabled.count()) await enabled.first().click();
    await b('完成').click();
    await b('方块库').click();
    const search = f('搜索方块（中英文或 ID）');
    await search.fill('蓝色羊毛');
    const card = page.locator('.bc-card').filter({ hasText: 'blue_wool' }).first();
    await expect(card.locator('svg title').first()).toContainText('缺少贴图');
    await card.click();
    await b('使用此方块').click();
    await b('资源包').click();
    await f('选择资源包文件').setInputFiles({
      name: 'blue-test.zip',
      mimeType: 'application/zip',
      buffer: textureArchive('assets/minecraft/textures/block/blue_wool.png', 2),
    });
    await expect(b('停用 blue-test.zip')).toBeVisible();
    await b('完成').click();
    await page.setViewportSize({ width: 780, height: 520 });
    await b('方块库').click();
    await expect(page.locator('.bc-inspector svg title').first()).toContainText('blue-test.zip/');
    await expect(page.locator('.bc-inspector')).toContainText('minecraft:blue_wool');
    await expect(b('使用此方块')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('small-pack.png') });
    await b('关闭').click();
    await b('资源包').click();
    await b('停用 blue-test.zip').click();
    await b('完成').click();
    await b('方块库').click();
    await expect(page.locator('.bc-inspector svg title').first()).toContainText('缺少贴图');
    await expect(page.locator('.bc-inspector')).toContainText('minecraft:blue_wool');
    await expect(b('使用此方块')).toBeEnabled();
    await b('关闭').click();
    await expect(b('撤销')).toBeDisabled();
  });
});

test('P1-23 empty project survives a last deletion and a named save', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('origin'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const canvas = page.locator('canvas');
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const save = async (name = '另存工程') => {
      await b(name).click();
      const file = await page.locator('.saved-path').innerText();
      const bytes = await readFile(file);
      await b('关闭').click();
      return { file, bytes };
    };
    const leave = async () => {
      page.once('dialog', async (d) => {
        await d.accept();
      });
      await b('返回小屋').click();
      await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    };
    const selectTop = async () => {
      await f('切换视角').selectOption('top');
    };
    await page.setViewportSize({ width: 780, height: 520 });
    await b('新建工程').click();
    await f('工程名称').fill('..');
    await expect(b('创建工程')).toBeDisabled();
    await f('工程名称').fill('河湾空白试用');
    await f('工程子目录').fill('../escape');
    await expect(b('创建工程')).toBeDisabled();
    await f('工程子目录').fill('');
    await f('最小角 X').fill('2147483617');
    await expect(b('创建工程')).toBeDisabled();
    await f('最小角 X').fill('-16');
    await expect(page.getByText(/从 \[-16, 60, -16\] 到 \[15, 75, 15\]/)).toBeVisible();
    await expect(b('创建工程')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('create-small.png') });
    await b('创建工程').click();
    await expect(page.getByText('Java · 自建工程')).toBeVisible();
    await expect(page.getByText('0 个方块', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    const blank = await save();
    expect(blank.file).toMatch(/河湾空白试用-\d+\.owfedit$/);
    expect(blank.bytes.subarray(8, 12).toString()).toBe('OWP1');
    await b('返回小屋').click();
    await f('选择世界文件').setInputFiles(blank.file);
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    await selectTop();
    await canvas.click();
    await expect(f('起点Y')).toHaveValue('64');
    await page.screenshot({ path: info.outputPath('plane.png') });
    await f('编辑材质').selectOption({ label: '玻璃' });
    await b('预览').click();
    await b('应用修改').click();
    await expect(page.getByText('1 个方块', { exact: true })).toBeVisible();
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:glass');
    await b('预览删除').click();
    await b('应用修改').click();
    await expect(page.getByText('0 个方块', { exact: true })).toBeVisible();
    await canvas.click();
    await expect(f('起点Y')).toHaveValue('64');
    const after = await save();
    expect(after.file).not.toBe(blank.file);
    await b('返回小屋').click();
    await b('新建工程').click();
    await b('河湾空白试用').click();
    await expect(page.getByText('工作副本 · r2')).toBeVisible();
    await b('撤销').click();
    await expect(page.getByText('1 个方块', { exact: true })).toBeVisible();
    await b('新建工程').click();
    await b('取消').click();
    await expect(page.getByText('1 个方块', { exact: true })).toBeVisible();
    await leave();
    for (const o of [blank, after])
      if ((await readFile(o.file)).equals(o.bytes)) await unlink(o.file);
    expect(problems).toEqual([]);
  });
});

test('P1-23 flat Bedrock layers and Java bench start with real bounds', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('flat'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const canvas = page.locator('canvas');
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const save = async (name = '另存工程') => {
      await b(name).click();
      const file = await page.locator('.saved-path').innerText();
      const bytes = await readFile(file);
      await b('关闭').click();
      return { file, bytes };
    };
    const leave = async () => {
      page.once('dialog', async (d) => {
        await d.accept();
      });
      await b('返回小屋').click();
      await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    };
    const selectTop = async () => {
      await f('切换视角').selectOption('top');
    };
    await page.keyboard.press('Control+n');
    await b('超平坦').click();
    await f('工程名称').fill('基岩平地试用');
    await f('平台').selectOption('bedrock');
    await f('地表厚度').fill('2');
    const folder = '地形试用-' + randomUUID();
    await f('工程子目录').fill(folder);
    await b('创建工程').click();
    await expect(page.getByText('基岩版 · 自建工程')).toBeVisible();
    await expect(page.getByText('8,192 个方块', { exact: true })).toBeVisible();
    await selectTop();
    await canvas.click();
    await expect(f('起点Y')).toHaveValue('63');
    await expect(page.locator('.state-title')).toContainText('minecraft:grass');
    await b('方块库').click();
    await expect(page.getByText('目录 696 ID')).toBeVisible();
    await b('关闭').click();
    const flat = await save();
    expect(basename(dirname(flat.file))).toBe(folder);
    expect(basename(flat.file)).toMatch(/^基岩平地试用-\d+\.owfedit$/);
    await b('返回小屋').click();
    await f('选择世界文件').setInputFiles(flat.file);
    await expect(page.getByText('8,192 个方块', { exact: true })).toBeVisible();
    await b('新建工程').click();
    await expect(f('工程子目录')).toHaveValue(folder);
    await b('建筑工作台').click();
    await b('创建工程').click();
    await expect(page.getByText('Java · 自建工程')).toBeVisible();
    if ((await readFile(flat.file)).equals(flat.bytes)) await unlink(flat.file);
    await b('新建工程').click();
    page.once('dialog', async (d) => {
      await d.accept();
    });
    await b(folder + '/基岩平地试用').click();
    await expect(
      page.getByRole('dialog').getByText('找不到最近工程，请重新选择文件'),
    ).toBeVisible();
    await b('取消').click();
    await expect(page.getByText('Java · 自建工程')).toBeVisible();
    await leave();
    // Only the empty, randomly named directory created for this test can be removed.
    if (basename(dirname(flat.file)) === folder) await rmdir(dirname(flat.file));
    expect(problems).toEqual([]);
  });
});

test('P1-24 a repeated stroke is one edit and verified construction export keeps undo', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('construct'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const canvas = page.locator('canvas');
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const save = async (name = '另存工程') => {
      await b(name).click();
      const file = await page.locator('.saved-path').innerText();
      const bytes = await readFile(file);
      await b('关闭').click();
      return { file, bytes };
    };
    const leave = async () => {
      page.once('dialog', async (d) => {
        await d.accept();
      });
      await b('返回小屋').click();
      await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    };
    const selectTop = async () => {
      await f('切换视角').selectOption('top');
    };
    await b('新建工程').click();
    await f('工程名称').fill('拖铺回归');
    await b('创建工程').click();
    await expect(page.getByText('Java · 自建工程')).toBeVisible();
    await selectTop();
    await b('建造').click();
    await expect(page.getByLabel('自由建造', { exact: true })).toBeVisible();
    const rect = (await canvas.boundingBox())!;
    const step = Math.min(
      rect.height / ((26.8 * Math.sqrt(2049)) / 23),
      rect.width / ((33.2 * Math.sqrt(2049)) / 23),
    );
    const move = async (x: number) =>
      page.mouse.move(
        rect.x + rect.width / 2 + step * (x + 0.5),
        rect.y + rect.height / 2 + step * 0.5,
      );
    const line = async (cancel = false) => {
      await move(-2);
      await page.mouse.down();
      await move(2);
      await move(-2);
      await move(2);
      if (cancel) await page.keyboard.press('Escape');
      await page.mouse.up();
    };
    await move(-2);
    await expect(page.locator('.fb-status')).toContainText('-2, 64, 0');
    await line(true);
    await expect(page.getByText('未保存 · r0')).toBeVisible();
    await line();
    await expect(page.getByText('5 个方块', { exact: true })).toBeVisible();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await expect(b('应用修改')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('row.png') });
    await b('导出新结构').click();
    const row = await save('确认导出');
    const doc = await decodeSchematic(new Uint8Array(row.bytes));
    expect(doc.blocks).toHaveLength(5);
    expect(doc.offset).toEqual([-16, 60, -16]);
    if ((await readFile(row.file)).equals(row.bytes)) await unlink(row.file);
    await page.keyboard.press('Control+z');
    await expect(page.getByText('0 个方块', { exact: true })).toBeVisible();
    await page.keyboard.press('Control+y');
    await expect(page.getByText('5 个方块', { exact: true })).toBeVisible();
    await move(0);
    await page.mouse.click(
      rect.x + rect.width / 2 + 0.5 * step,
      rect.y + rect.height / 2 + 0.5 * step,
      { button: 'middle' },
    );
    await expect(page.getByText(/已吸取 minecraft:cobblestone/)).toBeVisible();
    await page.keyboard.down('Shift');
    await line();
    await page.keyboard.up('Shift');
    await expect(page.getByText('0 个方块', { exact: true })).toBeVisible();
    await page.keyboard.press('b');
    await expect(page.getByRole('button', { name: '可见面框选', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('q');
    await expect(page.getByLabel('自由建造', { exact: true })).toHaveCount(0);
    await leave();
    expect(problems).toEqual([]);
  });
});

test('P1-25 read-only region jumps and corrupt archives leave the project unchanged', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('browse'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const leave = async () => {
      page.once('dialog', async (d) => {
        await d.accept();
      });
      await b('返回小屋').click();
      await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    };
    const root = info.outputPath('fixture-world');
    await writeWorldFixture(root, 1024);
    const path = resolve(root, 'region/r.-1.-1.mca');
    const before = await readFile(path);
    await b('新建工程').click();
    await b('创建工程').click();
    await expect(page.getByText('未保存 · r0')).toBeVisible();
    await b('浏览完整世界').click();
    await page.getByLabel('仅浏览和提取，保留当前工程').check();
    await page.locator('[data-world-folder]').setInputFiles(root);
    await expect(f('主世界地图')).toBeVisible({ timeout: 15000 });
    await f('世界 X').fill('-1');
    await f('世界 Z').fill('-1');
    await b('进入三维').click();
    await expect(f('只读世界三维视口')).toHaveAttribute('data-ready', 'true', { timeout: 15000 });
    await expect(page.locator('[data-world-pick]')).toContainText('X -1 · Y 64 · Z -1');
    await expect(page.locator('[data-world-pick]')).toContainText('minecraft:gold_block');
    await b('坐标跳转').click();
    await f('世界 X').fill('511');
    await f('世界 Z').fill('511');
    await b('进入三维').click();
    await expect(page.locator('[data-world-pick]')).toContainText('minecraft:emerald_block');
    await b('退出浏览').click();
    await expect(page.getByText('未保存 · r0')).toBeVisible();
    await b('浏览完整世界').click();
    await page.locator('[data-mcworld]').setInputFiles({
      name: 'damaged.mcworld',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('broken'),
    });
    await expect(page.locator('.wb-intro').getByRole('alert')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('未保存 · r0')).toBeVisible();
    expect((await readFile(path)).equals(before)).toBe(true);
    await leave();
    expect(problems).toEqual([]);
  });
});

test('P1-26 and P1-27 recalculate sites, place a warehouse and undo after reopening', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('warehouse'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const save = async (name = '另存工程') => {
      await b(name).click();
      const file = await page.locator('.saved-path').innerText();
      const bytes = await readFile(file);
      await b('关闭').click();
      return { file, bytes };
    };
    const leave = async () => {
      page.once('dialog', async (d) => {
        await d.accept();
      });
      await b('返回小屋').click();
      await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    };
    await b('新建工程').click();
    await b('超平坦').click();
    await f('工程名称').fill('河谷仓库');
    await b('创建工程').click();
    await expect(page.getByText('Java · 自建工程')).toBeVisible();
    await b('选址与智能放置').click();
    const p = page.getByRole('dialog');
    await expect(f('接路权重 D')).toBeVisible();
    await expect(p.locator('.su-inspector')).toBeVisible();
    await page.screenshot({ path: info.outputPath('suitability.png') });
    await b('手算对照').click();
    for (const w of ['3', '8', '6']) {
      await f('接路权重 D').fill(w);
      await expect(f('接路权重 D')).toHaveValue(w);
      await b('重新评分').click();
      await expect(p.getByText(/接路 D \d+ 格 × /).first()).toBeVisible();
      await expect(p.locator('.su-inspector')).toContainText('× ' + w);
      const inspected = p.locator('.su-inspector');
      await expect(inspected).toContainText(w === '8' ? '推荐首选 B' : '推荐首选 A');
      await expect(inspected).toContainText('涉及保护区');
    }
    await b('仓库接路').click();
    await b('示例仓库').click();
    // The example is imported asynchronously. Its IPC round trip temporarily
    // disables the scope control; wait for the actual asset and entry.
    await expect(p.getByRole('combobox', { name: '仓库版本' })).not.toHaveValue('');
    await expect(b('清除入口')).toBeEnabled();
    await b('使用中心区域').click();
    await expect(b('返回完整范围')).toHaveAttribute('aria-pressed', 'true');
    await b('指定道路').click();

    await b('计算方案').click();
    await expect(b('预览方案')).toBeEnabled({ timeout: 17000 });
    await page.screenshot({ path: info.outputPath('plan.png') });
    await b('预览方案').click();
    await expect(b('应用修改')).toBeVisible();
    await b('应用修改').click();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    const saved = await save();
    await b('返回小屋').click();
    await f('选择世界文件').setInputFiles(saved.file);
    await expect(page.getByText('工作副本 · r1')).toBeVisible();
    await b('撤销').click();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await leave();
    if ((await readFile(saved.file)).equals(saved.bytes)) await unlink(saved.file);
    expect(problems).toEqual([]);
  });
});

test('P1-28 an actual district replans, restores old ownership and reopens', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('graph'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const save = async (name = '另存工程') => {
      await b(name).click();
      const file = await page.locator('.saved-path').innerText();
      const bytes = await readFile(file);
      await b('关闭').click();
      return { file, bytes };
    };
    const leave = async () => {
      page.once('dialog', async (d) => {
        await d.accept();
      });
      await b('返回小屋').click();
      await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
    };
    await b('帮助').click();
    await page.getByRole('menuitem', { name: '街区示例 · 河湾街区' }).click();
    const d = page.getByRole('dialog');
    await expect(b('运行生成图')).toBeEnabled({ timeout: 15000 });
    await expect(d).toContainText('变化 2112 格', { timeout: 15000 });
    await expect(d.locator('.district-nodes')).toBeVisible();
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    await expect(b('预览变化')).toBeEnabled();
    const calc = async (n: number) => {
      await b('运行生成图').click();
      await expect(d).toContainText('变化 ' + n + ' 格', { timeout: 15000 });
      await expect(b('预览变化')).toBeEnabled();
    };
    const change = async () => {
      await b('预览变化').click();
      await expect(b('应用修改')).toBeVisible({ timeout: 15000 });
      await b('应用修改').click();
      await expect(b('应用修改')).toHaveCount(0);
    };
    await f('缩短引道').check();
    await expect(d).toContainText('北侧引道不足', { timeout: 15000 });
    await expect(b('预览变化')).toBeDisabled();
    await b('清除结果').click();
    await expect(d).toContainText('可以重新运行');
    await expect(d.locator('.district-nodes')).toHaveCount(0);
    await expect(b('预览变化')).toBeDisabled();
    await b('运行生成图').click();
    await expect(d).toContainText('北侧引道不足');
    await f('缩短引道').uncheck();
    await calc(2112);
    await expect(d).toContainText('A-south');
    await expect(d).toContainText('[7, 7, 7, 7, 9, 9, 9, 9, 9]');
    await page.screenshot({ path: info.outputPath('graph.png') });
    await b('三方差异').click();
    await page.screenshot({ path: info.outputPath('changes.png') });
    await b('预览变化').click();
    await expect(b('应用修改')).toBeVisible();
    await b('取消预览').click();
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    await b('街区生成图').click();
    await calc(2112);
    await change();
    await expect(page.getByText('未保存 · r1')).toBeVisible();
    await page.screenshot({ path: info.outputPath('built.png') });
    await b('街区生成图').click();
    await b('仅改铺装配色').click();
    await calc(530);
    await change();
    await expect(page.getByText('未保存 · r2')).toBeVisible();
    await b('街区生成图').click();
    await expect(b('仅改铺装配色')).toHaveAttribute('aria-pressed', 'true');
    await b('道路东移 +12').click();
    await b('山脊西移 -32').click();
    await calc(2955);
    await expect(d).toContainText('恢复旧范围 1449 格');
    await change();
    await expect(page.getByText('未保存 · r3')).toBeVisible();
    await page.screenshot({ path: info.outputPath('reroute.png') });
    const last = await save();
    const out = await save('导出蓝图');
    await b('返回小屋').click();
    await f('选择世界文件').setInputFiles(last.file);
    await expect(page.getByText('工作副本 · r3')).toBeVisible();
    await b('街区生成图').click();
    await expect(b('道路东移 +12')).toHaveAttribute('aria-pressed', 'true');
    await expect(d).toContainText('变化 0 格', { timeout: 15000 });
    await b('运行生成图').click();
    await expect(d).toContainText('变化 0 格');
    await expect(b('预览变化')).toBeDisabled();
    await b('关闭').click();
    await b('撤销').click();
    await expect(page.getByText('未保存 · r4')).toBeVisible();
    await b('重做').click();
    await expect(page.getByText('未保存 · r5')).toBeVisible();
    await leave();
    for (const o of [last, out]) if ((await readFile(o.file)).equals(o.bytes)) await unlink(o.file);
    expect(problems).toEqual([]);
  });
});

test('P1-29 region sketch, native surfaces, LOD and separate Java copy', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(150000);
  await withDesktop(info.outputPath('planning'), async (page) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const open = async () => {
      await button('编辑').click();
      await page.getByRole('menuitem', { name: '世界规划…' }).click();
      await expect(button('三维预览')).toBeEnabled();
    };
    const region = page.getByLabel('区域名称', { exact: true });
    const plan = page.getByRole('dialog', { name: '世界规划', exact: true });
    const scene = page.getByRole('dialog', { name: '三维规划预览', exact: true });
    await open();
    await expect(region).toHaveValue('北部山脉');
    await region.fill('北岭');
    await region.press('Enter');
    await expect(region).toHaveValue('北岭');
    await expect(button('三维预览')).toBeEnabled();
    await button('保存草稿').click();
    await plan.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(plan).toHaveCount(0);
    await open();
    await expect(region).toHaveValue('北岭');
    const map = page.getByLabel('河谷规划图', { exact: true });
    const box = (await map.boundingBox())!;
    await button('城镇预留').click();
    for (const [u, v] of [
      [0.69, 0.65],
      [0.82, 0.65],
      [0.82, 0.79],
      [0.69, 0.79],
      [0.69, 0.65],
    ] as const)
      await page.mouse.click(box.x + box.width * u, box.y + box.height * v);
    await expect(region).not.toHaveValue('北岭');
    await expect(button('三维预览')).toBeEnabled();
    await plan.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(region).toHaveValue('北岭');
    await expect(button('三维预览')).toBeEnabled();
    await page.screenshot({ path: info.outputPath('plan.png') });
    await button('三维预览').click();
    await expect(scene).toBeVisible({ timeout: 30000 });
    const stats = scene.getByLabel('远景细节统计');
    const count = async () =>
      ((await stats.innerText()).replaceAll(',', '').match(/\d+/g) ?? []).map(Number);
    await expect.poll(async () => (await count())[0]).toBeGreaterThan(0);
    const far = await count();
    console.log('Native planning LOD pages and triangles', far);
    expect(far[2]).toBeLessThan(far[3]!);
    await page.screenshot({ path: info.outputPath('plan-3d.png') });
    const auto = scene.getByRole('button', { name: '自动 LOD' });
    await auto.click();
    await expect.poll(count).toEqual([0, far[1], far[3], far[3]]);
    await auto.click();
    await expect.poll(count).toEqual(far);
    await scene.locator('canvas').hover();
    await page.mouse.wheel(0, -1750);
    await expect.poll(async () => (await count())[0]).toBe(0);
    await scene.getByRole('button', { name: '复位视角' }).click();
    await expect.poll(count).toEqual(far);
    await scene.getByRole('button', { name: '保存草稿并打开副本' }).click();
    await expect(scene).toHaveCount(0, { timeout: 60000 });
    await expect(plan).toHaveCount(0);
    await expect(page.getByText('河谷规划.schem', { exact: false }).first()).toBeVisible();
    await page.getByLabel('切换视角').selectOption('top');
    const canvas = page.locator('canvas');
    await canvas.click();
    await expect(page.locator('.state-title')).toContainText('minecraft:');
    const material = await page.locator('.state-title').innerText();
    await button('视图').click();
    const toggle = page.getByRole('menuitemcheckbox', { name: '远景自动 LOD' });
    await toggle.click();
    await canvas.click();
    await expect(page.locator('.state-title')).toHaveText(material);
    await expect(button('另存工程')).toBeEnabled();
    await button('导出蓝图').click();
    const path = await page.locator('.saved-path').innerText({ timeout: 45000 });
    expect(path).toMatch(/OpenWorldForge[\\/]Exports[\\/]blueprint-\d+\.schem$/);
    const bytes = await readFile(path);
    await button('关闭').click();
    const schematic = await decodeSchematic(new Uint8Array(bytes));
    expect(schematic.offset[0]).toBe(-64);
    expect(schematic.offset[2]).toBe(-64);
    expect(schematic.size.width).toBe(128);
    expect(schematic.size.length).toBe(128);
    expect(schematic.blocks.some((b) => b.state.startsWith('minecraft:water'))).toBe(true);
    expect(schematic.blocks.some((b) => b.state.startsWith('minecraft:oak_leaves'))).toBe(true);
    await writeFile(info.outputPath('river-valley.schem'), bytes, { flag: 'wx' });
    console.log(
      'Sponge planning copy dimensions and blocks',
      schematic.size,
      schematic.blocks.length,
    );
    if ((await readFile(path)).equals(bytes)) await unlink(path);
    expect(errors).toEqual([]);
  });
});

test('P1-36/37 OWF part, facade marks and separate material copy', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  await withDesktop(info.outputPath('facade-source'), (page) =>
    verifyFacadeFlow(
      page,
      info.outputPath('facade.png'),
      process.env.OWF_VERIFY_VANILLA === '1' ? 'vanilla' : 'none',
    ),
  );
});

test('P1-38/39/41/42 plan streets, bind a library shop and recheck its entrance', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await withDesktop(info.outputPath('city-session'), (page) =>
    verifyCityFlow(page, info.outputPath('city.png')),
  );
});

test('P1-38/42 harbor streets and hill paths lead to real landmarks', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await withDesktop(info.outputPath('town-session'), (page) =>
    verifyTownFlow(page, info.outputPath('harbor.png')),
  );
});

test('P1-40/45/46 scoped MCP planning, diagnostics, replay and rollback', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await withDesktop(info.outputPath('plan-tools'), (page) =>
    verifyPlanMcpFlow(page, info.outputPath('mcp-planning.png')),
  );
});

test('P1-43/44/47/48 join the two banks, preserve a plaza and verify an editable copy', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(180000);
  await withDesktop(info.outputPath('nature-session'), (page) =>
    verifyNatureFlow(page, info.outputPath('river-town.png')),
  );
});

test('P1-33C/D/E material graph brush and native page invalidation', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(100000);
  await withDesktop(info.outputPath('brush'), (page) =>
    verifyGraphFlow(page, info.outputPath('planning-graph.png')),
  );
});

test('P1-33B/F review C7, isolate both buildings and archive four matched views twice', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(90000);
  await withDesktop(info.outputPath('review'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const box = page.getByRole('dialog', { name: '单栋提取工作台' });
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    await b('帮助').click();
    await page.getByRole('menuitem', { name: '共墙双店 · 分栋示例' }).click();
    await expect(box).toBeVisible();
    const summary = page.locator('.ex-summary');
    await expect(summary).toContainText('回拼 192');
    await b('双种子拆分').click();
    await expect(summary).toContainText('待核 13');
    await expect(b('确认归属')).toBeDisabled();
    await b('等距待核格设为共享').click();
    await expect(summary).toContainText('共享 13');
    await page.getByLabel('剖切 Y', { exact: true }).selectOption('75');
    const map = page.getByLabel('分栋俯视图');
    const r = (await map.boundingBox())!;
    await map.click({ position: { x: r.width * 0.45, y: r.height * 0.5 } });
    await b('整层归入 B').click();
    await expect(summary).toContainText(
      /A 栋 112\s+B 栋 92\s+共享 12\s+待核 0\s+排除 0\s+回拼 192/,
    );
    await b('撤销纠错').click();
    await expect(summary).toContainText('共享 13');
    await b('重做纠错').click();
    await expect(summary).toContainText('共享 12');
    await page.getByLabel('剖切 Y', { exact: true }).selectOption('');
    await b('查看 B').click();
    await b('确认归属').click();
    await page.screenshot({ path: info.outputPath('review.png') });
    await b('摄影棚').click();
    await expect(page.getByLabel('单栋摄影棚')).toBeVisible();
    await page.screenshot({ path: info.outputPath('capture.png') });
    const exportZip = async () => {
      await b('批量打包').click();
      const out = box.locator('.ex-foot output');
      await expect(out).toHaveText(/extraction-\d+\.zip/);
      const file = await out.innerText();
      expect(file).toMatch(/OpenWorldForge[\\/]Exports[\\/]extraction-\d+\.zip$/);
      return file;
    };
    const first = await exportZip();
    const bytes = await readFile(first);
    const second = await exportZip();
    expect(first).not.toBe(second);
    const other = await readFile(second);
    await writeFile(info.outputPath('shops.zip'), bytes, { flag: 'wx' });
    expect((await readFile(first)).equals(bytes)).toBe(true);
    for (const [file, data] of [
      [first, bytes],
      [second, other],
    ] as const)
      if ((await readFile(file)).equals(data)) await unlink(file);
    await b('分栋复核').click();
    await b('加入素材库').click();
    await expect(box.locator('.ex-foot output')).toContainText('已加入本机素材库');
    await b('打开副本').click();
    await expect(box).toHaveCount(0);
    await expect(page.getByText('Java · Sponge 蓝图')).toBeVisible();
    await expect(b('另存工程')).toBeEnabled();
    await page.getByLabel('切换视角').selectOption('top');
    await page.locator('canvas').click();
    await expect(page.locator('.state-title')).toContainText('minecraft:');
    await b('编辑').click();
    await page.getByRole('menuitem', { name: '提取当前选区…' }).click();
    await expect(box.locator('.ex-head')).toContainText('1 × 1 × 1');
    await box.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.getByText('工作副本 · r0')).toBeVisible();
    expect(problems).toEqual([]);
  });
});

test('P1-33A/G four region files to detached warehouse and source revalidation', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(90000);
  await withDesktop(info.outputPath('warehouse-extract'), async (page) => {
    const b = (name: string) => page.getByRole('button', { name, exact: true });
    const f = (name: string) => page.getByLabel(name, { exact: true });
    const root = info.outputPath('Harbor');
    await writeExtractionFixture(root);
    const source = resolve(root, 'region/r.-1.0.mca');
    const before = await readFile(source);
    const open = async () => {
      await b('浏览完整世界').click();
      await page.getByLabel('仅浏览和提取，保留当前工程').check();
      await page.locator('[data-world-folder]').setInputFiles(root);
      await expect(f('主世界地图')).toBeVisible();
      await b('提取建筑').click();
    };
    await open();
    await b('添加扣除坐标').click();
    for (const corner of ['起点', '终点'])
      for (const [k, v] of Object.entries({ X: 0, Y: 65, Z: 512 }))
        await f('扣除1' + corner + k).fill(String(v));
    await b('核对选区').click();
    await expect(page.locator('.wb-extraction')).toContainText(/28.*显式空气 21.*扣除 1.*实体 2/);
    await b('记住选区').click();
    await page.screenshot({ path: info.outputPath('extraction.png') });
    await b('核验并恢复选区').click();
    await b('送入单栋工作台').click();
    const box = page.getByRole('dialog', { name: '单栋提取工作台' });
    await expect(box).toBeVisible();
    await expect(box).toContainText('实体 2');
    await b('确认归属').click();
    await b('单栋导出').click();
    const pathField = box.locator('.ex-foot output');
    await expect(pathField).toHaveText(/extraction-\d+\.schem/);
    const file = await pathField.innerText();
    expect(file).toMatch(/OpenWorldForge[\\/]Exports[\\/]extraction-\d+\.schem$/);
    const bytes = await readFile(file);
    const copy = await decodeSchematic(new Uint8Array(bytes));
    expect(copy.offset).toEqual([-2, 64, 510]);
    expect(copy.dataVersion).toBe(3465);
    expect(copy.blocks.filter((block) => !!block.entity)).toHaveLength(2);
    expect(copy.blocks.filter((block) => block.state === 'minecraft:structure_void')).toEqual([
      expect.objectContaining({ x: 2, y: 1, z: 2 }),
    ]);
    expect(copy.blocks.some((block) => block.state.includes('waterlogged=true'))).toBe(true);
    await writeFile(info.outputPath('warehouse.schem'), bytes, { flag: 'wx' });
    if ((await readFile(file)).equals(bytes)) await unlink(file);
    await b('打开副本').click();
    await expect(box).toHaveCount(0);
    await expect(page.getByText('Java · Sponge 蓝图')).toBeVisible();
    expect((await readFile(source)).equals(before)).toBe(true);
  });
});

import { verifyDeepseek34, withMcp34 } from './mcp34-driver';
async function grantTestMcp(page: Page) {
  const studio = page.locator('.smart-studio');
  const btn = (name: string) => studio.getByRole('button', { name, exact: true });
  // Capture our own test grant in this isolated WebView, never touch the OS clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (s: string) => {
          (window as Window & { testGrant?: string }).testGrant = s;
        },
      },
    });
  });
  await btn('启用 MCP').click();
  const port = Number(await studio.locator('.smart-port').getAttribute('data-port'));
  await btn('复制临时密钥').click();
  const secret = await page.evaluate(() => {
    const w = window as Window & { testGrant?: string };
    const key = w.testGrant;
    delete w.testGrant;
    return key;
  });
  if (!secret) throw Error('Missing isolated MCP test grant');
  return { port, secret };
}

test('P1-34 six-shop desktop MCP discovery, execution, replay, restart and batch undo', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110_000);
  const profile = info.outputPath('recognition');
  const open = async (page: Page) => {
    await page.getByRole('button', { name: '帮助', exact: true }).click();
    await page.getByRole('menuitem', { name: '智能识别 · 连排商街' }).click();
    const studio = page.locator('.smart-studio');
    await expect(studio.locator('.smart-item[data-kind=unit]')).toHaveCount(6);
    await expect(studio).toHaveAttribute('data-busy', 'false');
    return studio;
  };
  await withDesktop(profile, async (page) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    const studio = await open(page);
    const btn = (name: string) => studio.getByRole('button', { name, exact: true });
    await page.screenshot({ path: info.outputPath('shops.png') });
    const { port, secret } = await grantTestMcp(page);
    if (process.env.OWF_TEST_DSH === '1') {
      const result = await verifyDeepseek34(port, secret);
      expect(result.total).toBe(7);
      expect(result.readonly).toBe(true);
    }
    await withMcp34(
      port,
      secret,
      async (client) => {
        expect(await client.list()).toEqual(['owf_help', 'owf_run']);
        const h = await client.call('owf_help', { query: '将这排商铺加入素材库' });
        expect(h.total).toBe(7);
        const act = h.actions.find(
          (r: { arguments: { action: string } }) => r.arguments.action === 'store_candidates',
        );
        expect(act.arguments.input.candidateIds.length).toBe(6);
        const [one, two] = await Promise.all([
          client.call('owf_run', act.arguments),
          client.call('owf_run', act.arguments),
        ]);
        const result = one.replayed ? two : one;
        expect([one, two].filter((r) => r.replayed)).toHaveLength(1);
        expect(result.skipped).toEqual([]);
        expect(result.stored).toHaveLength(6);
        expect((await client.call('owf_run', act.arguments)).replayed).toBe(true);
        await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(6);
      },
      'guided',
    );
    await withMcp34(port, secret, async (client) => {
      const list = await client.call('list_candidates');
      const { revision, batchId } = list;
      const frame = await client.call('capture_slice', { view: 'top' });
      expect(frame.size).toBe(320);
      const point = await client.call('resolve_pixel', { frameId: frame.frameId, x: 160, y: 160 });
      expect(point.hit.at[1]).toBe(70);
      const wrong = await client.call('store_candidates', {
        opId: 'wrong',
        revision,
        batchId: 'expired-batch',
        candidateIds: [list.candidates[0].id],
      });
      expect(wrong.error).toBeTruthy();
      const bad = await client.call('subtract_selection', {
        opId: 'out',
        batchId,
        revision,
        candidateId: list.candidates[1].id,
        points: [[700, 0, -4]],
      });
      expect(bad.error).toBeTruthy();
      const edit = await client.call('subtract_selection', {
        opId: 'remove',
        batchId,
        revision,
        candidateId: list.candidates[1].id,
        points: [[-16, 65, -3]],
      });
      expect(edit.revision).toBe(revision + 1);
      const stale = await client.call('resolve_pixel', { frameId: frame.frameId, x: 160, y: 160 });
      expect(stale.error).toBeTruthy();
      const old = await client.call('stop_batch', { opId: 'old', revision, batchId });
      expect(old.error).toBeTruthy();
      const stop = await client.call('stop_batch', {
        opId: 'ok',
        revision: edit.revision,
        batchId,
      });
      expect(stop.stopped).toBe(true);
    });
    await btn('停用 MCP').click();
    await btn('继续').click();
    await btn('撤销').click();
    await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(6);
    await expect(studio).toHaveAttribute('data-busy', 'false');
    expect(problems).toEqual([]);
  });
  await withDesktop(profile, async (page) => {
    const studio = await open(page);
    await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(6);
    await studio.getByRole('button', { name: '撤回本批' }).click();
    await page.getByRole('button', { name: '确认撤回' }).click();
    await expect(studio).toHaveAttribute('data-undone', 'true');
    await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(0);
    await studio.getByRole('button', { name: '新建批次' }).click();
    await page.getByRole('button', { name: '确认新建' }).click();
    await studio.locator('.smart-item[data-kind=unit] button').first().click();
    await studio.getByRole('button', { name: '当前入库' }).click();
    await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(1);
  });
});
test('P1-34 select an ornament, expand and shrink a furniture group without collecting the wall', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  await withDesktop(info.outputPath('furniture'), async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    await btn('帮助').click();
    await page.getByRole('menuitem', { name: '智能识别 · 靠墙书桌' }).click();
    const studio = page.locator('.smart-studio');
    await expect(studio).toHaveAttribute('data-busy', 'false');
    const canvas = page.getByLabel('智能识别视图');
    const r = (await canvas.boundingBox())!;
    await canvas.click({ position: { x: (r.width * 4.5) / 13, y: (r.height * 3.5) / 11 } });
    await btn('识别单件').click();
    await expect(studio.locator('.smart-item[data-active=true]')).toHaveAttribute(
      'data-kind',
      'object',
    );
    const single = await studio.locator('.smart-item[data-active=true]').getAttribute('data-id');
    await btn('扩大一级').click();
    await expect(studio.locator('.smart-item[data-active=true]')).toHaveAttribute(
      'data-kind',
      'set',
    );
    await btn('缩小一级').click();
    await expect(studio.locator('.smart-item[data-active=true]')).toHaveAttribute(
      'data-id',
      single!,
    );
    await page.screenshot({ path: info.outputPath('furniture.png') });
    if (await btn('确认当前').isEnabled()) await btn('确认当前').click();
    await btn('导出当前').click();
    const report = studio.locator('.smart-status');
    await expect(report).toHaveText(/extraction-\d+\.schem/);
    const file = (await report.innerText()).replace(/^已保存 /, '');
    expect(file).toMatch(/OpenWorldForge[\\/]Exports[\\/]extraction-\d+\.schem$/);
    const bytes = await readFile(file);
    const decoded = await decodeSchematic(bytes);
    expect(decoded.blocks).toHaveLength(1);
    expect(decoded.blocks[0]?.state).toBe('minecraft:potted_fern');
    if ((await readFile(file)).equals(bytes)) await unlink(file);
    await btn('当前入库').click();
    await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(1);
  });
});

test('P1-34 browser reads beyond the active 3x3 window and reopens a sparse selection', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(90000);
  await withDesktop(info.outputPath('extended-window'), async (page) => {
    const root = info.outputPath('CrossWindow');
    await writeWorldFixture(root, 1024);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('浏览完整世界').click();
    await page.getByLabel('仅浏览和提取，保留当前工程').check();
    await page.locator('[data-world-folder]').setInputFiles(root);
    await expect(page.getByLabel('主世界地图', { exact: true })).toBeVisible();
    await button('提取建筑').click();
    const set = async (field: string, x: number, y: number, z: number) => {
      for (const [axis, value] of Object.entries({ X: x, Y: y, Z: z }))
        await page.getByLabel(field + axis, { exact: true }).fill(String(value));
    };
    await set('范围起点', -32, 64, -16);
    await set('范围终点', 31, 65, 15);
    await button('添加扣除坐标').click();
    await set('扣除1起点', 0, 65, 0);
    await set('扣除1终点', 0, 65, 0);
    await button('核对选区').click();
    await expect(page.locator('.wb-extraction')).toContainText(/2048.*显式空气 2047.*扣除 1/);
    await button('记住选区').click();
    await button('核验并恢复选区').click();
    await button('送入单栋工作台').click();
    await expect(page.locator('.ex-head')).toContainText('64 × 2 × 32');
  });
});

test('P0 surface resume, revision invalidation and manual layers use the same read-only source', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(110000);
  await withDesktop(info.outputPath('surface'), async (page) => {
    const root = info.outputPath('Harbor'),
      other = info.outputPath('Updated');
    await writeExtractionFixture(root);
    await writeExtractionFixture(other, true);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    const surface = page.locator('[data-surface-done]');
    const open = async (path: string, restored: number) => {
      await button('浏览完整世界').click();
      await page.getByLabel('仅浏览和提取，保留当前工程').check();
      await page.locator('[data-world-folder]').setInputFiles(path);
      await expect(surface).toHaveAttribute('data-surface-done', '4', { timeout: 15000 });
      await expect(surface).toHaveAttribute('data-surface-restored', String(restored));
      await expect(surface).toContainText('底图完成');
    };
    await open(root, 0);
    await button('全图适配').click();
    await expect(page.locator('.wb-progress')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('overview.png') });
    await button('返回出生点').click();
    await expect(page.locator('.wb-progress')).toHaveCount(0);
    await button('进入三维').click();
    const scene = label('只读世界三维视口');
    await expect(scene).toHaveAttribute('data-ready', 'true', { timeout: 15000 });
    await expect(scene).toHaveAttribute('data-layer', 'surface');
    await label('锁定高度 Y').fill('64');
    await button('锁定高度').click();
    await expect(scene).toHaveAttribute('data-layer', 'locked');
    await expect(scene).toHaveAttribute('data-mesh-y', '64');
    await button('恢复自动').click();
    await expect(scene).toHaveAttribute('data-layer', 'surface');
    await button('退出浏览').click();
    await open(root, 4);
    await label('世界 X').fill('-1');
    await button('定位').click();
    await expect(button('返回上一处')).toBeEnabled();
    await button('返回上一处').click();
    await expect(label('世界 X')).toHaveValue('0');
    const map = label('主世界地图');
    const rect = (await map.boundingBox())!;
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.wheel(0, -200);
    await expect(button('放大地图')).toBeDisabled();
    await page.mouse.wheel(0, -200);
    await expect(scene).toHaveAttribute('data-ready', 'true');
    await expect(scene).toHaveAttribute('data-center', '0,512');
    await page.mouse.wheel(0, 200);
    await expect(map).toBeVisible();
    await button('退出浏览').click();
    await open(other, 3);
    await button('退出浏览').click();
  });
});

// Local-only smoke route. Supply disposable copies outside the working tree.
for (const [platform, key] of [
  ['Java', 'OWF_P0_JAVA_ROOT'],
  ['Bedrock', 'OWF_P0_BEDROCK_FILE'],
] as const) {
  const path = process.env[key];
  if (path)
    test('P0 local world ' + platform, async ({}, info) => {
      const full = process.env.OWF_P0_FINISH === '1';
      test.setTimeout(full ? 600000 : 195000);
      await withDesktop(info.outputPath('private-profile'), async (page) => {
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const surface = page.locator('[data-surface-done]');
        await button('浏览完整世界').click();
        await page.getByLabel('仅浏览和提取，保留当前工程').check();
        const started = Date.now();
        await page
          .locator(platform === 'Java' ? '[data-world-folder]' : '[data-mcworld]')
          .setInputFiles(path);
        const message = page.locator('.wb-intro [role=alert]');
        await expect(surface.or(message)).toBeVisible({ timeout: 45000 });
        if (await message.isVisible()) throw Error(await message.innerText());
        const firstMs = Date.now() - started;
        const speed = page.getByLabel('后台补图速度');
        if (await speed.isVisible()) await speed.selectOption('fast');
        const heat = page.getByLabel('建筑热区', { exact: true });
        await expect
          .poll(async () => Number(await surface.getAttribute('data-surface-done')), {
            timeout: 45000,
          })
          .toBeGreaterThan(0);
        await expect
          .poll(
            async () =>
              (await heat.isEnabled()) || /底图完成|扫描结束/.test(await surface.innerText()),
            { timeout: 85000 },
          )
          .toBeTruthy();
        if (full)
          await expect(surface.locator('.wb-coverage')).toContainText(/底图完成|扫描结束/, {
            timeout: 550000,
          });
        const count = (await heat.locator('option').count()) - 1;
        if (await button('暂停补图').isVisible()) {
          await button('暂停补图').click();
          await expect(button('继续补图')).toBeVisible();
          await button('继续补图').click();
        }
        if (count) {
          await heat.selectOption('0');
          await expect(page.locator('.wb-progress')).toHaveCount(0);
        }
        console.log(
          'P0_LOCAL',
          platform,
          JSON.stringify({
            firstMs,
            elapsed: Date.now() - started,
            count,
            warnings: await surface.locator('.wb-warning').allTextContents(),
            summary: await surface.locator('.wb-coverage').innerText(),
            diagnostic: await surface
              .locator('.wb-warning')
              .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('title'))),
          }),
        );
        await button('进入三维').click();
        const scene = page.getByLabel('只读世界三维视口');
        await expect(scene.or(page.locator('.wb-panel [role=alert]')).first()).toBeVisible({
          timeout: 15000,
        });
        if (!(await scene.isVisible()))
          throw Error(await page.locator('.wb-panel [role=alert]').first().innerText());
        await expect(scene).toHaveAttribute('data-ready', 'true', { timeout: 20000 });
        console.log(
          'P0_VIEW',
          platform,
          JSON.stringify({
            elapsed: Date.now() - started,
            horizon: await scene.getAttribute('data-horizon'),
          }),
        );
        if (full) {
          const known = await surface.count();
          expect(known).toBe(0);
          await button('地图').click();
          const done = await surface.getAttribute('data-surface-done');
          await button('退出浏览').click();
          await button('浏览完整世界').click();
          await page.getByLabel('仅浏览和提取，保留当前工程').check();
          await page
            .locator(platform === 'Java' ? '[data-world-folder]' : '[data-mcworld]')
            .setInputFiles(path);
          await expect(surface).toHaveAttribute('data-surface-restored', done!, { timeout: 45000 });
        }
        await button('退出浏览').click();
      });
    });
}

if (process.env.OWF_P0_LOCAL_PART && process.env.OWF_P0_BEDROCK_FILE)
  test('P0 local prop uses native snapshot through guided MCP and reversible library', async ({}, info) => {
    test.setTimeout(100000);
    const { bounds, seed, count } = JSON.parse(process.env.OWF_P0_LOCAL_PART!) as {
      bounds: number[][];
      seed: number[];
      count: number;
    };
    await withDesktop(info.outputPath('private-prop'), async (page) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const field = (name: string) => page.getByLabel(name, { exact: true });
      await button('浏览完整世界').click();
      await page.getByLabel('仅浏览和提取，保留当前工程').check();
      await page.locator('[data-mcworld]').setInputFiles(process.env.OWF_P0_BEDROCK_FILE!);
      await expect(field('主世界地图')).toBeVisible({ timeout: 30000 });
      await field('世界 X').fill(String(seed[0]));
      await field('世界 Z').fill(String(seed[2]));
      await button('定位').click();
      await button('提取建筑').click();
      for (const [corner, label] of ['范围起点', '范围终点'].entries())
        for (const [axis, key] of ['X', 'Y', 'Z'].entries())
          await field(label + key).fill(String(bounds[corner]![axis]));
      await button('核对选区').click();
      await button('送入单栋工作台').click();
      await button('智能识别').click();
      const studio = page.locator('.smart-studio');
      await expect(studio).toHaveAttribute('data-busy', 'false');
      const { port, secret } = await grantTestMcp(page);
      await withMcp34(
        port,
        secret,
        async (client) => {
          const help = await client.call('owf_help', { query: '选择小内饰' });
          const select = help.actions[0].arguments;
          expect(select.action).toBe('select_by_seeds');
          const picked = await client.call('owf_run', {
            action: select.action,
            input: { ...select.input, seeds: [seed] },
          });
          const row = picked.candidates.find(
            (c: { count: number; ready: boolean }) => c.ready && c.count === count,
          );
          expect(row).toBeDefined();
          const store = await client.call('owf_help', { query: '保存 ' + row.id });
          const args = store.actions[0].arguments;
          expect(args.input.candidateIds).toEqual([row.id]);
          const accepted = await client.call('owf_run', args);
          expect(accepted.skipped).toEqual([]);
          expect(accepted.stored).toEqual([row.id]);
          const listed = await client.call('owf_help', { query: '只看对象' });
          expect(
            listed.candidates.some(
              (c: { id: string; saved: boolean }) => c.id === row.id && c.saved,
            ),
          ).toBe(true);
          const undo = await client.call('owf_help', { query: '撤回本批' });
          expect((await client.call('owf_run', undo.actions[0].arguments)).undone).toBe(true);
        },
        'guided',
      );
    });
  });

test('P0 roof probe separates a blocked margin and strictly rechecks the new box', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(95000);
  await withDesktop(info.outputPath('probe'), async (page) => {
    const root = info.outputPath('Envelope');
    await writeExtractionFixture(root, false, true);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    await button('浏览完整世界').click();
    await page.getByLabel('仅浏览和提取，保留当前工程').check();
    await page.locator('[data-world-folder]').setInputFiles(root);
    await button('提取建筑').click();
    await button('点屋顶选楼').click();
    await label('主世界地图').click();
    await expect(label('范围起点X')).toHaveValue('-6');
    await expect(label('范围起点Y')).toHaveValue('64');
    await expect(label('范围终点Y')).toHaveValue('79');
    await expect(label('范围终点Z')).toHaveValue('518');
    await button('预检边界').click();
    await expect(page.locator('.wb-probe')).toContainText('受阻 1 格');
    await expect(page.locator('.wb-blockers')).toContainText('-6, 73, 506');
    await expect(button('送入单栋工作台')).toHaveCount(0);
    await button('核对选区').click();
    await expect(page.locator('.wb-panel [role=alert]')).toContainText('实体');
    await expect(button('送入单栋工作台')).toHaveCount(0);
    await button('框回此栋').click();
    await expect(label('范围起点X')).toHaveValue('-5');
    await button('恢复原框').click();
    await expect(label('范围起点X')).toHaveValue('-6');
    await button('预检边界').click();
    await button('框回此栋').click();
    await button('核对选区').click();
    await button('送入单栋工作台').click();
    await expect(page.locator('.ex-head')).toBeVisible();
  });
});

const trialRoofs = process.env.OWF_P0_ROOFS;
if (trialRoofs)
  for (const [platform, key] of [
    ['Java', 'OWF_P0_JAVA_ROOT'],
    ['Bedrock', 'OWF_P0_BEDROCK_FILE'],
  ] as const) {
    const path = process.env[key];
    const points = (JSON.parse(trialRoofs) as Record<string, [number, number][]>)[platform];
    if (path && points?.length)
      test('P0 targeted roof checks ' + platform, async ({}, info) => {
        test.setTimeout(180000);
        await withDesktop(info.outputPath('own-world'), async (page) => {
          const button = (name: string) => page.getByRole('button', { name, exact: true });
          const label = (name: string) => page.getByLabel(name, { exact: true });
          await button('浏览完整世界').click();
          await page.getByLabel('仅浏览和提取，保留当前工程').check();
          await page
            .locator(platform === 'Java' ? '[data-world-folder]' : '[data-mcworld]')
            .setInputFiles(path);
          const panel = page.locator('.wb-extraction');
          let usable = 0;
          for (const [index, [x, z]] of points.entries()) {
            await label('世界 X').fill(String(x));
            await label('世界 Z').fill(String(z));
            await button('定位').click();
            await expect(page.locator('.wb-progress')).toHaveCount(0);
            await button('提取建筑').click();
            await button('重置到中心').click();
            await button('点屋顶选楼').click();
            await label('主世界地图').click();
            await expect(page.locator('.wb-progress')).toHaveCount(0);
            const located = await panel.getByText(/屋面线索/).isVisible();
            if (located) {
              await button('预检边界').click();
              await expect(page.locator('.wb-progress')).toHaveCount(0);
            }
            const preflight = await page.locator('.wb-probe').allTextContents();
            if (preflight.length) usable++;
            const alerts = await page.locator('.wb-panel [role=alert]').allTextContents();
            const bounds = await panel
              .locator('input')
              .evaluateAll((rows) => rows.map((n) => (n as HTMLInputElement).value));
            console.log(
              'P0_ROOF',
              platform,
              index,
              JSON.stringify({ located, preflight, alerts, bounds }),
            );
            if (process.env.OWF_P0_STORE_ROOT === platform && index === 0) {
              await button('核对选区').click();
              await button('送入单栋工作台').click();
              await button('智能识别').click();
              const studio = page.locator('.smart-studio');
              await expect(studio).toHaveAttribute('data-busy', 'false');
              const house = studio.locator('.smart-item[data-kind=building][data-pending=false]');
              await expect(house).toHaveCount(1);
              await house.locator('button').first().click();
              await expect(button('当前入库')).toBeEnabled();
              await button('当前入库').click();
              await expect(house).toHaveAttribute('data-saved', 'true');
              await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(1);
              await expect(
                studio.locator('.smart-item[data-kind=unit][data-saved=true]'),
              ).toHaveCount(0);
              await button('撤回本批').click();
              await button('确认撤回').click();
              await expect(studio).toHaveAttribute('data-undone', 'true');
              break;
            }
            await button('提取建筑').click();
          }
          expect(usable).toBeGreaterThan(0);
        });
      });
  }

async function openGuidedShops(page: Page) {
  await page.getByRole('button', { name: '帮助', exact: true }).click();
  await page.getByRole('menuitem', { name: '智能识别 · 连排商街' }).click();
  const studio = page.locator('.smart-studio');
  await expect(studio.locator('.smart-item[data-kind=unit][data-guided=false]')).toHaveCount(6);
  await expect(studio).toHaveAttribute('data-busy', 'false');
  return studio;
}

test('P0 three-dimensional picking keeps the same column on different levels', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(90000);
  await withDesktop(info.outputPath('mask-picking'), async (page) => {
    const studio = await openGuidedShops(page);
    const button = (name: string) => studio.getByRole('button', { name, exact: true });
    await button('三维蒙版').click();
    const view = studio.getByLabel('三维蒙版视口');
    await expect(view).toHaveAttribute('data-ready', 'true');
    await expect(button('负点')).toBeDisabled();
    const area = (await view.boundingBox())!;
    const point = async (fraction: number, y: number) => {
      const position = { x: area.width * fraction, y: area.height * 0.5 };
      await view.hover({ position });
      await expect(view).toHaveAttribute('data-hit-at', new RegExp(',' + y + ','));
      const at = (await view.getAttribute('data-hit-at'))!.split(',').map(Number);
      await view.click({ position });
      await expect(studio).toHaveAttribute('data-busy', 'false');
      return at;
    };
    await button('俯视').click();
    const high = await point(0.35, 70);
    await expect(view).toHaveAttribute('data-positive', '1');
    await studio.getByLabel('揭顶高度 Y').press('Home');
    await expect(view).toHaveAttribute('data-cut-y', '65');
    const low = await point(0.35, 65);
    expect(low).toEqual([high[0], 65, high[2]]);
    await expect(view).toHaveAttribute('data-positive', '2');
    await button('负点').click();
    await point(0.72, 65);
    await expect(view).toHaveAttribute('data-negative', '1');
    await button('共享点').click();
    await point(0.5, 65);
    await expect(view).toHaveAttribute('data-shared', '1');
    await button('删点').click();
    await point(0.5, 65);
    await expect(view).toHaveAttribute('data-shared', '0');
    await button('撤销').click();
    await expect(view).toHaveAttribute('data-shared', '1');
    await button('重做').click();
    await expect(view).toHaveAttribute('data-shared', '0');
    await expect(studio.locator('.smart-item[data-guided=true]')).toHaveCount(1);
    await button('恢复全部高度').click();
    await button('复位视角').click();
    await page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.5);
    await expect(view).toHaveAttribute('data-hit-face', /[0-5]/);
    const face = await view.getAttribute('data-hit-face');
    await page.mouse.down();
    await page.mouse.move(
      area.x + area.width * 0.5 + area.height * 0.49,
      area.y + area.height * 0.5,
      { steps: 10 },
    );
    await page.mouse.up();
    await page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.5);
    await expect(view).toHaveAttribute('data-hit-face', /[0-5]/);
    await expect(view).not.toHaveAttribute('data-hit-face', face!);
    await expect(view).toHaveAttribute('data-positive', '2');
    await expect(view).toHaveAttribute('data-negative', '1');
  });
});

test('P0 guided MCP to human confirmation and local trace across restart', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(100000);
  const profile = info.outputPath('mask-bridge');
  const positive = [
      [-14, 65, 0],
      [-15, 70, 2],
    ],
    negative = [[-9, 65, 0]],
    shared = [[-11, 67, 1]];
  let id = '';
  await withDesktop(profile, async (page) => {
    const studio = await openGuidedShops(page);
    const button = (name: string) => studio.getByRole('button', { name, exact: true });
    const { port, secret } = await grantTestMcp(page);
    await withMcp34(
      port,
      secret,
      async (client) => {
        const help = await client.call('owf_help', { query: '三维蒙版正负点' });
        const draft = help.actions[0].arguments;
        expect(draft.action).toBe('guide_mask');
        const first = { ...draft, input: { ...draft.input, positive: [positive[0]], negative } };
        const created = await client.call('owf_run', first);
        expect(created.mask).toMatchObject({
          ready: false,
          mask: { positive: 1, negative: 1, shared: 0, editable: true },
        });
        id = created.mask.id;
        expect((await client.call('owf_run', first)).replayed).toBe(true);
        const refine = (await client.call('owf_help', { query: '细化蒙版 ' + id })).actions[0]
          .arguments;
        expect(refine.input.candidateId).toBe(id);
        const second = await client.call('owf_run', {
          ...refine,
          input: { ...refine.input, positive, negative, shared },
        });
        expect(second.mask).toMatchObject({
          id,
          count: 210,
          ready: false,
          mask: { positive: 2, negative: 1, shared: 1 },
        });
        const check = await client.call('owf_run', {
          action: 'inspect_candidate',
          input: { candidateId: id },
        });
        expect(check.guidance).toEqual({ positive, negative, shared });
        const blocked = await client.call('owf_run', {
          action: 'store_candidates',
          input: {
            opId: 'pending',
            revision: second.revision,
            batchId: second.batchId,
            candidateIds: [id],
          },
        });
        expect(blocked.stored).toEqual([]);
        await button('三维蒙版').click();
        const view = studio.getByLabel('三维蒙版视口');
        await expect(view).toHaveAttribute('data-mask', id);
        await expect(button('导出标注记录')).toBeDisabled();
        await button('确认当前').click();
        await expect(button('正点')).toBeDisabled();
        await expect(button('导出标注记录')).toBeEnabled();
        const started = Date.now();
        await button('导出标注记录').click();
        const status = studio.locator('.smart-status');
        await expect(status).toHaveText(/标注记录已导出 · .*mask-\d+\.json/);
        const file = (await status.innerText()).split(' · ').at(-1)!;
        expect(basename(dirname(file))).toBe('Annotations');
        expect(basename(file)).toMatch(/^mask-\d+\.json$/);
        expect(Number(basename(file).slice(5, -5))).toBeGreaterThanOrEqual(started);
        const data = await readFile(file);
        const log = JSON.parse(data.toString());
        expect(log).toMatchObject({
          schema: 'owf-guided-mask-v1',
          candidateId: id,
          min: [-17, 64, -4],
          size: [33, 9, 11],
          source: { platform: 'java', dimension: 'overworld' },
        });
        expect(log.source.sourceGroup).toMatch(/^[0-9a-f]{64}$/);
        expect(log.steps.map((s: { source: string }) => s.source)).toEqual([
          'automatic',
          'automatic',
          'human',
        ]);
        expect(log.steps.at(-1)).toMatchObject({ action: 'confirm', positive, negative, shared });
        expect(log.confirmedSlots).toHaveLength(210);
        const info = await client.call('owf_run', { action: 'get_batch', input: {} });
        expect(JSON.stringify(info)).not.toContain('Annotations');
        if ((await readFile(file)).equals(data)) await unlink(file);
        const store = await client.call('owf_run', {
          action: 'store_candidates',
          input: {
            opId: 'accepted',
            revision: info.revision,
            batchId: info.batchId,
            candidateIds: [id],
          },
        });
        expect(store.stored).toEqual([id]);
        const guided = studio.locator('.smart-item[data-guided=true]');
        await expect(guided).toHaveAttribute('data-saved', 'true');
        await button('撤销').click();
        await expect(guided).toHaveAttribute('data-saved', 'false');
        await expect(button('重做')).toBeEnabled();
        await expect(button('导出标注记录')).toBeDisabled();
      },
      'guided',
    );
  });
  await withDesktop(profile, async (page) => {
    const studio = await openGuidedShops(page);
    await studio.getByRole('button', { name: '三维蒙版', exact: true }).click();
    const view = studio.getByLabel('三维蒙版视口');
    await expect(view).toHaveAttribute('data-mask', id);
    await expect(view).toHaveAttribute('data-mask-size', '210');
    await expect(studio.locator('.smart-item[data-guided=true]')).toHaveAttribute(
      'data-saved',
      'false',
    );
    await studio.getByRole('button', { name: '重做', exact: true }).click();
    await expect(studio.locator('.smart-item[data-guided=true]')).toHaveAttribute(
      'data-saved',
      'true',
    );
    await expect(studio.getByRole('button', { name: '导出标注记录' })).toBeEnabled();
  });
});

if (process.env.OWF_P0_LOCAL_GUIDES) {
  type LocalGuide = {
    platform: 'Java' | 'Bedrock';
    bounds: number[][];
    positive: number[][];
    negative: number[][];
    shared: number[][];
    count: number;
  };
  const cases = JSON.parse(process.env.OWF_P0_LOCAL_GUIDES) as LocalGuide[];
  for (const [i, c] of cases.entries()) {
    test('P0 local guided ' + c.platform + ' ' + i, async ({}, info) => {
      test.setTimeout(120000);
      const path =
        c.platform === 'Java' ? process.env.OWF_P0_JAVA_ROOT : process.env.OWF_P0_BEDROCK_FILE;
      if (!path) throw Error('Missing private test snapshot');
      await withDesktop(info.outputPath('private-guide'), async (page) => {
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const field = (name: string) => page.getByLabel(name, { exact: true });
        await button('浏览完整世界').click();
        await page.getByLabel('仅浏览和提取，保留当前工程').check();
        await page
          .locator(c.platform === 'Java' ? '[data-world-folder]' : '[data-mcworld]')
          .setInputFiles(path);
        await expect(field('主世界地图')).toBeVisible({ timeout: 45000 });
        await field('世界 X').fill(String(c.positive[0]![0]));
        await field('世界 Z').fill(String(c.positive[0]![2]));
        await button('定位').click();
        await button('提取建筑').click();
        for (const [corner, label] of ['范围起点', '范围终点'].entries())
          for (const [axis, key] of ['X', 'Y', 'Z'].entries())
            await field(label + key).fill(String(c.bounds[corner]![axis]));
        await button('核对选区').click();
        await button('送入单栋工作台').click();
        await button('智能识别').click();
        const studio = page.locator('.smart-studio');
        await expect(studio).toHaveAttribute('data-busy', 'false');
        const { port, secret } = await grantTestMcp(page);
        await withMcp34(
          port,
          secret,
          async (client) => {
            const help = await client.call('owf_help', { query: '三维蒙版正负点' });
            const draft = help.actions[0].arguments;
            expect(draft.action).toBe('guide_mask');
            const create = await client.call('owf_run', {
              ...draft,
              input: { ...draft.input, positive: [c.positive[1]] },
            });
            expect(create.mask).toMatchObject({ ready: false, mask: { positive: 1 } });
            const id = create.mask.id;
            const refine = (await client.call('owf_help', { query: '细化蒙版 ' + id })).actions[0]
              .arguments;
            const { positive, negative, shared } = c;
            const final = await client.call('owf_run', {
              ...refine,
              input: { ...refine.input, candidateId: id, positive, negative, shared },
            });
            expect(final.mask).toMatchObject({
              id,
              count: c.count,
              ready: false,
              mask: { positive: 2, negative: 1, shared: 1 },
            });
            const check = await client.call('owf_run', {
              action: 'inspect_candidate',
              input: { candidateId: id },
            });
            expect(check.guidance).toMatchObject({
              positive: expect.arrayContaining(positive),
              negative,
              shared,
            });
            await button('三维蒙版').click();
            const view = studio.getByLabel('三维蒙版视口');
            await expect(view).toHaveAttribute('data-ready', 'true');
            await expect(view).toHaveAttribute('data-mask-size', String(c.count));
            await expect(button('导出标注记录')).toBeDisabled();
            await expect(button('确认当前')).toBeEnabled();
            await button('撤销').click();
            await expect(view).toHaveAttribute('data-positive', '1');
            await expect(view).toHaveAttribute('data-mask-size', String(create.mask.count));
            await button('重做').click();
            await expect(view).toHaveAttribute('data-mask-size', String(c.count));
            console.log('native mask', c.platform, create.mask.count, final.mask.count);
          },
          'guided',
        );
      });
    });
  }
}

async function enterTopologyWindow(
  page: Page,
  input: string,
  bounds: number[][],
  mode?: 'lossless' | 'training' | 'building',
  locate?: number[],
  trial?: { platform: string; frame: { bounds: number[][]; rounds: number } },
  javaGeometry = false,
) {
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await btn('浏览完整世界').click();
  await page.getByLabel('仅浏览和提取，保留当前工程').check();
  const bedrock = trial ? trial.platform === 'Bedrock' : !!mode && !javaGeometry;
  await page.locator(bedrock ? '[data-mcworld]' : '[data-world-folder]').setInputFiles(input);
  await expect(field('主世界地图')).toBeVisible({ timeout: 35000 });
  for (const [k, axis] of [
    [0, 'X'],
    [2, 'Z'],
  ] as const)
    await field('世界 ' + axis).fill(
      String(locate?.[k / 2] ?? Math.floor((bounds[0]![k]! + bounds[1]![k]!) / 2)),
    );
  await btn('定位').click();
  await btn('提取建筑').click();
  for (const [i, label] of ['范围起点', '范围终点'].entries())
    for (const [k, axis] of ['X', 'Y', 'Z'].entries())
      await field(label + axis).fill(String(bounds[i]![k]));
  if (mode) {
    if (bedrock) await expect(field('提取模式')).toHaveValue('lossless');
    await expect(field('几何识别')).not.toBeChecked();
    if (mode === 'lossless') await field('几何识别').check();
    else await field('提取模式').selectOption(mode);
    await expect(field('几何识别')).toBeChecked();
  }
  if (trial) {
    await btn('自动扩框并核对').click();
    const ready = page.locator('[data-auto-rounds]');
    await expect(ready).toBeVisible({ timeout: 45000 });
    trial.frame.rounds = Number(await ready.getAttribute('data-auto-rounds'));
    trial.frame.bounds = await Promise.all(
      ['范围起点', '范围终点'].map((label) =>
        Promise.all(['X', 'Y', 'Z'].map(async (k) => Number(await field(label + k).inputValue()))),
      ),
    );
  } else await btn('核对选区').click();
  if (mode) await btn('送入智能工作台').click();
  else {
    await btn('送入单栋工作台').click();
    await btn('智能识别').click();
  }
  const studio = page.locator('.smart-studio');
  await expect(studio).toHaveAttribute('data-busy', 'false');
  return studio;
}

if (process.env.OWF_LEGACY_VIEW && process.env.OWF_P0_JAVA_ROOT) {
  test('local original legacy Java map and region preview are read only', async ({}, info) => {
    test.setTimeout(125000);
    const root = process.env.OWF_P0_JAVA_ROOT!;
    const [x, z] = JSON.parse(process.env.OWF_LEGACY_VIEW!) as [number, number];
    const region = resolve(
      root,
      'region',
      'r.' + Math.floor(x / 512) + '.' + Math.floor(z / 512) + '.mca',
    );
    const before = await readFile(region);
    await withDesktop(info.outputPath('old-world'), async (page) => {
      const b = (name: string) => page.getByRole('button', { name, exact: true });
      const f = (name: string) => page.getByLabel(name, { exact: true });
      await b('浏览完整世界').click();
      await page.getByLabel('仅浏览和提取，保留当前工程').check();
      await page.locator('[data-world-folder]').setInputFiles(root);
      await expect(f('主世界地图')).toBeVisible({ timeout: 30000 });
      await f('世界 X').fill(String(x));
      await f('世界 Z').fill(String(z));
      await b('进入三维').click();
      const scene = f('只读世界三维视口');
      await expect(scene).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
      await expect(scene).toHaveAttribute('data-layer', 'surface');
      await expect(page.locator('[data-world-pick]')).toContainText('minecraft:');
      await page.screenshot({ path: info.outputPath('original-world.png') });
      const iso = page
        .locator('.wb-scene-tools')
        .getByRole('button', { name: '等轴', exact: true });
      await iso.click();
      await expect(iso).toHaveAttribute('aria-pressed', 'true');
      await expect(scene).toHaveAttribute('data-ready', 'true');
      await page.screenshot({ path: info.outputPath('original-iso.png') });
    });
    await withDesktop(info.outputPath('old-region'), async (page) => {
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: '打开世界', exact: true }).click();
      await page.getByRole('button', { name: '打开工程、结构或区域', exact: true }).click();
      await (await chooser).setFiles(region);
      await expect(page.getByText(basename(region), { exact: false }).first()).toBeVisible({
        timeout: 30000,
      });
      await expect(page.getByText(/^[\d,]+ 个方块$/).first()).toBeVisible({ timeout: 30000 });
      await page.screenshot({ path: info.outputPath('original-region.png') });
    });
    expect(before.equals(await readFile(region))).toBe(true);
  });
}

// Operator-supplied local windows only. No cloud client, candidate changes or asset writes.
if (process.env.OWF_TOWN_SURVEY && process.env.OWF_P0_JAVA_ROOT) {
  const windows = JSON.parse(process.env.OWF_TOWN_SURVEY) as number[][][];
  for (const [i, bounds] of windows.entries())
    test('local town MCP survey ' + i, async ({}, info) => {
      test.setTimeout(125000);
      await withDesktop(info.outputPath('survey'), async (page) => {
        page.setDefaultTimeout(15000);
        try {
          await enterTopologyWindow(
            page,
            process.env.OWF_P0_JAVA_ROOT!,
            bounds,
            'lossless',
            undefined,
            undefined,
            true,
          );
        } catch (error) {
          await page.screenshot({ path: info.outputPath('open-error.png') });
          throw error;
        }
        const { port, secret } = await grantTestMcp(page);
        await withMcp34(
          port,
          secret,
          async (client) => {
            const tools = await client.list();
            const guide = await client.call('owf_help', {
              query: '查看道路、水岸与建筑，俯视取图',
            });
            const call = (action: string, input: Record<string, unknown> = {}) =>
              client.call('owf_run', { action, input });
            const overview = await call('observe');
            expect(guide.actions[0].arguments.action).toBe('survey_area');
            const area = await call('survey_area');
            expect(area.sections).toHaveLength(2);
            expect(area.visibleColumns).toBeGreaterThan(0);
            expect(area.revision).toBe(overview.revision);
            const shot = await client.observeImage('owf_run', {
              action: 'capture_slice',
              input: { view: 'top' },
            });
            expect(shot.result.error).toBeUndefined();
            expect(shot.image).toBeTruthy();
            await writeFile(info.outputPath('top.png'), shot.image!);
            const samples = [];
            expect(shot.result.samples.length).toBeGreaterThan(0);
            for (const { x, y } of shot.result.samples) {
              const hit = await call('resolve_pixel', { frameId: shot.result.frameId, x, y });
              expect(hit.hit?.at).toHaveLength(3);
              samples.push(hit.hit);
            }
            const [crossX, , crossZ] = samples[0].at;
            const detail = await call('survey_area', { crossX, crossZ });
            expect(detail.sections.map((section: { fixed: number }) => section.fixed)).toEqual([
              crossZ,
              crossX,
            ]);
            const denied = await call('survey_area', { crossX: bounds[0]![0]! - 1 });
            expect(denied.error).toBeTruthy();
            const side = await client.observeImage('owf_run', {
              action: 'capture_slice',
              input: { view: 'front' },
            });
            if (side.image) await writeFile(info.outputPath('side.png'), side.image);
            const summary = {
              tools,
              guide,
              overview,
              frame: shot.result,
              samples,
              side: side.result,
              area,
              detail,
            };
            await writeFile(info.outputPath('survey.json'), JSON.stringify(summary));
            console.log(
              'MCP survey',
              i,
              tools,
              overview.candidates?.length,
              overview.error,
              shot.result.size,
              samples.filter(Boolean).length,
              side.result.error,
            );
          },
          'guided',
        );
      });
    });
}

test('P0 topology separates connected roofs and keeps a bridge for review across four regions', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(90000);
  const folder = info.outputPath('linked');
  await writeExtractionFixture(folder, false, 'linked');
  await withDesktop(info.outputPath('linked-profile'), async (page) => {
    const studio = await enterTopologyWindow(page, folder, [
      [-15, 64, 504],
      [14, 76, 520],
    ]);
    await expect(studio.locator('.smart-item[data-pending=false][data-kind=building]')).toHaveCount(
      2,
    );
    await expect(studio.locator('.smart-item[data-kind=space][data-pending=true]')).toHaveCount(1);
    await studio
      .locator('.smart-item[data-kind=building]')
      .first()
      .locator('button')
      .first()
      .click();
    await studio.getByRole('button', { name: '用自动点生成蒙版', exact: true }).click();
    const canvas = studio.getByLabel('三维蒙版视口');
    await expect(canvas).toHaveAttribute('data-positive', '2');
    await expect(canvas).toHaveAttribute('data-negative', '1');
    await expect(canvas).toHaveAttribute('data-shared', '0');
    await expect(studio.locator('.smart-item[data-guided=true][data-pending=true]')).toHaveCount(1);
    await studio.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(studio.locator('.smart-item[data-guided=true]')).toHaveCount(0);
    const { port, secret } = await grantTestMcp(page);
    await withMcp34(
      port,
      secret,
      async (client) => {
        const view = await client.call('owf_help', { query: '整栋建筑入库' });
        const store = view.actions[0].arguments;
        expect(store.action).toBe('store_candidates');
        expect(store.input.candidateIds).toHaveLength(2);
        const bridge = view.candidates.find((c: { kind: string }) => c.kind === 'space');
        expect(bridge).toMatchObject({ count: 16, ready: false });
        expect(store.input.candidateIds).not.toContain(bridge.id);
        const saved = await client.call('owf_run', store);
        expect(saved.stored).toEqual(store.input.candidateIds);
        await expect(studio.locator('.smart-item[data-saved=true]')).toHaveCount(2);
        const undo = await client.call('owf_help', { query: '撤回本批' });
        expect((await client.call('owf_run', undo.actions[0].arguments)).undone).toBe(true);
      },
      'guided',
    );
  });
});

if (process.env.OWF_P0_ENTITY_WINDOW && process.env.OWF_P0_BEDROCK_FILE) {
  for (const mode of ['building', 'training', 'lossless'] as const)
    test('P0 local entity mode ' + mode, async ({}, info) => {
      test.setTimeout(90000);
      const spec = JSON.parse(process.env.OWF_P0_ENTITY_WINDOW!) as {
        bounds: number[][];
        entities: number;
      };
      await withDesktop(info.outputPath('private-mode'), async (page) => {
        const studio = await enterTopologyWindow(
          page,
          process.env.OWF_P0_BEDROCK_FILE!,
          spec.bounds,
          mode,
        );
        await expect(studio).toHaveAttribute('data-extraction-mode', mode);
        await expect(studio).toHaveAttribute('data-restricted-count', '0');
        const stripped = mode === 'lossless' ? 0 : spec.entities;
        await expect(studio).toHaveAttribute('data-stripped-count', String(stripped));
        await expect(studio.locator('.smart-item[data-kind=building]').first()).toBeVisible();
        const { port, secret } = await grantTestMcp(page);
        await withMcp34(
          port,
          secret,
          async (client) => {
            const status = await client.call('owf_run', { action: 'get_batch', input: {} });
            expect(status).toMatchObject({
              mode,
              restrictedCount: 0,
              strippedCount: stripped,
              libraryAllowed: mode !== 'training',
            });
            expect(JSON.stringify(status)).not.toMatch(/nativeProof|sourceGroup|entityVersions/);
            const items = await client.call('owf_run', { action: 'list_candidates', input: {} });
            expect(items.candidates.length).toBeGreaterThan(0);
            if (mode === 'training')
              expect(items.candidates.every((c: { ready: boolean }) => !c.ready)).toBe(true);
          },
          'guided',
        );
      });
    });
}

test('P0 Java geometry preserves a verified building beside an unsupported chest', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(85000);
  const root = info.outputPath('java-geometry');
  await writeExtractionFixture(root, false, true);
  await withDesktop(info.outputPath('p'), async (page) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('浏览完整世界').click();
    await page.getByLabel('仅浏览和提取，保留当前工程').check();
    await page.locator('[data-world-folder]').setInputFiles(root);
    await button('提取建筑').click();
    await button('点屋顶选楼').click();
    await page.getByLabel('主世界地图', { exact: true }).click();
    await expect(page.getByLabel('范围起点X', { exact: true })).toHaveValue('-6');
    await expect(page.getByLabel('提取模式', { exact: true })).toHaveCount(0);
    await page.getByLabel('几何识别', { exact: true }).check();
    await button('核对选区').click();
    await button('送入智能工作台').click();
    const studio = page.locator('.smart-studio');
    await expect(studio).toHaveAttribute('data-extraction-mode', 'lossless');
    await expect(studio).toHaveAttribute('data-restricted-count', '1');
    await expect(studio).toHaveAttribute('data-busy', 'false');
    await expect(studio.locator('.smart-status')).toContainText('识别完成');
    await expect(studio).toHaveAttribute('data-revision', /^[1-9]\d*$/);
    const building = studio.locator(
      '.smart-item[data-kind=building][data-pending=false][data-blocked="0"]',
    );
    await expect(building).toHaveCount(1);
    await building.locator('button').first().click();
    await button('当前入库').click();
    await expect(building).toHaveAttribute('data-saved', 'true');
  });
});

if (process.env.OWF_P0_TOPOLOGY_WINDOW && process.env.OWF_P0_JAVA_ROOT)
  test('P0 local topology exposes actual room anchors and keeps all detached suggestions pending', async ({}, info) => {
    test.setTimeout(125000);
    const spec = JSON.parse(process.env.OWF_P0_TOPOLOGY_WINDOW!) as {
      bounds: number[][];
      units: number;
    };
    await withDesktop(info.outputPath('p'), async (page) => {
      const studio = await enterTopologyWindow(page, process.env.OWF_P0_JAVA_ROOT!, spec.bounds);
      await expect(studio.locator('.smart-status')).toContainText('识别完成');
      const units = studio.locator(
        '.smart-item[data-kind=unit][data-pending=true][data-guided=false]',
      );
      await expect(units).toHaveCount(spec.units);
      const { port, secret } = await grantTestMcp(page);
      await withMcp34(
        port,
        secret,
        async (client) => {
          const view = await client.call('owf_run', { action: 'list_candidates', input: {} });
          const pick = view.candidates.filter((c: { kind: string }) => c.kind === 'unit');
          expect(pick).toHaveLength(spec.units);
          const inspect = async (candidateId: string) =>
            client.call('owf_run', { action: 'inspect_candidate', input: { candidateId } });
          for (const item of pick) {
            const detail = await inspect(item.id);
            expect(detail.ready).toBe(false);
            expect(detail.suggestedPins.positive.length).toBeGreaterThan(0);
            expect(detail.suggestedPins.negative.length).toBeGreaterThan(0);
            await units.nth(pick.indexOf(item)).locator('button').first().click();
            await studio.getByRole('button', { name: '用自动点生成蒙版', exact: true }).click();
            await expect(
              studio.locator('.smart-item[data-guided=true][data-pending=true]'),
            ).toHaveCount(1);
            const canvas = studio.getByLabel('三维蒙版视口');
            await expect(canvas).toHaveAttribute('data-mask-size', String(item.count));
            const id = await canvas.getAttribute('data-mask');
            expect(id).toBeTruthy();
            const mask = await inspect(id!);
            expect(mask.guidance).toEqual(detail.suggestedPins);
            expect(mask.ready).toBe(false);
            await studio.getByRole('button', { name: '撤销', exact: true }).click();
            await expect(studio.locator('.smart-item[data-guided=true]')).toHaveCount(0);
          }
        },
        'guided',
      );
    });
  });

async function analyzeStreet(page: Page, source: string, platform: string, bounds: number[][]) {
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await btn('浏览完整世界').click();
  await page.getByLabel('仅浏览和提取，保留当前工程').check();
  await page
    .locator(platform === 'Java' ? '[data-world-folder]' : '[data-mcworld]')
    .setInputFiles(source);
  await expect(field('主世界地图')).toBeVisible({ timeout: 40000 });
  for (const [k, axis] of [
    [0, 'X'],
    [2, 'Z'],
  ] as const)
    await field('世界 ' + axis).fill(String(Math.floor((bounds[0]![k]! + bounds[1]![k]!) / 2)));
  await btn('定位').click();
  await expect(page.locator('.wb-progress')).toHaveCount(0);
  await btn('提取建筑').click();
  for (const [i, label] of ['范围起点', '范围终点'].entries())
    for (const [k, axis] of ['X', 'Y', 'Z'].entries())
      await field(label + axis).fill(String(bounds[i]![k]));
  await expect(btn('核对选区')).toBeDisabled();
  await expect(btn('预检边界')).toBeDisabled();
  if (platform === 'Bedrock') await field('提取模式').selectOption('building');
  else await field('几何识别').check();
  await btn('街区分析').click();
  const district = page.locator('.wb-district');
  const error = page.locator('.wb-panel [role=alert]');
  await expect(district.or(error).first()).toBeVisible({ timeout: 60000 });
  if (await error.isVisible()) throw Error(await error.innerText());
  await expect(district).toContainText('街区候选');
  await expect(btn('核对选区')).toBeDisabled();
  await expect(btn('送入智能工作台')).toHaveCount(0);
  return { district, btn, field };
}

test('P0 tiled district joins crossing structures then revalidates a smaller crop', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(105000);
  const source = info.outputPath('town');
  await writeDistrictFixture(source);
  await withDesktop(info.outputPath('p'), async (page) => {
    const { district, btn, field } = await analyzeStreet(page, source, 'Java', [
      [-48, 64, -16],
      [47, 111, 31],
    ]);
    await expect(district).toHaveAttribute('data-district-tiles', '4');
    await expect(district).toHaveAttribute('data-district-count', '2');
    await field('街区候选').selectOption('1');
    await btn('框回此栋').click();
    await expect(btn('核对选区')).toBeEnabled();
    await expect(field('几何识别')).toBeChecked();
    await btn('恢复原框').click();
    await expect(field('范围起点X')).toHaveValue('-48');
    await expect(field('街区候选')).toHaveValue('1');
    await btn('框回此栋').click();
    await btn('核对选区').click();
    await btn('送入智能工作台').click();
    await expect(page.locator('.smart-studio')).toHaveAttribute('data-revision', /^[1-9]\d*$/);
    await expect(page.locator('.smart-item[data-kind=building]').first()).toBeVisible();
  });
});

if (process.env.OWF_P0_DISTRICTS) {
  const windows = JSON.parse(process.env.OWF_P0_DISTRICTS) as {
    platform: 'Java' | 'Bedrock';
    bounds: number[][];
  }[];
  for (const [i, r] of windows.entries()) {
    test('P0 local district ' + r.platform + ' ' + i, async ({}, info) => {
      test.setTimeout(135000);
      await withDesktop(info.outputPath('p'), async (page) => {
        const source =
          r.platform === 'Java' ? process.env.OWF_P0_JAVA_ROOT : process.env.OWF_P0_BEDROCK_FILE;
        if (!source) throw Error('Local test input required');
        const { district, btn } = await analyzeStreet(page, source, r.platform, r.bounds);
        const n = Number(await district.getAttribute('data-district-count'));
        const k = Number(await district.getAttribute('data-district-tiles'));
        expect(k).toBeGreaterThan(1);
        expect(n).toBeGreaterThan(0);
        console.log(
          'District',
          i,
          r.platform,
          k,
          n,
          'can reframe',
          await btn('框回此栋').isVisible(),
        );
        if (await btn('框回此栋').isVisible()) {
          await btn('框回此栋').click();
          await btn('核对选区').click();
          await expect(btn('送入智能工作台')).toBeVisible();
        }
      });
    });
  }
}

test('P0 blind benchmark records independent marks and reloads a manual reference for scoring', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(90000);
  const folder = info.outputPath('reference');
  await writeExtractionFixture(folder, false, true);
  await withDesktop(info.outputPath('p'), async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    await btn('浏览完整世界').click();
    await page.getByLabel('仅浏览和提取，保留当前工程').check();
    await page.locator('[data-world-folder]').setInputFiles(folder);
    await btn('提取建筑').click();
    await btn('点屋顶选楼').click();
    await label('主世界地图').click();
    await expect(label('范围起点X')).toHaveValue('-6');
    await label('几何识别').check();
    await btn('核对选区').click();
    await btn('盲标参考').click();
    const panel = page.locator('.benchmark-panel');
    const phase = async (value: string) => expect(panel).toHaveAttribute('data-phase', value);
    await phase('setup');
    await expect(page.locator('.smart-item')).toHaveCount(0);
    await btn('开始手工计时').click();
    await phase('manual');
    await expect(panel).toHaveAttribute('data-members', '0');
    const view = page.locator('canvas[aria-label=人工基准视图]');
    await view.click();
    await expect(panel).toHaveAttribute('data-members', '1');
    await btn('标记共墙').click();
    await view.click();
    await expect(panel).toHaveAttribute('data-shared', '1');
    await btn('基准撤销').click();
    await expect(panel).toHaveAttribute('data-shared', '0');
    await btn('基准重做').click();
    await expect(panel).toHaveAttribute('data-redo', '1');
    await btn('标记排除').click();
    const rect = (await view.boundingBox())!;
    await view.click({ position: { x: rect.width * 0.67, y: rect.height * 0.5 } });
    await expect(panel).toHaveAttribute('data-excluded', '1');
    await btn('基准三维').click();
    await expect(page.locator('canvas[aria-label=人工基准三维视口]')).toBeVisible();
    await btn('暂停计时').click();
    await expect(btn('完成人工参考')).toBeDisabled();
    await btn('继续计时').click();
    await btn('完成人工参考').click();
    await phase('reference');
    const dir = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Environment]::GetFolderPath('MyDocuments')",
      ],
      { windowsHide: true, encoding: 'utf8' },
    ).trim();
    const cleanup: { path: string; data: Buffer }[] = [];
    async function save(action: string) {
      const start = Date.now();
      await btn(action).click();
      const status = page.locator('[data-basename]');
      await expect(status).toHaveAttribute('data-basename', /^benchmark-\d+\.json$/);
      const file = (await status.getAttribute('data-basename'))!;
      expect(Number(file.slice(10, -5))).toBeGreaterThanOrEqual(start);
      const path = resolve(dir, 'OpenWorldForge', 'Benchmarks', file);
      const data = await readFile(path);
      const row = JSON.parse(data.toString());
      expect(row.schema).toBe('owf-benchmark-v1');
      expect(row.reference.kind).toBe('manual');
      expect(row.reference.slots).toHaveLength(1);
      expect(row.reference.timing.edits).toBe(3);
      expect(row.reference.timing.undo).toBe(1);
      expect(row.reference.timing.redo).toBe(1);
      expect(data.toString()).not.toMatch(/palette|minecraft:|[\\/]Users[\\/]|nativeProof/);
      cleanup.push({ path, data });
      return { row, path };
    }
    try {
      const ref = await save('保存人工参考');
      expect(ref.row.assisted).toBeUndefined();
      expect(ref.row.reference.exposure).toBe('blind');
      await page.locator('input[aria-label=导入人工参考]').setInputFiles(ref.path);
      await expect(page.getByText(/已核验/).first()).toBeVisible();
      await btn('开始辅助计时').click();
      await phase('assisted');
      const target = page.locator('.smart-item[data-kind=building][data-pending=false]');
      await expect(target).toHaveCount(1);
      await target.locator('button').first().click();
      const points = label('目标总点数');
      const mask = label('三维蒙版视口');
      await points.fill('4');
      await btn('用自动点生成蒙版').click();
      await expect(mask).toHaveAttribute('data-positive', '4');
      await points.fill('12');
      await btn('自动补点').click();
      await expect(mask).toHaveAttribute('data-positive', '12');
      await expect(mask).toHaveAttribute('data-mask-size', '288');
      await btn('确认当前').click();
      await expect(btn('确认当前')).toBeDisabled();
      await btn('完成辅助评测').click();
      await phase('result');
      await expect(page.locator('[data-point-curve="2"] tr[data-total="4"]')).toHaveCount(1);
      await expect(page.locator('[data-point-curve="2"] tr[data-total="12"]')).toHaveCount(1);
      const score = page.locator('[data-benchmark-score]');
      await expect(score).toHaveAttribute('data-fp', '287');
      await expect(score).toHaveAttribute('data-fn', '0');
      const report = await save('保存评测结果');
      expect(report.row.assisted.pins.total).toBe(12);
      expect(report.row.pointCurve.map((p: { total: number }) => p.total)).toEqual([4, 12]);
      expect(report.row.score.geometry).toMatchObject({ tp: 1, fp: 287, fn: 0, iou: 1 / 288 });
      expect(report.row.score.excludedHits).toBe(1);
      expect(report.row.reference).toEqual(ref.row.reference);
      await btn('退出基准').click();
      await btn('人工基准').click();
      await btn('开始手工计时').click();
      await btn('跳过本次').click();
      await phase('skipped');
      await expect(page.locator('[data-benchmark-score]')).toHaveCount(0);
    } finally {
      for (const { path, data } of cleanup)
        if ((await readFile(path)).equals(data)) await unlink(path);
    }
  });
});

test('P0 anchor-only MCP observes a numbered surface, expands prompts and reviews the same mask', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(90000);
  await withDesktop(info.outputPath('anchor'), async (page) => {
    await openGuidedShops(page);
    const { port, secret } = await grantTestMcp(page);
    await withMcp34(
      port,
      secret,
      async (client) => {
        const call = (action: string, input: Record<string, unknown> = {}) =>
          client.call('owf_run', { action, input });
        const overview = await call('observe');
        expect(overview.candidates).toHaveLength(7);
        const targetId = overview.candidates.find((c: { kind: string }) => c.kind === 'unit').id;
        const shot = await call('observe', { targetId, view: 'top' });
        expect(shot.labels.length).toBeGreaterThan(0);
        const pick = (role: string) =>
          shot.anchors.find((p: { role: string }) => p.role === role).id as number;
        const attempt = {
          batchId: shot.batchId,
          revision: shot.revision,
          opId: 'pins-1',
          targetId,
          positive: [pick('positive')],
          negative: [pick('negative')],
          shared: [pick('shared')],
          autoFill: 8,
        };
        expect(
          (await call('point', { ...attempt, positive: [1], opId: 'invalid' })).error,
        ).toBeDefined();
        const result = await call('point', attempt);
        expect(result.mask).toMatchObject({ count: 210, incomplete: false, ready: false });
        expect((await call('point', attempt)).replayed).toBe(true);
        const candidateId = result.mask.id;
        const reviewed = await call('review', { targetId, candidateId });
        expect(reviewed).toMatchObject({
          manualRequired: true,
          pins: result.pins,
          comparison: { retained: 210, added: 0, removed: 0 },
        });
        expect(Object.values(reviewed.pins).flat()).toHaveLength(8);
        const next = await call('point', {
          ...attempt,
          candidateId,
          revision: reviewed.revision,
          opId: 'pins-2',
          ...reviewed.pins,
          autoFill: 12,
        });
        expect(next.mask).toMatchObject({ id: candidateId, count: 210, ready: false });
        expect(Object.values(next.pins).flat()).toHaveLength(12);
        expect(await call('point', attempt)).toMatchObject({
          replayed: true,
          stale: true,
          currentRevision: next.revision,
        });
        const changed = await call('review', { candidateId, targetId, view: 'right' });
        expect(changed).toMatchObject({
          pins: next.pins,
          comparison: { retained: 210, added: 0, removed: 0 },
        });
      },
      'guided',
    );
  });
});

import { runAnchorTrial } from './mcp-anchor-trial';
if (process.env.OWF_BLIND_CASES && process.env.OWF_BLIND_RUNNER && process.env.OWF_BLIND_OUTPUT) {
  const cases = JSON.parse(process.env.OWF_BLIND_CASES) as {
    id: string;
    platform: string;
    bounds: number[][];
    geometry: boolean;
    prompt: string;
    locate: number[];
  }[];
  for (const c of cases)
    test('P0 local anchor trial ' + c.id, async ({}, info) => {
      test.setTimeout(200000);
      if (!/^[A-Za-z0-9_-]+$/.test(c.id)) throw Error('Invalid trial id');
      const input = (
        c.platform === 'Java' ? process.env.OWF_P0_JAVA_ROOT : process.env.OWF_P0_BEDROCK_FILE
      )!;
      await withDesktop(info.outputPath('trial'), async (page) => {
        const frame = {
          bounds: c.bounds,
          center: c.locate.map((n) => Math.floor(n / 16)),
          geometry: c.geometry,
          rounds: 0,
        };
        await enterTopologyWindow(
          page,
          input,
          c.bounds,
          c.geometry ? 'lossless' : undefined,
          c.locate,
          { platform: c.platform, frame },
        );
        const { port, secret } = await grantTestMcp(page);
        await withMcp34(
          port,
          secret,
          (client) =>
            runAnchorTrial(
              client,
              process.env.OWF_BLIND_RUNNER!,
              c.prompt,
              resolve(process.env.OWF_BLIND_OUTPUT!, c.id + '.json'),
              frame,
            ),
          'guided',
        );
      });
    });
}

test('P0 automatically rereads a clipped wall before opening a new recognition session', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows desktop only');
  test.setTimeout(85000);
  const root = info.outputPath('crop');
  await writeExtractionFixture(root, false, true);
  await withDesktop(info.outputPath('p'), async (page) => {
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    const label = (name: string) => page.getByLabel(name, { exact: true });
    await btn('浏览完整世界').click();
    await page.getByLabel('仅浏览和提取，保留当前工程').check();
    await page.locator('[data-world-folder]').setInputFiles(root);
    await btn('提取建筑').click();
    for (const [prefix, box] of [
      ['范围起点', [-5, 66, 507]],
      ['范围终点', [4, 79, 517]],
    ] as const)
      for (const [i, axis] of ['X', 'Y', 'Z'].entries())
        await label(prefix + axis).fill(String(box[i]));
    await btn('自动扩框并核对').click();
    await expect(page.locator('[data-auto-rounds]')).toHaveAttribute('data-auto-rounds', '1');
    await expect(label('范围终点X')).toHaveValue('7');
    await btn('恢复原框').click();
    await expect(label('范围终点X')).toHaveValue('4');
    await expect(btn('送入单栋工作台')).toHaveCount(0);
    await btn('自动扩框并核对').click();
    await btn('送入单栋工作台').click();
    await btn('智能识别').click();
    await expect(page.locator('.smart-item[data-kind=building][data-pending=false]')).toHaveCount(
      1,
    );
  });
});
