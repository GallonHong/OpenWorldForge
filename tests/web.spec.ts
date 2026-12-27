import { expect, test, type Locator, type Page } from '@playwright/test';
import { verifyWindowFlow } from './window-flow';
test('detached panel and keyboard main menus', async ({ page }) => verifyWindowFlow(page));
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';
import { encodeExtra } from '../packages/client/src/archivox/extra';
import { textureArchive } from './material-inputs';
import { verifyFacadeFlow } from './facade-flow';

test('renderer retries rejected contexts in place and retains the edit after a lost device', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    let denials = 3;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: unknown[]
    ) {
      if (
        this.getAttribute('aria-label') === '松林小屋三维示例' &&
        args[0] === 'webgl2' &&
        denials > 0
      ) {
        denials--;
        return null;
      }
      return Reflect.apply(original, this, args);
    } as typeof original;
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('无法启动三维视口');
  await page.getByRole('button', { name: '重新连接', exact: true }).click();
  await expect(page.getByText('WebGL 2 · 抗锯齿已关闭')).toBeVisible();
  await page.getByRole('button', { name: '体素示例', exact: true }).click();
  const canvas = page.getByLabel('方块世界视口');
  await expect(canvas).toBeVisible();
  await page.getByLabel('切换视角').selectOption('top');
  await page.keyboard.press('t');
  const panel = page.getByRole('region', { name: '地形图层与雕刻' });
  await expect(panel).toBeVisible();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 0.48 * box.width, box.y + 0.52 * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + 0.54 * box.width, box.y + 0.5 * box.height, { steps: 5 });
  await page.mouse.up();
  await expect(panel).toContainText('r1');
  const lose = () =>
    canvas.evaluate((el) => el.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
  const status = page.getByRole('button', { name: '恢复三维视口', exact: true });
  await lose();
  await expect(status).toBeVisible();
  await canvas.evaluate((el) => el.dispatchEvent(new Event('webglcontextrestored')));
  await expect(status).toHaveCount(0);
  await expect(page.getByLabel('切换视角')).toHaveValue('top');
  await lose();
  await status.click();
  await expect(page.getByLabel('切换视角')).toHaveValue('top');
  await expect(panel).toContainText('r1');
  await expect(canvas).not.toHaveAttribute('data-renderer-fallback', /./);
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(panel.getByRole('list', { name: '地形图层列表' }).locator('li')).toHaveCount(0);
});

test('a stalled WebGL device recovers once, with a manual escape from repeated losses', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  await page.getByRole('button', { name: '体素示例', exact: true }).click();
  const canvas = page.getByLabel('方块世界视口');
  await page.getByLabel('切换视角').selectOption('top');
  const lose = async () => {
    const before = (await canvas.elementHandle())!;
    await before.evaluate((el) => {
      const gl = (el as HTMLCanvasElement).getContext('webgl2');
      const extension = gl?.getExtension('WEBGL_lose_context');
      if (!extension) throw Error('WebGL test extension unavailable');
      extension.loseContext();
    });
    return before;
  };
  const original = await lose();
  await expect.poll(() => original.evaluate((el) => el.isConnected)).toBe(false);
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  await expect(page.getByLabel('切换视角')).toHaveValue('top');
  const retry = page.getByRole('button', { name: '恢复三维视口', exact: true });
  const replacement = await lose();
  await expect(retry).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('可在这里恢复视口');
  await expect(page.getByText('三维视口已中断')).toBeVisible();
  expect(await replacement.evaluate((el) => el.isConnected)).toBe(true);
  await retry.click();
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  await expect(page.getByLabel('切换视角')).toHaveValue('top');
  await expect(canvas).toBeVisible();
});

test('preview opens, redraws the scene and resets the camera', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  const canvas = page.locator('canvas');
  const grid = page.getByRole('button', { name: '网格' });
  const wire = page.getByRole('button', { name: '线框' });
  await expect(canvas).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('viewport.png') });
  const home = await canvas.screenshot();
  await page.getByLabel('切换视角').selectOption('top');
  expect((await canvas.screenshot()).equals(home)).toBe(false);
  await page.getByRole('button', { name: '复位视角' }).click();
  await expect(page.getByLabel('切换视角')).toHaveValue('iso');
  await grid.click();
  await expect(grid).toHaveAttribute('aria-pressed', 'false');
  await wire.click();
  await expect(wire).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 810, height: 540 });
  // Measure after the workspace observer has applied the compact sidebar width.
  await expect(page.getByRole('separator', { name: '右栏宽度' })).toHaveAttribute(
    'aria-valuenow',
    '277',
  );
  const splitWidth = await canvas.evaluate((el) => el.clientWidth);
  expect(splitWidth).toBeGreaterThan(440);
  expect(splitWidth).toBeLessThan(810);
  await page.getByRole('button', { name: '最大化视口' }).click();
  await expect.poll(() => canvas.evaluate((el) => el.clientWidth)).toBeGreaterThan(splitWidth);
  await page.getByRole('button', { name: '还原视口' }).click();
  await expect(canvas).toHaveJSProperty('clientWidth', splitWidth);
  expect(errors).toEqual([]);
});

test('outliner, visibility, selection and details refer to the same geometry', async ({ page }) => {
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const details = page.getByRole('region', { name: '细节' });
  const canvas = page.locator('canvas');
  await expect(details).toContainText('松林小屋');
  await canvas.click();
  await expect(details).toContainText('瓦顶与烟囱');
  await expect(button('瓦顶与烟囱')).toHaveAttribute('aria-pressed', 'true');
  await button('木屋主体').click();
  await expect(details).toContainText('木屋主体');
  const visible = await canvas.screenshot();
  await button('隐藏木屋主体').click();
  await expect(details).toContainText('已隐藏');
  await expect(button('聚焦所选')).toBeDisabled();
  expect((await canvas.screenshot()).equals(visible)).toBe(false);
  await button('仅显示所选').click();
  await expect(page.getByText('1 / 7 部件可见')).toBeVisible();
  await expect(button('聚焦所选')).toBeEnabled();
  const isolated = await canvas.screenshot();
  await page.keyboard.press('f');
  expect((await canvas.screenshot()).equals(isolated)).toBe(false);
  await button('显示全部').click();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(details).toContainText('松林小屋');
});

test('search, menus and modal keep their own keyboard focus', async ({ page }) => {
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const search = page.getByRole('searchbox');
  await search.fill('松树');
  await expect(button('松树群')).toBeVisible();
  await expect(button('池塘')).toHaveCount(0);
  await page.keyboard.press('g');
  await expect(page.getByText('未找到匹配的对象')).toBeVisible();
  await expect(button('网格')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await button('视图').click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(button('线框')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('光照模式')).toHaveValue('wire');
  await page.getByLabel('光照模式').selectOption('unlit');
  await expect(button('线框')).toHaveAttribute('aria-pressed', 'false');
  await button('操作指南').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('g');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button('网格')).toHaveAttribute('aria-pressed', 'true');
  await button('几何信息').click();
  await page.keyboard.press('Shift+Space');
  await expect(search).toBeHidden();
  await page.keyboard.press('Shift+Space');
  await expect(button('几何信息')).toHaveAttribute('aria-expanded', 'false');
});

async function center(item: Locator) {
  const box = (await item.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('resource layers change the pixels while preserving the selected block', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text());
  });
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('体素示例').click();
  await page.getByLabel('切换视角').selectOption('top');
  const canvas = page.locator('canvas');
  const details = page.getByRole('region', { name: '方块细节' });
  await canvas.click();
  await expect(details).toContainText('0, 71, 0');
  // The SVG compass is a separate overlay. Only compare the projected blocks.
  const { x, y } = await center(canvas);
  const pixels = () =>
    page.screenshot({ clip: { x: x - 150, y: y - 110, width: 300, height: 220 } });
  const base = await pixels();
  const open = async () => {
    await button('资源包').click();
  };
  const close = async () => {
    await button('完成').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  const upload = async (name: string, path: string, channel: number, broken = false) => {
    await page.getByLabel('选择资源包文件').setInputFiles({
      name,
      buffer: textureArchive(path, channel, broken),
      mimeType: 'application/zip',
    });
    await expect(button('停用 ' + name)).toBeVisible();
    await expect(page.locator('.pack-report')).toBeVisible();
  };
  await open();
  await upload('red.zip', 'assets/minecraft/textures/block/stone_bricks.png', 0);
  await close();
  await expect(details).toContainText('red.zip');
  const red = await pixels();
  expect(red.equals(base)).toBe(false);
  await open();
  await upload('green.mcpack', 'textures/blocks/stonebrick.png', 1);
  await close();
  await expect(details).toContainText('green.mcpack');
  expect((await pixels()).equals(red)).toBe(false);
  await open();
  await button('上移 red.zip').click();
  await expect(page.locator('.texture-source')).toContainText('red.zip');
  await expect(page.locator('.pack-report')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('packs.png') });
  await close();
  await expect(details).toContainText('red.zip');
  expect((await pixels()).equals(red)).toBe(true);
  await open();
  await button('停用 red.zip').click();
  await upload('invalid.zip', 'assets/minecraft/textures/block/stone_bricks.png', 2, true);
  await expect(page.getByText(/贴图读取失败/)).toBeVisible();
  await close();
  await expect(details).toContainText('green.mcpack');
  await expect(details).toContainText('0, 71, 0');
  await open();
  await button('移除 green.mcpack').click();
  await button('移除 invalid.zip').click();
  await close();
  await expect(details).toContainText('示意色');
  expect((await pixels()).equals(base)).toBe(true);
  expect(errors).toEqual([]);
});

test('material ledger filters current counts and copies just the matching rows', async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: '体素示例', exact: true }).click();
  const panel = page.getByRole('region', { name: '材料清单', exact: true });
  const rows = panel.locator('tbody tr');
  await expect(rows).toHaveCount(5);
  await expect(rows.first().locator('td')).toHaveText(['dirt', '117', '117']);
  await panel.screenshot({ path: info.outputPath('ledger.png') });
  const search = panel.getByLabel('按方块 ID 筛选');
  await search.fill('OAK');
  await expect(rows).toHaveCount(1);
  await panel.getByRole('button', { name: '复制筛选结果为 CSV' }).click();
  await expect(panel.getByRole('status')).toHaveText('已复制 1 种材料');
  expect((await page.evaluate(() => navigator.clipboard.readText())).split(/\r?\n/)).toEqual([
    '"方块 ID","格数","预估用量"',
    '"minecraft:oak_log","8","8"',
  ]);
  await search.fill('missing');
  await expect(panel).toContainText('没有匹配的方块');
  await search.press('Escape');
  await expect(rows).toHaveCount(5);
  await page.setViewportSize({ width: 780, height: 520 });
  await expect(search).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('voxel preview picks an individual block and returns to the original scene', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto('/');
  await page.getByRole('button', { name: '体素示例', exact: true }).click();
  const details = page.getByRole('region', { name: '方块细节' });
  await expect(details).toContainText('单击一个方块');
  await page.getByLabel('切换视角').selectOption('top');
  const canvas = page.locator('canvas');
  await canvas.click();
  await expect(details).toContainText('0, 71, 0');
  await expect(details).toContainText('minecraft:stone_bricks');
  const image = await canvas.screenshot();
  await page.keyboard.press('f');
  expect((await canvas.screenshot()).equals(image)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(details).toContainText('单击一个方块');
  await page.setViewportSize({ width: 780, height: 520 });
  await page.getByRole('button', { name: '返回小屋' }).click();
  await expect(page.getByRole('region', { name: '场景大纲' })).toBeVisible();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  expect(errors).toEqual([]);
});

async function inputSettings(page: Page) {
  await page.getByRole('button', { name: '视图', exact: true }).click();
  await page.getByRole('menuitem', { name: '视口与按键…', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '视口与按键' });
  await expect(dialog).toBeVisible();
  return (name: string) => dialog.getByRole('button', { name, exact: true });
}

test('MC spectator owns movement, supports a temporary cursor and validates remapping', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  const canvas = page.getByRole('region', { name: '三维视口' }).locator('canvas').first();
  const cursor = page.locator('[data-viewport-reticle]');
  await canvas.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: '视口菜单' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 780, height: 520 });
  let setting = await inputSettings(page);
  await expect(setting('MC 飞行')).toHaveAttribute('aria-pressed', 'true');
  await expect(setting('编辑器建造')).toHaveAttribute('aria-pressed', 'true');
  await setting('MC 建造').click();
  await setting('改键 · 前进').click();
  await page.keyboard.press('a');
  await expect(setting('应用按键')).toBeDisabled();
  await setting('改键 · 前进').click();
  await page.keyboard.press('w');
  await setting('改键 · 旁观飞行').click();
  await page.keyboard.press('F7');
  await page.screenshot({ path: testInfo.outputPath('viewport-settings.png') });
  await setting('应用按键').click();
  await page.reload();
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  await canvas.focus();
  await page.keyboard.press('F7');
  await expect(canvas).toHaveAttribute('data-spectator', 'active');
  await expect(cursor).toBeVisible();
  for (const key of ['Space', 'Shift']) {
    const before = await canvas.screenshot();
    await page.keyboard.down(key);
    await expect.poll(async () => !(await canvas.screenshot()).equals(before)).toBe(true);
    await page.keyboard.up(key);
  }
  await page.keyboard.press('Tab');
  await expect(canvas).toHaveAttribute('data-spectator', 'released');
  await expect(cursor).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(cursor).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-spectator', 'off');
  setting = await inputSettings(page);
  await expect(setting('MC 建造')).toHaveAttribute('aria-pressed', 'true');
  await setting('恢复默认按键').click();
  await expect(setting('编辑器建造')).toHaveAttribute('aria-pressed', 'true');
  await expect(setting('改键 · 旁观飞行')).toContainText('F8');
  await setting('应用按键').click();
  await canvas.focus();
  await page.keyboard.press('F8');
  await expect(cursor).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(cursor).toHaveCount(0);
});
test('perspective flight owns movement keys only while active and stops on blur', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByText('浏览器模拟数据')).toBeVisible();
  const canvas = page.locator('canvas');
  const viewport = page.getByRole('region', { name: '三维视口' });
  const view = page.getByLabel('切换视角');
  const speed = page.getByLabel('飞行速度');
  const setting = await inputSettings(page);
  await setting('UE 飞行').click();
  await setting('应用按键').click();
  await page.keyboard.press('v');
  await expect(view).toHaveValue('perspective');
  await expect(speed).toHaveValue('3');
  await page.screenshot({ path: testInfo.outputPath('perspective.png') });
  const { x, y } = await center(canvas);
  await page.mouse.click(x, y);
  const details = page.getByRole('region', { name: '细节' });
  await expect(details).not.toContainText('松林小屋');
  const name = await details.locator('.object-title b').innerText();
  await page.keyboard.press('p');
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await expect(viewport).toHaveAttribute('data-flight', 'true');
  await page.mouse.wheel(0, -100);
  await expect(speed).toHaveValue('4');
  await page.mouse.move(x + 35, y - 12);
  const before = await canvas.screenshot();
  await page.keyboard.down('q');
  await expect.poll(async () => !(await canvas.screenshot()).equals(before)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(viewport).toHaveAttribute('data-flight', 'false');
  await page.keyboard.up('q');
  await page.mouse.up({ button: 'right' });
  await expect(viewport).toHaveAttribute('data-mode', 'pan');
  await page.mouse.down({ button: 'right' });
  await page.keyboard.press('Escape');
  await page.mouse.up({ button: 'right' });
  await expect(viewport).toHaveAttribute('data-flight', 'false');
  await expect(details).toContainText(name);
  await page.keyboard.press('q');
  await expect(viewport).toHaveAttribute('data-mode', 'select');
  await page.keyboard.press('f');
  await expect(view).toHaveValue('perspective');
  await expect(details).toContainText(name);
  expect(errors).toEqual([]);
});

test('camera slots restore projection and pose without replacing scene selection', async ({
  page,
}) => {
  await page.goto('/');
  const canvas = page.locator('canvas');
  const view = page.getByLabel('切换视角');
  await page.getByRole('button', { name: '池塘', exact: true }).click();
  await page.keyboard.press('v');
  await page.keyboard.press('f');
  const focused = await canvas.screenshot();
  await page.keyboard.press('Shift+1');
  await expect(page.getByText('已记录机位 1')).toBeVisible();
  await view.selectOption('side');
  await page.getByRole('button', { name: '机位', exact: true }).click();
  await page.getByRole('menuitem', { name: /记录机位 2/ }).click();
  await page.keyboard.press('1');
  await expect(view).toHaveValue('perspective');
  await expect(page.getByText('已切换到机位 1')).toBeHidden();
  expect((await canvas.screenshot()).equals(focused)).toBe(true);
  await page.getByRole('button', { name: '松树群', exact: true }).click();
  await page.keyboard.press('2');
  await expect(view).toHaveValue('side');
  await expect(page.getByRole('region', { name: '细节' })).toContainText('松树群');
  await page.getByRole('searchbox').fill('松');
  await page.keyboard.press('1');
  await expect(view).toHaveValue('side');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '机位', exact: true }).click();
  await page.getByRole('menuitem', { name: /调用机位 1/ }).click();
  await expect(view).toHaveValue('perspective');
  await page.setViewportSize({ width: 780, height: 520 });
  await expect(page.getByLabel('飞行速度')).toBeVisible();
  await page.getByRole('button', { name: '复位视角' }).click();
  await expect(view).toHaveValue('iso');
});

test('dock by title, cancel, stack and restore without losing the active scene', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto('/');
  const heading = page.getByRole('heading', { name: '场景大纲' });
  const detail = page.getByRole('region', { name: '细节' });
  const roof = page.getByRole('button', { name: '瓦顶与烟囱', exact: true });
  const search = page.getByRole('searchbox');
  const canvas = page.locator('canvas');
  await roof.click();
  await search.fill('瓦顶');
  await page.getByRole('button', { name: '几何信息' }).click();
  const drag = async (x: number, y: number) => {
    const start = await center(heading);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 5 });
    await expect(page.locator('.drop-preview')).toBeVisible();
  };
  await drag(36, 165);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.drop-preview')).toHaveCount(0);
  expect((await center(heading)).x).toBeGreaterThan((await center(canvas)).x);
  await drag(36, 165);
  await page.mouse.up();
  await expect(page.getByRole('separator', { name: '左栏宽度' })).toBeVisible();
  expect((await center(heading)).x).toBeLessThan((await center(canvas)).x);
  expect((await center(detail)).x).toBeGreaterThan((await center(canvas)).x);
  await expect(roof).toHaveAttribute('aria-pressed', 'true');
  await expect(detail).toContainText('瓦顶与烟囱');
  await expect(search).toHaveValue('瓦顶');
  await expect(page.getByRole('button', { name: '几何信息' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await page.screenshot({ path: testInfo.outputPath('split.png') });
  await page.setViewportSize({ width: 780, height: 520 });
  await expect(page.getByRole('separator', { name: '上方面板高度' })).toBeVisible();
  expect(await canvas.evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(420);
  await page.setViewportSize({ width: 1440, height: 860 });
  await expect(page.getByRole('separator', { name: '左栏宽度' })).toBeVisible();
  await drag(1360, 760);
  await page.mouse.up();
  await expect(page.getByRole('separator', { name: '上方面板高度' })).toBeVisible();
  expect((await center(heading)).y).toBeGreaterThan((await center(detail)).y);
  await expect(search).toHaveValue('瓦顶');
  await page.reload();
  await expect(heading).toBeVisible();
  expect((await center(heading)).y).toBeGreaterThan((await center(detail)).y);
  await expect(search).toHaveValue('');
});

test('divider drag, keyboard, window menu, persistent geometry and reset', async ({ page }) => {
  await page.goto('/');
  const resize = page.getByRole('separator', { name: '右栏宽度' });
  const rows = page.getByRole('separator', { name: '上方面板高度' });
  const value = async (el: Locator) => Number(await el.getAttribute('aria-valuenow'));
  const menu = async (name: string) => {
    await page.getByRole('button', { name: '窗口', exact: true }).click();
    await page.getByRole('menu').getByText(name, { exact: true }).click();
  };
  const initial = await value(resize);
  const initialTop = await value(rows);
  const start = await center(resize);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 62, start.y, { steps: 6 });
  await page.mouse.up();
  await expect(resize).toHaveAttribute('aria-valuenow', String(initial + 62));
  await rows.press('ArrowDown');
  await page.reload();
  await expect(resize).toHaveAttribute('aria-valuenow', String(initial + 62));
  await expect(rows).toHaveAttribute('aria-valuenow', String(initialTop + 12));
  await rows.dblclick();
  await expect(rows).toHaveAttribute('aria-valuenow', String(initialTop));
  await menu('停靠左侧');
  await expect(resize).toHaveCount(0);
  await menu('交换面板位置');
  await menu('两侧分栏');
  await expect(rows).toHaveCount(0);
  await menu('重置工作区布局');
  await expect(resize).toHaveAttribute('aria-valuenow', String(initial));
  await expect(rows).toHaveAttribute('aria-valuenow', String(initialTop));
  await page.reload();
  await expect(page.getByRole('heading', { name: '场景大纲' })).toBeVisible();
  expect((await center(page.getByRole('heading', { name: '场景大纲' }))).y).toBeLessThan(
    (await center(rows)).y,
  );
  await expect(resize).toHaveAttribute('aria-valuenow', String(initial));
});

test('invalid or unavailable local preferences keep a usable workspace', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('owf.workspace.v1', '{"dock":"left","ratio":-42}');
    Storage.prototype.setItem = () => {
      throw new Error('no storage');
    };
  });
  await page.goto('/');
  const resize = page.getByRole('separator', { name: '右栏宽度' });
  await expect(resize).toBeVisible();
  await resize.press('Home');
  await expect(resize).toHaveAttribute('aria-valuenow', '276');
  await expect(page.getByRole('alert')).toContainText('布局仅本次有效');
  await page.setViewportSize({ width: 620, height: 540 });
  await expect(page.getByRole('searchbox')).toBeHidden();
  await page.getByRole('button', { name: '还原视口' }).click();
  await expect(page.getByRole('searchbox')).toBeVisible();
});

test('library drawer reserves space above the footer and resizes without hiding the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const toggle = page.getByRole('button', { name: '素材库', exact: true });
  const drawer = page.getByLabel('本地素材库');
  const handle = drawer.getByRole('separator', { name: '素材库高度' });
  const height = () => drawer.evaluate((el) => el.clientHeight);
  const checkLayout = async () => {
    await expect(drawer.getByText(/素材库为空/)).toBeInViewport({ ratio: 0.95 });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    const rect = (await drawer.boundingBox())!;
    const footer = (await page.locator('footer').boundingBox())!;
    const canvas = (await page.locator('canvas').boundingBox())!;
    expect(rect.y + rect.height).toBeLessThanOrEqual(footer.y + 1);
    expect(canvas.height).toBeGreaterThan(130);
    expect(canvas.y + canvas.height).toBeLessThanOrEqual(rect.y + 1);
  };
  await toggle.click();
  await checkLayout();
  const initial = await height();
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(600, grip.y - 90, { steps: 5 });
  await page.mouse.up();
  await expect.poll(height).toBeGreaterThan(initial + 80);
  const expanded = await height();
  await toggle.click();
  await expect(drawer).toHaveCount(0);
  await toggle.click();
  expect(await height()).toBe(expanded);
  await page.setViewportSize({ width: 780, height: 520 });
  await checkLayout();
  await handle.press('Home');
  const minimum = await height();
  await handle.press('ArrowUp');
  await expect.poll(height).toBeGreaterThan(minimum);
  await handle.press('End');
  await checkLayout();
  await page.setViewportSize({ width: 1280, height: 800 });
  await handle.dblclick();
  await expect.poll(height).toBe(initial);
});

test('local asset library persists across reload, isolates bad files, and handles IME/Esc layers', async ({
  page,
}) => {
  await page.goto('/');
  const drawer = page.getByLabel('本地素材库');
  await expect(drawer).toHaveCount(0);

  // Open via footer button, close via Ctrl+Space, reopen via Ctrl+Space.
  await page.getByRole('button', { name: '素材库', exact: true }).click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Control+Space');
  await expect(drawer).toHaveCount(0);
  await page.keyboard.press('Control+Space');
  await expect(drawer).toBeVisible();

  const schemV1 = Buffer.from(
    await encodeSchematic(createSchematic({ width: 2, height: 1, length: 1 }, 3465), [
      { x: 0, y: 0, z: 0, state: 'minecraft:stone' },
    ]),
  );
  const schemV2 = Buffer.from(
    await encodeSchematic(createSchematic({ width: 2, height: 1, length: 1 }, 3465), [
      { x: 0, y: 0, z: 0, state: 'minecraft:glass' },
    ]),
  );
  const nbtBytes = Buffer.from(
    (
      await encodeExtra('nbt', createSchematic({ width: 2, height: 1, length: 1 }, 3465), [
        { x: 0, y: 0, z: 0, state: 'minecraft:oak_planks' },
      ])
    ).bytes,
  );

  // Mixed batch: 2 valid + 1 invalid.
  const cards = drawer.getByRole('listbox', { name: '素材库列表' }).getByRole('option');
  await page.getByLabel('添加素材到素材库').setInputFiles([
    { name: '河岸仓库.schem', mimeType: 'application/octet-stream', buffer: schemV1 },
    { name: '塔楼.nbt', mimeType: 'application/octet-stream', buffer: nbtBytes },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('bad') },
  ]);
  await expect(drawer.getByRole('alert')).toContainText('notes.txt');
  await expect(cards).toHaveCount(2);

  // Dismiss alert with Escape first (drawer stays open).
  await drawer.getByLabel('搜索素材库').focus();
  await page.keyboard.press('Escape');
  await expect(drawer.getByRole('alert')).toHaveCount(0);
  await expect(drawer).toBeVisible();

  // Select asset, rename, add Chinese tags, favorite, upload explicit v2.
  const firstCard = cards.filter({ hasText: '河岸仓库' });
  await firstCard.click();
  await drawer.getByLabel('收藏 河岸仓库').click();
  await expect(drawer.getByLabel('取消收藏 河岸仓库')).toBeVisible();
  const renameInput = drawer.getByLabel('重命名素材');
  await renameInput.fill('钟表店');
  await renameInput.blur();
  await expect(cards.filter({ hasText: '钟表店' })).toBeVisible();
  const tagInput = drawer.getByLabel('编辑素材标签');
  await tagInput.fill('商业，街角');
  await tagInput.blur();
  await expect(drawer.getByRole('group', { name: '标签筛选' })).toContainText('商业');
  await drawer.getByLabel('上传新版本文件').setInputFiles({
    name: 'clocktower-v2.schem',
    mimeType: 'application/octet-stream',
    buffer: schemV2,
  });
  await expect(drawer.getByLabel('选择素材版本')).toHaveValue('2');
  await drawer.getByLabel('选择素材版本').selectOption('1');
  await expect(drawer.getByLabel('选择素材版本')).toHaveValue('1');

  // Filter favorites & search, then test layered Esc clearing search before collapsing.
  await drawer.getByRole('tab', { name: '我的收藏' }).click();
  await expect(cards).toHaveCount(1);
  const search = drawer.getByLabel('搜索素材库');
  await search.fill('钟表');
  await expect(cards).toContainText('钟表店');
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(drawer).toBeVisible();

  // Compact 780x520 viewport remains usable.
  await page.setViewportSize({ width: 780, height: 520 });
  await expect(drawer).toBeVisible();
  await expect(cards).toContainText('钟表店');

  // Reload page: IndexedDB persists the favorite, rename, tags, and v2 across sessions.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await page.getByRole('button', { name: '素材库', exact: true }).click();
  await drawer.getByRole('tab', { name: '我的收藏' }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('钟表店');
  await expect(cards).toContainText('v2');
  await expect(drawer.getByRole('group', { name: '标签筛选' })).toContainText('商业');
});

test('OWF part import, facade correction, confirmation and styled copy survive a reload', async ({
  page,
}, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: '体素示例', exact: true }).click();
  await page.getByRole('button', { name: '资源包', exact: true }).click();
  await page.getByLabel('选择资源包文件').setInputFiles({
    name: 'oak.zip',
    mimeType: 'application/zip',
    buffer: textureArchive('assets/minecraft/textures/block/oak_planks.png', 1),
  });
  await expect(page.getByRole('button', { name: '停用 oak.zip' })).toBeVisible();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await verifyFacadeFlow(page, info.outputPath('facade.png'), 'pack');
});

test('terrain mode supports brush drag preview, Esc cancel, apply/undo/redo, layers and compact layout', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text());
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByRole('button', { name: '体素示例', exact: true }).click();
  await expect(page.getByRole('button', { name: '地形', exact: true })).toBeVisible();

  // Toggle terrain mode via keyboard shortcut KeyT and confirm mode panel.
  await page.keyboard.press('t');
  const panel = page.getByRole('region', { name: '地形图层与雕刻' });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('网页模拟地形');
  await expect(panel).toContainText('r0');

  // Escape cancels the in-flight gesture. Releasing afterwards must not apply it.
  const canvas = page.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.48, box.y + box.height * 0.52);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.56, box.y + box.height * 0.48, { steps: 6 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(panel.getByRole('region', { name: '地形候选预览' })).toHaveCount(0);
  await expect(panel).toContainText('r0');

  // A completed gesture is one undoable edit, with no confirmation.
  await page.mouse.move(box.x + box.width * 0.48, box.y + box.height * 0.52);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.54, box.y + box.height * 0.5, { steps: 5 });
  await page.mouse.up();
  await expect(panel.getByRole('region', { name: '地形候选预览' })).toHaveCount(0);
  await expect(panel).toContainText('r1');
  await expect(panel.getByRole('list', { name: '地形图层列表' }).locator('li')).toHaveCount(1);

  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(panel.getByRole('list', { name: '地形图层列表' })).toHaveCount(0);
  await panel.getByRole('button', { name: '重做', exact: true }).click();
  await expect(panel.getByRole('list', { name: '地形图层列表' }).locator('li')).toHaveCount(1);

  // Add a named Chinese ridge object, create a second layer, distinguish hide vs disable, lock & reorder.
  const nameInput = panel.getByLabel('图层或山脊名称');
  await nameInput.fill('北坡主山脊');
  await panel.getByRole('button', { name: '新建山脊', exact: true }).click();
  await panel.getByRole('button', { name: '应用', exact: true }).click();
  await expect(panel.getByRole('list', { name: '山脊对象列表' }).locator('li')).toHaveCount(1);

  await panel.getByRole('button', { name: '隐藏 抬高笔触', exact: true }).click();
  await panel.getByRole('button', { name: '应用', exact: true }).click();
  await expect(panel).toContainText('临时隐藏');

  await panel.getByRole('button', { name: '锁定 北坡主山脊', exact: true }).click();
  await expect(
    panel.getByRole('button', { name: '西移32格 北坡主山脊', exact: true }),
  ).toBeDisabled();

  // Undo lock keeps the ridge in the list and re-enables west-shift; redo restores the lock.
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(panel.getByRole('list', { name: '山脊对象列表' }).locator('li')).toHaveCount(1);
  await expect(
    panel.getByRole('button', { name: '西移32格 北坡主山脊', exact: true }),
  ).toBeEnabled();
  await panel.getByRole('button', { name: '重做', exact: true }).click();
  await expect(
    panel.getByRole('button', { name: '西移32格 北坡主山脊', exact: true }),
  ).toBeDisabled();
  await panel.getByRole('button', { name: '解锁 北坡主山脊', exact: true }).click();
  await expect(
    panel.getByRole('button', { name: '西移32格 北坡主山脊', exact: true }),
  ).toBeEnabled();

  // Select the existing ridge, adjust control points/radius/strength, and apply custom displacement.
  await panel.getByRole('button', { name: '编辑参数 北坡主山脊', exact: true }).click();
  const paramRegion = panel.getByRole('region', { name: '已选地形参数' });
  await expect(paramRegion).toBeVisible();
  await paramRegion.getByLabel('起点 X').fill('-6');
  await paramRegion.getByLabel('终点 X').fill('10');
  await paramRegion.getByLabel('参数半径').fill('4.5');
  await paramRegion.getByLabel('参数强度').fill('0.85');
  await paramRegion.getByRole('button', { name: '更新参数', exact: true }).click();
  await panel.getByRole('button', { name: '应用', exact: true }).click();
  await paramRegion.getByLabel('位移 ΔX').fill('-10');
  await paramRegion.getByLabel('位移 ΔZ').fill('4');
  await paramRegion.getByRole('button', { name: '应用位移', exact: true }).click();
  await panel.getByRole('button', { name: '应用', exact: true }).click();
  await expect(paramRegion.getByLabel('起点 X')).toHaveValue('-16');
  await expect(paramRegion.getByLabel('起点 Z')).toHaveValue('2');

  // Verify responsive compact viewport 780x520 stays usable with no errors.
  await page.setViewportSize({ width: 780, height: 520 });
  await expect(panel).toBeVisible();
  await expect(paramRegion).toBeVisible();
  await expect(canvas).toBeVisible();
  expect(errors).toEqual([]);
});
