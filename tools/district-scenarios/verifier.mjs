// Offline verifier for P1-20 S07 equivalence matrix and S08 dual-replica export.
// Directly reuses tools/arnis/diff.mjs, tools/arnis/upstream.mjs, and tools/building/planner.mjs.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { computeCanonicalBlockDigest, diffBlockSnapshots } from '../arnis/diff.mjs';
import { TOWER_BRIDGE_SPEC } from '../arnis/upstream.mjs';
import { BUILDING_CONTRACT_SCHEMA, validateBuildingCandidate } from '../building/planner.mjs';

registerHooks({
  resolve(id, ctx, next) {
    if (id.startsWith('.') && ctx.parentURL?.startsWith('file:')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(id + suffix, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(id, ctx);
  },
});

const {
  evaluateRiverbendSwitch,
  exportRiverbendDualReplicas,
  PROTECTED_TREE_COORD,
  SHOP_INVENTORY_COORD,
  SHOP_MODIFIED_WINDOW_COORD,
} = await import('../../packages/client/src/district-scenarios/index.ts');
const { decodeSchematic } = await import('../../packages/client/src/archivox/index.ts');

export function verifyS07Equivalence() {
  const fwd = evaluateRiverbendSwitch('modern', { order: 'forward', trigger: 'manual_ui' });
  const rev = evaluateRiverbendSwitch('modern', { order: 'reverse', trigger: 'procedural_node' });
  const whole = evaluateRiverbendSwitch('modern', { order: 'whole', trigger: 'mcp_request' });

  // Validate the fixed MCP request candidate against P1-15 building planner contract.
  const mcpCandidate = {
    schema: BUILDING_CONTRACT_SCHEMA,
    requestId: 'riverbend-modern-mcp-01',
    baseRevision: 0,
    selection: { min: [-5, 68, -12], max: [5, 68, 12] },
    operations: fwd.writes.map((w) => ({
      min: w.coord,
      max: w.coord,
      block: { id: w.blockState },
    })),
  };
  const mcpValidation = validateBuildingCandidate(mcpCandidate, {
    protectedZones: [
      { min: PROTECTED_TREE_COORD, max: PROTECTED_TREE_COORD },
      { min: SHOP_INVENTORY_COORD, max: SHOP_INVENTORY_COORD },
      { min: SHOP_MODIFIED_WINDOW_COORD, max: SHOP_MODIFIED_WINDOW_COORD },
    ],
  });

  const digestMatch =
    fwd.canonicalDigest === rev.canonicalDigest && fwd.canonicalDigest === whole.canonicalDigest;
  const arnisDigest = computeCanonicalBlockDigest(
    fwd.writes.map((w) => ({ x: w.coord[0], y: w.coord[1], z: w.coord[2], id: w.blockState })),
  );

  return {
    ok: fwd.ok && digestMatch && mcpValidation.ok && fwd.deduplicatedCount === 11,
    digestMatch,
    canonicalDigest: fwd.canonicalDigest,
    arnisCanonicalSha256: arnisDigest,
    changedCount: fwd.writes.length,
    deduplicatedCount: fwd.deduplicatedCount,
    canonicalPageOrder: fwd.canonicalPageOrder,
    mcpValidationOk: mcpValidation.ok,
    towerBridgeReferenceAxisDeg: TOWER_BRIDGE_SPEC.referenceGeometry.axisDegrees,
  };
}

export async function verifyS08DualReplicas(outDir) {
  const res = await exportRiverbendDualReplicas();
  const [beforeDoc, afterDoc] = await Promise.all([
    decodeSchematic(res.beforeSchem),
    decodeSchematic(res.afterSchem),
  ]);

  const toSnap = (doc) =>
    doc.blocks.map((b) => ({
      x: b.x + doc.offset[0],
      y: b.y + doc.offset[1],
      z: b.z + doc.offset[2],
      id: b.state,
    }));
  const diff = diffBlockSnapshots(toSnap(beforeDoc), toSnap(afterDoc));

  let written = null;
  if (outDir) {
    const dir = resolve(outDir);
    mkdirSync(dir, { recursive: true });
    const beforePath = join(dir, 'riverbend-harbor-before.schem');
    const afterPath = join(dir, 'riverbend-modern-after.schem');
    const manifestPath = join(dir, 'manifest.json');
    if (existsSync(beforePath) || existsSync(afterPath) || existsSync(manifestPath)) {
      throw new Error(`拒绝覆盖已有导出文件：${dir}`);
    }
    writeFileSync(beforePath, res.beforeSchem);
    writeFileSync(afterPath, res.afterSchem);
    const manifest = {
      schema: 1,
      roundtripVerified: res.roundtripVerified,
      sourceWorldUntouched: res.sourceWorldUntouched,
      diffSummary: diff.summary ?? diff,
      provenance: res.provenance,
      clientChecklist: res.clientChecklist,
    };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    written = { beforePath, afterPath, manifestPath };
  }

  return {
    ok: res.roundtripVerified && res.sourceWorldUntouched && res.changedCellCount === 227,
    roundtripVerified: res.roundtripVerified,
    sourceWorldUntouched: res.sourceWorldUntouched,
    changedCellCount: res.changedCellCount,
    clientChecklistAllUnverified: res.clientChecklist.every(
      (c) => c.status === 'unverified_requires_client',
    ),
    written,
  };
}
