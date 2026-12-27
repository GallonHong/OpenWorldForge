import { test, expect, type Page } from '@playwright/test';

// Exercise the actual menu, React dialogs and planner against a minimal
// desktop transport. tests/mcp-entry-flow.ts covers the native server.
async function desktop(
  page: Page,
  mode: 'ok' | 'fail' | 'slow' | 'refuse' | 'show-failure' = 'ok',
) {
  await page.addInitScript((mode) => {
    let first = true,
      id = 0;
    const events: string[] = [];
    if (mode === 'show-failure') {
      const original = HTMLDialogElement.prototype.showModal;
      HTMLDialogElement.prototype.showModal = function () {
        if (first && this.querySelector('.wp-editor')) {
          first = false;
          throw Error('测试窗口暂不可用');
        }
        return original.call(this);
      };
    }
    Object.assign(window, {
      isTauri: true,
      testActions: events,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => ++id,
        unregisterCallback: () => {},
        invoke: async (command: string, args: Record<string, unknown>) => {
          events.push(command);
          if (command === 'bootstrap')
            return { engineVersion: '0.1.0', protocolVersion: 1, pageEdge: 16 };
          if (command.startsWith('plugin:')) return 1;
          if (command === 'create_project') {
            const project = args.intent as { origin: number[]; size: number[]; platform: string };
            return {
              version: 1,
              source: 'project_' + project.platform,
              min: project.origin,
              max: project.origin.map((v, i) => v + project.size[i]! - 1),
              chunks: 0,
              secondary: 0,
              pages: [],
              palette: [{ id: 'minecraft:air', properties: {}, count: 0 }],
              edit: {
                project,
                token: 1,
                revision: 0,
                dirty: true,
                undo: false,
                redo: false,
                pending: 0,
                protected: null,
              },
            };
          }
          if (command === 'world_plan_map') {
            if (mode === 'fail' && first) {
              first = false;
              throw Error('测试预览暂不可用');
            }
            if (mode === 'slow')
              await new Promise<void>((resolve) =>
                Object.assign(window, { releasePreview: resolve }),
              );
            return {
              columns: Array.from({ length: 128 * 128 }, () => [64, null, false, false, false]),
            };
          }
          if (command === 'extraction_mcp_open') {
            if (mode === 'refuse') throw Error('测试端口暂不可用');
            return { port: 43210, expiresAt: Date.now() + 60000 };
          }
          return [];
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    });
  }, mode);
  await page.goto('/');
  await expect(page.locator('[data-source=desktop]')).toHaveText('Rust 引擎已连接');
}
const actions = (page: Page) =>
  page.evaluate(() => (window as Window & { testActions?: string[] }).testActions ?? []);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('press, release and keyboard activate the real Edit menu exactly once', async ({ page }) => {
  await desktop(page);
  await button(page, '新建工程').click();
  await page.getByLabel('工程名称').fill('空工程菜单测试');
  await button(page, '创建工程').click();
  await expect(page.getByText('0 个方块', { exact: true })).toBeVisible();
  const edit = button(page, '编辑');
  const command = page.getByRole('menuitem', { name: '世界规划…', exact: true });
  const planner = page.getByRole('dialog', { name: '世界规划', exact: true });
  await edit.click();
  await command.scrollIntoViewIfNeeded();
  await command.hover();
  await page.mouse.down();
  // With Safari-style button focus the old onBlur removed this item before mouseup.
  await expect(command).toBeVisible();
  await expect(planner).toHaveCount(0);
  await page.mouse.up();
  await expect(planner).toBeVisible();
  await expect(button(page, '三维预览')).toBeEnabled();
  expect((await actions(page)).filter((v) => v === 'world_plan_map')).toHaveLength(1);
  await planner.getByRole('button', { name: '关闭', exact: true }).click();
  await edit.click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await expect(command).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(planner).toBeVisible();
  await expect(button(page, '三维预览')).toBeEnabled();
  await planner.getByRole('button', { name: '关闭', exact: true }).click();
  await edit.click();
  await command.hover();
  await page.mouse.down();
  await page.mouse.move(520, 400);
  await page.mouse.up();
  await expect(planner).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect((await actions(page)).filter((v) => v === 'world_plan_map')).toHaveLength(2);
  await expect(page.getByText('未保存 · r0')).toBeVisible();
});

test('browser preview explains why the native planning and MCP entries are unavailable', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  await button(page, '编辑').click();
  await page.getByRole('menuitem', { name: '世界规划…' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '世界规划未打开' })).toContainText(
    'pnpm dev',
  );
  await button(page, 'MCP 连接状态').click();
  const hub = page.getByRole('dialog', { name: 'MCP 连接' });
  await expect(hub).toContainText('浏览器预览');
  await expect(button(page, '启用规划 MCP')).toBeDisabled();
  await expect(button(page, '启用提取 MCP')).toBeDisabled();
});

test('failure to present the planner keeps the main editor usable and explains retry', async ({
  page,
}) => {
  await desktop(page, 'show-failure');
  await button(page, '编辑').click();
  await page.getByRole('menuitem', { name: '世界规划…' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '世界规划未能打开' })).toContainText(
    '测试窗口暂不可用',
  );
  await button(page, '编辑').click();
  await page.getByRole('menuitem', { name: '世界规划…' }).click();
  await expect(button(page, '三维预览')).toBeEnabled();
});

test('MCP waits for a valid preview, reports failure and supports retry', async ({ page }) => {
  await desktop(page, 'fail');
  await button(page, 'MCP').click();
  await button(page, '启用规划 MCP').click();
  const grant = page.getByRole('dialog', { name: '规划 MCP 授权' });
  await expect(grant).toContainText('测试预览暂不可用');
  expect(await actions(page)).not.toContain('extraction_mcp_open');
  await grant.getByRole('button', { name: '重试预览' }).click();
  await expect(grant).toContainText('本机端口 43210');
  expect((await actions(page)).filter((v) => v === 'extraction_mcp_open')).toHaveLength(1);
  await button(page, '撤销规划授权').click();
  await expect(page.locator('footer .mcp-shortcut')).toContainText('未启用');
  expect(await actions(page)).toContain('extraction_mcp_close');
});

test('closing while the preview is pending never grants access later', async ({ page }) => {
  await desktop(page, 'slow');
  await button(page, 'MCP').click();
  await button(page, '启用规划 MCP').click();
  await expect.poll(() => actions(page)).toContain('world_plan_map');
  await button(page, '关闭授权面板').click();
  await page.evaluate(() => {
    const release = (window as Window & { releasePreview?: () => void }).releasePreview;
    if (!release) throw Error('Missing preview request');
    release();
  });
  await expect(button(page, '三维预览')).toBeEnabled();
  await button(page, '规划 MCP').click();
  await expect(button(page, '启用规划 MCP')).toBeEnabled();
  expect(await actions(page)).not.toContain('extraction_mcp_open');
});

test('port rejection is visible inside the authorization panel', async ({ page }) => {
  await desktop(page, 'refuse');
  await button(page, 'MCP').click();
  await button(page, '启用规划 MCP').click();
  await expect(page.getByRole('dialog', { name: '规划 MCP 授权' })).toContainText(
    '测试端口暂不可用',
  );
  await expect(button(page, '启用规划 MCP')).toBeEnabled();
  await expect(page.locator('footer .mcp-shortcut')).toContainText('未启用');
});

test('dev configuration has an absolute adapter path and the temporary key is hidden on close', async ({
  page,
}) => {
  await desktop(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          const command = JSON.parse(value).mcpServers['owf-planning'];
          const script = String(command.args[0]).replaceAll('\\', '/');
          const valid =
            /^(?:[a-zA-Z]:)?\//.test(script) &&
            script.endsWith('/tools/mcp/extraction34.mjs') &&
            command.env.OWF_MCP_PORT === '43210' &&
            command.env.OWF_MCP_MODE === 'planning';
          Object.assign(window, { validConfig: valid });
        },
      },
    });
  });
  await button(page, 'MCP').click();
  await button(page, '启用规划 MCP').click();
  await button(page, '复制客户端配置').click();
  expect(
    await page.evaluate(() => (window as Window & { validConfig?: boolean }).validConfig),
  ).toBe(true);
  const key = page.locator('input[aria-label="临时密钥"]');
  await expect(key).toHaveCount(0);
  await button(page, '显示临时密钥').click();
  await expect(key).toBeVisible();
  await button(page, '关闭授权面板').click();
  await expect(key).toHaveCount(0);
  await button(page, '规划 MCP').click();
  await expect(button(page, '显示临时密钥')).toBeVisible();
  await button(page, '关闭授权面板').click();
  await page
    .getByRole('dialog', { name: '世界规划', exact: true })
    .getByRole('button', { name: '关闭', exact: true })
    .click();
  await expect(page.locator('footer .mcp-shortcut')).toContainText('未启用');
});
