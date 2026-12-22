import { chromium, expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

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

async function withDesktop(profile: string, check: (page: Page) => Promise<void>) {
  const port = await testPort();
  const endpoint = 'http://127.0.0.1:' + port;
  const child = spawn(resolve('target/release/openworldforge.exe'), [], {
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-port=' + port + (process.env.CI ? ' --enable-unsafe-swiftshader' : ''),
    },
    windowsHide: true,
  });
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
      await expect(page.locator('[data-source=desktop]')).toHaveText('Rust 引擎已连接');
      await expect(page.getByText('浏览器模拟数据')).toHaveCount(0);
      await expect(page.locator('canvas')).toBeVisible();
      await check(page);
    } finally {
      await browser.close();
    }
    // Close only this test window normally so WebView2 can flush its profile.
    if (child.pid && child.exitCode === null) {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `(Get-Process -Id ${child.pid}).CloseMainWindow()`,
        ],
        { windowsHide: true },
      );
      await expect.poll(() => child.exitCode, { timeout: 8000 }).not.toBeNull();
    }
  } finally {
    if (child.exitCode === null) child.kill();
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
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down({ button: 'right' });
    await expect(viewport).toHaveAttribute('data-flight', 'true');
    const initial = await canvas.screenshot();
    await page.keyboard.down('w');
    try {
      await expect.poll(async () => !(await canvas.screenshot()).equals(initial)).toBe(true);
    } finally {
      await page.keyboard.up('w');
      await page.mouse.up({ button: 'right' });
    }
    await expect(viewport).toHaveAttribute('data-flight', 'false');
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
  });
});
