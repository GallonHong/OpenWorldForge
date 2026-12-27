import { expect, type Page } from '@playwright/test';

// Isolated desktop only. Let the native planner choose streets, assets, elevations and entrances.
export async function verifyTownFlow(page: Page, output: string) {
  const plan = page.getByRole('dialog', { name: '世界规划', exact: true });
  const scene = page.getByRole('dialog', { name: '三维规划预览', exact: true });
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  const click = (name: string) => button(name).click();
  const field = (name: string) => plan.getByLabel(name, { exact: true });
  const summary = plan.locator('.city-summary');
  const legend = field('道路分级图例');
  const ready = async () => {
    await expect(summary).toHaveAttribute('data-valid', 'true', { timeout: 30000 });
    await expect(button('三维预览')).toBeEnabled({ timeout: 30000 });
  };
  const image = (suffix: string) => output.replace(/\.png$/i, suffix + '.png');
  async function measureStreets(suffix: string) {
    const selector = field('道路高差');
    const detail = plan.getByRole('group', { name: '所选道路坡度' });
    const street = (tier: string) =>
      plan.locator('.town-street[data-tier="' + tier + '"][data-road]').first();
    const main = street('main');
    await expect(main).toBeVisible();
    // A curved line can have its bounding-box centre well off the street.
    // Pick a visible centreline sample, avoiding junctions and landmark labels.
    const at = await main.evaluate((node) => {
      const path = node as SVGPolylineElement;
      const matrix = path.getScreenCTM()!;
      const length = path.getTotalLength();
      for (let i = 1; i < 64; i++) {
        const { x, y } = path.getPointAtLength((length * i) / 64).matrixTransform(matrix);
        if (document.elementFromPoint(x, y) === node) return { x, y };
      }
      throw Error('找不到可点选的主街');
    });
    await page.mouse.click(at.x, at.y);
    async function check(tier: string) {
      const road = street(tier);
      const id = await road.getAttribute('data-road');
      if (!id) throw Error('道路缺少编号');
      await expect(selector).toHaveValue(id);
      await expect(road).toHaveAttribute('data-focused', 'true');
      await expect(detail).toHaveAttribute('data-road', id);
      const label = await selector.locator('option:checked').innerText();
      const relief = Number(/高差 (\d+) 格/.exec(label)?.[1]);
      const text = await detail.innerText();
      const number = (pattern: RegExp) => Number(pattern.exec(text)?.[1]);
      const up = number(/累计上升 (\d+) 格/),
        down = number(/下降 (\d+) 格/);
      const run = number(/连续 8 格内高差最大 (\d+) 格/);
      expect(relief).toBeGreaterThanOrEqual(Math.abs(up - down));
      expect(relief).toBeLessThanOrEqual(up + down);
      expect(number(/单步高差 (\d+) 格/)).toBeLessThanOrEqual(1);
      expect(run).toBeLessThanOrEqual(Math.min(8, relief));
      expect(number(/最大挖深 (\d+) 格/)).toBeLessThanOrEqual(4);
      expect(number(/填高 (\d+) 格/)).toBeLessThanOrEqual(4);
      expect(number(/路宽 (\d+) 格/)).toBe(Number(await road.getAttribute('data-width')));
      expect(text).toMatch(/回头弯 \d+ 处/);
      return text;
    }
    const first = await check('main');
    await selector.selectOption((await street('lane').getAttribute('data-road'))!);
    expect(await check('lane')).not.toBe(first);
    await expect(main).toHaveAttribute('data-focused', 'false');
    await selector.selectOption((await main.getAttribute('data-road'))!);
    expect(await check('main')).toBe(first);
    await page.screenshot({ path: image(suffix + '-grade') });
  }
  async function inspect(name: string, style: string, kind: string, title: string, suffix: string) {
    await click(name);
    await ready();
    await expect(field('街区风格')).toHaveValue(style);
    await expect(field('沿街设施')).toBeChecked();
    await expect(field('路面材料')).toHaveValue('town');
    const samples = field('内置建筑样板');
    await expect(plan.locator('.city-line[data-source="template"]')).toHaveCount(3);
    for (const name of ['青瓦茶铺', '赤陶染坊', '石垣山居'])
      await expect(samples).toContainText(name);
    await samples.locator('button:enabled').first().click();
    await expect(field('地块详情')).toContainText('内置样板');
    await expect(legend).toContainText('主街');
    expect(await legend.locator('[data-tier]').count()).toBeGreaterThan(1);
    await expect(plan.locator('.town-street[data-tier=main]').first()).toBeVisible();
    await measureStreets(suffix);
    const marker = plan.locator('.town-labels button[data-place="' + kind + '"]').first();
    await expect(marker).toBeVisible();
    await marker.click();
    await expect(field('场所用途')).toContainText(title);
    await expect(field('场所用途')).toContainText('入口');
    await expect(field('地块详情')).toContainText(title);
    await expect(button('保留这栋')).toBeEnabled();
    await expect(button('这块留空')).toBeEnabled();
    const labels = plan.locator('.town-labels button');
    const overlaps = await labels.evaluateAll((all) =>
      all.some((a, i) => {
        const x = a.getBoundingClientRect();
        return all.slice(i + 1).some((b) => {
          const y = b.getBoundingClientRect();
          return x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top;
        });
      }),
    );
    expect(overlaps).toBe(false);
    await click('地名');
    await expect(labels).toHaveCount(0);
    await click('地名');
    await expect(marker).toBeVisible();
    await page.screenshot({ path: image(suffix) });
    await click('三维预览');
    await expect(scene).toBeVisible({ timeout: 30000 });
    const camera = scene.getByLabel('定位场所');
    expect(await camera.locator('option').filter({ hasText: '内置样板' }).count()).toBeGreaterThan(
      0,
    );
    const house = camera.locator('option').filter({ hasText: '内置样板' }).first();
    const houseValue = await house.getAttribute('value');
    if (houseValue === null) throw Error('样板缺少可定位入口');
    await camera.selectOption(houseValue);
    await expect(camera).toHaveValue(houseValue);
    const option = camera.locator('option').filter({ hasText: title }).first();
    const value = await option.getAttribute('value');
    if (value === null) throw Error('没有可定位的' + title);
    await camera.selectOption(value);
    await expect(camera).toHaveValue(value);
    await expect(scene.getByLabel('远景细节统计')).toContainText('三角形', { timeout: 30000 });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.screenshot({ path: image(suffix ? suffix + '-3d' : '-town-3d') });
    await scene.getByRole('button', { name: '返回圈选' }).click();
    await expect(scene).toHaveCount(0);
  }
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('menuitem', { name: '世界规划…' }).click();
  await click('城市生成');
  await inspect('渔港小镇', 'waterfront', 'fishMarket', '鱼市', '');
  await expect(legend).toContainText('码头');
  await click('保留这栋');
  await ready();
  await expect(button('这块留空')).toBeDisabled();
  await click('取消保留');
  await ready();
  await click('这块留空');
  await ready();
  await expect(plan.locator('.town-labels button[data-place=fishMarket]')).toHaveCount(0);
  await click('恢复这块商铺');
  await ready();
  await expect(plan.locator('.town-labels button[data-place=fishMarket]')).toHaveCount(1);
  await plan.locator('.town-labels button[data-place=tavern]').first().click();
  await expect(field('场所用途')).toContainText('酒馆');
  await plan.locator('.town-labels button[data-place=pier]').first().click();
  await expect(field('场所用途')).toContainText('码头');
  await expect(plan.locator('.wp-state')).toContainText('顺坡布局');
  await field('沿街设施').uncheck();
  await click('生成城市');
  await ready();
  await expect(plan.locator('.town-labels')).toHaveCount(0);
  await click('撤销');
  await ready();
  await expect(field('沿街设施')).toBeChecked();
  await inspect('山城', 'hillside', 'lookout', '观景台', '-hill');
  await click('商街示例');
  await ready();
  await expect(field('街区风格')).toHaveValue('grid');
  await expect(field('沿街设施')).not.toBeChecked();
  await expect(plan.locator('.town-labels')).toHaveCount(0);
  await click('手绘示例');
  await ready();
  await field('街区风格').selectOption('waterfront');
  await click('保留手绘并补路');
  await expect(button('半自动')).toHaveAttribute('aria-pressed', 'true');
  await expect(plan.locator('.city-fixed')).toHaveCount(1);
  await click('放弃调整');
  await expect(button('手绘')).toHaveAttribute('aria-pressed', 'true');
  await click('关闭');
  await page
    .getByRole('dialog', { name: '草稿尚未保存' })
    .getByRole('button', { name: '放弃修改' })
    .click();
  await expect(plan).toHaveCount(0);
}
