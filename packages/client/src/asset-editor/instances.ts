import { decodeSchematic } from '../archivox';
import { decodeExtra } from '../archivox/extra';
import type { SceneBlock } from '../archivox/scene';
import type { AssetLibraryStore } from '../library/store';
import { validateAssetId, validateDisplayName, validateVersion } from '../library/types';
import type { XYZ } from '../voxels';
import { findOwningPart, pointInPart, xyzToKey } from './annotations';
import type {
  AssetEditorSnapshot,
  CandidateBlock,
  ConflictCoord,
  DuplicateNamePolicy,
  InstanceTransform,
  ManualCellEdit,
  OwnedInstanceCell,
  PartDiffItem,
  PartLockState,
  PartOverrideState,
  PreservedCoord,
  SmartInstance,
  SmartMasterVersion,
  SmartPartAnnotation,
  SmartProvenance,
  UpgradePreview,
} from './types';

function cloneXyz(v: XYZ): XYZ {
  return [v[0], v[1], v[2]];
}

function cloneBlock(b: SceneBlock): SceneBlock {
  return {
    x: b.x,
    y: b.y,
    z: b.z,
    state: b.state,
    ...(b.entity ? { entity: new Uint8Array(b.entity) } : {}),
  };
}

function clonePart(p: SmartPartAnnotation): SmartPartAnnotation {
  return {
    ...p,
    min: { ...p.min },
    max: { ...p.max },
    ...(p.boxes ? { boxes: p.boxes.map((b) => ({ min: { ...b.min }, max: { ...b.max } })) } : {}),
    ...(p.cells ? { cells: p.cells.map((c) => ({ ...c })) } : {}),
    ...(p.blocks ? { blocks: [...p.blocks] } : {}),
    ...(p.tags ? { tags: [...p.tags] } : {}),
  };
}

function cloneMaster(m: SmartMasterVersion): SmartMasterVersion {
  return {
    ...m,
    size: cloneXyz(m.size),
    originOffset: cloneXyz(m.originOffset),
    parts: m.parts.map(clonePart),
    blocks: m.blocks.map(cloneBlock),
    ...(m.sourceRef ? { sourceRef: { ...m.sourceRef } } : {}),
    provenance: { ...m.provenance, notes: [...m.provenance.notes] },
  };
}

function cloneInstance(inst: SmartInstance): SmartInstance {
  const partLocks: Record<string, PartLockState> = {};
  for (const [k, v] of Object.entries(inst.partLocks)) {
    partLocks[k] = { ...v };
  }
  const overrides: Record<string, PartOverrideState> = {};
  for (const [k, v] of Object.entries(inst.overrides)) {
    overrides[k] = { ...v };
  }
  return {
    ...inst,
    transform: { ...inst.transform, origin: cloneXyz(inst.transform.origin) },
    partLocks,
    overrides,
    manualCells: inst.manualCells.map((c) => ({
      ...c,
      local: cloneXyz(c.local),
      world: cloneXyz(c.world),
    })),
    ownedCells: inst.ownedCells.map((c) => ({
      ...c,
      local: cloneXyz(c.local),
      world: cloneXyz(c.world),
    })),
    lastConfirmedSnapshot: inst.lastConfirmedSnapshot.map(cloneBlock),
  };
}

export function masterKey(assetId: string, version: number): string {
  return `${assetId}@${version}`;
}

/**
 * Euclidean page coordinates (`16^3` pages, negative axes floor downward),
 * matching `crates/world/src/lib.rs::page_offset`.
 */
export function worldToPage(world: XYZ): XYZ {
  return [Math.floor(world[0] / 16), Math.floor(world[1] / 16), Math.floor(world[2] / 16)];
}

/**
 * Transforms a local block coordinate `[0..size)` into world XYZ.
 * Matches `docs/REUSE.md`: mirror first, then clockwise Y rotation, then translate.
 */
export function transformLocalToWorld(local: XYZ, size: XYZ, transform: InstanceTransform): XYZ {
  let x = local[0];
  const y = local[1];
  let z = local[2];

  if (transform.mirror === 'x') {
    x = size[0] - 1 - x;
  } else if (transform.mirror === 'z') {
    z = size[2] - 1 - z;
  }

  let rx = x;
  let rz = z;
  if (transform.rotation === 90) {
    rx = size[2] - 1 - z;
    rz = x;
  } else if (transform.rotation === 180) {
    rx = size[0] - 1 - x;
    rz = size[2] - 1 - z;
  } else if (transform.rotation === 270) {
    rx = z;
    rz = size[0] - 1 - x;
  }

  return [transform.origin[0] + rx, transform.origin[1] + y, transform.origin[2] + rz];
}

function buildBlockMap(blocks: readonly SceneBlock[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const b of blocks) {
    map.set(xyzToKey([b.x, b.y, b.z]), b.state);
  }
  return map;
}

function buildOwnedCells(
  master: SmartMasterVersion,
  transform: InstanceTransform,
): OwnedInstanceCell[] {
  const out: OwnedInstanceCell[] = [];
  for (const b of master.blocks) {
    const local: XYZ = [b.x, b.y, b.z];
    const matching = findOwningPart(master.parts, local);
    out.push({
      local,
      world: transformLocalToWorld(local, master.size, transform),
      partId: matching?.id ?? 'unassigned',
      block: b.state,
    });
  }
  return out;
}

export interface PlaceInstanceOptions {
  instanceId: string;
  name: string;
  assetId: string;
  version: number;
  origin: XYZ;
  rotation?: 0 | 90 | 180 | 270;
  mirror?: 'none' | 'x' | 'z';
}

export interface ImportLibraryMasterOptions {
  name: string;
  bytes: Uint8Array;
  displayName?: string;
  tags?: readonly string[];
  parts?: SmartPartAnnotation[];
  provenance?: SmartProvenance;
  duplicatePolicy?: DuplicateNamePolicy;
  targetAssetId?: string;
  confirmOverwrite?: boolean;
}

interface HistoryEntry {
  label: string;
  before: AssetEditorSnapshot;
  after: AssetEditorSnapshot;
}

/**
 * Pure, undoable smart-asset editor session.
 * Maintains master versions, component annotations, instance bindings, overrides,
 * locks, and 3-way upgrade diffs separately from ordinary library placement.
 */
export class AssetEditorSession {
  private readonly masters = new Map<string, SmartMasterVersion>();
  private readonly instances = new Map<string, SmartInstance>();
  private selectedInstanceId?: string;
  private selectedPartId?: string;
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];

  constructor(initial?: AssetEditorSnapshot) {
    if (initial) {
      this.restoreSnapshot(initial);
    }
  }

  private captureSnapshot(): AssetEditorSnapshot {
    return {
      schema: 1,
      masters: [...this.masters.values()].map(cloneMaster),
      instances: [...this.instances.values()].map(cloneInstance),
      ...(this.selectedInstanceId ? { selectedInstanceId: this.selectedInstanceId } : {}),
      ...(this.selectedPartId ? { selectedPartId: this.selectedPartId } : {}),
    };
  }

  private restoreSnapshot(snap: AssetEditorSnapshot): void {
    this.masters.clear();
    for (const m of snap.masters) {
      this.masters.set(masterKey(m.assetId, m.version), cloneMaster(m));
    }
    this.instances.clear();
    for (const inst of snap.instances) {
      this.instances.set(inst.instanceId, cloneInstance(inst));
    }
    this.selectedInstanceId = snap.selectedInstanceId;
    this.selectedPartId = snap.selectedPartId;
  }

  private commitHistory(label: string, mutate: () => void): void {
    const before = this.captureSnapshot();
    try {
      mutate();
    } catch (err) {
      this.restoreSnapshot(before);
      throw err;
    }
    const after = this.captureSnapshot();
    this.undoStack.push({ label, before, after });
    this.redoStack.length = 0;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): string | undefined {
    const entry = this.undoStack.pop();
    if (!entry) return undefined;
    this.restoreSnapshot(entry.before);
    this.redoStack.push(entry);
    return entry.label;
  }

  redo(): string | undefined {
    const entry = this.redoStack.pop();
    if (!entry) return undefined;
    this.restoreSnapshot(entry.after);
    this.undoStack.push(entry);
    return entry.label;
  }

  registerMaster(master: SmartMasterVersion): SmartMasterVersion {
    validateAssetId(master.assetId);
    validateVersion(master.version);
    const cloned = cloneMaster(master);
    this.masters.set(masterKey(cloned.assetId, cloned.version), cloned);
    return cloneMaster(cloned);
  }

  getMaster(assetId: string, version: number): SmartMasterVersion | undefined {
    const m = this.masters.get(masterKey(assetId, version));
    return m ? cloneMaster(m) : undefined;
  }

  listMasters(assetId?: string): SmartMasterVersion[] {
    return [...this.masters.values()]
      .filter((m) => !assetId || m.assetId === assetId)
      .sort((a, b) => a.assetId.localeCompare(b.assetId) || a.version - b.version)
      .map(cloneMaster);
  }

  listInstances(): SmartInstance[] {
    return [...this.instances.values()].map(cloneInstance);
  }

  getInstance(instanceId: string): SmartInstance | undefined {
    const inst = this.instances.get(instanceId);
    return inst ? cloneInstance(inst) : undefined;
  }

  select(instanceId?: string, partId?: string): void {
    this.selectedInstanceId = instanceId;
    this.selectedPartId = partId;
  }

  getSelection(): { instanceId?: string; partId?: string } {
    return {
      ...(this.selectedInstanceId ? { instanceId: this.selectedInstanceId } : {}),
      ...(this.selectedPartId ? { partId: this.selectedPartId } : {}),
    };
  }

  /**
   * Imports a structure file into `AssetLibraryStore` and registers a smart master version.
   * Reuses Archivox decoders (`decodeSchematic` / `decodeExtra`) and honors duplicate-name policy.
   */
  async importFromLibraryStore(
    store: AssetLibraryStore,
    options: ImportLibraryMasterOptions,
  ): Promise<SmartMasterVersion> {
    const policy = options.duplicatePolicy ?? 'keep_distinct';
    const existingList = await store.listAssets({ limit: 200 });
    const wantedName = validateDisplayName(
      options.displayName ?? options.name.replace(/\.(schem|litematic|nbt|mcstructure)$/i, ''),
    );
    const sameNameEntry = existingList.items.find((e) => e.name === wantedName);

    let detail;
    if (policy === 'create_version' && options.targetAssetId) {
      detail = await store.createVersion(options.targetAssetId, {
        name: options.name,
        bytes: options.bytes,
        displayName: wantedName,
        tags: options.tags,
      });
    } else if (policy === 'overwrite_with_confirm') {
      if (!options.confirmOverwrite) {
        throw new Error(`发现同名资产「${wantedName}」，请明确确认后覆盖或另存为新资产`);
      }
      const targetId = options.targetAssetId ?? sameNameEntry?.assetId;
      if (targetId) {
        detail = await store.createVersion(targetId, {
          name: options.name,
          bytes: options.bytes,
          displayName: wantedName,
          tags: options.tags,
        });
      } else {
        detail = await store.addAsset({
          name: options.name,
          bytes: options.bytes,
          displayName: wantedName,
          tags: options.tags,
        });
      }
    } else {
      detail = await store.addAsset({
        name: options.name,
        bytes: options.bytes,
        displayName: wantedName,
        tags: options.tags,
      });
    }

    const rawBytes = await store.getOriginalBytes({
      assetId: detail.entry.assetId,
      version: detail.version.version,
    });
    const doc =
      detail.version.format === 'schem'
        ? await decodeSchematic(rawBytes)
        : detail.version.format === 'mcstructure'
          ? null
          : await decodeExtra(detail.version.format, rawBytes);

    const size: XYZ = doc
      ? [doc.size.width, doc.size.height, doc.size.length]
      : (detail.version.size ?? [1, 1, 1]);

    const master: SmartMasterVersion = {
      schema: 1,
      assetId: detail.entry.assetId,
      version: detail.version.version,
      name: detail.entry.name,
      size,
      originOffset: doc ? [doc.offset[0], doc.offset[1], doc.offset[2]] : [0, 0, 0],
      parts: (options.parts ?? []).map(clonePart),
      blocks: doc ? doc.blocks.map(cloneBlock) : [],
      sourceRef: { assetId: detail.entry.assetId, version: detail.version.version },
      sourceDigest: detail.version.digest,
      provenance: options.provenance ?? {
        kind: 'local_structure',
        sourceLabel: `本地结构文件 (${detail.version.format})`,
        verifiedRealWorld: false,
        notes: ['原始文件保留在素材库，标注独立保存，不改写源文件。'],
      },
      createdAt: detail.version.createdAt,
    };
    return this.registerMaster(master);
  }

  /**
   * Removes an asset from `AssetLibraryStore` while keeping placed instances replayable
   * and exportable from their confirmed snapshots (S02).
   */
  async removeLibraryRecordKeepInstances(store: AssetLibraryStore, assetId: string): Promise<void> {
    await store.removeAsset(assetId);
    this.commitHistory(`移除库记录 ${assetId}`, () => {
      for (const inst of this.instances.values()) {
        if (inst.assetId === assetId) {
          inst.libraryRecordRemoved = true;
        }
      }
    });
  }

  /**
   * Removes a master version from session cache while keeping placed instances intact.
   */
  deleteMasterVersion(assetId: string, version: number): void {
    const key = masterKey(assetId, version);
    if (!this.masters.has(key)) {
      throw new Error(`母版 ${key} 不存在`);
    }
    this.commitHistory(`删除母版版本 ${key}`, () => {
      this.masters.delete(key);
      for (const inst of this.instances.values()) {
        if (inst.assetId === assetId && inst.version === version) {
          inst.libraryRecordRemoved = true;
        }
      }
    });
  }

  updateMasterParts(
    assetId: string,
    version: number,
    parts: readonly SmartPartAnnotation[],
  ): SmartMasterVersion {
    const key = masterKey(assetId, version);
    const existing = this.masters.get(key);
    if (!existing) {
      throw new Error(`母版 ${key} 不存在`);
    }
    this.commitHistory(`更新构件标注 ${key}`, () => {
      const target = this.masters.get(key)!;
      target.parts = parts.map(clonePart);
    });
    return cloneMaster(this.masters.get(key)!);
  }

  /**
   * Ordinary non-linked placement: produces plain transformed blocks without
   * creating an upgrade-bound smart instance (preserves existing P1-13 placement semantics).
   */
  placeOrdinary(assetId: string, version: number, transform: InstanceTransform): SceneBlock[] {
    const master = this.masters.get(masterKey(assetId, version));
    if (!master) {
      throw new Error(`母版 ${assetId}@v${version} 不存在`);
    }
    return master.blocks.map((b) => {
      const [x, y, z] = transformLocalToWorld([b.x, b.y, b.z], master.size, transform);
      return { x, y, z, state: b.state };
    });
  }

  placeLinkedInstance(options: PlaceInstanceOptions): SmartInstance {
    const id = validateAssetId(options.instanceId.trim());
    const name = validateDisplayName(options.name);
    const master = this.masters.get(masterKey(options.assetId, options.version));
    if (!master) {
      throw new Error(`母版 ${options.assetId}@v${options.version} 不存在`);
    }
    if (this.instances.has(id)) {
      throw new Error(`实例标识 ${id} 已存在`);
    }
    const transform: InstanceTransform = {
      origin: cloneXyz(options.origin),
      rotation: options.rotation ?? 0,
      mirror: options.mirror ?? 'none',
    };
    const ownedCells = buildOwnedCells(master, transform);
    const snapshot = ownedCells.map((c) => ({
      x: c.world[0],
      y: c.world[1],
      z: c.world[2],
      state: c.block,
    }));

    const instance: SmartInstance = {
      instanceId: id,
      name,
      assetId: master.assetId,
      version: master.version,
      transform,
      partLocks: {},
      overrides: {},
      manualCells: [],
      ownedCells,
      lastConfirmedSnapshot: snapshot,
    };

    this.commitHistory(`关联放置实例 ${name}`, () => {
      this.instances.set(id, instance);
      this.selectedInstanceId = id;
    });
    return cloneInstance(instance);
  }

  setPartLock(instanceId: string, partId: string, locked: boolean, reason?: string): SmartInstance {
    const inst = this.instances.get(instanceId);
    if (!inst) throw new Error(`实例 ${instanceId} 不存在`);
    this.commitHistory(`${locked ? '锁定' : '解锁'}构件 ${partId}`, () => {
      const target = this.instances.get(instanceId)!;
      if (locked) {
        target.partLocks[partId] = { locked: true, ...(reason ? { reason } : {}) };
      } else {
        delete target.partLocks[partId];
      }
    });
    return cloneInstance(this.instances.get(instanceId)!);
  }

  setPartOverride(
    instanceId: string,
    partId: string,
    value: string,
    label = '本实例覆盖',
  ): SmartInstance {
    const inst = this.instances.get(instanceId);
    if (!inst) throw new Error(`实例 ${instanceId} 不存在`);
    if (inst.partLocks[partId]?.locked) {
      throw new Error(`构件 ${partId} 已锁定，请先解锁再覆盖参数`);
    }
    this.commitHistory(`覆盖构件参数 ${partId}`, () => {
      const target = this.instances.get(instanceId)!;
      target.overrides[partId] = {
        partId,
        value,
        source: 'instance_override',
        label,
      };
    });
    return cloneInstance(this.instances.get(instanceId)!);
  }

  resetPartOverride(instanceId: string, partId: string): SmartInstance {
    const inst = this.instances.get(instanceId);
    if (!inst) throw new Error(`实例 ${instanceId} 不存在`);
    this.commitHistory(`恢复构件继承 ${partId}`, () => {
      const target = this.instances.get(instanceId)!;
      delete target.overrides[partId];
    });
    return cloneInstance(this.instances.get(instanceId)!);
  }

  recordManualEdit(instanceId: string, local: XYZ, newBlock: string): SmartInstance {
    const inst = this.instances.get(instanceId);
    if (!inst) throw new Error(`实例 ${instanceId} 不存在`);
    const master = this.masters.get(masterKey(inst.assetId, inst.version));
    if (!master) {
      throw new Error(`实例 ${instanceId} 缺少基准母版 v${inst.version}`);
    }
    const world = transformLocalToWorld(local, master.size, inst.transform);
    const matchedPart = findOwningPart(master.parts, local);
    const localKey = xyzToKey(local);
    const prevOwned = inst.ownedCells.find((c) => xyzToKey(c.local) === localKey);
    const previousBlock = prevOwned?.block ?? 'minecraft:air';

    this.commitHistory(`手改实例 ${instanceId} (${local.join(',')})`, () => {
      const target = this.instances.get(instanceId)!;
      const idx = target.manualCells.findIndex((c) => xyzToKey(c.local) === localKey);
      const entry: ManualCellEdit = {
        local: cloneXyz(local),
        world,
        ...(matchedPart ? { partId: matchedPart.id } : {}),
        previousBlock,
        currentBlock: newBlock,
      };
      if (idx >= 0) target.manualCells[idx] = entry;
      else target.manualCells.push(entry);

      const snapIdx = target.lastConfirmedSnapshot.findIndex(
        (b) => b.x === world[0] && b.y === world[1] && b.z === world[2],
      );
      if (snapIdx >= 0) {
        target.lastConfirmedSnapshot[snapIdx] = {
          x: world[0],
          y: world[1],
          z: world[2],
          state: newBlock,
        };
      } else {
        target.lastConfirmedSnapshot.push({
          x: world[0],
          y: world[1],
          z: world[2],
          state: newBlock,
        });
      }
    });
    return cloneInstance(this.instances.get(instanceId)!);
  }

  /**
   * Computes a deterministic 3-way upgrade preview (`v_old` vs `instance state` vs `v_new`)
   * strictly matching `.agents/contracts/P1-17.md`:
   * - Targets ONLY explicitly selected instances.
   * - Refuses missing `partId` without guessing nearest/similar components.
   * - Skips unconfirmed low-confidence annotations.
   * - Preserves locked parts, protected volumes, and player manual edits.
   */
  previewUpgrade(options: {
    assetId: string;
    toVersion: number;
    targetInstanceIds: readonly string[];
  }): UpgradePreview {
    validateAssetId(options.assetId);
    validateVersion(options.toVersion);
    const toMaster = this.masters.get(masterKey(options.assetId, options.toVersion));
    if (!toMaster) {
      throw new Error(`目标母版 ${options.assetId}@v${options.toVersion} 不存在`);
    }

    const targetSet = new Set(options.targetInstanceIds);
    const affectedInstances: string[] = [];
    const skippedInstances: UpgradePreview['skippedInstances'] = [];
    const preservedCoords: PreservedCoord[] = [];
    const conflictCoords: ConflictCoord[] = [];
    const candidateBlocks: CandidateBlock[] = [];
    const partDiffMap = new Map<string, PartDiffItem>();

    let fromVersion = options.toVersion;
    const toBlockMap = buildBlockMap(toMaster.blocks);
    const toPartById = new Map(toMaster.parts.map((p) => [p.id, p]));

    for (const inst of this.instances.values()) {
      if (inst.assetId !== options.assetId) continue;
      if (!targetSet.has(inst.instanceId)) {
        skippedInstances.push({
          instanceId: inst.instanceId,
          reason: `未选中（保持 v${inst.version} 与现有锁定/手改）`,
        });
        continue;
      }
      const fromMaster = this.masters.get(masterKey(inst.assetId, inst.version));
      if (!fromMaster) {
        conflictCoords.push({
          instanceId: inst.instanceId,
          partId: '*',
          reason: 'missing_part_id',
          detail: `实例 ${inst.instanceId} 的基准母版 v${inst.version} 不可用`,
        });
        continue;
      }
      fromVersion = inst.version;
      affectedInstances.push(inst.instanceId);

      const fromBlockMap = buildBlockMap(fromMaster.blocks);
      const manualByLocal = new Map(inst.manualCells.map((m) => [xyzToKey(m.local), m]));

      // Track parts from v_old strictly by stable partId.
      for (const oldPart of fromMaster.parts) {
        if (oldPart.confidence === 'low' && !oldPart.confirmed) {
          // S01: unconfirmed low-confidence suggestions never participate in updates.
          const unconfirmedCells = fromMaster.blocks.filter((b) =>
            pointInPart([b.x, b.y, b.z], oldPart),
          );
          for (const b of unconfirmedCells) {
            const local: XYZ = [b.x, b.y, b.z];
            preservedCoords.push({
              instanceId: inst.instanceId,
              partId: oldPart.id,
              local,
              world: transformLocalToWorld(local, fromMaster.size, inst.transform),
              reason: 'unconfirmed_low_confidence',
            });
          }
          partDiffMap.set(oldPart.id, {
            partId: oldPart.id,
            partName: oldPart.name,
            role: oldPart.role,
            status: 'unconfirmed_skipped',
            oldBlocksCount: unconfirmedCells.length,
            newBlocksCount: unconfirmedCells.length,
            changedCells: 0,
          });
          continue;
        }

        const newPart = toPartById.get(oldPart.id);
        if (!newPart) {
          // Strict rule: never guess a nearby/similar component when a partId disappears.
          conflictCoords.push({
            instanceId: inst.instanceId,
            partId: oldPart.id,
            reason: 'missing_part_id',
            detail: `目标版本 v${toMaster.version} 缺少稳定构件 ${oldPart.id}（${oldPart.name}），禁止自动替代`,
          });
          partDiffMap.set(oldPart.id, {
            partId: oldPart.id,
            partName: oldPart.name,
            role: oldPart.role,
            status: 'missing_in_target',
            oldBlocksCount: fromMaster.blocks.filter((b) => pointInPart([b.x, b.y, b.z], oldPart))
              .length,
            newBlocksCount: 0,
            changedCells: 0,
          });
          continue;
        }

        // Collect local coords owned by oldPart or newPart (most specific part wins).
        const partCoordKeys = new Set<string>();
        const coordList: XYZ[] = [];
        for (const b of fromMaster.blocks) {
          const pos: XYZ = [b.x, b.y, b.z];
          if (findOwningPart(fromMaster.parts, pos)?.id === oldPart.id) {
            const k = xyzToKey(pos);
            if (!partCoordKeys.has(k)) {
              partCoordKeys.add(k);
              coordList.push(pos);
            }
          }
        }
        for (const b of toMaster.blocks) {
          const pos: XYZ = [b.x, b.y, b.z];
          if (findOwningPart(toMaster.parts, pos)?.id === newPart.id) {
            const k = xyzToKey(pos);
            if (!partCoordKeys.has(k)) {
              partCoordKeys.add(k);
              coordList.push(pos);
            }
          }
        }

        const isProtected = Boolean(
          oldPart.protectedVolume ||
          oldPart.role === 'protected' ||
          newPart.protectedVolume ||
          newPart.role === 'protected',
        );
        const isLocked = Boolean(inst.partLocks[oldPart.id]?.locked);

        let changedCount = 0;
        let hasManualPreserved = false;

        for (const local of coordList) {
          const k = xyzToKey(local);
          const oldState = fromBlockMap.get(k) ?? 'minecraft:air';
          const newState = toBlockMap.get(k) ?? 'minecraft:air';
          const world = transformLocalToWorld(local, toMaster.size, inst.transform);
          const manual = manualByLocal.get(k);

          if (isProtected) {
            preservedCoords.push({
              instanceId: inst.instanceId,
              partId: oldPart.id,
              local,
              world,
              reason: 'protected_volume',
            });
            if (oldState !== newState) {
              conflictCoords.push({
                instanceId: inst.instanceId,
                partId: oldPart.id,
                local,
                world,
                reason: 'protected_volume',
                detail: `保留体积 ${oldPart.name} 在 (${world.join(',')}) 禁止被 v${toMaster.version} 覆盖`,
              });
            }
            continue;
          }

          if (isLocked) {
            if (oldState !== newState || manual) {
              preservedCoords.push({
                instanceId: inst.instanceId,
                partId: oldPart.id,
                local,
                world,
                reason: 'locked',
              });
            }
            continue;
          }

          if (manual) {
            hasManualPreserved = true;
            preservedCoords.push({
              instanceId: inst.instanceId,
              partId: oldPart.id,
              local,
              world,
              reason: 'manual_edit',
            });
            if (oldState !== newState && newState !== manual.currentBlock) {
              conflictCoords.push({
                instanceId: inst.instanceId,
                partId: oldPart.id,
                local,
                world,
                reason: 'manual_conflict',
                detail: `手改坐标 (${world.join(',')}) 与母版 v${toMaster.version} 冲突（保留手改 ${manual.currentBlock}，母版为 ${newState}）`,
              });
            }
            continue;
          }

          if (oldState !== newState) {
            changedCount += 1;
            candidateBlocks.push({
              instanceId: inst.instanceId,
              partId: oldPart.id,
              local,
              world,
              oldBlock: oldState,
              newBlock: newState,
            });
          }
        }

        const oldCount = fromMaster.blocks.filter((b) =>
          pointInPart([b.x, b.y, b.z], oldPart),
        ).length;
        const newCount = toMaster.blocks.filter((b) =>
          pointInPart([b.x, b.y, b.z], newPart),
        ).length;
        const status: PartDiffItem['status'] = isProtected
          ? 'protected_preserved'
          : isLocked
            ? 'locked_preserved'
            : hasManualPreserved
              ? 'manual_preserved'
              : changedCount > 0
                ? 'updated'
                : 'unchanged';

        partDiffMap.set(oldPart.id, {
          partId: oldPart.id,
          partName: newPart.name,
          role: newPart.role,
          status,
          oldBlocksCount: oldCount,
          newBlocksCount: newCount,
          changedCells: changedCount,
        });
      }

      // Also detect brand-new confirmed parts introduced in v_new.
      const oldPartIds = new Set(fromMaster.parts.map((p) => p.id));
      for (const newPart of toMaster.parts) {
        if (oldPartIds.has(newPart.id)) continue;
        if (newPart.confidence === 'low' && !newPart.confirmed) continue;
        const addedCells = toMaster.blocks.filter((b) => pointInPart([b.x, b.y, b.z], newPart));
        partDiffMap.set(newPart.id, {
          partId: newPart.id,
          partName: newPart.name,
          role: newPart.role,
          status: 'added_in_target',
          oldBlocksCount: 0,
          newBlocksCount: addedCells.length,
          changedCells: addedCells.length,
        });
      }
    }

    const canApply = affectedInstances.length > 0 && conflictCoords.length === 0;
    return {
      schema: 1,
      assetId: options.assetId,
      fromVersion,
      toVersion: toMaster.version,
      targetInstanceIds: [...options.targetInstanceIds],
      affectedInstances,
      skippedInstances,
      preservedCoords,
      conflictCoords,
      candidateBlocks,
      partDiffs: [...partDiffMap.values()],
      canApply,
    };
  }

  /**
   * Applies a clean `UpgradePreview` atomically as one undoable history step.
   * Rejects previews that contain unresolved conflicts or no target instances.
   */
  applyUpgrade(preview: UpgradePreview): SmartInstance[] {
    if (!preview.canApply) {
      const reasons = preview.conflictCoords.map((c) => c.detail).join('；');
      throw new Error(reasons || '升级预览存在未解决冲突或没有受影响实例，已整笔拒绝');
    }
    const toMaster = this.masters.get(masterKey(preview.assetId, preview.toVersion));
    if (!toMaster) {
      throw new Error(`目标母版 ${preview.assetId}@v${preview.toVersion} 已失效`);
    }

    this.commitHistory(
      `升级实例 ${preview.affectedInstances.join(', ')} 到 v${preview.toVersion}`,
      () => {
        for (const instanceId of preview.affectedInstances) {
          const inst = this.instances.get(instanceId);
          if (!inst) throw new Error(`实例 ${instanceId} 不存在`);
          if (inst.version !== preview.fromVersion) {
            throw new Error(`实例 ${instanceId} 版本已变化，请重新预览升级`);
          }
          const changesForInst = preview.candidateBlocks.filter((c) => c.instanceId === instanceId);

          const snapshotMap = new Map<string, SceneBlock>(
            inst.lastConfirmedSnapshot.map((b) => [xyzToKey([b.x, b.y, b.z]), cloneBlock(b)]),
          );
          const ownedMap = new Map<string, OwnedInstanceCell>(
            inst.ownedCells.map((c) => [xyzToKey(c.local), { ...c }]),
          );

          for (const change of changesForInst) {
            const worldKey = xyzToKey(change.world);
            if (change.newBlock === 'minecraft:air') {
              snapshotMap.delete(worldKey);
              ownedMap.delete(xyzToKey(change.local));
            } else {
              snapshotMap.set(worldKey, {
                x: change.world[0],
                y: change.world[1],
                z: change.world[2],
                state: change.newBlock,
              });
              ownedMap.set(xyzToKey(change.local), {
                local: cloneXyz(change.local),
                world: cloneXyz(change.world),
                partId: change.partId,
                block: change.newBlock,
              });
            }
          }

          inst.version = preview.toVersion;
          inst.ownedCells = [...ownedMap.values()];
          inst.lastConfirmedSnapshot = [...snapshotMap.values()];
        }
      },
    );

    return preview.affectedInstances.map((id) => cloneInstance(this.instances.get(id)!));
  }

  toJSON(): AssetEditorSnapshot {
    return this.captureSnapshot();
  }

  static fromJSON(snapshot: AssetEditorSnapshot): AssetEditorSession {
    if (!snapshot || snapshot.schema !== 1) {
      throw new Error('不支持的智能资产工程快照版本');
    }
    return new AssetEditorSession(snapshot);
  }
}
