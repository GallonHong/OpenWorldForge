import { expect, type Locator, type Page } from '@playwright/test';
import { withMcp34 } from './mcp34-driver';

export async function verifyMcpEntry(page: Page) {
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const studio = (name: string) => page.getByRole('dialog', { name, exact: true });
  const inPane = (pane: Locator, name: string) => pane.getByRole('button', { name, exact: true });
  const hub = studio('MCP 连接');
  const plan = studio('世界规划');
  const auth = studio('规划 MCP 授权');
  const extraction = studio('智能识别工作台');
  const chip = page.locator('footer .mcp-shortcut');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.name));
  // The test owns this isolated WebView. Credentials never touch the OS
  // clipboard, assertion messages, filenames, stdout or command-line args.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as Window & { capturedMcp?: string }).capturedMcp = text;
        },
      },
    });
  });
  async function credentials(pane: Locator, mode: 'planning' | 'guided') {
    const port = pane.locator(mode === 'planning' ? '[data-plan-port]' : '.smart-port');
    await expect(port).toBeVisible({ timeout: 30000 });
    const expected = Number(
      await port.getAttribute(mode === 'planning' ? 'data-plan-port' : 'data-port'),
    );
    await expect(pane.getByLabel('临时密钥', { exact: true })).toHaveCount(0);
    await inPane(pane, '复制客户端配置').click();
    const values = await page.evaluate(() => {
      const w = window as Window & { capturedMcp?: string };
      const text = w.capturedMcp;
      delete w.capturedMcp;
      if (!text) throw Error('缺少 MCP 连接配置');
      const config = JSON.parse(text) as {
        mcpServers: Record<
          string,
          { command: string; args: string[]; env: Record<string, string> }
        >;
      };
      const { command, args, env } = Object.values(config.mcpServers)[0]!;
      if (command !== 'node' || args[0] !== 'tools/mcp/extraction34.mjs')
        throw Error('本机适配器启动参数无效');
      const secret = env.OWF_MCP_TOKEN;
      if (
        !secret ||
        !/^[0-9a-f]{64}$/.test(secret) ||
        document.body.innerText.includes(secret) ||
        Object.values(localStorage).some((v) => String(v).includes(secret))
      )
        throw Error('临时密钥缺失或在授权面板外可见');
      return { port: Number(env.OWF_MCP_PORT), secret, mode: env.OWF_MCP_MODE };
    });
    expect(values.mode).toBe(mode);
    expect(values.port).toBe(expected);
    return values;
  }
  await page.setViewportSize({ width: 780, height: 520 });
  await expect(b('MCP')).toBeInViewport();
  await expect(b('MCP 连接状态')).toBeInViewport();
  await b('新建工程').click();
  await page.getByLabel('工程名称').fill('规划连接测试');
  await b('创建工程').click();
  await expect(page.getByText('Java · 自建工程')).toBeVisible();
  await expect(page.getByText('未保存 · r0')).toBeVisible();
  await expect(page.getByText('0 个方块', { exact: true })).toBeVisible();
  await b('编辑').click();
  await page.getByRole('menuitem', { name: '世界规划…', exact: true }).click();
  await expect(plan).toBeVisible();
  await expect(inPane(plan, '三维预览')).toBeEnabled({ timeout: 30000 });
  await inPane(plan, '关闭').click();
  await b('MCP').click();
  await expect(hub).toContainText('空工程即可使用');
  await expect(inPane(hub, '启用提取 MCP')).toBeDisabled();
  await expect(hub).toContainText('没有可见方块');
  await inPane(hub, '启用规划 MCP').click();
  const first = await credentials(auth, 'planning');
  await expect(chip).toContainText('等待调用');
  await expect(auth.getByLabel(/允许应用通过检查/)).not.toBeChecked();
  await withMcp34(
    first.port,
    first.secret,
    async (client) => {
      const ctx = await client.call('plan_context', { textOnly: true });
      expect(ctx.ready).toBe(true);
      await expect(chip).toContainText('已收到调用');
      await expect(auth).toContainText('上次调用');
      await inPane(auth, '撤销规划授权').click();
      await expect(chip).toContainText('未启用');
      const denied = await client.call('plan_context', { textOnly: true });
      expect(!!denied.error).toBe(true);
    },
    'planning',
  );
  await inPane(auth, '关闭授权面板').click();
  await inPane(plan, '关闭').click();
  await b('MCP 连接状态').click();
  await inPane(hub, '用连排商街示例启用').click();
  const second = await credentials(extraction, 'guided');
  expect(first.secret === second.secret).toBe(false);
  await withMcp34(
    second.port,
    second.secret,
    async (client) => {
      const help = await client.call('owf_help', { query: '查看候选' });
      expect(help.total).toBe(7);
    },
    'guided',
  );
  await expect(chip).toContainText('已收到调用');
  await inPane(extraction, '关闭').click();
  await expect(chip).toContainText('未启用');
  await expect(page.getByText('未保存 · r0')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByLabel('切换视角', { exact: true }).selectOption('top');
  const canvas = page.getByLabel('方块世界视口', { exact: true });
  await canvas.click();
  await page.getByLabel('编辑材质', { exact: true }).selectOption({ label: '玻璃' });
  await b('预览').click();
  await b('编辑').click();
  await page.getByRole('menuitem', { name: '世界规划…', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: '世界规划未打开' })).toContainText(
    '应用或取消',
  );
  await expect(plan).toHaveCount(0);
  await expect(b('应用修改')).toBeVisible();
  await b('应用修改').click();
  await expect(page.getByText('1 个方块', { exact: true })).toBeVisible();
  await canvas.click();
  await b('MCP').click();
  await expect(hub).toContainText('当前选区');
  await inPane(hub, '启用提取 MCP').click();
  const actual = await credentials(extraction, 'guided');
  await expect(extraction).toContainText('1 × 1 × 1');
  await withMcp34(
    actual.port,
    actual.secret,
    async (client) => {
      const result = await client.call('owf_help', { query: '查看候选' });
      expect(result.total).toBeLessThan(7);
      expect(result.error).toBeUndefined();
    },
    'guided',
  );
  await inPane(extraction, '停用 MCP').click();
  await expect(chip).toContainText('未启用');
  await inPane(extraction, '关闭').click();
  await expect(page.locator('footer .stats')).toContainText(/^1 个方块\s*XYZ/);
  await expect(page.locator('.state-title')).toContainText('minecraft:glass');
  await expect(page.locator('.readonly')).toContainText('未保存 · r1');
  expect(errors).toEqual([]);
}
