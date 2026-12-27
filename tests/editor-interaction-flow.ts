import { expect, type Page } from '@playwright/test';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';

// The native test profile belongs to withDesktop. Never use the OS clipboard,
// an installed save, a foreground window, or screenshots to infer writes.
export async function verifyEditorInteractions(page: Page, _root: string) {
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const key = (value: string) => page.keyboard.press(value);
  const canvas = page.getByLabel('方块世界视口', { exact: true });
  const menu = page.getByRole('menu', { name: '视口菜单', exact: true });
  const setting = page.getByRole('dialog', { name: '视口与按键', exact: true });
  const cfg = (name: string) => setting.getByRole('button', { name, exact: true });
  const count = async (n: number) =>
    expect(page.locator('.stats')).toHaveText(new RegExp('^' + n + ' 个方块(?:XYZ|$)'));
  const settled = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  async function controls() {
    await b('视图').click();
    await page.getByRole('menuitem', { name: '视口与按键…', exact: true }).click();
    await expect(setting).toBeVisible();
  }
  async function apply() {
    await cfg('应用按键').click();
    await expect(setting).toHaveCount(0);
  }
  async function center() {
    const r = (await canvas.boundingBox())!;
    return [r.x + r.width / 2, r.y + r.height / 2] as const;
  }
  async function fit(selector: string) {
    await expect
      .poll(() =>
        page
          .locator(selector)
          .first()
          .evaluate((el) => {
            const bounds = el.getBoundingClientRect(),
              vp = el.closest('.viewport')!.getBoundingClientRect(),
              lib = document.querySelector('.library-drawer')?.getBoundingClientRect();
            return (
              bounds.left >= vp.left - 0.5 &&
              bounds.right <= vp.right + 0.5 &&
              bounds.top >= vp.top - 0.5 &&
              bounds.bottom <= vp.bottom + 0.5 &&
              (!lib?.height || bounds.bottom <= lib.top + 0.5)
            );
          }),
      )
      .toBe(true);
  }
  await page.setViewportSize({ width: 780, height: 520 });
  await b('文件').focus();
  await key('ArrowRight');
  await expect(b('编辑')).toBeFocused();
  await key('Enter');
  await key('ArrowRight');
  await expect(page.getByRole('menu', { name: '视图' })).toBeVisible();
  await key('End');
  await key('Escape');
  await expect(b('视图')).toBeFocused();
  await controls();
  await cfg('改键 · 前进').click();
  await key('a');
  await expect(cfg('应用按键')).toBeDisabled();
  await cfg('恢复此项 · 前进').click();
  await expect(cfg('应用按键')).toBeEnabled();
  const filter = setting.getByLabel('搜索动作或按键');
  await filter.fill('旋转方块');
  await cfg('改键 · 旋转方块').click();
  await key('Control+k');
  await expect(cfg('改键 · 旋转方块')).toContainText('Ctrl+K');
  await filter.fill('Ctrl+K');
  await expect(cfg('改键 · 旋转方块')).toBeVisible();
  await filter.fill('');
  await cfg('改键 · 上升').click();
  await key('u');
  await cfg('UE 飞行').click();
  await cfg('MC 建造').click();
  await expect(cfg('改键 · 上升')).toContainText('E');
  await expect(cfg('改键 · 旋转方块')).toContainText('R');
  await setting.getByLabel('快捷菜单组合').selectOption('Alt');
  await cfg('MC 飞行').click();
  await cfg('编辑器建造').click();
  await expect(cfg('改键 · 上升')).toContainText('U');
  await expect(cfg('改键 · 旋转方块')).toContainText('Ctrl+K');
  await apply();
  await controls();
  await cfg('MC 建造').click();
  await expect(setting.getByLabel('快捷菜单组合')).toHaveValue('Alt');
  await cfg('编辑器建造').click();
  await cfg('恢复建造预设').click();
  await expect(cfg('改键 · 旋转方块')).toContainText('R');
  await cfg('恢复默认按键').click();
  await apply();
  await b('新建工程').click();
  const name = page.getByLabel('工程名称');
  await name.fill('主屏测试');
  await name.press('b');
  await name.press('F8');
  await expect(name).toHaveValue('主屏测试b');
  await b('创建工程').click();
  await expect(page.getByText('Java · 自建工程')).toBeVisible();
  const top = async () => {
    await page.getByLabel('切换视角', { exact: true }).selectOption('top');
    await canvas.focus();
    await settled();
  };
  await top();
  await b('建造').click();
  await expect(page.getByLabel('自由建造', { exact: true })).toBeVisible();
  await b('移动任务栏').focus();
  await key('ArrowUp');
  await fit('.fb-panel');
  await b('恢复底部居中').click();
  await count(0);
  for (const flight of ['MC 飞行', 'UE 飞行']) {
    for (const preset of ['编辑器建造', 'MC 建造']) {
      const mc = preset === 'MC 建造';
      await controls();
      await cfg(flight).click();
      await cfg(preset).click();
      await apply();
      await top();
      await count(0);
      const [x, y] = await center();
      const place = () => page.mouse.click(x, y, { button: mc ? 'right' : 'left' });
      await place();
      await count(1);
      if (mc) await page.keyboard.down('Control');
      await page.mouse.click(x, y, { button: 'right' });
      if (mc) await page.keyboard.up('Control');
      await expect(menu).toBeVisible();
      // The click dismisses the menu only. No placement or removal may start.
      await page.mouse.click(x - 30, y);
      await expect(menu).toHaveCount(0);
      await settled();
      await count(1);
      await page.mouse.move(x, y);
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(x + 19, y + 5, { steps: 3 });
      await page.mouse.move(x, y, { steps: 3 });
      await page.mouse.up({ button: 'right' });
      await expect(menu).toHaveCount(0);
      await settled();
      await count(1);
      await page.mouse.down({ button: 'right' });
      await page.keyboard.down('w');
      await expect(page.locator('.viewport')).toHaveAttribute('data-flight', 'true');
      await page.keyboard.up('w');
      await page.mouse.up({ button: 'right' });
      await expect(menu).toHaveCount(0);
      await settled();
      await count(1);
      await top();
      await key('F8');
      await expect(canvas).toHaveAttribute('data-spectator', 'active');
      await expect(page.locator('[data-viewport-reticle]')).toHaveCount(1);
      await expect(page.locator('[data-viewport-hint]')).toBeVisible();
      const delta = await page.evaluate(() => {
        const a = document.querySelector('[data-viewport-reticle]')!.getBoundingClientRect(),
          c = document.querySelector('.viewport>canvas')!.getBoundingClientRect();
        return Math.max(
          Math.abs(a.left + a.width / 2 - c.left - c.width / 2),
          Math.abs(a.top + a.height / 2 - c.top - c.height / 2),
        );
      });
      expect(delta).toBeLessThan(1);
      await page.keyboard.down('Shift');
      await page.mouse.down({ button: mc ? 'right' : 'left' });
      await page.mouse.up({ button: mc ? 'right' : 'left' });
      await page.keyboard.up('Shift');
      if (mc) {
        await count(1);
        await page.mouse.down({ button: 'right' });
        await page.mouse.up({ button: 'right' });
      }
      await count(2);
      await key('Tab');
      await expect(canvas).toHaveAttribute('data-spectator', 'released');
      await b('素材库').click();
      await fit('.fb-panel');
      const search = page.getByLabel('搜索素材库');
      await search.fill('街角商店');
      await search.press('Tab');
      await expect(canvas).toHaveAttribute('data-spectator', 'released');
      await b('素材库').click();
      await settled();
      await page.mouse.click(x, y);
      await expect(canvas).toHaveAttribute('data-spectator', 'active');
      await settled();
      await count(2);
      await key('Escape');
      await expect(canvas).toHaveAttribute('data-spectator', 'off');
      await top();
      await place();
      await count(3);
      for (const n of [2, 1, 0]) {
        await key('Control+z');
        await count(n);
      }
    }
  }
  await controls();
  await cfg('恢复默认按键').click();
  await apply();
  await top();
  await canvas.click();
  await count(1);
  const revision = page.getByText(/^未保存 · r\d+$/);
  const unchanged = await revision.innerText();
  await key('q');
  await top();
  await canvas.click();
  await expect(page.locator('.editor-context')).toBeVisible();
  await b('素材库').click();
  await fit('.editor-context');
  const current = page.getByRole('group', { name: '当前操作', exact: true });
  await current.getByRole('button', { name: '更多', exact: true }).click();
  await fit('.editor-context');
  await key('Escape');
  await expect(current.getByRole('button', { name: '更多', exact: true })).toBeVisible();
  const grip = b('移动任务栏');
  await grip.focus();
  await key('ArrowLeft');
  await current.getByRole('button', { name: '恢复底部居中' }).click();
  await grip.focus();
  await key('Home');
  await fit('.editor-context');
  await b('素材库').click();
  await expect(revision).toHaveText(unchanged);
  await page.setViewportSize({ width: 1170, height: 780 });
  // Operate on the clicked workplane cell, not the selected source.
  await top();
  const [cx, cy] = await center();
  const action = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  await page.mouse.click(cx, cy, { button: 'right' });
  await action('复制选区').click();
  await expect(page.getByText('已复制 1 × 1 × 1', { exact: true })).toBeVisible();
  await settled();
  const workplane = async () => {
    await page.mouse.click(cx + 30, cy, { button: 'right' });
    await expect(menu.locator('small')).toContainText('工作面');
    return (await menu.locator('small').innerText()).split(' · ')[1]!;
  };
  const at = await workplane();
  await action('记录机位 1').click();
  await expect(page.getByText('已记录机位 1', { exact: true })).toBeVisible();
  expect(await workplane()).toBe(at);
  await action('从素材库放到这里…').click();
  await expect(page.getByLabel('素材放置目标')).toContainText(at);
  await b('取消指定位置').click();
  await b('素材库').click();
  await settled();
  expect(await workplane()).toBe(at);
  await action('从素材库放到这里…').click();
  const drawer = page.getByLabel('本地素材库', { exact: true });
  const shop = '街角商店-' + Date.now();
  await drawer.getByLabel('搜索素材库').fill('街角商店');
  await drawer.getByLabel('添加素材到素材库').setInputFiles({
    name: shop + '.schem',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(
      await encodeSchematic(createSchematic({ width: 1, height: 1, length: 1 }, 3465), [
        { x: 0, y: 0, z: 0, state: 'minecraft:stone_bricks' },
      ]),
    ),
  });
  await drawer.getByRole('option').filter({ hasText: shop }).click();
  const heldLibrary = await drawer.elementHandle();
  if (!heldLibrary) throw Error('素材库未挂载');
  await b('移到独立窗口 · 素材库').click();
  await expect
    .poll(() =>
      heldLibrary.evaluate(
        (el) => el.ownerDocument !== document && !!el.querySelector('.lib-card.selected'),
      ),
    )
    .toBe(true);
  const heldState = await heldLibrary.evaluate((el) => {
    const child = el.ownerDocument.defaultView!;
    const input = el.querySelector<HTMLInputElement>('[aria-label="搜索素材库"]')!;
    input.focus();
    const handled = !input.dispatchEvent(
      new child.KeyboardEvent('keydown', {
        key: 'z',
        code: 'KeyZ',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    return {
      handled,
      search: input.value,
      at: el.querySelector('[aria-label="素材放置目标"]')?.textContent,
    };
  });
  expect(heldState.handled).toBe(false);
  expect(heldState.search).toBe('街角商店');
  expect(heldState.at).toContain(at);
  await b('窗口').click();
  await page.getByRole('menuitem', { name: '收回 · 素材库', exact: true }).click();
  await expect(drawer.getByLabel('搜索素材库')).toHaveValue('街角商店');
  await expect(revision).toHaveText(unchanged);
  await drawer.getByRole('button', { name: '放置', exact: true }).click();
  await expect(b('取消预览')).toBeEnabled();
  await fit('.confirm-edit');
  await b('取消预览').click();
  await drawer.getByRole('button', { name: '收起', exact: true }).click();
  await expect(b('应用修改')).toHaveCount(0);
  const coordinates = at.split(', ');
  for (const [i, axis] of ['X', 'Y', 'Z'].entries()) {
    await expect(page.getByLabel('放置目标' + axis, { exact: true })).toHaveValue(coordinates[i]!);
  }
  await settled();
  await count(1);
  expect(await workplane()).toBe(at);
  await action('粘贴到这里').click();
  await expect(b('应用修改')).toBeEnabled();
  await b('移动任务栏').focus();
  await key('ArrowUp');
  await fit('.confirm-edit');
  await b('恢复底部居中').click();
  await key('Escape');
  await expect(b('应用修改')).toHaveCount(0);
  await count(1);
  await b('生态').click();
  await page.getByLabel('任务栏林区密度').fill('37');
  await expect(page.getByLabel('密度 %', { exact: true })).toHaveValue('37');
  await b('程序化').click();
  await page.getByLabel('任务栏路宽').selectOption('5');
  await expect(page.getByLabel('街道路宽')).toHaveValue('5');
  const graph = page.locator('[data-panel-host="graph-street"]');
  const nodes = await graph.elementHandle();
  if (!nodes) throw Error('缺少街道节点蓝图');
  await b('移到独立窗口 · 街道节点蓝图').click();
  await expect
    .poll(() =>
      nodes.evaluate((el) => el.ownerDocument !== document && el.querySelector('details')?.open),
    )
    .toBe(true);
  await nodes.evaluate((el) => el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await b('窗口').click();
  await page.getByRole('menuitem', { name: '收回 · 街道节点蓝图', exact: true }).click();
  await expect(graph.getByRole('checkbox')).toBeChecked();
  await expect(page.getByLabel('任务栏路宽')).toHaveValue('5');
  await canvas.focus();
  await key('q');
  await expect(revision).toHaveText(unchanged);
  const outline = page.locator('[data-panel-host="outliner"]');
  const handle = await outline.elementHandle();
  if (!handle) throw Error('大纲面板未挂载');
  // Synthetic disconnected monitor, bounded to the isolated profile.
  await page.evaluate(() =>
    localStorage.setItem(
      'owf.panel.v1.outliner',
      JSON.stringify({ floating: false, bounds: { x: -45000, y: -3100, width: 435, height: 650 } }),
    ),
  );
  await b('移到独立窗口 · 大纲').click();
  await expect
    .poll(() =>
      handle.evaluate(
        (el) => el.ownerDocument !== document && el.ownerDocument.defaultView?.closed === false,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('owf.panel.v1.outliner') ?? '{}').bounds?.x ?? -45000,
      ),
    )
    .toBeGreaterThan(-44000);
  await b('窗口').click();
  await page.getByRole('menuitem', { name: '收回全部独立窗口', exact: true }).click();
  await expect(b('移到独立窗口 · 大纲')).toBeVisible();
  await expect(revision).toHaveText(unchanged);
  await expect(b('撤销')).toHaveAttribute('title', /放置方块/);
  await b('移到独立窗口 · 大纲').click();
  await expect.poll(() => handle.evaluate((el) => el.ownerDocument !== document)).toBe(true);
  const childKey = (shiftKey: boolean) =>
    handle.evaluate((el, shiftKey) => {
      const child = el.ownerDocument.defaultView!;
      return !el.dispatchEvent(
        new child.KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          ctrlKey: true,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, shiftKey);
  expect(await childKey(false)).toBe(true);
  await count(0);
  await expect(b('重做')).toHaveAttribute('title', /放置方块/);
  expect(await childKey(true)).toBe(true);
  await count(1);
  await b('窗口').click();
  await page.getByRole('menuitem', { name: '收回全部独立窗口', exact: true }).click();
  await expect(b('移到独立窗口 · 大纲')).toBeVisible();
  await top();
  await canvas.click();
  await b('锁定选区').click();
  await expect(b('解除保护')).toBeEnabled();
  const protectedRevision = await revision.innerText();
  await b('定位保护格').click();
  await expect(page.getByText(/^已定位到保护格 · /)).toBeVisible();
  await expect(page.getByLabel('切换视角', { exact: true })).toHaveValue('top');
  await expect(revision).toHaveText(protectedRevision);
  await b('解除保护').click();
  await expect(b('锁定选区')).toBeEnabled();
  page.once('dialog', (d) => void d.accept());
  await b('返回小屋').click();
  await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  await b('移到独立窗口 · 大纲').click();
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('owf.panel.v1.outliner') ?? '{}').floating,
      ),
    )
    .toBe(true);
}
// Use the exact same isolated profile as verifyEditorInteractions, after the
// previous process exited normally. Check the actual reparented native panel.
export async function verifyPanelReturn(page: Page) {
  const slot = page.locator('[data-panel-slot="outliner"]');
  await expect(slot).toHaveAttribute('data-floating', 'true', { timeout: 15000 });
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('owf.panel.v1.outliner') ?? '{}').bounds?.x ?? -45000,
      ),
    )
    .toBeGreaterThan(-44000);
  await page.getByRole('button', { name: '窗口', exact: true }).click();
  await page.getByRole('menuitem', { name: '收回全部独立窗口', exact: true }).click();
  await expect(slot).toHaveAttribute('data-floating', 'false');
  await expect(page.getByRole('heading', { name: '场景大纲' })).toBeVisible();
  await expect(page.getByRole('button', { name: '移到独立窗口 · 大纲' })).toBeVisible();
}
