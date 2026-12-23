import { describe, expect, it } from 'vitest';
import { decodeSchematic } from '../archivox';
import { AssetLibraryStore, MemoryLibraryBackend } from '../library';
import {
  convertModelToSchematic,
  createFixtureGlb,
  createFixtureObj,
  createOversizedTextureGlb,
  createTexturedFixtureGlb,
  parseGlb,
  parseObj,
  toLibraryFile,
} from './index';

describe('voxel-import (P1-16)', () => {
  it('converts P1-16 asymmetric 3x2x5 porch GLB and OBJ with preserved doorway/window and library handoff', async () => {
    const glbBytes = createFixtureGlb('porch');
    const res = await convertModelToSchematic(glbBytes, {
      name: '门廊.glb',
      scale: 1,
      targetMin: [-17, 64, -1],
      fillMode: 'auto',
      sourceLicense: 'CC0-synthetic-test',
    });

    expect(res.report.schema).toBe(1);
    expect(res.report.output.size).toEqual({ width: 3, height: 2, length: 5 });
    expect(res.report.output.offset).toEqual([-17, 64, -1]);
    expect(res.report.output.roundtripVerified).toBe(true);
    expect(res.report.mesh.isClosedMesh).toBe(false);
    expect(res.report.mesh.fillApplied).toBe('surface');
    expect(res.report.placementGuard.requiresKnownGround).toBe(true);
    expect(res.report.warnings.some((w) => w.includes('open_mesh_kept_hollow'))).toBe(true);

    // Roundtrip check via Archivox decodeSchematic.
    const doc = await decodeSchematic(res.bytes);
    expect(doc.size).toEqual({ width: 3, height: 2, length: 5 });
    expect(doc.offset).toEqual([-17, 64, -1]);
    const occupied = new Set(doc.blocks.map((b) => `${b.x},${b.y},${b.z}`));
    // Doorway center (x=1, y=0..1, z=4) and west window (x=0, y=1, z=2) stay hollow.
    expect(occupied.has('1,0,4')).toBe(false);
    expect(occupied.has('1,1,4')).toBe(false);
    expect(occupied.has('0,1,2')).toBe(false);
    // East wall translucent window pane maps to glass.
    expect(doc.blocks.find((b) => b.x === 2 && b.y === 1 && b.z === 2)?.state).toContain('glass');

    // Narrow library handoff through AssetLibraryStore + MemoryLibraryBackend.
    const store = new AssetLibraryStore(new MemoryLibraryBackend());
    const libFile = toLibraryFile(res);
    const added = await store.addAsset({
      name: libFile.name,
      bytes: libFile.bytes,
      tags: ['门廊', '模型导入'],
    });
    const payload = await store.toAssetPayload({
      assetId: added.entry.assetId,
      version: added.version.version,
    });
    expect(payload.name).toBe('门廊.schem');
    expect(payload.bytes.length).toBeGreaterThan(0);

    // OBJ variant produces identical 3x2x5 dimensions and doorway preservation.
    const obj = createFixtureObj('porch');
    const objRes = await convertModelToSchematic(
      obj.text,
      { name: 'porch.obj', scale: 1, targetMin: [-17, 64, -1] },
      obj.materials,
    );
    expect(objRes.report.output.size).toEqual({ width: 3, height: 2, length: 5 });
    expect(objRes.report.output.solidBlocks).toBe(res.report.output.solidBlocks);
  });

  it('distinguishes watertight closed solid fill vs open hollow shell and keeps railings thin', async () => {
    const cubeRes = await convertModelToSchematic(createFixtureGlb('cube'), {
      name: 'cube.glb',
      fillMode: 'auto',
    });
    expect(cubeRes.report.mesh.isClosedMesh).toBe(true);
    expect(cubeRes.report.mesh.fillApplied).toBe('solid');
    expect(cubeRes.report.output.solidBlocks).toBe(cubeRes.report.output.totalVolume);

    const openRes = await convertModelToSchematic(createFixtureGlb('open-box'), {
      name: 'open-box.glb',
      fillMode: 'auto',
    });
    expect(openRes.report.mesh.isClosedMesh).toBe(false);
    expect(openRes.report.mesh.fillApplied).toBe('surface');
    expect(openRes.report.output.hollowAirCells).toBeGreaterThan(0);

    const railRes = await convertModelToSchematic(createFixtureGlb('railing'), {
      name: 'railing.glb',
    });
    const doc = await decodeSchematic(railRes.bytes);
    const hasUnderClearance = !doc.blocks.some((b) => b.x === 1 && b.y === 0 && b.z === 2);
    expect(hasUnderClearance).toBe(true);
    expect(doc.blocks.some((b) => b.y === 2)).toBe(true);
  });

  it('handles node matrices, degenerate triangles, style variants, and constrained palette diagnostics', async () => {
    const transformed = await convertModelToSchematic(createFixtureGlb('transformed'), {
      name: 'transformed.glb',
      targetMin: [-20, 64, -16],
    });
    expect(transformed.report.mesh.degenerateSkipped).toBe(1);
    expect(transformed.report.output.roundtripVerified).toBe(true);

    const stone = await convertModelToSchematic(createFixtureGlb('porch'), {
      name: 'porch.glb',
      style: 'harbor_stone',
    });
    const timber = await convertModelToSchematic(createFixtureGlb('porch'), {
      name: 'porch.glb',
      style: 'warm_timber',
    });
    expect(stone.report.output.schemSha256).not.toBe(timber.report.output.schemSha256);

    const restricted = await convertModelToSchematic(createFixtureGlb('porch'), {
      name: 'porch.glb',
      allowedBlocks: ['minecraft:stone'],
      lowConfidenceDeltaE: 1,
    });
    expect(restricted.report.materialReport.mismatchCount).toBeGreaterThan(0);
    expect(restricted.report.materialReport.lowConfidenceCells.length).toBeGreaterThan(0);
  });

  it('rejects corrupt/truncated inputs, external URIs, path traversal, budgets, and cancellation', async () => {
    expect(() => parseGlb(new Uint8Array(0))).toThrow();
    expect(() => parseGlb(new Uint8Array([1, 2, 3, 4]))).toThrow(/截断/);

    // External image URI inside GLB must be rejected.
    const evilJson = JSON.stringify({
      asset: { version: '2.0' },
      images: [{ uri: 'https://example.com/tex.png' }],
      buffers: [{ byteLength: 0 }],
    });
    const jb = new TextEncoder().encode(evilJson);
    const pad = (4 - (jb.length % 4)) % 4;
    const glb = new Uint8Array(12 + 8 + jb.length + pad);
    const v = new DataView(glb.buffer);
    v.setUint32(0, 0x46546c67, true);
    v.setUint32(4, 2, true);
    v.setUint32(8, glb.length, true);
    v.setUint32(12, jb.length + pad, true);
    v.setUint32(16, 0x4e4f534a, true);
    glb.set(jb, 20);
    glb.fill(0x20, 20 + jb.length);
    expect(() => parseGlb(glb)).toThrow(/禁止加载外部资源/);

    expect(() => parseObj('mtllib ../../secret.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')).toThrow(
      /禁止加载越界/,
    );
    expect(() => parseObj('v 0 0 0\nv 1 0 0\nf 1 2 9\n')).toThrow(/越界/);

    const ac = new AbortController();
    ac.abort();
    await expect(
      convertModelToSchematic(createFixtureGlb('porch'), { signal: ac.signal }),
    ).rejects.toThrow(/取消/);

    await expect(
      convertModelToSchematic(createFixtureGlb('cube'), { budgets: { maxGridCells: 10 } }),
    ).rejects.toThrow(/预算/);
  });

  it('produces byte-identical .schem across repeated conversions', async () => {
    const a = await convertModelToSchematic(createFixtureGlb('porch'), {
      targetMin: [-17, 64, -1],
    });
    const b = await convertModelToSchematic(createFixtureGlb('porch'), {
      targetMin: [-17, 64, -1],
    });
    expect(a.report.output.schemSha256).toBe(b.report.output.schemSha256);
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
  });

  it('decodes embedded PNG UV textures, maps distinct regions, and enforces texture budgets', async () => {
    const texturedGlb = await createTexturedFixtureGlb();
    const res = await convertModelToSchematic(texturedGlb, {
      name: 'textured-wall.glb',
      scale: 1,
      targetMin: [-17, 64, 0],
    });
    expect(res.report.output.roundtripVerified).toBe(true);
    const doc = await decodeSchematic(res.bytes);
    const leftBlock = doc.blocks.find((b) => b.x === 0 && b.y === 0 && b.z === 0);
    const rightBlock = doc.blocks.find((b) => b.x === 3 && b.y === 0 && b.z === 0);
    expect(leftBlock).toBeDefined();
    expect(rightBlock).toBeDefined();
    // Left half of the embedded PNG is warm opaque brick/terracotta; right half is translucent cyan glass.
    expect(leftBlock?.state).not.toBe(rightBlock?.state);
    expect(rightBlock?.state).toContain('glass');

    // Oversized PNG header must be rejected BEFORE inflating IDAT.
    const oversizedGlb = await createOversizedTextureGlb();
    await expect(
      convertModelToSchematic(oversizedGlb, {
        name: 'oversized.glb',
        budgets: { maxTexturePixels: 1_000_000 },
      }),
    ).rejects.toThrow(/超过预算/);

    // Explicit maxTextureBytes rejection.
    await expect(
      convertModelToSchematic(texturedGlb, {
        name: 'tiny-tex-budget.glb',
        budgets: { maxTextureBytes: 16 },
      }),
    ).rejects.toThrow(/超过预算/);
  });

  it('applies rotationYDeg and mirrorX transforms and reports sparse vs dense performance', async () => {
    const rotated = await convertModelToSchematic(createFixtureGlb('porch'), {
      name: 'porch-rot90.glb',
      rotationYDeg: 90,
      mirrorX: true,
      targetMin: [-20, 64, -10],
    });
    expect(rotated.report.output.roundtripVerified).toBe(true);
    expect(rotated.report.transform.rotationYDeg).toBe(90);
    expect(rotated.report.transform.mirrorX).toBe(true);
    // 3x2x5 rotated 90 deg around Y swaps width and length to 5x2x3.
    expect(rotated.report.output.size).toEqual({ width: 5, height: 2, length: 3 });

    // Dense 12x12x12 solid fill comparison (scale 3 on 4x4x4 cube).
    const dense = await convertModelToSchematic(createFixtureGlb('cube'), {
      name: 'dense-cube.glb',
      scale: 3,
      fillMode: 'solid',
    });
    expect(dense.report.output.size).toEqual({ width: 12, height: 12, length: 12 });
    expect(dense.report.output.solidBlocks).toBe(1728);
    expect(dense.report.performance.estimatedPeakBytes).toBeGreaterThan(
      rotated.report.performance.estimatedPeakBytes,
    );
  });
});
