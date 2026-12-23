// End-to-end CLI tests for P1-16 tools/voxel-import/cli.mjs (Node 24 node:test).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const CLI = resolve('tools/voxel-import/cli.mjs');

function runCli(args) {
  return JSON.parse(
    execFileSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      timeout: 30_000,
    }),
  );
}

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'owf-voxel-cli-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('CLI converts Chinese/space path porch 3x2x5 GLB -> .schem + report -> verify, blocks overwrite', async () => {
  await withTempDir(async (dir) => {
    const sub = join(dir, '中文 路径');
    mkdirSync(sub, { recursive: true });
    const glb = join(sub, '门廊 模型.glb');
    const schem = join(sub, '门廊.schem');
    const reportPath = join(sub, '报告.json');

    const fix = runCli(['fixture', 'porch', '--format', 'glb', '--out', glb]);
    assert.equal(fix.ok, true);
    assert.equal(existsSync(glb), true);

    const conv = runCli([
      'convert',
      glb,
      '--out',
      schem,
      '--report',
      reportPath,
      '--offset',
      '-17,64,-1',
      '--style',
      'harbor_stone',
      '--license',
      'CC0-synthetic',
    ]);
    assert.equal(conv.ok, true);
    assert.deepEqual(conv.report.output.size, { width: 3, height: 2, length: 5 });
    assert.deepEqual(conv.report.output.offset, [-17, 64, -1]);
    assert.equal(conv.report.output.roundtripVerified, true);

    const reportDisk = JSON.parse(readFileSync(reportPath, 'utf8'));
    assert.equal(reportDisk.schema, 1);
    assert.equal(reportDisk.placementGuard.requiresKnownGround, true);

    const ver = runCli(['verify', schem]);
    assert.equal(ver.ok, true);
    assert.deepEqual(ver.size, { width: 3, height: 2, length: 5 });
    assert.deepEqual(ver.offset, [-17, 64, -1]);

    // Refuse overwriting existing .schem.
    assert.throws(() => runCli(['convert', glb, '--out', schem]), /拒绝覆盖/);
  });
});

test('CLI produces deterministic OBJ conversion and records sparse vs dense performance', async () => {
  await withTempDir(async (dir) => {
    const obj = join(dir, 'cube.obj');
    const out1 = join(dir, 'cube1.schem');
    const out2 = join(dir, 'cube2.schem');

    runCli(['fixture', 'cube', '--format', 'obj', '--out', obj]);
    const r1 = runCli(['convert', obj, '--out', out1, '--fill', 'solid']);
    const r2 = runCli(['convert', obj, '--out', out2, '--fill', 'solid']);
    assert.equal(r1.report.output.schemSha256, r2.report.output.schemSha256);
    assert.equal(r1.report.mesh.fillApplied, 'solid');
    assert.ok(r1.report.performance.durationMs >= 0);
    assert.ok(r1.report.performance.estimatedPeakBytes > 0);
  });
});

test('CLI rework-plan reads lowConfidenceCells, skips protected Y=64 ground, and passes P1-15 validator', async () => {
  await withTempDir(async (dir) => {
    const glb = join(dir, 'porch.glb');
    const schem = join(dir, 'porch.schem');
    const reportPath = join(dir, 'porch.report.json');
    const planPath = join(dir, 'rework.plan.json');

    runCli(['fixture', 'porch', '--format', 'glb', '--out', glb]);
    const conv = runCli([
      'convert',
      glb,
      '--out',
      schem,
      '--report',
      reportPath,
      '--offset',
      '-17,64,-1',
      '--palette',
      'minecraft:stone,minecraft:oak_planks',
    ]);
    assert.ok(conv.report.materialReport.lowConfidenceCells.length > 0);

    const plan = runCli([
      'rework-plan',
      reportPath,
      '--protect-ground',
      '--block',
      'minecraft:stone_bricks',
      '--out',
      planPath,
    ]);
    assert.equal(plan.ok, true);
    assert.equal(plan.candidate.schema, 1);
    assert.equal(plan.validation.ok, true);
    assert.equal(plan.requiresKnownGround, true);
    assert.equal(plan.lowConfidenceCount, plan.plannedCount + plan.skippedProtected.length);
    assert.ok(plan.skippedProtected.every((s) => s.world[1] === 64));
    assert.ok(plan.candidate.operations.every((op) => op.min[1] >= 65));
    assert.equal(existsSync(planPath), true);
  });
});

test('CLI benchmarks sparse open porch vs dense 12x12x12 solid cube', async () => {
  await withTempDir(async (dir) => {
    const porchGlb = join(dir, 'porch.glb');
    const cubeGlb = join(dir, 'cube.glb');
    runCli(['fixture', 'porch', '--format', 'glb', '--out', porchGlb]);
    runCli(['fixture', 'cube', '--format', 'glb', '--out', cubeGlb]);

    const sparse = runCli(['convert', porchGlb, '--out', join(dir, 'porch.schem')]);
    const dense = runCli([
      'convert',
      cubeGlb,
      '--out',
      join(dir, 'cube-dense.schem'),
      '--scale',
      '3',
      '--fill',
      'solid',
    ]);
    assert.equal(dense.report.output.solidBlocks, 1728);
    assert.ok(
      dense.report.performance.estimatedPeakBytes > sparse.report.performance.estimatedPeakBytes,
    );
    console.log(
      'SPARSE_VS_DENSE:',
      JSON.stringify({
        sparse: {
          blocks: sparse.report.output.solidBlocks,
          volume: sparse.report.output.totalVolume,
          durationMs: sparse.report.performance.durationMs,
          peakBytes: sparse.report.performance.estimatedPeakBytes,
        },
        dense: {
          blocks: dense.report.output.solidBlocks,
          volume: dense.report.output.totalVolume,
          durationMs: dense.report.performance.durationMs,
          peakBytes: dense.report.performance.estimatedPeakBytes,
        },
      }),
    );
  });
});
