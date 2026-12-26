import { beforeEach, expect, it, vi } from 'vitest';
import type { AssetLibraryStore } from '@owf/client';
import { write, read } from 'nbtify';
import { decodeSchematic } from '../archivox';
import { inspectColumns } from '../world-browser/preflight';
import { SmartJob, type SmartCandidate } from '../../../../apps/desktop/src/extraction/SmartJob';
import { dispatcher } from '../../../../apps/desktop/src/extraction/smart-mcp';
import { sourceBlocks, crop, encodePart, type Snapshot } from './index';
import { entityReport } from './entity-policy';
import {
  selectionSize,
  validateExtraction,
  validateObservation,
  type ExtractionSelection,
} from '../world-browser/extraction';

const { ipc, restore, save } = vi.hoisted(() => ({
  ipc: vi.fn(),
  restore: vi.fn(),
  save: vi.fn(),
}));
vi.mock('./checkpoint', () => ({ loadCheckpoint: restore, saveCheckpoint: save }));
vi.mock('./desktop', () => ({ extractionRequest: ipc, Channel: class {} }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc, isTauri: () => true }));
const src: Snapshot = {
  min: [-18, 6, 512],
  size: [6, 1, 1],
  source: {
    sourceId: 'bedrock-control',
    displayName: '示例',
    platform: 'bedrock_dir',
    version: '1',
    dimension: 'overworld',
    readOnly: true,
  },
  fingerprint: 'window',
  nativeProof: 739124566,
  mode: 'building',
  geometry: true,
  cells: [
    [0, 1],
    [1, 0],
    [2, 1],
    [3, 2],
    [5, 1],
  ],
  holes: [4],
  palette: [{ id: 'minecraft:air' }, { id: 'minecraft:stone' }, { id: 'minecraft:chest' }],
  entities: [[3, 'TkJU']],
  entityTypes: [[3, 'Chest']],
  entityVersions: [[3, 17959425]],
  restricted: [[2, '迁移受阻']],
  stripped: [[3, '已移除库存']],
};
const scope: ExtractionSelection = {
  bounds: [src.min, [-13, 6, 512]],
  subtract: [
    [
      [-14, 6, 512],
      [-14, 6, 512],
    ],
  ],
  mode: 'building',
  geometry: true,
};
const candidate = (id: string, cells: number[]): SmartCandidate => ({
  id,
  name: id,
  kind: 'building',
  parent: null,
  cells,
  reasons: [],
  evidence: [],
  manual: true,
  incomplete: false,
  guidance: { positive: [cells[0]!], shared: [], negative: [] },
});
const view = {
  candidates: [candidate('bad', [0, 2]), candidate('ok', [0, 3, 5])],
  revision: 1,
  history: [{ op: 'scan' }],
  canRedo: false,
  redoHistory: [],
};
const storeExtracted = vi.fn();
const library = {
  extractionReceipts: async () => [],
  storeExtracted,
} as unknown as AssetLibraryStore;
const signal = new AbortController().signal;
beforeEach(() => {
  vi.clearAllMocks();
  storeExtracted.mockResolvedValue({ assetId: 1, version: 1 });
  ipc.mockImplementation(async (name: string) => {
    if (name === 'start_recognition') return view;
    if (name === 'bedrock_building_copy') return new Uint8Array([10, 0, 0]).buffer;
    if (name === 'save_mask_trace') return 'trace.json';
    if (name === 'save_extraction') return 'copy.mcstructure';
  });
});
it('keeps restricted solids in geometry, separate from unobserved slots, and rejects mode changes or malformed notes', () => {
  validateExtraction(src, scope);
  validateObservation({ ...src, blocked: [] }, scope);
  expect(() => validateObservation({ ...src, blocked: [[2, 'a']] }, scope)).toThrow();
  expect(() => validateExtraction(src, { ...scope, mode: 'lossless' })).toThrow(/模式/);
  expect(() =>
    validateExtraction(
      { ...src, mode: 'lossless', geometry: undefined, stripped: [] },
      { ...scope, mode: undefined, geometry: undefined },
    ),
  ).toThrow();
  expect(() => validateExtraction({ ...src, entityTypes: [[1, 'air']] }, scope)).toThrow();
  expect(() => validateExtraction({ ...src, entities: [], stripped: [] }, scope)).toThrow();
  expect(() => validateExtraction({ ...src, restricted: [[3, '受阻']] }, scope)).toThrow();
  expect(() => validateExtraction({ ...src, restricted: [[4, 'hole']] }, scope)).toThrow();
  expect(() =>
    validateExtraction(
      {
        ...src,
        stripped: [
          [3, 'a'],
          [3, 'b'],
        ],
      },
      scope,
    ),
  ).toThrow();
  expect(() => validateExtraction({ ...src, entityVersions: [[3, 0]] }, scope)).toThrow();
  expect(() =>
    validateExtraction({ ...src, mode: 'training' }, { ...scope, mode: 'training' }),
  ).toThrow();
  expect(() => selectionSize({ ...scope, geometry: false })).toThrow();
});
it('remaps metadata from sparse original slots, including zero, without pulling in unrelated blockers', async () => {
  const all = sourceBlocks(src);
  expect(all.map((b) => b.index)).toEqual([0, 2, 3, 5]);
  const slice = crop(
    src,
    all.filter((b) => b.index >= 3),
    false,
    true,
  );
  expect(slice).toMatchObject({
    min: [-15, 6, 512],
    nativeProof: 739124566,
    mode: 'building',
    cells: [
      [0, 2],
      [2, 1],
    ],
    holes: [1],
    entities: [[0, 'TkJU']],
    restricted: [],
    stripped: [[0, '已移除库存']],
    entityTypes: [[0, 'Chest']],
    entityVersions: [[0, 17959425]],
  });
  await encodePart(src, slice);
  expect(ipc).toHaveBeenCalledWith('bedrock_building_copy', { copy: slice });
  const blocked = crop(src, all, false, true);
  await expect(encodePart(src, blocked)).rejects.toThrow(/受阻/);
  expect(ipc).toHaveBeenCalledTimes(1);
  expect(entityReport(src, [0, 3, 5]).restricted).toEqual([]);
});
it('filters exact membership at save and MCP boundaries and never sends entity bytes to recognition or traces', async () => {
  const job = new SmartJob(src, library);
  await job.open();
  const invoke = dispatcher(job);
  const list = await invoke('list_candidates', {}, signal);
  expect(list).toMatchObject({
    mode: 'building',
    restrictedCount: 1,
    strippedCount: 1,
    candidates: [
      { ready: false, restrictedCount: 1 },
      { ready: true, restrictedCount: 0, strippedCount: 1 },
    ],
  });
  expect(await invoke('inspect_candidate', { candidateId: 'bad' }, signal)).toMatchObject({
    ready: false,
    restrictedCount: 1,
    libraryAllowed: false,
  });
  await expect(job.saveCopy('bad')).rejects.toThrow('受阻');
  await expect(job.exportGuidance('bad')).rejects.toThrow('受阻');
  await job.exportGuidance('ok');
  expect(ipc).toHaveBeenCalledWith(
    'save_mask_trace',
    expect.objectContaining({
      source: expect.objectContaining({
        mode: 'building',
        restricted: src.restricted,
        stripped: src.stripped,
        entityTypes: src.entityTypes,
      }),
    }),
  );
  expect(JSON.stringify(ipc.mock.calls)).not.toContain('TkJU');
  expect(JSON.stringify(ipc.mock.calls)).not.toContain('739124566');
  expect(JSON.stringify(list)).not.toContain('739124566');
  expect(JSON.stringify(list)).not.toContain('TkJU');
  expect(
    await invoke(
      'store_candidates',
      {
        batchId: job.getSnapshot().batchId,
        revision: 1,
        opId: 'batch',
        candidateIds: ['bad', 'ok'],
      },
      signal,
    ),
  ).toMatchObject({ stored: ['ok'], skipped: [{ id: 'bad' }] });
  expect(storeExtracted).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(save.mock.calls)).not.toContain('TkJU');
  expect(JSON.stringify(save.mock.calls)).not.toContain('739124566');
  job.close();
});
it('isolates checkpoints for identical geometry, allows user geometry export but rejects direct and MCP training stores', async () => {
  for (const mode of ['building', 'lossless', 'training'] as const) {
    const job = new SmartJob(
      { ...src, mode, entities: [], entityTypes: [], entityVersions: [], stripped: [] },
      library,
    );
    await job.open();
    if (mode === 'training') {
      const invoke = dispatcher(job);
      expect(await invoke('get_batch', {}, signal)).toMatchObject({
        mode,
        libraryAllowed: false,
        restrictedCount: 1,
      });
      await expect(
        invoke(
          'store_candidates',
          {
            batchId: job.getSnapshot().batchId,
            revision: 1,
            opId: 'blocked',
            candidateIds: ['ok'],
          },
          signal,
        ),
      ).rejects.toThrow(/训练/);
      await expect(job.store(['ok'])).rejects.toThrow(/训练/);
      await expect(job.saveCopy('ok')).resolves.toBe('copy.mcstructure');
      expect(ipc).toHaveBeenCalledWith('bedrock_building_copy', {
        copy: expect.objectContaining({ mode, entities: [] }),
      });
    }
    job.close();
  }
  const reopened = new SmartJob(
    {
      ...src,
      nativeProof: 123456789,
      entities: [],
      entityTypes: [],
      entityVersions: [],
      stripped: [],
    },
    library,
  );
  await reopened.open();
  expect(restore.mock.calls[3]![0]).toBe(restore.mock.calls[0]![0]);
  reopened.close();
  const strict = new SmartJob(
    {
      ...src,
      mode: undefined,
      nativeProof: undefined,
      geometry: undefined,
      entities: [],
      entityTypes: [],
      entityVersions: [],
      stripped: [],
      restricted: [],
    },
    library,
  );
  await strict.open();
  strict.close();
  expect(new Set(restore.mock.calls.map(([key]) => key)).size).toBe(4);
  for (const [key] of restore.mock.calls) {
    expect(key).toMatch(/^owf\.p134\.topology-v3\./);
    expect(key).not.toContain('topology-v2');
  }
  expect(storeExtracted).not.toHaveBeenCalled();
});
it('retains Java entity NBT with the original encoder and guards both sides of a double chest after crop', async () => {
  const payload = async (i: number) =>
    btoa(
      String.fromCharCode(
        ...(await write(
          {
            Id: 'minecraft:chest',
            Pos: new Int32Array([i, 0, 0]),
            Data: { CustomName: 'Pair' + i },
          },
          { rootName: '', compression: null, endian: 'big' },
        )),
      ),
    );
  const java: Snapshot = {
    ...src,
    source: { ...src.source, platform: 'java' },
    mode: 'lossless',
    nativeProof: undefined,
    palette: [
      { id: 'minecraft:air' },
      { id: 'minecraft:stone' },
      ...['left', 'right'].map((type) => ({
        id: 'minecraft:chest',
        properties: { facing: 'north', type },
      })),
    ],
    cells: [
      [0, 1],
      [1, 0],
      [2, 2],
      [3, 3],
      [5, 1],
    ],
    restricted: [[5, '不支持的实体']],
    stripped: [],
    entityTypes: [],
    entityVersions: [],
    entities: [
      [2, await payload(2)],
      [3, await payload(3)],
    ],
    entityPairs: [[2, 3]],
    dataVersion: 3465,
  };
  validateExtraction(java, { ...scope, mode: 'lossless' });
  const blocks = sourceBlocks(java);
  expect(() => sourceBlocks({ ...java, mode: 'training' })).toThrow();
  expect(() => sourceBlocks({ ...java, entityPairs: [[2, 0]] })).toThrow();
  for (const i of [2, 3]) {
    expect(() =>
      crop(
        java,
        blocks.filter((b) => b.index === i),
        false,
        true,
      ),
    ).toThrow('双箱');
    expect(entityReport(java, [i]).restricted[0]?.[0]).toBe(i);
  }
  expect(entityReport(java, [2, 3]).restricted).toHaveLength(0);
  expect(entityReport(java, [0]).restricted).toHaveLength(0);
  await expect(encodePart(java, crop(java, blocks, false, true))).rejects.toThrow('受阻');
  const part = crop(
    java,
    blocks.filter((b) => b.index === 2 || b.index === 3),
    false,
    true,
  );
  const output = await encodePart(java, part);
  expect(output.ext).toBe('.schem');
  const copy = await decodeSchematic(output.bytes);
  expect(copy.offset).toEqual([-16, 6, 512]);
  expect(copy.blocks).toHaveLength(2);
  for (const [i, b] of copy.blocks.entries()) {
    const { data } = await read(b.entity!, { rootName: true, compression: null, endian: 'big' });
    expect(data).toMatchObject({
      Id: 'minecraft:chest',
      Data: { CustomName: 'Pair' + (2 + i) },
      Pos: new Int32Array([i, 0, 0]),
    });
  }
  expect(ipc).not.toHaveBeenCalled();
});
it('uses the same property-bearing stair states for the preflight and studio', async () => {
  const stair = {
    ...src,
    palette: [
      ...src.palette,
      {
        id: 'minecraft:oak_stairs',
        properties: { half: 'bottom', facing: 'north', waterlogged: false },
      },
    ],
    cells: src.cells.map(([slot, id]): [number, number] => [slot, slot === 0 ? 3 : id]),
  };
  ipc.mockResolvedValueOnce({ candidates: [] });
  await inspectColumns({ ...stair, blocked: [] }, scope, signal);
  const preflight = ipc.mock.calls[0]![1].input.palette[3];
  expect(preflight).toBe('minecraft:oak_stairs[facing=north,half=bottom,waterlogged=false]');
  const job = new SmartJob(stair, library);
  await job.open();
  expect(ipc.mock.calls[1]![1].input.palette[3]).toBe(preflight);
  job.close();
});
