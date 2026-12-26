import { describe, expect, it } from 'vitest';
import { decodeSchematic } from '../archivox';
import { AssetLibraryStore, MemoryLibraryBackend } from '../library';
import {
  annotatePartBox,
  AssetEditorSession,
  buildHarborBridgeMaster,
  buildPartTree,
  confirmPartAnnotation,
  encodeHarborBridgeSchem,
  HARBOR_BRIDGE_ORIGIN,
  rejectPartAnnotation,
  SMART_BRIDGE_CONTRACT_FIXTURE,
  suggestAutoParts,
  TOWER_BRIDGE_REFERENCE_PROVENANCE,
  worldToPage,
} from './index';

describe('P1-17 Smart Asset Editor Core (S01–S02)', () => {
  it('S01: imports same static bridge twice, annotates one copy, keeps originals intact, and excludes unconfirmed low-confidence parts', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const session = new AssetEditorSession();
    const v1Bytes = await encodeHarborBridgeSchem(1);
    const v2Bytes = await encodeHarborBridgeSchem(2);

    const copy1 = await session.importFromLibraryStore(store, {
      name: '海港小桥.schem',
      bytes: v1Bytes,
      tags: ['桥梁', '雾港'],
    });
    const copy2 = await session.importFromLibraryStore(store, {
      name: '海港小桥.schem',
      bytes: v1Bytes,
      tags: ['备份'],
    });
    expect(copy1.assetId).not.toBe(copy2.assetId);

    // Annotate road + protected clearance on copy1 only; copy2 stays plain static.
    let parts = annotatePartBox([], {
      id: 'bridge-deck-road',
      name: '桥面道路区域',
      role: 'road',
      min: [0, 8, 0],
      max: [10, 8, 16],
    });
    parts = annotatePartBox(parts, {
      id: 'under-bridge-clearance',
      name: '桥下净空保留体积',
      role: 'protected',
      min: [0, 1, 3],
      max: [10, 7, 13],
      protectedVolume: true,
    });
    // Add low-confidence auto suggestion that remains unconfirmed.
    parts = suggestAutoParts(copy1.blocks, parts);
    const lowPart = parts.find((p) => p.id === 'auto-lamp-candidate');
    expect(lowPart?.confidence).toBe('low');
    expect(lowPart?.confirmed).toBe(false);

    session.updateMasterParts(copy1.assetId, 1, parts);

    // Ordinary placement on copy2 continues working unchanged.
    const ordinary = session.placeOrdinary(copy2.assetId, 1, {
      origin: HARBOR_BRIDGE_ORIGIN,
      rotation: 0,
      mirror: 'none',
    });
    expect(ordinary.length).toBe(copy2.blocks.length);
    expect(session.listInstances()).toHaveLength(0);

    // Source bytes in library remain exact and unmodified.
    expect(await store.getOriginalBytes({ assetId: copy1.assetId, version: 1 })).toEqual(v1Bytes);
    expect(await store.getOriginalBytes({ assetId: copy2.assetId, version: 1 })).toEqual(v1Bytes);
    const decoded = await decodeSchematic(v1Bytes);
    expect(decoded.size).toEqual({ width: 11, height: 13, length: 17 });

    // Upgrade preview skips unconfirmed low-confidence part even if master v2 changes lamp blocks.
    const inst = session.placeLinkedInstance({
      instanceId: 'bridge-s01',
      name: '港湾测试桥',
      assetId: copy1.assetId,
      version: 1,
      origin: HARBOR_BRIDGE_ORIGIN,
    });
    const v2Master = await session.importFromLibraryStore(store, {
      name: '海港小桥-v2.schem',
      bytes: v2Bytes,
      duplicatePolicy: 'create_version',
      targetAssetId: copy1.assetId,
      parts,
    });
    expect(v2Master.version).toBe(2);

    const preview = session.previewUpgrade({
      assetId: copy1.assetId,
      toVersion: 2,
      targetInstanceIds: [inst.instanceId],
    });
    expect(preview.partDiffs.find((d) => d.partId === 'auto-lamp-candidate')?.status).toBe(
      'unconfirmed_skipped',
    );
    expect(preview.candidateBlocks.some((c) => c.partId === 'auto-lamp-candidate')).toBe(false);

    // Confirming the annotation promotes it so it participates cleanly when re-evaluated.
    const confirmedParts = confirmPartAnnotation(parts, 'auto-lamp-candidate');
    expect(confirmedParts.find((p) => p.id === 'auto-lamp-candidate')?.confirmed).toBe(true);
    const rejected = rejectPartAnnotation(confirmedParts, 'auto-lamp-candidate');
    expect(rejected.some((p) => p.id === 'auto-lamp-candidate')).toBe(false);
  });

  it('S02: places A and B from v1, locks A roof/lamp + edits A roof, upgrades ONLY B to v2, supports undo and library deletion', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const session = new AssetEditorSession();
    const v1Bytes = await encodeHarborBridgeSchem(1);
    const v2Bytes = await encodeHarborBridgeSchem(2);
    const m1Template = buildHarborBridgeMaster(1);
    const m2Template = buildHarborBridgeMaster(2);

    const m1 = await session.importFromLibraryStore(store, {
      name: 'harbor-bridge-v1.schem',
      displayName: '海港小桥',
      bytes: v1Bytes,
      parts: m1Template.parts,
      provenance: m1Template.provenance,
    });
    const m2 = await session.importFromLibraryStore(store, {
      name: 'harbor-bridge-v2.schem',
      displayName: '海港小桥',
      bytes: v2Bytes,
      duplicatePolicy: 'create_version',
      targetAssetId: m1.assetId,
      parts: m2Template.parts,
      provenance: m2Template.provenance,
    });

    const instA = session.placeLinkedInstance({
      instanceId: SMART_BRIDGE_CONTRACT_FIXTURE.instances[0]!,
      name: '海港桥 A',
      assetId: m1.assetId,
      version: 1,
      origin: HARBOR_BRIDGE_ORIGIN,
    });
    const instB = session.placeLinkedInstance({
      instanceId: SMART_BRIDGE_CONTRACT_FIXTURE.instances[1]!,
      name: '海港桥 B',
      assetId: m1.assetId,
      version: 1,
      origin: [20, 60, -8],
    });

    // Verify shared contract geometry: A's deck spans X=-5..5, Y=68, Z=-8..8 (187 cells, 4 pages).
    const deckCellsA = instA.ownedCells.filter((c) => c.partId === 'bridge-deck-road');
    expect(deckCellsA).toHaveLength(SMART_BRIDGE_CONTRACT_FIXTURE.expected.deckCells);
    const deckPages = new Set(deckCellsA.map((c) => worldToPage(c.world).join(',')));
    expect(deckPages.size).toBe(SMART_BRIDGE_CONTRACT_FIXTURE.expected.deckPages);

    // Lock A's tower roof and lamp, and hand-modify A's tower roof.
    session.setPartLock(instA.instanceId, 'tower-roof', true, '玩家锁定北塔屋顶');
    session.setPartLock(instA.instanceId, 'lamp-north', true, '锁定煤气灯');
    session.recordManualEdit(instA.instanceId, [1, 11, 1], 'minecraft:gold_block');

    // Also set an override on B's road and reset it to verify reset/inherit flow.
    session.setPartOverride(
      instB.instanceId,
      'bridge-deck-road',
      'minecraft:oak_planks',
      '木板临时覆盖',
    );
    expect(session.getInstance(instB.instanceId)?.overrides['bridge-deck-road']?.source).toBe(
      'instance_override',
    );
    session.resetPartOverride(instB.instanceId, 'bridge-deck-road');
    expect(session.getInstance(instB.instanceId)?.overrides['bridge-deck-road']).toBeUndefined();

    // Preview & apply upgrade ONLY for B to v2.
    const previewB = session.previewUpgrade({
      assetId: m1.assetId,
      toVersion: m2.version,
      targetInstanceIds: [instB.instanceId],
    });
    expect(previewB.canApply).toBe(true);
    expect(previewB.affectedInstances).toEqual(['bridge-b']);
    expect(previewB.skippedInstances).toEqual([
      {
        instanceId: 'bridge-a',
        reason: '未选中（保持 v1 与现有锁定/手改）',
      },
    ]);
    // 187 deck + 8 roof + 1 lamp head = 196 changed blocks on B.
    expect(previewB.candidateBlocks).toHaveLength(196);

    session.applyUpgrade(previewB);

    const afterA = session.getInstance('bridge-a')!;
    const afterB = session.getInstance('bridge-b')!;
    expect(afterA.version).toBe(1);
    expect(afterA.partLocks['tower-roof']?.locked).toBe(true);
    expect(afterA.partLocks['lamp-north']?.locked).toBe(true);
    expect(
      afterA.lastConfirmedSnapshot.find((b) => b.x === -4 && b.y === 71 && b.z === -7)?.state,
    ).toBe('minecraft:gold_block');
    expect(
      afterA.lastConfirmedSnapshot.find((b) => b.x === 0 && b.y === 68 && b.z === 0)?.state,
    ).toBe('minecraft:stone_bricks');

    expect(afterB.version).toBe(2);
    expect(
      afterB.lastConfirmedSnapshot.find((b) => b.x === 25 && b.y === 68 && b.z === 0)?.state,
    ).toBe('minecraft:polished_andesite');

    // Undo restores B to v1 cleanly, redo reapplies v2.
    expect(session.undo()).toContain('bridge-b');
    expect(session.getInstance('bridge-b')?.version).toBe(1);
    expect(session.redo()).toContain('bridge-b');
    expect(session.getInstance('bridge-b')?.version).toBe(2);

    // Delete library record and reopen project from JSON snapshot: A (v1) and B (v2) remain inspectable & exportable!
    await session.removeLibraryRecordKeepInstances(store, m1.assetId);
    await expect(store.getVersion({ assetId: m1.assetId, version: 1 })).rejects.toThrow(/不存在/);

    const reopened = AssetEditorSession.fromJSON(JSON.parse(JSON.stringify(session.toJSON())));
    const reopenedA = reopened.getInstance('bridge-a')!;
    const reopenedB = reopened.getInstance('bridge-b')!;
    expect(reopenedA.version).toBe(1);
    expect(reopenedA.libraryRecordRemoved).toBe(true);
    expect(reopenedA.lastConfirmedSnapshot.length).toBe(afterA.lastConfirmedSnapshot.length);
    expect(reopenedB.version).toBe(2);
    expect(reopenedB.lastConfirmedSnapshot.length).toBe(afterB.lastConfirmedSnapshot.length);
  });

  it('refuses upgrade when a stable partId disappears instead of guessing a nearby part', () => {
    const session = new AssetEditorSession();
    const v1 = buildHarborBridgeMaster(1);
    const v2MissingLamp = buildHarborBridgeMaster(2, { omitLamp: true });
    session.registerMaster(v1);
    session.registerMaster(v2MissingLamp);

    const inst = session.placeLinkedInstance({
      instanceId: 'bridge-missing',
      name: '失联构件测试',
      assetId: v1.assetId,
      version: 1,
      origin: HARBOR_BRIDGE_ORIGIN,
    });

    const preview = session.previewUpgrade({
      assetId: v1.assetId,
      toVersion: 2,
      targetInstanceIds: [inst.instanceId],
    });
    expect(preview.canApply).toBe(false);
    expect(preview.conflictCoords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          instanceId: 'bridge-missing',
          partId: 'lamp-north',
          reason: 'missing_part_id',
        }),
      ]),
    );
    expect(() => session.applyUpgrade(preview)).toThrow(/lamp-north/);
  });

  it('protects duplicate names unless explicitly confirmed and validates part trees / Chinese names', async () => {
    const store = new AssetLibraryStore(new MemoryLibraryBackend(), () => 1735689600000);
    const session = new AssetEditorSession();
    const bytes = await encodeHarborBridgeSchem(1);

    const first = await session.importFromLibraryStore(store, {
      name: '北塔门楼.schem',
      bytes,
    });

    await expect(
      session.importFromLibraryStore(store, {
        name: '北塔门楼.schem',
        bytes,
        duplicatePolicy: 'overwrite_with_confirm',
        confirmOverwrite: false,
      }),
    ).rejects.toThrow(/确认/);

    const confirmed = await session.importFromLibraryStore(store, {
      name: '北塔门楼.schem',
      bytes,
      duplicatePolicy: 'overwrite_with_confirm',
      confirmOverwrite: true,
    });
    expect(confirmed.assetId).toBe(first.assetId);
    expect(confirmed.version).toBe(2);

    // Hierarchy validation and cyclic check.
    const tree = buildPartTree(buildHarborBridgeMaster(1).parts);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.part.name).toBe('海港小桥');
    expect(() =>
      buildPartTree([
        {
          id: 'a',
          name: '甲',
          parent: 'b',
          role: 'other',
          min: { x: 0, y: 0, z: 0 },
          max: { x: 0, y: 0, z: 0 },
          confidence: 'manual',
          confirmed: true,
          mutable: true,
        },
        {
          id: 'b',
          name: '乙',
          parent: 'a',
          role: 'other',
          min: { x: 0, y: 0, z: 0 },
          max: { x: 0, y: 0, z: 0 },
          confidence: 'manual',
          confirmed: true,
          mutable: true,
        },
      ]),
    ).toThrow(/循环/);

    // Invalid box bounds rejected cleanly.
    expect(() =>
      annotatePartBox([], {
        id: 'bad-box',
        name: '错误选区',
        role: 'road',
        min: [5, 0, 0],
        max: [2, 0, 0],
      }),
    ).toThrow(/最小角不能大于最大角/);

    // Keeps real-world Tower Bridge reference distinct from synthetic fixture.
    expect(TOWER_BRIDGE_REFERENCE_PROVENANCE.verifiedRealWorld).toBe(false);
    expect(TOWER_BRIDGE_REFERENCE_PROVENANCE.threeDmrId).toBe(122);
  });
});
