import { chromium, expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

test('packaged Windows application renders using real Tauri IPC', async ({}, testInfo) => {
  test.skip(process.platform !== 'win32', 'Windows desktop smoke test');
  test.setTimeout(75000);
  const profile = testInfo.outputPath('webview');
  // A fresh WebView2 profile and random local port only for this child process.
  const child = spawn(resolve('target/release/openworldforge.exe'), [], {
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-port=0' + (process.env.CI ? ' --enable-unsafe-swiftshader' : ''),
    },
    windowsHide: true,
  });
  let startupError: Error | undefined;
  child.on('error', (err) => {
    startupError = err;
  });
  try {
    const portFiles = [
      join(profile, 'EBWebView', 'DevToolsActivePort'),
      join(profile, 'DevToolsActivePort'),
    ];
    const readPort = async () => {
      if (startupError) throw startupError;
      if (child.exitCode !== null) throw new Error('Desktop exited: ' + child.exitCode);
      for (const portFile of portFiles) {
        const data = await readFile(portFile, 'utf8').catch(() => '');
        const port = Number(data.split('\n')[0]);
        if (port > 0) return port;
      }
      return 0;
    };
    await expect
      .poll(readPort, {
        timeout: 35000,
        message:
          'WebView2 did not publish its local test port. Check the Windows runtime installation and profile.',
      })
      .toBeGreaterThan(0);
    const browser = await chromium.connectOverCDP('http://127.0.0.1:' + (await readPort()));
    try {
      const context = browser.contexts()[0]!;
      const page = context.pages()[0] ?? (await context.waitForEvent('page'));
      await expect(page.locator('[data-source=desktop]')).toHaveText('Rust 引擎已连接');
      await expect(page.getByText('浏览器模拟数据')).toHaveCount(0);
      await expect(page.locator('canvas')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('desktop.png') });
      const before = await page.locator('canvas').screenshot();
      await page.getByLabel('切换视角').selectOption('front');
      expect((await page.locator('canvas').screenshot()).equals(before)).toBe(false);
      await page.getByRole('button', { name: '池塘', exact: true }).click();
      await expect(page.getByRole('region', { name: '细节' })).toContainText('池塘');
      await page.getByRole('button', { name: '隐藏池塘' }).click();
      await expect(page.getByText('6 / 7 部件可见')).toBeVisible();
    } finally {
      await browser.close();
    }
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
