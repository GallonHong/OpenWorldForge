import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Int8, read, type CompoundTag } from 'nbtify';
import { describe, expect, it } from 'vitest';
import {
  buildCabinSample,
  CABIN_SIZE,
  decodeCabinMcstructure,
  encodeCabinMcstructure,
  FreeBuildSession,
  rotateMaterialY,
  verifyDualPlatformCabinExport,
} from './index';

describe('free-build (P1-24)', () => {
  it('interpolates sparse endpoint-only drags, rejects mid-stroke protected cells, supports single undo, and guards blur/cancel/IME', () => {
    const session = new FreeBuildSession([[0, 64, 0]]);

    // Sparse endpoint-only drag crossing protected cell [0, 64, 0] rejects atomically.
    session.beginGesture('place');
    session.sampleHit([-2, 64, 0]);
    session.sampleHit([2, 64, 0]);
    expect(session.getPendingCandidates()).toHaveLength(5);
    const bad = session.commitGesture();
    expect(bad.ok).toBe(false);
    expect(bad.zeroWrite).toBe(true);
    expect(bad.code).toBe('protected_conflict');
    expect(bad.conflictCoord).toEqual([0, 64, 0]);
    expect(session.getBlockCount()).toBe(0);

    // Clear protection: endpoint-only drag [-2,64,0] -> [2,64,0] produces all 5 cells and single undo.
    session.setProtectedCoords([]);
    session.beginGesture('place');
    session.sampleHit([-2, 64, 0]);
    session.sampleHit([2, 64, 0]);
    const ok = session.commitGesture();
    expect(ok.ok).toBe(true);
    expect(ok.netChanged).toBe(5);
    expect(session.getBlockCount()).toBe(5);
    expect(session.undo()).toBe(5);
    expect(session.getBlockCount()).toBe(0);

    // Blur and Esc cancel leave zero changes.
    session.beginGesture('place');
    session.sampleHit([0, 64, 0]);
    expect(session.cancelGesture('blur').zeroWrite).toBe(true);
    session.beginGesture('place');
    session.sampleHit([0, 64, 0]);
    expect(session.cancelGesture('escape').zeroWrite).toBe(true);
    expect(session.getBlockCount()).toBe(0);

    // Shift+1..3 reserved for camera slots; IME composing blocks gestures; rotate Y-axis.
    expect(session.selectSlot(1, { shiftKey: true })).toBe(false);
    session.setImeComposing(true);
    expect(session.beginGesture('place')).toBe(false);
    session.setImeComposing(false);
    const rotated = rotateMaterialY({
      id: 'minecraft:oak_stairs',
      properties: { facing: 'north' },
    });
    expect(rotated.properties?.facing).toBe('east');
  });

  it('exports & independently verifies raw Bedrock NBT against bridge_data.json v18087969, Int8 booleans, explicit air vs void, and Java .schem', async () => {
    const report = await verifyDualPlatformCabinExport();
    expect(report.ok).toBe(true);
    expect(report.schemBytes).toBeGreaterThan(0);
    expect(report.mcstructureBytes).toBeGreaterThan(0);
    expect(report.schemReadback.ok).toBe(true);
    expect(report.mcstructureReadback.ok).toBe(true);
    expect(report.schemReadback.doorwayIsAir).toBe(true);
    expect(report.mcstructureReadback.doorwayIsAir).toBe(true);
    expect(report.secondProjectPlacedCount).toBeGreaterThan(0);

    // Independent raw NBT inspection against crates/session/src/editing/bridge_data.json v18087969.
    const bridge = JSON.parse(
      readFileSync(resolve('crates/session/src/editing/bridge_data.json'), 'utf8'),
    ) as {
      bedrockVersion: number;
      bedrockPalette: Array<[string, Record<string, string | number | boolean>]>;
    };
    const validBedrockKeys = new Set(
      bridge.bedrockPalette.map(([name, states]) => {
        const sorted = Object.entries(states)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(',');
        return `minecraft:${name}{${sorted}}`;
      }),
    );

    const bytes = await encodeCabinMcstructure(CABIN_SIZE, buildCabinSample());
    const raw = (await read(bytes, { endian: 'little', compression: null, bedrockLevel: false }))
      .data as unknown as Record<string, unknown>;
    const structure = raw.structure as Record<string, unknown>;
    const layer0 = (structure.block_indices as unknown[][])[0]!;
    const palette = (
      (structure.palette as Record<string, unknown>).default as Record<string, unknown>
    ).block_palette as CompoundTag[];

    // Index 45 = 2*4*5 + 1*5 + 0 is doorway [2,1,0]: must be explicit minecraft:air, NOT -1 void.
    const idx45 = Number(layer0[45]!.valueOf());
    expect(idx45).toBeGreaterThanOrEqual(0);
    expect(palette[idx45]?.name).toBe('minecraft:air');

    // Every palette entry must exist in bridge_data.json v18087969 and stairs must use Int8 byte for upside_down_bit.
    for (const entry of palette) {
      const name = String(entry.name);
      expect(name).not.toBe('minecraft:oak_planks');
      expect(name).not.toBe('minecraft:stone_bricks');
      expect(Number(entry.version?.valueOf())).toBe(bridge.bedrockVersion);
      const statesObj = (entry.states ?? {}) as Record<string, unknown>;
      if (name === 'minecraft:oak_stairs') {
        expect(statesObj.upside_down_bit).toBeInstanceOf(Int8);
      }
      const normalized = Object.entries(statesObj)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => {
          const val =
            v instanceof Int8 ? Boolean(v.valueOf()) : typeof v === 'object' && v ? v.valueOf() : v;
          return `${k}=${String(val)}`;
        })
        .join(',');
      expect(
        validBedrockKeys.has(`${name}{${normalized}}`),
        `unexpected ${name}{${normalized}}`,
      ).toBe(true);
    }

    // Top-half stair check encodes upside_down_bit as Int8(1).
    const topBytes = await encodeCabinMcstructure(
      [1, 1, 1],
      [
        {
          x: 0,
          y: 0,
          z: 0,
          state: 'minecraft:oak_stairs[facing=south,half=top,shape=straight,waterlogged=false]',
        },
      ],
    );
    const topRaw = (
      await read(topBytes, { endian: 'little', compression: null, bedrockLevel: false })
    ).data as unknown as Record<string, unknown>;
    const topEntry = (
      ((topRaw.structure as Record<string, unknown>).palette as Record<string, unknown>)
        .default as Record<string, unknown>
    ).block_palette as CompoundTag[];
    const topStates = topEntry[0]!.states as Record<string, unknown>;
    expect(topStates.upside_down_bit).toBeInstanceOf(Int8);
    expect(Number((topStates.upside_down_bit as Int8).valueOf())).toBe(1);
    expect(Number((topStates.weirdo_direction as { valueOf(): number }).valueOf())).toBe(2);

    // Explicit air clears existing destination block [2,1,0], while structure void (-1) interior [2,1,2] preserves it.
    const dest = new FreeBuildSession();
    dest.beginGesture('place');
    dest.setActiveMaterial({ id: 'minecraft:dirt' });
    dest.sampleHit([2, 1, 0]);
    dest.sampleHit([2, 1, 2]);
    dest.commitGesture();
    const decoded = await decodeCabinMcstructure(bytes);
    dest.placeImportedBlocks([0, 0, 0], decoded.voxels);
    expect(dest.getBlock([2, 1, 0])).toBeUndefined(); // cleared by explicit air
    expect(dest.getBlock([2, 1, 2])).toBe('minecraft:dirt'); // preserved by structure void (-1)
  });
});
