import { expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile, readdir, unlink } from 'node:fs/promises';
import { collectWorldExport } from './collect-world-export';
import { join, dirname, basename } from 'node:path';
import { landmassFixture } from './editor-landmass-fixtures';

// Both editions use the same 5x6x5 shop, hollow except for its foundation,
// walls and roof. The front entrance is two cells high. Keep a glass skylight
// in the original and omit just that glass cell from the reusable asset.
function shop(x: number, y: number, z: number) {
  if (y <= 70) return 1;
  if (x < 6 || x > 10 || z < 6 || z > 10 || y > 76) return 0;
  if (x === 8 && z === 8 && y === 76) return 3;
  if (y === 71 || y === 76) return 2;
  if (z === 6 && x === 8 && y <= 73) return 0;
  return x === 6 || x === 10 || z === 6 || z === 10 ? 2 : 0;
}
async function fingerprint(root: string) {
  const files = await readdir(root, { withFileTypes: true, recursive: true });
  return Promise.all(
    files
      .filter((f) => f.isFile())
      .map((f) => join(f.parentPath, f.name))
      .sort()
      .map(async (file) => [
        file,
        createHash('sha256')
          .update(await readFile(file))
          .digest('hex'),
      ]),
  );
}

export async function verifyAuthorJourney(page: Page, root: string, bedrock: boolean) {
  page.setDefaultTimeout(12000);
  const name = 'OWF W10 ' + (bedrock ? 'Bedrock' : 'Java');
  await landmassFixture(root, bedrock, {
    name,
    names: ['air', 'stone', 'cobblestone', 'glass'],
    block: shop,
  });
  const pristine = await fingerprint(root);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const b = (name: string) => page.getByRole('button', { name, exact: true });
  const f = (name: string) => page.getByLabel(name, { exact: true });
  const canvas = f('方块世界视口');
  const map = f('主世界地图');
  const stage = page.locator('.readonly');
  const rev = (n: number) => expect(stage).toContainText('r' + n);
  const settle = () =>
    page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
  await page.setViewportSize({ width: 1320, height: 880 });
  const read = (path: string, archive = false) =>
    page.locator(archive ? '[data-mcworld]' : '[data-world-folder]').setInputFiles(path);
  const open = async (path: string, archive = false) => {
    await b('浏览完整世界').click();
    await read(path, archive);
    await expect(map).toBeVisible();
  };
  const top = async () => {
    await f('切换视角').selectOption('front');
    await f('切换视角').selectOption('top');
    await canvas.focus();
    await settle();
  };
  const jump = async (x: number) => {
    if (!(await map.isVisible())) await b('地图').click();
    await expect(map).toBeVisible();
    await f('世界 X').fill(String(x));
    await f('世界 Z').fill('0');
    await b('进入三维').click();
    await expect(page.locator('.wb-editing .wb-name')).toContainText('X ' + x + ' · Z 0');
    await expect(b('建造')).toBeEnabled();
    await top();
  };
  type Point = [number, number];
  const hit = async (pt: Point) => {
    await page.mouse.click(...pt, { button: 'right' });
    const cell = page.getByRole('menu', { name: '视口菜单' }).locator('small');
    await expect(cell).toContainText('方块');
    const p = (await cell.innerText()).split(' · ')[1]!.split(', ').map(Number);
    await page.keyboard.press('Escape');
    await expect(cell).toHaveCount(0);
    return p;
  };
  // Calibrate screen scale from opposite points in the real orthographic
  // viewport. The expected coordinates always come from the fixture.
  async function calibrate() {
    const r = (await canvas.boundingBox())!;
    const x = r.x + r.width / 2,
      z = r.y + r.height / 2,
      span = r.height * 0.15;
    const [x0, , z0] = await hit([x - span, z - span]),
      [x1, , z1] = await hit([x + span, z + span]);
    const step = (4 * span) / (x1! - x0! + z1! - z0!);
    return (a: number, c: number): Point => [
      x + (a - (x0! + x1!) / 2) * step,
      z + (c - (z0! + z1!) / 2) * step,
    ];
  }
  const ledger = (id: string) => f('材料用量').locator('td[title="minecraft:' + id + '"] + td');
  await open(root);
  await jump(0);
  await expect(ledger('glass')).toHaveText('1');
  await expect(ledger('cobblestone')).toHaveText('111');
  let px = await calibrate();
  expect(await hit(px(8, 8))).toEqual([8, 76, 8]);
  await b('智能选择').click();
  const side = page.locator('section[aria-label="智能选择"]');
  const tool = (name: string) => side.getByRole('button', { name, exact: true });
  const status = page.locator('.editor-context .editor-selection-actions [role=status]');
  await tool('正点').click();
  await page.mouse.click(...px(7, 7));
  await expect(status).toContainText('112 格 · 添加正点');
  await tool('单选').click();
  await tool('扣除').click();
  await page.mouse.click(...px(8, 8));
  await expect(side.locator('.editor-selection-summary')).toContainText('扣除 1');
  await expect(status).toContainText('111 格 · 扣除方块');
  await b('确认选区').click();
  await b('加入素材库').click();
  await expect(status).toContainText('已加入素材库');
  await b('在素材库中查看').click();
  const drawer = f('本地素材库');
  const card = drawer.getByRole('listbox', { name: '素材库列表' }).getByRole('option');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(bedrock ? '基岩 · mcstructure · v1' : 'Java · schem · v1');
  await expect(drawer.locator('.lib-size').first()).toContainText('5×6×5');
  await drawer.getByRole('button', { name: '收起', exact: true }).click();
  await b('选择').click();
  await jump(128);
  await expect(ledger('stone')).toHaveText((48 * 48 * 7).toLocaleString());
  await expect(ledger('cobblestone')).toHaveCount(0);
  await b('素材库').click();
  await card.dragTo(canvas);
  await b('取消预览').click();
  await expect(b('取消预览')).toHaveCount(0);
  await drawer.getByRole('button', { name: '收起', exact: true }).click();
  for (const [i, n] of [134, 71, 6].entries()) {
    const input = f('放置目标' + 'XYZ'[i]);
    await input.fill(String(n));
    await input.blur();
  }
  await b('预览放置').click();
  await expect(page.locator('.confirm-edit')).toContainText('111 格');
  await b('应用修改').click();
  await rev(1);
  await expect(ledger('cobblestone')).toHaveText('111');
  await expect(ledger('glass')).toHaveCount(0);
  const inspect = async (x: number, y: number, z: number, state: string) => {
    const point = px(x, z);
    expect(await hit(point)).toEqual([x, y, z]);
    await page.mouse.click(...point);
    await expect(page.locator('.state-title')).toContainText('minecraft:' + state);
  };
  await top();
  px = await calibrate();
  // The ray through the deliberately unselected glass must reach the store floor.
  await inspect(136, 71, 8, 'cobblestone');
  await inspect(135, 76, 7, 'cobblestone');
  await f('编辑材质').selectOption({ label: '金块' });
  await page
    .locator('.editor-context')
    .getByRole('button', { name: '换成金块', exact: true })
    .click();
  await rev(2);
  await inspect(135, 76, 7, 'gold_block');
  await b('地形').click();
  const brush = px(145, 8);
  expect(await hit(brush)).toEqual([145, 70, 8]);
  await page.mouse.move(...brush);
  await page.mouse.down();
  await page.mouse.move(...px(145, 10), { steps: 5 });
  await page.mouse.up();
  await rev(3);
  const mound = await hit(brush);
  expect(mound).toEqual([145, 72, 8]);
  await b('选择').click();
  const recovery = page.locator('.world-recovery');
  const changes = Number((await recovery.locator('small').innerText()).split(' ')[0]);
  // One placed stone was replaced, so the shop still contributes 111
  // differences. The default 3-block brush adds 18 cells along this path.
  expect(changes).toBe(111 + 18);
  const destination = async () => {
    await jump(128);
    px = await calibrate();
    await inspect(136, 71, 8, 'cobblestone');
    await inspect(135, 76, 7, 'gold_block');
    await expect(ledger('cobblestone')).toHaveText('110');
    await expect(ledger('gold_block')).toHaveText('1');
    await expect(ledger('glass')).toHaveCount(0);
    expect(await hit(px(145, 8))).toEqual(mound);
  };
  const source = async () => {
    await jump(0);
    px = await calibrate();
    await inspect(8, 76, 8, 'glass');
    await inspect(7, 76, 7, 'cobblestone');
    await expect(ledger('glass')).toHaveText('1');
    await expect(ledger('cobblestone')).toHaveText('111');
    await expect(ledger('gold_block')).toHaveCount(0);
  };
  await source();
  await destination();
  await b('另存工程').click();
  await page
    .getByRole('dialog', { name: '保存世界工程' })
    .getByRole('button', { name: '保存工程', exact: true })
    .click();
  const path = await page.locator('.saved-path').innerText();
  const project = await readFile(path);
  expect(project.subarray(0, 4).toString()).toBe('OWE1');
  expect(project.subarray(8, 12).toString()).toBe('OWM1');
  await b('关闭').click();
  const home = async () => {
    await b('返回小屋').click();
    await expect(page.getByText('7 / 7 部件可见')).toBeVisible();
  };
  await home();
  await f('选择世界文件').setInputFiles(path);
  await expect(recovery).toContainText('工程备份区域');
  await rev(3);
  await expect(recovery).toContainText(changes + ' 格改动');
  await top();
  px = await calibrate();
  expect(await hit(px(145, 8))).toEqual(mound);
  await b('撤销').click();
  await rev(4);
  await expect(recovery).toContainText('111 格改动');
  expect(await hit(px(145, 8))).toEqual([145, 70, 8]);
  await inspect(135, 76, 7, 'gold_block');
  await b('重做').click();
  await rev(5);
  await expect(recovery).toContainText(changes + ' 格改动');
  expect(await hit(px(145, 8))).toEqual(mound);
  await b('关联原存档').click();
  await read(root);
  await expect(recovery).toContainText('原存档已关联');
  await b('导出新世界').click();
  const output = page.getByRole('dialog', { name: '新世界已导出' });
  await expect(output).toBeVisible({ timeout: 45000 });
  await expect(output).toContainText('回读核对 ' + changes + ' 格修改');
  const file = await output.locator('.saved-path').innerText();
  expect(basename(file)).toBe(bedrock ? 'copy.mcworld' : 'Java');
  expect(basename(dirname(file))).toMatch(/^World-\d+-\d+$/);
  expect(basename(dirname(dirname(file)))).toBe('Exports');
  await output.getByRole('button', { name: '关闭', exact: true }).click();
  await home();
  // Only relocate this run's verified generated export; the fixture is never the target.
  const published = await collectWorldExport(file, root);
  await open(published, bedrock);
  await source();
  await rev(0);
  await destination();
  await rev(0);
  await expect(recovery).toContainText('0 格改动');
  expect(await fingerprint(root)).toEqual(pristine);
  expect((await readFile(path)).equals(project)).toBe(true);
  await unlink(path);
  console.log('W10 verified', { bedrock, changes, mound, sourceFiles: pristine.length });
  expect(errors).toEqual([]);
}
