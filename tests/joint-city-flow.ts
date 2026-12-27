import { expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { withMcp34 } from './mcp34-driver';

// Run only with the isolated desktop fixture. The one-time credential never
// reaches the OS clipboard, screenshots, persisted settings or the test log.
export async function verifyJointCityFlow(page: Page, output: string) {
  const plan = page.getByRole('dialog', { name: '世界规划', exact: true });
  const scene = page.getByRole('dialog', { name: '三维规划预览', exact: true });
  const grant = page.getByRole('dialog', { name: '规划 MCP 授权', exact: true });
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  const click = (name: string) => button(name).click();
  const field = (name: string) => plan.getByLabel(name, { exact: true });
  const auth = (name: string) => grant.getByRole('button', { name, exact: true });
  const summary = plan.locator('.joint-comparison');
  const limits = { timeout: 45000 };
  const ready = async () => {
    await expect(button('三维预览')).toBeEnabled(limits);
    await expect(summary).toHaveAttribute('data-digest', /^[a-f0-9]{64}$/, limits);
  };
  const open = async () => {
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.getByRole('menuitem', { name: '世界规划…' }).click();
    await expect(plan).toBeVisible();
  };
  await open();
  await click('城市生成');
  await click('滨水山城');
  await ready();
  await expect(field('启用联合选址')).toBeChecked();
  const digest = await summary.getAttribute('data-digest');
  await expect(plan.locator('[data-alternative]')).toHaveCount(3);
  await expect(plan.locator('rect[data-object$="-market"]').first()).toBeVisible();
  await expect(plan.locator('rect[data-object$="-tavern"]').first()).toBeVisible();
  const market = await plan
    .locator('rect[data-object$="-market"]')
    .first()
    .getAttribute('data-object');
  const tavern = await plan
    .locator('rect[data-object$="-tavern"]')
    .first()
    .getAttribute('data-object');
  if (!market || !tavern) throw Error('缺少市场或酒馆');
  await field('联合选址建筑').selectOption(market);
  expect(await plan.locator('[data-joint-door]').count()).toBeGreaterThanOrEqual(2);
  await plan.locator('.joint-routes summary').click();
  const ends: string[] = [];
  for (const kind of ['indoor', 'outdoor', 'removed']) {
    const route = plan.locator('[data-journey="' + kind + '"]').first();
    await route.click();
    ends.push(await route.locator('small').innerText());
    await expect(plan.locator('.joint-path')).toHaveCount(1);
  }
  expect(new Set(ends).size).toBe(1);
  await page.screenshot({ path: output });
  await plan.locator('.joint-routes summary').click();
  await summary.locator('summary').click();
  const alternative = summary.locator('[data-alternative] button').first();
  if (await alternative.count()) {
    await alternative.click();
    await expect(button('应用预览')).toBeEnabled(limits);
    await click('应用预览');
    await ready();
    await expect(summary).toContainText('指定方案');
    await click('撤销');
    await ready();
    await expect(summary).toContainText('推荐');
  }
  await expect(summary).toHaveAttribute('data-digest', digest!);
  await field('联合选址建筑').selectOption(market);
  for (const key of ['sample', 'sealed']) {
    const details = plan.locator('.joint-asset-review');
    if (!(await details.evaluate((n) => (n as HTMLDetailsElement).open)))
      await details.locator('summary').first().click();
    await field('替换素材版本').selectOption(key);
    await click('绑定到当前建筑');
    await expect(button('放弃调整')).toBeVisible();
    await click('试排街区');
    if (key === 'sealed') {
      await expect(plan.locator('.joint-approval')).toBeVisible(limits);
      await expect(button('应用预览')).toBeDisabled();
      await expect(plan.locator('.joint-approval .joint-delta')).toContainText('→');
      await click('确认这些改动并复核');
    }
    await expect(button('应用预览')).toBeEnabled(limits);
    await expect(plan.locator('.joint-card')).toContainText('第 1 版');
    await click('放弃调整');
    await ready();
    await expect(summary).toHaveAttribute('data-digest', digest!);
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          (window as Window & { jointGrant?: string }).jointGrant = value;
        },
      },
    });
  });
  await click('规划 MCP');
  await grant.getByLabel(/允许应用通过检查的预览/).check();
  await auth('启用规划 MCP').click();
  const port = Number(await grant.locator('[data-plan-port]').getAttribute('data-plan-port'));
  await auth('复制临时密钥').click();
  const secret = await page.evaluate(() => {
    const w = window as Window & { jointGrant?: string };
    const s = w.jointGrant;
    delete w.jointGrant;
    Reflect.deleteProperty(navigator, 'clipboard');
    return s;
  });
  if (!port || !secret) throw Error('缺少隔离授权');
  await auth('关闭授权面板').click();
  await withMcp34(
    port,
    secret,
    async (client) => {
      const { result: first, image } = await client.observeImage('plan_context', {});
      expect(image?.subarray(1, 4).toString()).toBe('PNG');
      expect(first.frameCost.pngBytes).toBe(image?.length);
      const base = { batchId: first.batchId, revision: first.revision };
      // The desktop may have an installed release pack or no game at all.
      // Neither case should expose local names, files or source textures.
      const mode = first.frame.textures.mode;
      expect(['local', 'schematic']).toContain(mode);
      const evidence = (view: string, frame: Record<string, any>, png?: Buffer) => {
        expect(png?.subarray(1, 4).toString()).toBe('PNG');
        const t = frame.frame.textures;
        expect(t.mode).toBe(mode);
        if (mode === 'local') {
          expect(t.matchedPixels + t.fallbackPixels).toBeGreaterThan(0);
          expect(t.percent).toBe(
            Math.floor((100 * t.matchedPixels) / (t.matchedPixels + t.fallbackPixels)),
          );
          expect(t.missingTypes).toBeGreaterThanOrEqual(t.missing.length);
          expect(t.missingTypes === 0).toBe(t.fallbackPixels === 0);
        } else expect(t.percent).toBeNull();
        expect(frame.frameCost.elapsedMs).toBeGreaterThanOrEqual(0);
        expect(frame.frameCost.contextChars).toBeGreaterThan(0);
        console.log('P1-56 frame', view, JSON.stringify(t), JSON.stringify(frame.frameCost));
        if (process.env.OWF_PLAN_FRAME_PROOF === '1' && png)
          writeFileSync(output.replace(/\.png$/i, '-mcp-' + view + '.png'), png);
      };
      evidence('top', first, image);
      const text = await client.observeImage('plan_observe', { ...base, textOnly: true });
      expect(text.image).toBeUndefined();
      expect(text.result.markers).toEqual(first.markers);
      const marketDoor = first.markers.find((m: { objectId: string }) => m.objectId === market);
      const [x, y, z] = marketDoor.at;
      for (const args of [
        { view: 'iso', centerX: x, centerZ: z, sliceY: y, span: 38 },
        {
          view: 'walk',
          centerX: x,
          centerZ: z,
          sliceY: y,
          heading: (
            { '+X': 'east', '-X': 'west', '+Z': 'south', '-Z': 'north' } as Record<string, string>
          )[marketDoor.face],
          span: 64,
        },
        { view: 'section', centerX: x, centerZ: z, sliceY: y + 1, span: 22 },
      ]) {
        const snapshot = await client.observeImage('plan_observe', { ...base, ...args });
        evidence(args.view, snapshot.result, snapshot.image);
      }
      const samples = Number(process.env.OWF_PLAN_FRAME_REPEATS ?? '0');
      if (Number.isInteger(samples) && samples >= 2 && samples <= 30) {
        const times: number[] = [];
        for (let i = 0; i < samples; i++) {
          const shot = await client.observeImage('plan_observe', {
            ...base,
            view: 'iso',
            centerX: x,
            centerZ: z,
            sliceY: y,
            span: 38,
          });
          expect(shot.image?.subarray(1, 4).toString()).toBe('PNG');
          times.push(shot.result.frameCost.elapsedMs);
        }
        times.sort((a, b) => a - b);
        console.log(
          'P1-56 iso timings',
          JSON.stringify({
            samples,
            p50: times[Math.ceil(samples / 2) - 1],
            p95: times[Math.ceil(samples * 0.95) - 1],
          }),
        );
      }
      const marker = first.markers.find((m: { objectId: string }) => m.objectId === tavern);
      expect(marker.actions).toContain('plan_adjust');
      const before = await client.observeImage('plan_observe', {
        ...base,
        view: 'top',
        centerX: marker.at[0],
        centerZ: marker.at[2],
        span: 36,
      });
      const label = before.result.markers.find((m: { objectId: string }) => m.objectId === tavern);
      const point = { x: label.pixel[0], y: label.pixel[1], frameId: before.result.frameId };
      expect((await client.call('plan_locate', { ...base, ...point })).markers).toContainEqual(
        expect.objectContaining({ objectId: tavern }),
      );
      const changes = {
        ...base,
        objectId: tavern,
        regionId: marker.regionId,
        opId: 'turn',
        frameId: before.result.frameId,
        facing: marker.face === '+X' ? 'west' : 'east',
      };
      const after = await client.observeImage('plan_adjust', changes);
      expect(after.image?.subarray(1, 4).toString()).toBe('PNG');
      evidence('adjust', after.result, after.image);
      expect(after.result.frame.center).toEqual(before.result.frame.center);
      expect(after.result.frame.span).toBe(before.result.frame.span);
      expect(after.result.canApply).toBe(true);
      expect(after.result.difference.changed).toBeGreaterThan(0);
      const retry = await client.observeImage('plan_adjust', changes);
      expect(retry.result.replayed).toBe(true);
      expect(retry.image).toBeUndefined();
      expect((await client.call('plan_locate', { ...base, ...point })).error.code).toBe(
        'STALE_FRAME',
      );
      const response = await client.call('plan_apply', {
        ...base,
        opId: 'approve-draft',
        previewId: after.result.previewId,
      });
      expect(response.worldWrites).toBe(0);
      await ready();
      await expect(summary).not.toHaveAttribute('data-digest', digest!);
      await expect(plan.locator('[data-local-edit]')).toHaveAttribute('data-local-edit', tavern);
      await click('撤销');
      await ready();
      await expect(summary).toHaveAttribute('data-digest', digest!);
      await click('规划 MCP');
      await auth('撤销规划授权').click();
      await auth('关闭授权面板').click();
    },
    'planning',
  );
  await click('保存草稿');
  await click('关闭');
  await expect(plan).toHaveCount(0);
  await open();
  await ready();
  await expect(summary).toHaveAttribute('data-digest', digest!);
  await click('三维预览');
  await expect(scene).toBeVisible(limits);
  await expect(scene.getByLabel('规划贴图覆盖')).toHaveText(
    /贴图覆盖 \d+%|未启用资源包 · 示意色/,
    limits,
  );
  const camera = scene.getByLabel('定位场所');
  const option = camera
    .locator('option')
    .filter({ hasText: /市场.*门 Y/ })
    .first();
  const value = await option.getAttribute('value');
  if (!value) throw Error('没有可定位的市场入口');
  await camera.selectOption(value);
  await expect(scene.getByLabel('远景细节统计')).toContainText('三角形', limits);
  await page.screenshot({ path: output.replace(/\.png$/i, '-entrance.png') });
  await scene.getByRole('button', { name: '保存草稿并打开副本' }).click();
  await expect(scene).toHaveCount(0, { timeout: 60000 });
  await expect(page.getByText('河谷规划.schem', { exact: false }).first()).toBeVisible();
}
