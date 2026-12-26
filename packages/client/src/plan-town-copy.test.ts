import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSchematic, decodeSchematic, encodeSchematic } from './archivox';
import { townExample, unpackWorldPlan, parseWorldPlanPreview } from './world-plan';

const exe = process.env.OWF_PLAN_PREVIEW_EXE;
it.skipIf(!exe).each(['waterfront', 'hillside'] as const)(
  'round trips a graded %s street and all unique places through Sponge',
  async (style) => {
    const doc = townExample(style);
    const native = (args: string[]) => {
      const r = spawnSync(exe!, args, {
        input: JSON.stringify(doc),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
        maxBuffer: 48 * 1024 * 1024,
      });
      if (r.status !== 0) throw r.error ?? Error(r.stderr.slice(0, 500));
      return JSON.parse(r.stdout);
    };
    const city = parseWorldPlanPreview(native([])).city!;
    expect(city.valid).toBe(true);
    const kinds = city.places?.map((p) => p.kind);
    expect(kinds).toContain('tavern');
    expect(kinds).toContain(style === 'waterfront' ? 'fishMarket' : 'lookout');
    expect(kinds?.includes('pier')).toBe(style === 'waterfront');
    expect(city.streets.map((s) => s.tier)).toEqual(
      expect.arrayContaining(['main', 'lane', 'path']),
    );
    for (const asset of doc.city!.assets)
      expect(city.buildings.some((b) => b.assetId === asset.id)).toBe(true);
    const input = native(['--copy']);
    const blocks = unpackWorldPlan(input);
    const src = {
      ...createSchematic({ width: 128, height: input.height, length: 128 }, 3465),
      offset: input.offset,
    };
    const bytes = await encodeSchematic(src, blocks);
    const back = await decodeSchematic(bytes);
    expect(back.offset).toEqual(input.offset);
    expect(back.blocks).toHaveLength(blocks.length);
    const idx = (b: { x: number; y: number; z: number }) => b.x + 128 * (b.z + 128 * b.y);
    const states = new Map(back.blocks.map((b) => [idx(b), b.state]));
    expect(blocks.every((b) => states.get(idx(b)) === b.state)).toBe(true);
    for (const id of ['gray_concrete', 'yellow_concrete', 'stone_bricks', 'coarse_dirt'])
      expect(blocks.some((b) => b.state === 'minecraft:' + id)).toBe(true);
    for (const b of city.buildings) {
      for (const [x, y, z] of [b.entrance, ...b.path]) {
        const at = idx({ x: x - back.offset[0], y: y - back.offset[1], z: z - back.offset[2] });
        expect(states.has(at)).toBe(true);
        expect(states.has(at + 128 * 128) || states.has(at + 2 * 128 * 128)).toBe(false);
      }
    }
    const out = process.env.OWF_TOWN_EXPORT_DIR;
    if (out) await writeFile(join(out, style + '.schem'), bytes, { flag: 'wx' });
  },
  90000,
);
