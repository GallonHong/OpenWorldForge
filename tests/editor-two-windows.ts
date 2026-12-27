import { expect, type Page } from '@playwright/test';
import { createSchematic, encodeSchematic } from '../packages/client/src/archivox';
import { twinStoreBlocks } from './selection-journey';

async function field() {
  const blocks = twinStoreBlocks().map(({ x, y, z, state }) => ({
    x: x + 14,
    y: y + 3,
    z: z + 15,
    state,
  }));
  for (let z = 0; z < 41; z++)
    for (let x = 0; x < 41; x++)
      for (let y = 0; y < 4; y++)
        blocks.push({
          x,
          y,
          z,
          state: y === 3 ? 'minecraft:grass_block' : y ? 'minecraft:dirt' : 'minecraft:bedrock',
        });
  return Buffer.from(
    await encodeSchematic(
      { ...createSchematic({ width: 41, height: 13, length: 41 }, 3465), offset: [-20, 60, -20] },
      blocks,
    ),
  );
}

// The child WebView2 document is adopted by the original page. Its transient
// about:blank CDP target can close immediately. Use the actual owner document
// for child events and Playwright's native keyboard/mouse on the main page.
export async function verifyTwoWindows(page: Page, _root: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const canvas = page.getByLabel('方块世界视口', { exact: true });
  const camera = page.getByLabel('切换视角', { exact: true });
  const press = (key: string) => page.keyboard.press(key);
  const status = page.locator('.editor-context .editor-selection-actions [role=status]');
  const summary = page.locator('section[aria-label="智能选择"] .editor-selection-summary');
  const settle = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  const top = async () => {
    await camera.selectOption('top');
    await canvas.focus();
    await settle();
  };
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.getByLabel('选择世界文件').setInputFiles({
    name: '连排商店与山坡.schem',
    mimeType: 'application/octet-stream',
    buffer: await field(),
  });
  await expect(b('导出蓝图')).toBeEnabled();
  await top();
  const rect = (await canvas.boundingBox())!;
  const middle = [rect.x + rect.width / 2, rect.y + rect.height / 2] as const;
  const ground = async () => {
    await page.mouse.click(middle[0] + rect.height * 0.14, middle[1], { button: 'right' });
    const line = page.getByRole('menu', { name: '视口菜单' }).locator('small');
    await expect(line).toContainText('方块');
    const xyz = (await line.innerText()).split(' · ')[1]!.split(', ').map(Number);
    await press('Escape');
    await expect(line).toHaveCount(0);
    return xyz;
  };
  const before = await ground();
  expect(before[1]).toBe(63);
  await b('智能选择').click();
  // Both shops share one roof. Resolve ambiguous ownership with a positive pin.
  await page.mouse.click(...middle);
  await expect(status).toContainText('属于多个建筑');
  await b('正点').click();
  await page.mouse.click(middle[0] + rect.height * 0.034, middle[1]);
  await expect(summary).toContainText('正点 1');
  const count = async () => Number((await status.innerText()).split(' ')[0]);
  const stores = await count();
  expect(stores).toBeGreaterThan(100);
  await b('选区详情').last().click();
  const detail = page.locator('.editor-selection-detail');
  const held = await detail.elementHandle();
  if (!held) throw Error('选区详情没有挂载');
  const state = () =>
    held.evaluate((el) => ({
      detached: el.ownerDocument !== document && !el.ownerDocument.defaultView?.closed,
      summary: el.querySelector('.editor-selection-summary')?.textContent,
      status: el.querySelector('.editor-selection-actions [role=status]')?.textContent,
      cut: el.querySelector<HTMLInputElement>('[aria-label="揭顶高度"]')?.value,
      width: el.querySelector('canvas')?.getBoundingClientRect().width,
    }));
  const childButton = async (name: string) => {
    await held.evaluate((el, name) => {
      const button = Array.from(el.closest('.editor-detail')!.querySelectorAll('button')).find(
        (b) => b.textContent === name,
      );
      if (!button || button.disabled) throw Error('详情不可操作 ' + name);
      button.click();
    }, name);
    await settle();
  };
  const childAt = () =>
    held.evaluate((el) => {
      const doc = el.ownerDocument,
        win = doc.defaultView!,
        canvas = el.querySelector('canvas')!;
      const r = canvas.getBoundingClientRect();
      for (const type of ['pointerdown', 'pointerup'])
        canvas.dispatchEvent(
          new win.PointerEvent(type, {
            clientX: r.left + r.width / 2 + 26,
            clientY: r.top + r.height / 2,
            button: 2,
            buttons: type === 'pointerdown' ? 2 : 0,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
            bubbles: true,
            cancelable: true,
            view: win,
          }),
        );
      const menu = doc.querySelector('[role=menu]')!;
      const position = menu.querySelector('small')!.textContent!;
      menu.dispatchEvent(
        new win.KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      return position;
    });
  const childPointer = async (rotate: boolean) => {
    return held.evaluate((el, rotate) => {
      const win = el.ownerDocument.defaultView!;
      const canvas = el.querySelector('canvas')!;
      const r = canvas.getBoundingClientRect();
      const errors: string[] = [];
      const onerror = (e: ErrorEvent) => errors.push(e.message);
      win.addEventListener('error', onerror);
      const fire = (type: string, x: number) =>
        canvas.dispatchEvent(
          new win.PointerEvent(type, {
            clientX: r.left + r.width / 2 + x,
            clientY: r.top + r.height / 2,
            altKey: rotate,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
            buttons: type === 'pointerup' ? 0 : 1,
            button: type === 'pointermove' ? -1 : 0,
            bubbles: true,
            cancelable: true,
            view: win,
          }),
        );
      fire('pointerdown', 0);
      if (rotate) for (let i = 1; i <= 8; i++) fire('pointermove', i * 8);
      fire('pointerup', rotate ? 64 : 0);
      win.removeEventListener('error', onerror);
      return errors;
    }, rotate);
  };
  await b('移到独立窗口 · 选区详情').click();
  await expect.poll(state).toMatchObject({ detached: true });
  await expect.poll(async () => (await state()).width).toBeGreaterThan(50);
  await top();
  await press('F8');
  await expect(canvas).toHaveAttribute('data-spectator', 'active');
  await page.keyboard.down('Shift');
  await settle();
  await press('Tab');
  await page.keyboard.up('Shift');
  await expect(canvas).toHaveAttribute('data-spectator', 'released');
  await held.evaluate((el) => {
    const range = el.querySelector<HTMLInputElement>('[aria-label="揭顶高度"]')!;
    const child = el.ownerDocument.defaultView!;
    range.focus();
    Object.getOwnPropertyDescriptor(child.HTMLInputElement.prototype, 'value')!.set!.call(
      range,
      '68',
    );
    range.dispatchEvent(new child.Event('input', { bubbles: true }));
  });
  await expect.poll(async () => (await state()).cut).toBe('68');
  const prior = await childAt();
  expect(await childPointer(true)).toEqual([]);
  await settle();
  const rotated = await childAt();
  expect(rotated).not.toBe(prior);
  await expect(canvas).toHaveAttribute('data-spectator', 'released');
  await childButton('单选');
  await childButton('扣除');
  expect(await childPointer(false)).toEqual([]);
  await expect(summary).toContainText('扣除 1');
  await expect.poll(count).toBe(stores - 1);
  await page.mouse.click(...middle);
  await expect(canvas).toHaveAttribute('data-spectator', 'active');
  await settle();
  await expect(summary).toContainText('扣除 1');
  await press('Escape');
  await top();
  await b('地形').click();
  const panel = page.getByRole('region', { name: '地形图层与雕刻' });
  await expect(panel).toBeVisible();
  await page.mouse.move(middle[0] + rect.height * 0.14, middle[1] - 12);
  await page.mouse.down();
  await page.mouse.move(middle[0] + rect.height * 0.14, middle[1] + 12, { steps: 5 });
  await page.mouse.up();
  await expect(panel).toContainText('r1');
  const after = await ground();
  expect(after[1]).toBeGreaterThan(before[1]!);
  await expect.poll(async () => (await state()).status).toContain('已核对地形与选区');
  await expect.poll(async () => (await state()).cut).toBe('68');
  await childButton('单选');
  expect(await childAt()).toBe(rotated);
  await childButton('补选');
  expect(await childPointer(false)).toEqual([]);
  await expect.poll(async () => (await state()).summary).toContain('补选 1 · 扣除 0');
  await expect.poll(async () => (await state()).status).toContain(stores + ' 格 · 补选方块');
  await expect(panel).toContainText('r1');
  expect(await ground()).toEqual(after);
  await canvas.focus();
  await page.keyboard.down('Alt');
  await page.mouse.move(...middle);
  await page.mouse.down();
  await page.mouse.move(middle[0] + 42, middle[1] + 10, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await press('Control+z');
  await expect.poll(async () => (await state()).summary).toContain('补选 0 · 扣除 1');
  await expect
    .poll(async () => (await state()).status)
    .toContain(stores - 1 + ' 格 · 已撤销选区操作');
  await expect(panel).toContainText('r1');
  await top();
  expect(await ground()).toEqual(after);
  await canvas.focus();
  await press('Control+z');
  await expect(panel).toContainText('r2');
  await expect.poll(async () => (await state()).status).toContain('已核对地形与选区');
  expect(await ground()).toEqual(before);
  await childButton('收起详情');
  await expect(page.locator('[data-panel-slot=selection-detail]')).toHaveCount(0);
  await canvas.focus();
  await press('Control+y');
  await expect(panel).toContainText('r3');
  await expect(page.getByRole('button', { name: '重做', exact: true }).first()).toBeEnabled();
  expect(await ground()).toEqual(after);
  await canvas.focus();
  await press('Control+Shift+z');
  await expect(page.getByText('已重做 · 补选方块', { exact: true })).toBeVisible();
  await expect(panel).toContainText('r3');
  await canvas.focus();
  await press('q');
  await b('智能选择').click();
  await expect(summary).toContainText('补选 1 · 扣除 0');
  await expect.poll(count).toBe(stores);
  expect(await ground()).toEqual(after);
  expect(errors).toEqual([]);
}
