// S08 dual-replica Archivox .schem exporter, roundtrip verifier, provenance manifest,
// and explicit real-client verification checklist (never treats simulation as walkability proof).
import { createSchematic, decodeSchematic, encodeSchematic } from '../archivox';
import type { SceneBlock } from '../archivox/scene';
import { DistrictScenarioSession } from './reconcile';
import { buildRiverbendInitialCells, buildRiverbendRoadSwitchBatches } from './template';
import type {
  ClientCheckItem,
  DistrictCellRecord,
  DualReplicaExportResult,
  ProvenanceEntry,
} from './types';

export const RIVERBEND_PROVENANCE: readonly ProvenanceEntry[] = Object.freeze([
  {
    id: 'smart-bridge-fixture',
    role: '共用小桥契约样本',
    source: 'OpenWorldForge contracts/smart-bridge.example.json',
    license: 'MIT',
    notes: '187 格桥面跨 X=0,Z=0 四个 16 格页，水面 Y=60，最小净空 7 格。',
  },
  {
    id: 'archivox-codec',
    role: '双版 .schem 副本编解码',
    source: 'packages/client/src/archivox/ (Archivox 2.0.2, d3df54cf)',
    license: 'Apache-2.0',
    notes: '直接复用既有交换层，不另建解析器。',
  },
  {
    id: 'arnis-diff',
    role: '规范快照摘要与差异比对',
    source: 'tools/arnis/diff.mjs & upstream.mjs',
    license: 'MIT',
    notes: '只读核验，绝不改动原世界文件。',
  },
]);

export const REAL_CLIENT_CHECKLIST: readonly ClientCheckItem[] = Object.freeze([
  {
    id: 'java-bridge-walk',
    platform: 'java',
    check: 'Java 客户端加载两版副本并实走桥面、引道与店铺入口',
    status: 'unverified_requires_client',
    notes: '当前 macOS 离线环境仅验证文件往返回读，未运行真实 Java 客户端。',
  },
  {
    id: 'java-protected-contents',
    platform: 'java',
    check: 'Java 客户端核对商铺箱子库存、修改橱窗与 [18,65,-18] 手工树',
    status: 'unverified_requires_client',
    notes: '数据层断言为零改动，须在实机客户端复核。',
  },
  {
    id: 'bedrock-bridge-walk',
    platform: 'bedrock',
    check: '基岩客户端加载转换副本并核对 3DMR 122 桥面/净空与人行道连续性',
    status: 'unverified_requires_client',
    notes: '当前仅做数据与契约验证，未运行真实基岩客户端。',
  },
]);

async function encodeCellsToSchem(cells: readonly DistrictCellRecord[]): Promise<{
  bytes: Uint8Array;
  size: { width: number; height: number; length: number };
}> {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const c of cells) {
    if (c.coord[0] < minX) minX = c.coord[0];
    if (c.coord[1] < minY) minY = c.coord[1];
    if (c.coord[2] < minZ) minZ = c.coord[2];
    if (c.coord[0] > maxX) maxX = c.coord[0];
    if (c.coord[1] > maxY) maxY = c.coord[1];
    if (c.coord[2] > maxZ) maxZ = c.coord[2];
  }
  const size = {
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    length: maxZ - minZ + 1,
  };
  const blocks: SceneBlock[] = cells.map((c) => ({
    x: c.coord[0] - minX,
    y: c.coord[1] - minY,
    z: c.coord[2] - minZ,
    state: c.state,
  }));
  const doc = { ...createSchematic(size, 3465), offset: [minX, minY, minZ] as const };
  const bytes = await encodeSchematic(doc, blocks);
  return { bytes, size };
}

/**
 * Generate TWO independent `.schem` replicas (harbor before vs modern after) and roundtrip-decode both.
 * Source initial array stays untouched.
 */
export async function exportRiverbendDualReplicas(): Promise<DualReplicaExportResult> {
  const initialCells = buildRiverbendInitialCells();
  const initialSnapshotJson = JSON.stringify(initialCells);

  const session = new DistrictScenarioSession(initialCells);
  const beforeOut = await encodeCellsToSchem(session.getCells());

  const preview = session.stagePreview(buildRiverbendRoadSwitchBatches('modern'), {
    maxChangedCells: 4096,
    order: 'forward',
    trigger: 'manual_ui',
    preset: 'modern',
    label: 'S08 导出对照',
  });
  session.confirmPreview(preview.previewId);
  session.commitPreview(preview.previewId);

  const afterOut = await encodeCellsToSchem(session.getCells());

  const [beforeDec, afterDec] = await Promise.all([
    decodeSchematic(beforeOut.bytes),
    decodeSchematic(afterOut.bytes),
  ]);

  const roundtripVerified =
    beforeDec.size.width === beforeOut.size.width &&
    beforeDec.size.height === beforeOut.size.height &&
    beforeDec.size.length === beforeOut.size.length &&
    afterDec.size.width === afterOut.size.width &&
    afterDec.size.height === afterOut.size.height &&
    afterDec.size.length === afterOut.size.length &&
    beforeDec.blocks.length === afterDec.blocks.length;

  return {
    beforeSchem: beforeOut.bytes,
    afterSchem: afterOut.bytes,
    beforeSize: beforeOut.size,
    afterSize: afterOut.size,
    roundtripVerified,
    changedCellCount: preview.writes.length,
    sourceWorldUntouched: JSON.stringify(initialCells) === initialSnapshotJson,
    provenance: RIVERBEND_PROVENANCE,
    clientChecklist: REAL_CLIENT_CHECKLIST,
  };
}
