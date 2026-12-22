import { chromium, expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

async function withDesktop(profile: string, check: (page: Page) => Promise<void>) {
  // WebView2 can leave the previous launch's port file on disk.
  const portFiles = [
    join(profile, 'EBWebView', 'DevToolsActivePort'),
    join(profile, 'DevToolsActivePort'),
  ];
  const read = (path: string) => readFile(path, 'utf8').catch(() => '');
  const stale = await Promise.all(portFiles.map(read));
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
    const readPort = async () => {
      if (startupError) throw startupError;
      if (child.exitCode !== null) throw new Error('Desktop exited: ' + child.exitCode);
      for (const portFile of portFiles) {
        const data = await read(portFile);
        if (!data || stale.includes(data)) continue;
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
    if (await page.evaluate(() => window.innerWidth >= 990)) {
      await page.getByRole('button', { name: '窗口', exact: true }).click();
      await page.getByRole('menuitemcheckbox', { name: '两侧分栏' }).click();
      await expect(page.getByRole('separator', { name: '右栏宽度' })).toBeVisible();
      await page.mouse.move(10, 65);
      await page.screenshot({ path: testInfo.outputPath('workspace.png') });
    }
  });
});
