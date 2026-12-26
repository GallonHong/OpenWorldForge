import { spawnSync } from 'node:child_process';
import { it, expect } from 'vitest';
import { bridgeExample, cityExample, parseWorldPlanPreview, unpackWorldPlan } from './world-plan';
import { createSchematic, decodeSchematic, encodeSchematic } from './archivox';
import { encodeVerifiedSchematic, type JavaStructurePlan } from './free-build/verified-schematic';
import { schematicInput } from './blueprints';
import type { XYZ } from './voxels';

// These are coordinates in the synthetic fixture. Both editions receive the
// identical verified Sponge transfer, including the actual two road materials.
const exe = process.env.OWF_PLAN_PREVIEW_EXE;
it.skipIf(!exe).each([false, true])(
  'reopens and verifies both platform copies across a page seam (bridge %s)',
  async (bridge) => {
    const recipe = bridge ? bridgeExample() : cityExample(true);
    const source = JSON.stringify(recipe);
    function native(args: string[]) {
      const p = spawnSync(exe!, args, {
        input: source,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 48 * 1024 * 1024,
        timeout: 60000,
      });
      if (p.status !== 0) throw Error(p.error?.message ?? p.stderr.slice(0, 300));
      return JSON.parse(p.stdout);
    }
    const preview = parseWorldPlanPreview(native([]));
    const input = native(['--copy']);
    expect(preview.city?.valid).toBe(true);
    const min: XYZ = bridge ? [-27, 58, -7] : [11, 62, -12],
      size: XYZ = bridge ? [55, 12, 15] : [13, 12, 18];
    const blocks = unpackWorldPlan(input)
      .map(({ x, y, z, state }) => ({
        x: x + input.offset[0] - min[0],
        y: y + input.offset[1] - min[1],
        z: z + input.offset[2] - min[2],
        state,
      }))
      .filter(
        (b) => b.x >= 0 && b.y >= 0 && b.z >= 0 && b.x < size[0] && b.y < size[1] && b.z < size[2],
      );
    if (bridge) {
      expect(blocks.filter((b) => b.state === 'minecraft:water[level=0]')).toHaveLength(283);
      expect(preview.city?.streets.find((r) => r.id === 'manual-3')?.points).toContainEqual([
        0, 65, 0,
      ]);
    } else {
      expect(blocks.some((b) => b.state === 'minecraft:oak_planks')).toBe(true);
      for (const x of [15, 16]) {
        expect(preview.roads?.[x + 64 + (64 - 6) * 128]).toBe(true);
        expect(preview.columns[x + 64 + (64 - 6) * 128]?.[0]).toBe(67);
      }
    }
    const crop = {
      ...createSchematic({ width: size[0], height: size[1], length: size[2] }),
      offset: min,
    };
    const bytes = await encodeSchematic(crop, blocks);
    const loss = await encodeSchematic(createSchematic({ width: 2, height: 1, length: 1 }), [
      { x: 0, y: 0, z: 0, state: 'minecraft:stone' },
      { x: 1, y: 0, z: 0, state: 'minecraft:note_block[instrument=harp,note=5,powered=false]' },
    ]);
    const payload = await Promise.all(
      [bytes, loss].map(async (b) => Array.from((await schematicInput('qa.schem', b)).bytes)),
    );
    const build = spawnSync(
      'cargo',
      [
        'test',
        '--locked',
        '--offline',
        '-p',
        'owf-session',
        '--test',
        'p148_plan_delivery',
        '--no-run',
        '--message-format=json',
      ],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 120000 },
    );
    if (build.status !== 0) throw Error(build.error?.message ?? build.stderr);
    const driver = build.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
      .find((v) => v.target?.name === 'p148_plan_delivery' && v.executable)?.executable;
    if (!driver) throw Error('Missing p148_plan_delivery executable');
    const readback = spawnSync(
      driver,
      ['--ignored', '--exact', 'street_across_pages', '--nocapture'],
      {
        encoding: 'utf8',
        input: JSON.stringify([bridge, ...payload]),
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        timeout: 60000,
      },
    );
    if (readback.status !== 0)
      throw Error(readback.error?.message ?? readback.stderr.slice(0, 640));
    const reverse = JSON.parse(
      readback.stdout
        .split(/\r?\n/)
        .find((s) => s.startsWith('REVERSE '))!
        .slice(8),
    );
    expect(reverse).toHaveLength(2);
    expect(reverse).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sample_block: 'minecraft:air',
          count: bridge ? 28963 : 26084,
          reason: expect.stringContaining('3 个 Java 候选'),
        }),
        expect.objectContaining({
          sample_block: 'minecraft:grass',
          count: bridge ? 58 : 93,
          reason: expect.stringContaining('2 个 Java 候选'),
        }),
      ]),
    );
    const line = readback.stdout.split(/\r?\n/).find((s) => s.startsWith('P148 '));
    const width = bridge ? 64 : 48;
    expect(readback.stdout).toContain('P148_BE ' + width * 12 * 48);
    const plan = JSON.parse(line!.slice(5)) as JavaStructurePlan;
    const result = await decodeSchematic(await encodeVerifiedSchematic(plan));
    expect(result.offset).toEqual(min);
    expect(plan.size).toEqual([width, 12, 48]);
    const key = (x: number, y: number, z: number) => x + width * (z + 48 * y);
    const expected = new Map(blocks.map((b) => [key(b.x, b.y, b.z), b.state]));
    for (const [x, y, z] of bridge
      ? ([
          [-1, 65, 0],
          [0, 65, 0],
          [33, 64, 30],
        ] as XYZ[])
      : ([
          [15, 67, -6],
          [16, 67, -6],
          [55, 64, 30],
        ] as XYZ[]))
      expected.set(key(x - min[0], y - min[1], z - min[2]), 'minecraft:glass');
    expect(result.blocks.length).toBe(expected.size);
    expect(result.blocks.every((b) => expected.get(key(b.x, b.y, b.z)) === b.state)).toBe(true);
    expect(await encodeSchematic(crop, blocks)).toEqual(bytes);
    console.info('Fixture delivery', {
      sourceBlocks: blocks.length,
      projectCells: width * 12 * 48,
      outputBlocks: result.blocks.length,
      roadChange: 2,
    });
  },
  210000,
);
