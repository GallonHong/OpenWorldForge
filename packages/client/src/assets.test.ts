import { describe, expect, it } from 'vitest';
import { assetInput, packAssetRequest } from './assets';
import { createSchematic, encodeSchematic } from './archivox';
import { encodeExtra } from './archivox/extra';
import { parsePreview } from './voxels';

describe('Blueprint asset input and preview parsing', () => {
  it('accepts .schem, .litematic, .nbt, and .mcstructure files and rejects invalid inputs', async () => {
    const doc = createSchematic({ width: 2, height: 1, length: 1 });
    const blocks = [{ x: 0, y: 0, z: 0, state: 'minecraft:stone' }];

    const schemBytes = await encodeSchematic(doc, blocks);
    const schem = await assetInput(new File([new Uint8Array(schemBytes)], 'house.schem'));
    expect(schem.format).toBe('schem');
    expect(schem.platform).toBe('java');

    const nbtRes = await encodeExtra('nbt', doc, blocks);
    const nbt = await assetInput(new File([new Uint8Array(nbtRes.bytes)], 'tower.nbt'));
    expect(nbt.format).toBe('nbt');
    expect(nbt.platform).toBe('java');

    const liteRes = await encodeExtra('litematic', doc, blocks);
    const lite = await assetInput(new File([new Uint8Array(liteRes.bytes)], 'hall.litematic'));
    expect(lite.format).toBe('litematic');
    expect(lite.platform).toBe('java');

    const bed = await assetInput(new File([new Uint8Array([10, 0, 0, 0])], 'hut.mcstructure'));
    expect(bed.format).toBe('mcstructure');
    expect(bed.platform).toBe('bedrock');

    await expect(
      assetInput(new File([new Uint8Array([1, 2, 3, 4])], 'bad.mcstructure')),
    ).rejects.toThrow(/不是有效的/);
    await expect(assetInput(new File([new Uint8Array([1, 2, 3])], 'notes.txt'))).rejects.toThrow(
      /请选择/,
    );
  });

  it('packs binary asset import request header correctly', () => {
    const req = packAssetRequest(42, 'a.schem', new Uint8Array([9, 8, 7]));
    const view = new DataView(req.buffer);
    expect(req[0]).toBe(1);
    expect(view.getBigUint64(1, true)).toBe(42n);
    expect(view.getUint16(9, true)).toBe(7);
    expect(new TextDecoder().decode(req.subarray(11, 18))).toBe('a.schem');
    expect([...req.subarray(18)]).toEqual([9, 8, 7]);
  });

  it('parses EditStatus with optional assets and placement stats', () => {
    const preview = parsePreview({
      version: 1,
      source: 'demo',
      min: [0, 0, 0],
      max: [1, 1, 1],
      chunks: 0,
      secondary: 0,
      palette: [{ id: 'minecraft:air', count: 0, properties: {} }],
      pages: [],
      edit: {
        token: 5,
        revision: 1,
        undo: false,
        redo: false,
        pending: 2,
        dirty: false,
        protected: null,
        placement: {
          added: 2,
          replaced: 0,
          cleared: 0,
          skipped: 1,
          conflicts: 0,
        },
        assets: [
          {
            id: 1,
            version: 1,
            name: 'house.schem',
            format: 'schem',
            platform: 'java',
            size: [2, 1, 1],
            source_offset: [0, 0, 0],
            block_count: 1,
            air_count: 1,
            entity_count: 0,
            warnings: [],
            byte_cost: 128,
          },
        ],
      },
    });
    expect(preview.edit?.placement?.added).toBe(2);
    expect(preview.edit?.assets?.[0]?.name).toBe('house.schem');
  });
});
