import { expect, type Page } from '@playwright/test';
import { withMcp34 } from './mcp34-driver';

// Only for withDesktop's isolated WebView. Keep the temporary secret in process
// memory. No access to the operating system clipboard or user-selected assets.
export async function verifyPlanMcpFlow(page: Page, output: string) {
  const plan = page.getByRole('dialog', { name: '世界规划', exact: true });
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  const grant = page.getByRole('dialog', { name: '规划 MCP 授权', exact: true });
  const click = (name: string) => button(name).click();
  const ready = () => expect(button('三维预览')).toBeEnabled({ timeout: 30000 });
  const authButton = (name: string) => grant.getByRole('button', { name, exact: true });
  const allow = grant.getByLabel(/允许应用通过检查的预览/);
  const style = plan.getByLabel('街区风格', { exact: true });
  await page.getByRole('button', { name: '场景', exact: true }).click();
  await page.getByRole('menuitem', { name: '世界规划…' }).click();
  await ready();
  await click('城市生成');
  await click('商街示例');
  await ready();
  await expect(plan.locator('.city-summary')).toHaveAttribute('data-valid', 'true');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (s: string) => {
          (window as Window & { planTestGrant?: string }).planTestGrant = s;
        },
      },
    });
  });
  async function enable() {
    await authButton('启用规划 MCP').click();
    const port = Number(await grant.locator('[data-plan-port]').getAttribute('data-plan-port'));
    await authButton('复制临时密钥').click();
    const secret = await page.evaluate(() => {
      const w = window as Window & { planTestGrant?: string };
      const value = w.planTestGrant;
      delete w.planTestGrant;
      return value;
    });
    if (!secret || !port) throw Error('缺少隔离测试授权');
    await authButton('关闭授权面板').click();
    return { secret, port };
  }
  await click('规划 MCP');
  await expect(allow).not.toBeChecked();
  await allow.check();
  const write = await enable();
  const original = await withMcp34(
    write.port,
    write.secret,
    async (client) => {
      const names = await client.list();
      expect(names).toContain('plan_mainline');
      expect(names).toContain('plan_places');
      expect(names).toContain('plan_routes');
      expect(names.every((n) => n.startsWith('plan_'))).toBe(true);
      // A real user pin must survive a conflicting recipe. Only the UI can unlock it.
      const first = plan.locator('.city-building').first();
      const protectedLot = await first.getAttribute('data-lot');
      await first.click();
      await click('保留这栋');
      await ready();
      const locked = await client.call('plan_context');
      expect(locked.city.pinned).toEqual([protectedLot]);
      const pinned = { batchId: locked.batchId, revision: locked.revision };
      const keep = await client.call('plan_preview', pinned);
      expect(keep.valid).toBe(true);
      const denied = await client.call('plan_lot', {
        ...pinned,
        lotId: protectedLot,
        action: 'skip',
      });
      expect(denied.error.message).toContain('已锁定');
      const conflict = await client.call('plan_style', {
        ...pinned,
        regionId: locked.city.zones[0].regionId,
        style: 'oldtown',
      });
      expect(conflict).toMatchObject({
        valid: false,
        canApply: false,
        city: {
          findings: expect.arrayContaining([expect.objectContaining({ code: 'pinned_building' })]),
        },
      });
      const rejected = await client.call('plan_apply', {
        ...pinned,
        opId: 'retained',
        previewId: conflict.previewId,
      });
      expect(rejected.error.code).toBe('BLOCKED');
      expect((await client.call('plan_inspect', pinned)).mapDigest).toBe(keep.mapDigest);
      await expect(plan.locator('.city-building[data-pinned="true"]')).toHaveCount(1);
      await click('取消保留');
      await ready();
      const state = await client.call('plan_context');
      const ref = { batchId: state.batchId, revision: state.revision };
      expect(state).toMatchObject({ permission: 'draft', ready: true, worldWrite: false });
      expect(JSON.stringify(state)).not.toMatch(/"palette"|"blocks"/);
      const initial = await client.call('plan_inspect', ref);
      expect(initial.city.buildings).toBeGreaterThan(0);
      await expect(plan.locator('.city-summary')).toHaveAttribute(
        'data-buildings',
        String(initial.city.buildings),
      );
      const original = await client.call('plan_preview', ref);
      expect(original).toMatchObject({
        valid: true,
        mapDigest: initial.mapDigest,
        difference: { changed: 0 },
      });
      const { id: assetId, version } = state.city.assets[0];
      const asset = await client.call('plan_asset', { ...ref, assetId, version });
      expect(asset.placements).toBe(initial.city.buildings);
      const lotId = asset.sites[0].lotId;
      const skipped = await client.call('plan_lot', { ...ref, lotId, action: 'skip' });
      expect(skipped.city.buildings).toBe(initial.city.buildings - 1);
      expect(skipped.difference.changed).toBeGreaterThan(0);
      const retry = await client.call('plan_lot', {
        ...ref,
        lotId,
        action: 'retry',
        previewId: skipped.previewId,
      });
      expect(retry).toMatchObject({
        mapDigest: original.mapDigest,
        blocksDigest: original.blocksDigest,
      });
      const route = await client.call('plan_mainline', {
        ...ref,
        streetId: 1,
        width: 5,
        points: [
          [35, -44],
          [35, 44],
        ],
      });
      expect(route).toMatchObject({ valid: true, proposal: { city: { mode: 'semi' } } });
      const regionId = state.city.zones[0].regionId;
      const change = await client.call('plan_style', { ...ref, regionId, style: 'oldtown' });
      expect(change.canApply).toBe(true);
      expect(change.difference.changed).toBeGreaterThan(0);
      expect(
        (await client.call('plan_apply', { ...ref, opId: 'old-route', previewId: route.previewId }))
          .error.code,
      ).toBe('STALE_PREVIEW');
      await expect(style).toHaveValue('grid');
      const apply = { ...ref, opId: 'style', previewId: change.previewId };
      const result = await client.call('plan_apply', apply);
      expect(result).toMatchObject({
        worldWrites: 0,
        revision: ref.revision + 1,
        mapDigest: change.mapDigest,
      });
      await ready();
      await expect(style).toHaveValue('oldtown');
      expect((await client.call('plan_apply', apply)).replayed).toBe(true);
      const applied = { ...ref, revision: result.revision };
      expect((await client.call('plan_inspect', applied)).mapDigest).toBe(change.mapDigest);
      const undone = await client.call('plan_undo', { ...applied, opId: 'undo-style' });
      await ready();
      await expect(style).toHaveValue('grid');
      expect(
        (await client.call('plan_inspect', { ...ref, revision: undone.revision })).mapDigest,
      ).toBe(initial.mapDigest);
      // Apply the same parameters using the ordinary panel, then compare the
      // actual map shown by both the viewport and material workbench.
      await style.selectOption('oldtown');
      await click('生成城市');
      await ready();
      const current = await client.call('plan_context');
      const manualRef = { ...ref, revision: current.revision };
      const manual = await client.call('plan_preview', manualRef);
      expect(manual).toMatchObject({
        mapDigest: change.mapDigest,
        blocksDigest: change.blocksDigest,
      });
      expect((await client.call('plan_apply', { ...apply, opId: 'stale' })).error.code).toBe(
        'STALE_REVISION',
      );
      await click('区域规划');
      await click('材质图');
      await expect(button('返回地图')).toBeVisible();
      const graphRef = { ...ref, revision: (await client.call('plan_context')).revision };
      expect((await client.call('plan_inspect', graphRef)).mapDigest).toBe(change.mapDigest);
      await click('返回地图');
      await click('城市生成');
      await ready();
      const pending = await client.call('plan_style', { ...graphRef, regionId, style: 'grid' });
      expect(pending.canApply).toBe(true);
      await page.screenshot({ path: output });
      await click('规划 MCP');
      await allow.uncheck();
      await expect(authButton('启用规划 MCP')).toBeVisible();
      const stale = { ...graphRef, opId: 'revoked', previewId: pending.previewId };
      expect((await client.call('plan_apply', stale)).error).toBeDefined();
      return { stale, digest: change.mapDigest, regionId };
    },
    'planning',
  );
  await grant.getByLabel(/仅调整选中区域的参数和地块/).check();
  const read = await enable();
  await withMcp34(
    read.port,
    read.secret,
    async (client) => {
      const context = await client.call('plan_context');
      expect(context).toMatchObject({ permission: 'preview', parameterScope: original.regionId });
      const ref = { batchId: context.batchId, revision: context.revision };
      expect((await client.call('plan_apply', original.stale)).error.code).toBe('READ_ONLY');
      expect((await client.call('plan_inspect', original.stale)).error.code).toBe(
        'INVALID_REQUEST',
      );
      expect(
        (
          await client.call('plan_inspect', {
            batchId: original.stale.batchId,
            revision: original.stale.revision,
          })
        ).error.code,
      ).toBe('STALE_BATCH');
      const query = await client.call('plan_inspect', ref);
      expect(query.mapDigest).toBe(original.digest);
      await expect(style).toHaveValue('oldtown');
      // Keep the narrowed, read-only grant. The human changes only the unsaved
      // fixture in the panel. No tool applies or stores the two examples.
      for (const [label, recipe, kind, assetId] of [
        ['渔港小镇', 'waterfront', 'fishMarket', 'owf-fish-market'],
        ['山城', 'hillside', 'lookout', 'owf-lookout'],
      ] as const) {
        await click(label);
        await ready();
        await expect(style).toHaveValue(recipe);
        const next = await client.call('plan_context');
        expect(next).toMatchObject({
          permission: 'preview',
          parameterScope: original.regionId,
          ready: true,
        });
        expect(next.city.zones[0]).toMatchObject({ style: recipe, landmarks: true });
        const current = { batchId: next.batchId, revision: next.revision };
        const primary = await client.call('plan_routes', {
          ...current,
          tier: 'main',
          order: 'gentle',
          limit: 1,
        });
        expect(primary.measured).toBeGreaterThan(0);
        const route = primary.routes[0];
        expect(route.tier).toBe('main');
        expect(route.start).toHaveLength(3);
        expect(route.end).toHaveLength(3);
        expect(route.grade.maxStep).toBeLessThanOrEqual(1);
        expect(route.grade.maxRunRise).toEqual(expect.any(Number));
        expect(route).not.toHaveProperty('points');
        expect(
          (await client.call('plan_routes', { ...current, routeId: route.id })).routes,
        ).toEqual([route]);
        const list = await client.call('plan_places', {
          ...current,
          regionId: original.regionId,
          kind,
          limit: 1,
        });
        expect(list.total).toBeGreaterThan(0);
        const place = list.places[0];
        expect(place.lot.building).toMatchObject({
          source: 'builtin',
          assetId,
          version: 1,
          endsOnRoad: true,
        });
        const occupied = await client.call('plan_asset', { ...current, assetId, version: 1 });
        expect(occupied.sites).toContainEqual(
          expect.objectContaining({ lotId: place.lotId, places: [kind] }),
        );
        await expect(
          plan.locator('.city-building').filter({ visible: true }).first(),
        ).toBeVisible();
        expect(
          await plan
            .locator('.city-building')
            .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-lot'))),
        ).toContain(place.lotId);
        if (recipe === 'waterfront') {
          const piers = await client.call('plan_places', { ...current, kind: 'pier' });
          expect(piers.total).toBeGreaterThan(0);
          expect(place.pierDistance).toEqual(expect.any(Number));
        }
        expect((await client.call('plan_context')).revision).toBe(current.revision);
      }
      await click('规划 MCP');
      await authButton('撤销规划授权').click();
      await authButton('关闭授权面板').click();
    },
    'planning',
  );
  await page.evaluate(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });
  await click('关闭');
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(plan).toHaveCount(0);
}
