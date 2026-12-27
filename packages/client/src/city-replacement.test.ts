import { expect, it } from 'vitest';
import { cityExample, demoShop, isCityPlan } from './city-plan';
import { jointProgram } from './joint-city';
import {
  applyReplacement,
  bindJointAsset,
  cityAssetFingerprint,
  cityAssetMeta,
  confirmReplacement,
  isCityAssetMeta,
  loadCityAssetMeta,
  previewReplacement,
  projectAssetCell,
  projectEntrance,
  replacementExample,
  saveCityAssetMeta,
  type CityRotation,
} from './city-asset';

it('maps old versions to one known customer door and never invents a service entrance', () => {
  const shop = demoShop();
  const meta = cityAssetMeta(shop);
  expect(meta.entrances).toEqual([
    { ...shop.entrance, id: 'primary', width: 1, height: 2, purpose: 'customer' },
  ]);
  expect(meta.use).toBe('unknown');
  expect(isCityAssetMeta(meta, shop)).toBe(true);
});
it('requires a unique supported edge and validates all width cells, ids, roles and version', () => {
  const { asset, meta } = replacementExample();
  expect(isCityAssetMeta(meta, asset)).toBe(true);
  for (const change of [
    { local: [1, 0, 1] },
    { local: [1, -1, 0] },
    { face: '+Z' },
    { width: 4 },
    { width: 0 },
    { height: 1 },
    { height: 9 },
    { purpose: 'cargo' },
    { streetId: '../invalid' },
    { id: 'upper' },
    { local: [1, 0.5, 0] },
    { local: [1, 9, 0] },
  ]) {
    expect(
      isCityAssetMeta(
        { ...meta, entrances: [{ ...meta.entrances[0], ...change }, meta.entrances[1]] },
        asset,
      ),
    ).toBe(false);
  }
  expect(isCityAssetMeta({ ...meta, schema: 2 }, asset)).toBe(false);
  expect(isCityAssetMeta({ ...meta, version: 2 }, asset)).toBe(false);
  expect(isCityAssetMeta({ ...meta, entrances: [] }, asset)).toBe(false);
  meta.entrances[0]!.width = 2;
  expect(isCityAssetMeta(meta, asset)).toBe(true);
  const trimmed = { ...asset, blocks: asset.blocks.filter(([x, , z]) => x !== 2 || z !== 0) };
  expect(isCityAssetMeta(meta, trimmed)).toBe(false);
});
it('matches the Rust Y-rotation and translated minimum at each frontage', () => {
  const d = {
    ...cityAssetMeta(demoShop()).entrances[0]!,
    local: [1, 0, 2] as [number, number, number],
  };
  const checks = [
    [0, '+Z', [1, 0, 2]],
    [90, '-X', [0, 0, 1]],
    [180, '-Z', [5, 0, 0]],
    [270, '+X', [2, 0, 5]],
  ] as const;
  for (const [angle, face, local] of checks) {
    expect(projectEntrance(d, [7, 4, 3], [0, 0, 0], angle)).toMatchObject({ face, at: local });
    expect(projectAssetCell(d.local, [7, 4, 3], [-8, 64, -2], angle)).toEqual([
      local[0] - 8,
      64,
      local[2] - 2,
    ]);
  }
  expect(() => projectAssetCell([7, 0, 1], [7, 4, 3], [0, 0, 0], 0)).toThrow();
  expect(() => projectAssetCell([1, 0, 1], [7, 4, 3], [0, 0, 0], 45 as CityRotation)).toThrow();
});
it('keeps local metadata isolated by exact version and checks actual shape and doors on reopen', async () => {
  const { asset, meta } = replacementExample();
  const store = new Map<string, string>();
  const api = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
  const stamp = await saveCityAssetMeta(asset, meta, api);
  expect(await loadCityAssetMeta(asset, api)).toEqual(meta);
  expect((await loadCityAssetMeta({ ...asset, version: 2 }, api)).entrances).toHaveLength(1);
  const reversed = structuredClone(asset);
  reversed.blocks.reverse();
  expect(await cityAssetFingerprint(reversed, meta)).toBe(stamp);
  reversed.blocks[0]![3] = 1 - reversed.blocks[0]![3];
  await expect(loadCityAssetMeta(reversed, api)).rejects.toThrow('不符');
});
it('invalidates the selected candidate and approvals without overwriting old instances', () => {
  const city = cityExample(true).city!;
  city.joint = jointProgram(city.zones[0]!.regionId);
  const request = city.joint.program[0]!;
  city.joint.selected = { strategy: 'split', digest: 'a'.repeat(64) };
  city.joint.approvals = [{ id: request.id, digest: 'b'.repeat(64) }];
  const { asset, meta } = replacementExample();
  const next = bindJointAsset(city, request.id, asset, meta);
  expect(isCityPlan(JSON.parse(JSON.stringify(next)))).toBe(true);
  expect(next.joint?.approvals).toBeUndefined();
  expect(next.joint?.selected).toBeUndefined();
  expect(next.joint?.program[0]?.assetId).toBe(asset.id);
  expect(city.joint.approvals).toHaveLength(1);
  expect(city.assets).toHaveLength(1);
  const other = next.joint!.program[1]!;
  Object.assign(other, { assetId: asset.id, version: 1, locked: true, anchor: [0, 0] });
  meta.entrances[0]!.height = 3;
  expect(() => bindJointAsset(next, request.id, asset, meta)).toThrow('锁定');
});
it('distinguishes a missing upper entrance, two-level external access and an actual sealed upper wall', async () => {
  const single = await previewReplacement(replacementExample('single'));
  expect(single.status).toBe('blocked');
  expect(single.issues[0]?.message).toContain('已知入口');
  const even = await previewReplacement(replacementExample('double'));
  expect(even.status).toBe('ready');
  expect(even.paths).toHaveLength(2);
  const req = replacementExample('split'),
    snapshot = structuredClone(req);
  const split = await previewReplacement(req);
  expect(split.status).toBe('ready');
  expect(split.interior).toEqual([]);
  expect(split.paths[1]?.path).toEqual([
    [0, 72, 5],
    [0, 73, 6],
    [0, 74, 7],
    [0, 74, 8],
  ]);
  const copy = await applyReplacement(req, split);
  expect(copy.blocks).toContainEqual([0, 73, 6, 'minecraft:stone']);
  expect(copy.blocks).toContainEqual([0, 73, 7, 'minecraft:stone']);
  expect(copy.blocks).toContainEqual([0, 74, 7, 'minecraft:stone']);
  expect(req).toEqual(snapshot);
  expect((await previewReplacement(replacementExample('mismatch'))).status).toBe('blocked');
  const sealed = replacementExample('sealed'),
    wall = await previewReplacement(sealed);
  expect(wall.status).toBe('confirm');
  expect(wall.interior).toEqual(
    [73, 74].map((y) => ({ at: [0, y, 5], before: 'minecraft:stone', after: null })),
  );
  await expect(applyReplacement(sealed, wall)).rejects.toThrow('玩家确认');
  await expect(applyReplacement(sealed, wall, { fingerprint: wall.fingerprint })).rejects.toThrow(
    '玩家确认',
  );
  expect(() => confirmReplacement(wall, {} as MouseEvent)).toThrow();
  expect(sealed.asset.blocks).toContainEqual([1, 10, 10, 0]);
});
it('invalidates a stale platform and protects other owners and external supports', async () => {
  const request = replacementExample('shared');
  const preview = await previewReplacement(request);
  expect(preview.affected).toEqual(['market', 'tavern']);
  request.dependencies![0]!.version++;
  await expect(applyReplacement(request, preview)).rejects.toThrow('重新预览');
  request.dependencies![0]!.locked = true;
  expect((await previewReplacement(request)).status).toBe('blocked');
  const protectedInput = replacementExample();
  protectedInput.protected = [
    [
      [0, 73, 6],
      [0, 73, 6],
    ],
  ];
  expect((await previewReplacement(protectedInput)).issues).toContainEqual({
    message: '涉及受保护位置',
    at: [0, 73, 6],
  });
  const missing = replacementExample();
  missing.outside.pop();
  expect((await previewReplacement(missing)).status).toBe('blocked');
  const unverified = replacementExample();
  unverified.outside[4]!.clearance = 2;
  expect((await previewReplacement(unverified)).status).toBe('blocked');
});
it('flags interior edits, validates before values, and retires a shown proposal on any dependency change', async () => {
  const request = replacementExample();
  request.edits = [{ at: [0, 68, 0], before: 'minecraft:oak_planks', after: 'minecraft:stone' }];
  const p = await previewReplacement(request);
  expect(p.status).toBe('confirm');
  expect(p.interior).toEqual(request.edits);
  request.instance.version++;
  await expect(applyReplacement(request, p)).rejects.toThrow('变化');
  request.edits[0]!.before = null;
  await expect(previewReplacement(request)).rejects.toThrow('方块不符');
});
it('rotates the entire landing, keeps a working pair of door leaves, and blocks a missing half', async () => {
  const r = replacementExample('double');
  r.asset.palette.push(
    'minecraft:oak_door[facing=south,half=lower,hinge=left,open=false]',
    'minecraft:oak_door[facing=south,half=upper,hinge=left,open=false]',
  );
  r.asset.blocks.push([1, 9, 10, 2], [1, 10, 10, 3]);
  const door = await previewReplacement(r);
  expect(door.status).toBe('ready');
  expect(door.interior).toHaveLength(0);
  r.asset.blocks.pop();
  expect((await previewReplacement(r)).status).toBe('blocked');
  r.asset.blocks.pop();
  r.instance.rotation = 90;
  r.instance.origin = [-5, 64, -1];
  r.instance.bounds = [
    [-5, 64, -1],
    [5, 74, 1],
  ];
  for (const c of [...r.connections, ...r.outside]) {
    const [x, y, z] = c.at;
    c.at = [-z, y, x];
  }
  r.instance.blocks = r.instance.blocks.map(([x, y, z, s]) => [-z, y, x, s]);
  const rotated = await previewReplacement(r);
  expect(rotated.status).toBe('ready');
  expect(rotated.entrances[1]).toMatchObject({ face: '-X', at: [-5, 72, 0] });
  expect(rotated.paths[1]!.path.at(-1)).toEqual([-8, 72, 0]);
});
