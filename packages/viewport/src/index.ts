import * as T from 'three';
import { viewportContext } from './world-context';
import { worldFrameSubmission } from './world-frame';
import type { LodStats } from './lod';
import { smartMask, selectionTool, visibleCells, type SmartSelection } from './smart-selection';
import { TerrainTrail } from './terrain-trail';
import { terrainHandles } from './terrain-handles';
import { terrainOverlay, terrainQueue } from './terrain-feedback';
export type { SmartSelection } from './smart-selection';
import {
  horizonPoint,
  horizonMesh,
  horizonWindow,
  handoffHorizon,
  type HorizonTile,
} from './horizon';
export type { HorizonTile } from './horizon';
export type { LodStats } from './lod';
import type { Workplane } from './workplane';
export type { Workplane } from './workplane';
import { maskOverlay } from './mask-overlay';
import type { SelectionGesture, MaskSummary } from '@owf/client';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createStudy, type SceneId, type PartId } from './study';
import { viewMenu } from './view-menu';
import { attachFlight } from './flight';
import { attachBuild, buildTarget, type BuildEvents } from './build-stroke';
import { getInputSettings, keyLabel } from './input-settings';
export type { BuildStroke, BuildEvents } from './build-stroke';
import type { VoxelPreview, Selection, XYZ } from '@owf/client';
import type { PackSource } from '@owf/client';
export type { TextureReport } from './textures';
export { faceUV, faceCandidates, decodeTile } from './textures';
export {
  catalogThumbnail,
  thumbnailFaces,
  cubeThumbnailFaces,
  cubeSides,
} from './catalog-thumbnail';
import { buildVoxels, createVoxelMaterials, type BlockHit } from './voxels';
export { blockColor, type BlockHit } from './voxels';
export * from './input-settings';
export { speeds } from './flight';
export { partIds, type PartId, type SceneId, type PartInfo } from './study';

export type View = 'iso' | 'front' | 'top' | 'side' | 'perspective';
export type CameraPose = {
  view: View;
  position: [number, number, number];
  target: [number, number, number];
  zoom: number;
};
export type CameraFrame = { view: View; eye: XYZ; target: XYZ; zoom: number; fov: number };
export type Mode = 'select' | 'pan' | 'zoom';
export type Display = 'lit' | 'unlit' | 'wire';
export type TerrainBrushConfig = {
  handles?: () => [number, number][] | undefined;
  area?: boolean;
  openPath?: () => boolean;
  brushRadius?: () => number | undefined;
  flattenTarget?: number;
  tool: 'raise' | 'lower' | 'flatten' | 'smooth';
  radius: number;
  strength: number;
  falloff: 'linear' | 'smooth';
};
export type TerrainStrokeEvent = {
  /** Upward pointer movement in CSS pixels; independent of the XZ projection. */
  dragY?: number;
  start: [number, number];
  end: [number, number];
  hitY: number;
  samples: [number, number][];
};

type Options = BuildEvents & {
  onRendererFallback?: (message: string) => void;
  /** Annotating a detached structure also needs access to the underside. */
  freeOrbit?: boolean;
  onLodChange?: (stats: LodStats) => void;
  onSelection: (selection: Selection | null, gesture?: SelectionGesture, hit?: BlockHit) => void;
  onSelectionDrag?: (selection: Selection | null, gesture?: SelectionGesture) => void;
  onBlock: (hit: BlockHit | null) => void;
  onWorkplane?: (at: XYZ) => void;
  onPick: (id: SceneId) => void;
  onRotate: (directions: { x: number; y: number; z: number }[]) => void;
  onFlight: (active: boolean) => void;
  onSpeed: (index: number) => void;
  onTerrainStroke?: (stroke: TerrainStrokeEvent) => void;
  onTerrainFeedback?: (
    stroke: TerrainStrokeEvent,
  ) => Promise<import('@owf/client').TerrainFeedback | null>;
  onTerrainError?: (message: string) => void;
  onCameraChange?: (frame: CameraFrame) => void;
  onViewChange?: (view: View) => void;
  onSpectator?: (active: boolean, released: boolean) => void;
  onContextMenu?: (x: number, y: number, hit: BlockHit | null, at: XYZ | null) => void;
};

export function createViewport(canvas: HTMLCanvasElement, options: Options) {
  if (canvas.tabIndex === undefined || canvas.tabIndex < 0) canvas.tabIndex = 0;
  const { context, antialias, fallback: rendererFallback } = viewportContext(canvas);
  const renderer = new T.WebGLRenderer({ canvas, context, antialias, alpha: true });
  if (rendererFallback) options.onRendererFallback?.(rendererFallback);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const scene = new T.Scene();
  const ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 260);
  const perspective = new T.PerspectiveCamera(47, 1, 0.05, 600);
  let camera: typeof ortho | typeof perspective = ortho;
  let currentView: View = 'iso';
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = 0.5;
  controls.maxZoom = 6;
  controls.minDistance = 0.25;
  controls.maxDistance = 250;
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;
  const model = createStudy();
  const voxelMaterials = createVoxelMaterials();
  const horizonMaterial = new T.MeshBasicMaterial({ vertexColors: true });
  let voxels: ReturnType<typeof buildVoxels> | undefined;
  let horizon: ReturnType<typeof horizonMesh> | undefined;
  let backdrop: ReturnType<typeof horizonMesh> | undefined;
  let generation = 0;
  function removeSkyline() {
    if (!backdrop) return;
    scene.remove(backdrop);
    backdrop.geometry.dispose();
    if (backdrop.material !== horizonMaterial) backdrop.material.dispose();
    backdrop = undefined;
  }
  let liveWindow: ReturnType<typeof horizonWindow>;
  let horizonBatch: readonly HorizonTile[] | undefined;
  let collectHorizon: ((cx: number, cz: number) => readonly HorizonTile[]) | undefined;
  function clearHorizon() {
    horizonBatch = undefined;
    collectHorizon = undefined;
    if (!horizon) return;
    scene.remove(horizon);
    horizon.geometry.dispose();
    if (horizon.material !== horizonMaterial) horizon.material.dispose();
    horizon = undefined;
  }
  let block: BlockHit | null = null;
  let scale = 1;
  let display: Display = 'lit';
  const sky = new T.HemisphereLight(0xfffaff, 0xb8c1e9, 1.8);
  const sun = new T.DirectionalLight(0xffebc8, 2.45);
  sun.position.set(-12, 23, 13);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, {
    left: -18,
    right: 18,
    top: 18,
    bottom: -18,
    near: 1,
    far: 60,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.026;
  sun.shadow.bias = -0.00012;
  const grid = new T.GridHelper(180, 90, 0x607489, 0x536279);
  let gridEnabled = true;
  grid.material.transparent = true;
  grid.material.opacity = 0.29;
  grid.position.y = -0.03;
  const ground = new T.Mesh(new T.PlaneGeometry(160, 160), new T.ShadowMaterial({ opacity: 0.34 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.015;
  ground.receiveShadow = true;
  const outline = new T.Box3Helper(new T.Box3(), 0xffb345);
  const frameBox = new T.Box3Helper(new T.Box3(), 0x44c7ff);
  (frameBox.material as T.LineBasicMaterial).depthTest = false;
  frameBox.renderOrder = 4;
  const fillBox = new T.Mesh(
    new T.BoxGeometry(),
    new T.MeshBasicMaterial({
      transparent: true,
      color: 0x27abff,
      opacity: 0.13,
      depthWrite: false,
    }),
  );
  frameBox.visible = fillBox.visible = false;
  const lockedBox = new T.Box3Helper(new T.Box3(), 0xff9147);
  (lockedBox.material as T.LineBasicMaterial).depthTest = false;
  lockedBox.renderOrder = 5;
  lockedBox.visible = false;
  let previewing = false;
  const aimed = new T.Box3Helper(new T.Box3(), 0xfff2ae);
  aimed.visible = false;
  aimed.renderOrder = 12;
  const aimMaterial = aimed.material as T.LineBasicMaterial;
  aimMaterial.depthTest = false;
  aimMaterial.depthWrite = false;
  let aimActive = false;
  let aimAction: 'place' | 'erase' = 'place';
  let smartLabel = '选择方块';
  scene.add(frameBox, fillBox, lockedBox, aimed);
  const mask = maskOverlay(scene);
  const annotation = smartMask(scene);
  const groupPreview = smartMask(scene);
  let maskSummary: MaskSummary | null = null;
  let boxing = false;
  let modeWhenBoxing: SelectionGesture = 'replace';
  let gesture: SelectionGesture = 'replace';
  let dragHit: BlockHit | undefined;
  let savedRange: Selection | null = null;
  const dashMat = new T.LineDashedMaterial({
    color: 0xff887d,
    dashSize: 0.25,
    gapSize: 0.14,
    depthTest: false,
    depthWrite: false,
  });
  const dash = new T.LineSegments(new T.EdgesGeometry(fillBox.geometry), dashMat);
  dash.renderOrder = 6;
  dash.visible = false;
  scene.add(dash);
  let range: Selection | null = null;
  let start: XYZ | undefined;
  let dragging: number | undefined;
  // Terrain brush gizmo (outer radius ring, inner falloff ring, drag line).
  let terrainBrush: TerrainBrushConfig | null = null;
  let brushDragging: number | undefined;
  let brushStartWorld: [number, number] | null = null;
  let brushStartScene: T.Vector3 | null = null;
  let brushStartY = 64;
  let terrainStartScreenY = 0;
  let activeMode: Mode = 'select';
  const terrainGizmo = new T.Group();
  const ringSegments = 48;
  const makeRing = (color: number) => {
    const pts: T.Vector3[] = [];
    for (let i = 0; i < ringSegments; i++) {
      const a = (i / ringSegments) * Math.PI * 2;
      pts.push(new T.Vector3(Math.cos(a), 0, Math.sin(a)));
    }
    const geo = new T.BufferGeometry().setFromPoints(pts);
    const mat = new T.LineBasicMaterial({
      color,
      depthTest: false,
      transparent: true,
      opacity: 0.92,
    });
    const loop = new T.LineLoop(geo, mat);
    loop.renderOrder = 6;
    return loop;
  };
  const outerRing = makeRing(0x4ade80);
  const innerRing = makeRing(0xffffff);
  const dragLineGeo = new T.BufferGeometry();
  const trailVertices = new T.BufferAttribute(new Float32Array(4098 * 3), 3);
  dragLineGeo.setAttribute('position', trailVertices);
  let trail: TerrainTrail | undefined;
  let trailLength = 0;
  const dragLineMat = new T.LineBasicMaterial({
    color: 0xfacc15,
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  });
  const dragLine = new T.Line(dragLineGeo, dragLineMat);
  dragLine.frustumCulled = false;
  dragLine.renderOrder = 7;
  dragLine.visible = false;
  terrainGizmo.add(outerRing, innerRing);
  terrainGizmo.visible = false;
  scene.add(terrainGizmo, dragLine);
  const brushColors: Record<TerrainBrushConfig['tool'], number> = {
    raise: 0x4ade80,
    lower: 0xf87171,
    flatten: 0x38bdf8,
    smooth: 0xc084fc,
  };
  const earthwork = terrainOverlay(scene);
  const handles = terrainHandles(scene);
  let brushConflict = false;
  const feedback = terrainQueue(
    (stroke) => options.onTerrainFeedback?.(stroke) ?? Promise.resolve(null),
    (result) => {
      if (
        !terrainBrush ||
        !voxels ||
        !trail ||
        (terrainBrush.area && !terrainBrush.brushRadius?.())
      )
        return;
      brushConflict = !!result.warning;
      dragLineMat.color.setHex(brushConflict ? 0xef4444 : 0xfacc15);
      outerRing.material.color.setHex(brushConflict ? 0xef4444 : brushColors[terrainBrush.tool]);
      if (brushConflict) earthwork.hide();
      else earthwork.draw(result.columns, voxels.anchor);
      render();
    },
  );
  const fallbackPlane = new T.Plane(new T.Vector3(0, 1, 0), 0);
  const planeHit = new T.Vector3();
  function pickTerrainPoint(
    e: PointerEvent,
  ): { world: [number, number]; hitY: number; scene: T.Vector3 } | null {
    if (!voxels) return null;
    if (!cast(e)) return null;
    const hit = voxels.pick(raycaster);
    if (hit) {
      const box = voxels.cellBox(hit);
      const center = box.getCenter(new T.Vector3());
      center.y = box.max.y + 0.08;
      return { world: [hit.at[0], hit.at[2]], hitY: hit.at[1], scene: center };
    }
    const midY = voxels.box.getCenter(new T.Vector3()).y;
    fallbackPlane.set(new T.Vector3(0, 1, 0), -midY);
    if (!raycaster.ray.intersectPlane(fallbackPlane, planeHit)) return null;
    const anchor = voxels.anchor;
    const wx = Math.round(planeHit.x + anchor.x);
    const wz = Math.round(planeHit.z + anchor.z);
    const wy = Math.round(planeHit.y + anchor.y);
    return {
      world: [wx, wz],
      hitY: wy,
      scene: new T.Vector3(planeHit.x, midY + 0.08, planeHit.z),
    };
  }
  function updateBrushGizmo(pos: T.Vector3) {
    if (!terrainBrush) return;
    terrainGizmo.visible = true;
    terrainGizmo.position.copy(pos);
    outerRing.scale.setScalar(
      terrainBrush.area
        ? (terrainBrush.brushRadius?.() ?? 0.5)
        : Math.max(0.5, terrainBrush.radius),
    );
    innerRing.visible = !terrainBrush.area;
    innerRing.scale.setScalar(
      Math.max(0.25, terrainBrush.radius * Math.max(0.25, 1 - terrainBrush.strength * 0.55)),
    );
    outerRing.material.color.setHex(
      brushConflict ? 0xef4444 : terrainBrush.area ? 0x43cfbe : brushColors[terrainBrush.tool],
    );
  }
  function cancelTerrain() {
    feedback.cancel();
    earthwork.hide();
    brushConflict = false;
    dragLineMat.color.setHex(0xfacc15);
    if (terrainBrush)
      outerRing.material.color.setHex(
        terrainBrush.area ? 0x43cfbe : brushColors[terrainBrush.tool],
      );
    const id = brushDragging;
    brushDragging = undefined;
    brushStartWorld = brushStartScene = null;
    trail = undefined;
    if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    dragLine.visible = false;
    if (id !== undefined) render();
    return id !== undefined;
  }
  function trace(pt: { world: [number, number]; scene: T.Vector3 }, dragY: number) {
    if (!trail || !voxels) return;
    try {
      trail.add(pt.world);
    } catch (error) {
      cancelTerrain();
      options.onTerrainError?.(String(error));
      return;
    }
    while (trailLength < trail.samples.length) {
      const p = trail.samples[trailLength]!;
      trailVertices.setXYZ(
        trailLength++,
        p[0] + 0.5 - voxels.anchor.x,
        pt.scene.y,
        p[1] + 0.5 - voxels.anchor.z,
      );
    }
    trailVertices.setXYZ(trailLength, pt.scene.x, pt.scene.y, pt.scene.z);
    const closed = terrainBrush?.area && !terrainBrush.openPath?.();
    if (closed && brushStartScene) {
      trailVertices.setXYZ(
        trailLength + 1,
        brushStartScene.x,
        brushStartScene.y,
        brushStartScene.z,
      );
    } else if ((!terrainBrush?.area || terrainBrush.brushRadius?.()) && options.onTerrainFeedback) {
      const path = trail,
        end = pt.world,
        hitY = brushStartY;
      feedback.push(() => {
        const samples = path.samples.slice();
        const last = samples.at(-1)!;
        if (last[0] !== end[0] || last[1] !== end[1]) samples.push(end);
        return { samples, start: samples[0]!, end, hitY, dragY };
      });
    }
    trailVertices.needsUpdate = true;
    dragLineGeo.setDrawRange(0, trailLength + (closed ? 2 : 1));
    dragLine.visible = true;
  }
  function terrainHover(e: PointerEvent) {
    if (orbit || (e.buttons && brushDragging === undefined)) return;
    if (!terrainBrush || !voxels || previewing) {
      terrainGizmo.visible = false;
      return;
    }
    const pt = pickTerrainPoint(e);
    if (!pt) {
      terrainGizmo.visible = false;
      return;
    }
    updateBrushGizmo(pt.scene);
    if (brushDragging === e.pointerId && brushStartScene) {
      if (e.buttons !== 1) {
        cancelTerrain();
        return;
      }
      trace(pt, terrainStartScreenY - e.clientY);
    }
    render();
  }
  function terrainDown(e: PointerEvent) {
    if (
      orbit ||
      smart.enabled ||
      !terrainBrush ||
      !voxels ||
      previewing ||
      e.button !== 0 ||
      e.buttons !== 1 ||
      !e.isPrimary
    )
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    down = null;
    const pt = pickTerrainPoint(e);
    if (!pt) return;
    brushDragging = e.pointerId;
    brushStartWorld = pt.world;
    brushStartScene = pt.scene.clone();
    brushStartY = pt.hitY;
    terrainStartScreenY = e.clientY;
    if ((canvas.ownerDocument ?? document).pointerLockElement !== canvas)
      canvas.setPointerCapture(e.pointerId);
    updateBrushGizmo(pt.scene);
    trail = new TerrainTrail(
      pt.world,
      terrainBrush.area ? (terrainBrush.brushRadius?.() ?? 2) : terrainBrush.radius,
    );
    trailLength = 0;
    trace(pt, 0);
    render();
  }
  function terrainUp(e: PointerEvent) {
    if (brushDragging !== e.pointerId) return;
    const sWorld = brushStartWorld;
    const hitY = brushStartY;
    const path = trail;
    cancelTerrain();
    if (
      e.type === 'pointerup' &&
      e.button === 0 &&
      !e.buttons &&
      path &&
      sWorld &&
      terrainBrush &&
      !previewing
    ) {
      const pt = pickTerrainPoint(e);
      const endWorld = pt ? pt.world : path.samples.at(-1)!;
      try {
        const samples = path.finish(endWorld);
        options.onTerrainStroke?.({
          start: sWorld,
          end: endWorld,
          hitY,
          samples,
          dragY: terrainStartScreenY - e.clientY,
        });
      } catch (error) {
        options.onTerrainError?.(String(error));
      }
    }
    render();
  }
  function syncLeftButton() {
    if (orbit) return;
    controls.mouseButtons.LEFT = terrainBrush
      ? (null as unknown as T.MOUSE)
      : {
          select: T.MOUSE.ROTATE,
          pan: T.MOUSE.PAN,
          zoom: T.MOUSE.DOLLY,
        }[activeMode];
  }
  function highlight(selection: Selection | null) {
    range = selection;
    const draggingBox = dragging !== undefined;
    const subtract = draggingBox && gesture === 'subtract';
    const tint = subtract ? 0xff887d : draggingBox && gesture === 'add' ? 0x69dfae : 0x44c7ff;
    (frameBox.material as T.LineBasicMaterial).color.setHex(tint);
    fillBox.material.color.setHex(tint);
    fillBox.visible = !!selection && (draggingBox || !maskSummary);
    frameBox.visible = fillBox.visible && !subtract;
    dash.visible = !!selection && subtract;
    if (selection && voxels) {
      frameBox.box.copy(voxels.rangeBox(selection.min, selection.max)).expandByScalar(0.018);
      frameBox.box.getCenter(fillBox.position);
      frameBox.box.getSize(fillBox.scale);
      if (subtract) {
        dash.position.copy(fillBox.position);
        dash.scale.copy(fillBox.scale);
        dash.computeLineDistances();
      }
    }
    render();
  }
  outline.visible = false;
  const flat = new T.MeshBasicMaterial();
  scene.add(sky, sun, ...model.meshes.values(), grid, ground, outline);
  const raycaster = new T.Raycaster();
  let down: { x: number; y: number } | null = null;
  function selectBlock(hit: BlockHit | null) {
    if (!voxels) return;
    block = hit;
    outline.visible = !!hit;
    if (hit) outline.box.copy(voxels.cellBox(hit)).expandByScalar(0.015);
    options.onBlock(hit);
    highlight(null);
    options.onSelection(null);
    render();
  }
  function clearSurface() {
    block = null;
    outline.visible = false;
    options.onBlock(null);
  }
  function startPick(e: PointerEvent) {
    if (orbit || flight.temporary()) return;
    down =
      e.button === 0 && controls.mouseButtons.LEFT === T.MOUSE.ROTATE
        ? { x: e.clientX, y: e.clientY }
        : null;
  }
  function pick(e: PointerEvent) {
    const origin = down;
    down = null;
    if (
      previewing ||
      !origin ||
      e.button !== 0 ||
      (!flight.aim() && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 4)
    )
      return;
    if (!cast(e)) return;
    if (voxels) {
      const target = voxels.target(raycaster);
      if (target && !target.hit) {
        clearSurface();
        options.onWorkplane?.(target.at);
        options.onSelection({ min: target.at, max: [...target.at] }, 'replace');
      } else selectBlock(target?.hit ?? null);
      return;
    }
    const visible = [...model.meshes.values()].filter((mesh) => mesh.visible);
    const hit = raycaster.intersectObjects(visible, false)[0];
    const id = [...model.meshes].find(([, mesh]) => mesh === hit?.object)?.[0];
    options.onPick(id ?? 'scene');
  }
  function cast(e: Pick<PointerEvent, 'clientX' | 'clientY'>, screen = false) {
    if (!screen && flight.aim()) {
      raycaster.setFromCamera(new T.Vector2(), camera);
      return true;
    }
    const rect = canvas.getBoundingClientRect();
    if (
      !rect.width ||
      !rect.height ||
      !Number.isFinite(e.clientX) ||
      !Number.isFinite(e.clientY) ||
      e.clientX < rect.left ||
      e.clientX >= rect.right ||
      e.clientY < rect.top ||
      e.clientY >= rect.bottom
    )
      return false;
    raycaster.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    return true;
  }
  function corner(e: PointerEvent) {
    if (orbit || smart.enabled || build.enabled || terrainBrush || (e.buttons && e.buttons !== 1))
      return;
    const shift = e.shiftKey && !flight.aim();
    const extendSelection =
      shift && (block || range) && controls.mouseButtons.LEFT === T.MOUSE.ROTATE;
    if (previewing || (!boxing && !extendSelection) || !voxels || e.button !== 0 || !e.isPrimary)
      return;
    e.preventDefault();
    e.stopImmediatePropagation();
    down = null;
    if (!cast(e)) return;
    const target = voxels.target(raycaster);
    if (!target) return;
    canvas.focus({ preventScroll: true });
    const previous = range?.min ?? block?.at;
    gesture = e.altKey
      ? 'subtract'
      : e.ctrlKey || e.metaKey
        ? 'add'
        : shift && previous
          ? 'adjust'
          : modeWhenBoxing;
    savedRange = range;
    dragHit = target.hit;
    start = gesture === 'adjust' && previous ? previous : target.at;
    dragging = e.pointerId;
    if ((canvas.ownerDocument ?? document).pointerLockElement !== canvas)
      canvas.setPointerCapture(dragging);
    extend(e);
  }
  function extend(e: PointerEvent) {
    if (dragging !== e.pointerId || !start || !voxels) return;
    if (!cast(e)) return;
    const end = voxels.target(raycaster)?.at;
    if (!end) return;
    const min: XYZ = [0, 0, 0],
      max: XYZ = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(start[i]!, end[i]!);
      max[i] = Math.max(start[i]!, end[i]!);
    }
    highlight({ min, max });
    options.onSelectionDrag?.({ min, max }, gesture);
    return true;
  }
  function cancelSelectionDrag() {
    if (dragging === undefined) return false;
    const id = dragging;
    dragging = undefined;
    start = undefined;
    dragHit = undefined;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    highlight(savedRange);
    options.onSelectionDrag?.(null);
    return true;
  }
  function finish(e: PointerEvent) {
    if (dragging !== e.pointerId) return;
    if (e.type !== 'pointerup' || e.button !== 0 || e.buttons) {
      cancelSelectionDrag();
      return;
    }
    const validEnd = extend(e);
    const selection = range,
      hit = dragHit;
    cancelSelectionDrag();
    if (!selection || (!validEnd && voxels?.workplane)) return;
    if (!hit) clearSurface();
    options.onSelection(selection, gesture, hit);
  }
  const axes = [new T.Vector3(1, 0, 0), new T.Vector3(0, 1, 0), new T.Vector3(0, 0, 1)];
  let lodEnabled = true;
  const noWorld: LodStats = { total: 0, simplified: 0, fullTriangles: 0, visibleTriangles: 0 };
  let lodStats = noWorld;
  const invalidateShadows = () => {
    renderer.shadowMap.needsUpdate = true;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previousFrame = '';
  let lastFrame = -Infinity;
  function cameraFrame(): CameraFrame {
    const offset = voxels?.anchor ?? new T.Vector3();
    return {
      view: currentView,
      eye: camera.position.clone().add(offset).toArray(),
      target: controls.target.clone().add(offset).toArray(),
      zoom: camera.zoom,
      fov: camera === perspective ? perspective.fov : 0,
    };
  }
  function publishCamera() {
    if (!options.onCameraChange || timer !== undefined) return;
    const wait = lastFrame + 100 - performance.now();
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        publishCamera();
      }, Math.ceil(wait));
      return;
    }
    const frame = cameraFrame(),
      key = JSON.stringify(frame);
    if (key === previousFrame) return;
    previousFrame = key;
    lastFrame = performance.now();
    options.onCameraChange(frame);
  }
  // A crosshair follows the camera, including keyboard-only movement.
  // This display-only ray can never commit an operation or pick coarse LOD.
  function refreshAim() {
    aimed.visible = false;
    if (!aimActive) return;
    const release = keyLabel(getInputSettings().keys.release);
    if (!voxels || previewing) {
      flight.hint(previewing ? '预览中 · ' + release + ' 操作面板' : release + ' 释放鼠标');
      return;
    }
    raycaster.setFromCamera(new T.Vector2(0, 0), camera);
    const target = voxels.target(raycaster);
    let at = target?.at;
    let label = smart.enabled ? smartLabel : boxing ? '指定选框一角' : '选择方块';
    aimMaterial.color.setHex(0xfff2ae);
    if (terrainBrush) {
      label = terrainBrush.area
        ? '绘制范围'
        : { raise: '抬高地面', lower: '降低地面', flatten: '刷到指定高度', smooth: '平滑地面' }[
            terrainBrush.tool
          ];
    } else if (build.enabled) {
      const keys = getInputSettings();
      const action = keys.primary === 'tool' ? aimAction : keys.primary;
      at = buildTarget(target, action)?.at;
      label =
        '左键' +
        (action === 'erase' ? '拆除' : '放置') +
        (keys.secondary === 'menu'
          ? ''
          : ' · 右键' + (keys.secondary === 'erase' ? '拆除' : '放置'));
      aimMaterial.color.setHex(action === 'erase' ? 0xff8a70 : 0x75ffd0);
    }
    if (at) {
      aimed.box.min.fromArray(at).sub(voxels.anchor);
      aimed.box.max.copy(aimed.box.min).addScalar(1);
      aimed.box.expandByScalar(0.012);
      aimed.visible = true;
    }
    flight.hint(at ? label + ' · ' + at.join(' ') : '瞄准方块 · ' + release + ' 释放鼠标');
  }
  let streamed = false;
  const submission = worldFrameSubmission(() => renderer.render(scene, camera));
  const render = () => {
    if (liveWindow && camera === ortho && ortho.zoom < 0.5) {
      const minDepth = ((ortho.top - ortho.bottom) / ortho.zoom) * 1.1;
      if (camera.position.distanceTo(controls.target) < minDepth) {
        camera.position.sub(controls.target).setLength(minDepth).add(controls.target);
      }
    }
    camera.updateMatrixWorld();
    if (backdrop) backdrop.visible = display !== 'wire' && lodEnabled;
    handles.show(voxels, terrainBrush?.handles?.());
    refreshAim();
    const stats =
      voxels?.updateLod(
        camera,
        canvas.clientHeight,
        lodEnabled && display !== 'wire',
        invalidateShadows,
      ) ?? noWorld;
    if (
      stats.total !== lodStats.total ||
      stats.simplified !== lodStats.simplified ||
      stats.fullTriangles !== lodStats.fullTriangles ||
      stats.visibleTriangles !== lodStats.visibleTriangles
    ) {
      lodStats = stats;
      options.onLodChange?.({ ...stats });
    }
    // Editor previews deliberately have no navigation handoff (liveWindow)
    // but still share a single colour pass with overlays and texture updates.
    submission.submit(streamed);
    publishCamera();
    options.onRotate(
      axes.map((axis) => axis.clone().transformDirection(camera.matrixWorldInverse)),
    );
  };
  const forward = new T.Vector3();
  let orbitDistance = 1;
  let orbit: { id: number; x: number; y: number; dragged: boolean } | undefined;
  let flying = false;
  const smart = selectionTool(canvas, {
    pick: (p) => (cast(p) ? voxels?.pick(raycaster)?.at : undefined),
    visible: (a, b) => (voxels ? visibleCells(renderer, camera, voxels, a, b) : []),
    enabled: () => !orbit && !previewing && !!voxels,
    aiming: () => flight.aim(),
  });
  function interrupt() {
    down = null;
    let cancelled = cancelSelectionDrag();
    if (cancelTerrain()) cancelled = true;
    if (smart.cancel()) cancelled = true;
    if (build.cancel()) cancelled = true;
    if (orbit) {
      orbit = undefined;
      syncLeftButton();
      cancelled = true;
    }
    return cancelled;
  }
  function activatePerspective() {
    if (camera === perspective) return;
    const span = (ortho.top - ortho.bottom) / ortho.zoom;
    perspective.zoom = 1;
    const dist = span / (2 * Math.tan(T.MathUtils.degToRad(perspective.fov / 2)));
    perspective.position
      .copy(ortho.position)
      .sub(controls.target)
      .setLength(dist)
      .add(controls.target);
    perspective.quaternion.copy(ortho.quaternion);
    perspective.updateProjectionMatrix();
    currentView = 'perspective';
    camera = perspective;
    controls.object = camera;
    controls.maxPolarAngle = Math.PI;
    options.onViewChange?.('perspective');
    render();
  }
  const fallbackMenu = viewMenu(canvas);
  const flight = attachFlight(canvas, perspective, {
    perspective: () => camera === perspective,
    activate: activatePerspective,
    interrupt,
    onSpectator(active, released) {
      controls.enabled = !active || released;
      aimActive = active && !released;
      options.onSpectator?.(active, released);
      render();
    },
    shortcut: (code) => build.shortcut(code),
    tap(e) {
      if (build.tap(e)) return;
      const target = voxels && cast(e) ? voxels.target(raycaster) : null;
      const r = canvas.getBoundingClientRect();
      const aiming = flight.aim();
      if (aiming) flight.release(true);
      const x = aiming ? r.left + r.width / 2 : e.clientX,
        y = aiming ? r.top + r.height / 2 : e.clientY;
      if (options.onContextMenu)
        options.onContextMenu(x, y, target?.hit ?? null, target?.at ?? null);
      else
        fallbackMenu.show(
          x,
          y,
          target?.at ?? null,
          () => flight.setSpectator(true),
          () => {
            if (!target || !voxels) return;
            const next = new T.Vector3(...target.at).addScalar(0.5).sub(voxels.anchor);
            camera.position.add(next.clone().sub(controls.target));
            controls.target.copy(next);
            controls.update();
            render();
          },
        );
    },
    onSpeed: options.onSpeed,
    onFlight(active) {
      flying = active;
      if (active) {
        build.cancel();
        down = null;
        orbitDistance = perspective.position.distanceTo(controls.target);
      }
      options.onFlight(active);
    },
    update() {
      perspective.getWorldDirection(forward);
      controls.target.copy(perspective.position).addScaledVector(forward, orbitDistance);
      render();
    },
  });
  let buildBounds: Workplane | undefined;
  const build = attachBuild({
    bounds: () => buildBounds,
    scene,
    canvas,
    events: options,
    cast,
    raycaster,
    render,
    aiming: () => flight.aim(),
    orbiting: () => !!orbit || smart.enabled,
    world: () =>
      (flying && !flight.aim()) || previewing || terrainBrush || boxing || smart.enabled
        ? undefined
        : voxels,
  });
  function syncMiddleButton() {
    controls.mouseButtons.MIDDLE = T.MOUSE.PAN;
  }
  function navigation(e: PointerEvent) {
    if (!e.isPrimary) return;
    const flip = e.ctrlKey || e.shiftKey || e.metaKey;
    down = null;
    if (e.button === 1) controls.mouseButtons.MIDDLE = flip ? T.MOUSE.ROTATE : T.MOUSE.PAN;
    if (e.button === 0 && e.altKey) {
      interrupt();
      orbit = { id: e.pointerId, x: e.clientX, y: e.clientY, dragged: false };
      controls.mouseButtons.LEFT = flip ? T.MOUSE.PAN : T.MOUSE.ROTATE;
    }
    canvas.focus({ preventScroll: true });
  }
  function moveOrbit(e: PointerEvent) {
    if (
      down &&
      e.isPrimary &&
      !flight.aim() &&
      Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4
    )
      down = null;
    if (!orbit || orbit.id !== e.pointerId) return;
    orbit.dragged ||= Math.hypot(e.clientX - orbit.x, e.clientY - orbit.y) > 4;
    if (!orbit.dragged) e.stopImmediatePropagation();
  }
  function endOrbit(e: PointerEvent) {
    if (!orbit || orbit.id !== e.pointerId) return;
    const state = orbit;
    orbit = undefined;
    syncLeftButton();
    if (
      e.type !== 'pointerup' ||
      e.button !== 0 ||
      e.buttons ||
      state.dragged ||
      previewing ||
      Math.hypot(e.clientX - state.x, e.clientY - state.y) > 4
    )
      return;
    if (smart.enabled) smart.subtract(e);
    else if (boxing && voxels && cast(e)) {
      const target = voxels.target(raycaster);
      if (target)
        options.onSelection({ min: target.at, max: [...target.at] }, 'subtract', target.hit);
    }
  }
  const inputLifetime = new AbortController();
  const capture = { capture: true, signal: inputLifetime.signal };

  canvas.addEventListener(
    'owf-owner-change',
    () => {
      renderer.setPixelRatio(Math.min(canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1, 2));
      resize();
    },
    capture,
  );
  canvas.addEventListener('blur', interrupt, capture);
  canvas.addEventListener('pointerdown', navigation, capture);
  canvas.addEventListener('pointerdown', smart.down, capture);
  canvas.addEventListener('pointerdown', terrainDown, capture);
  canvas.addEventListener('pointerdown', corner, capture);
  canvas.addEventListener('pointermove', moveOrbit, capture);
  canvas.addEventListener('pointermove', smart.move, capture);
  canvas.addEventListener('pointermove', terrainHover);
  canvas.addEventListener('pointermove', extend);
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvas.addEventListener(end, endOrbit, capture);
    canvas.addEventListener(end, smart.end, capture);
    canvas.addEventListener(end, terrainUp, capture);
    canvas.addEventListener(end, finish, capture);
  }
  canvas.addEventListener('pointerdown', startPick);
  canvas.addEventListener('pointerup', pick);
  function setBuildMode(enabled: boolean) {
    if (enabled) {
      cancelSelectionDrag();
      down = null;
      boxing = false;
      terrainBrush = null;
      cancelTerrain();
      terrainGizmo.visible = dragLine.visible = false;
      syncLeftButton();
    }
    build.setEnabled(enabled);
    syncMiddleButton();
  }
  function project(view: View) {
    interrupt();
    flight.stop();
    currentView = view;
    camera = view === 'perspective' ? perspective : ortho;
    controls.object = camera;
    controls.maxPolarAngle = camera === perspective || options.freeOrbit ? Math.PI : Math.PI / 2;
    syncMiddleButton();
  }
  function setView(view: View) {
    project(view);
    controls.target.set(0, 4.6, 0);
    voxels?.box.getCenter(controls.target);
    const offset = {
      iso: [25, 19, 36],
      front: [0, 0, 45],
      top: [0, 45, 0.001],
      side: [45, 0, 0],
      perspective: [16, 10, 25],
    } as const;
    camera.position.fromArray(offset[view]).multiplyScalar(scale).add(controls.target);
    if (view === 'perspective' && perspective.aspect < 1.2) {
      camera.position
        .sub(controls.target)
        .multiplyScalar(1.2 / perspective.aspect)
        .add(controls.target);
    }
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.update();
    render();
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const aspect = w / h;
    const half = Math.max(13.4, 16.6 / aspect) * scale;
    ortho.left = -half * aspect;
    ortho.right = half * aspect;
    ortho.top = half;
    ortho.bottom = -half;
    ortho.updateProjectionMatrix();
    perspective.aspect = aspect;
    perspective.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    flight.marker();
    render();
  }
  setView('iso');
  resize();
  controls.addEventListener('change', render);
  const sizes = new ResizeObserver(resize);
  sizes.observe(canvas);
  return {
    rendererFallback,
    details: model.details,
    setLod(enabled: boolean) {
      if (lodEnabled === enabled) return;
      lodEnabled = enabled;
      render();
    },
    lodStats: (): LodStats => ({ ...lodStats }),
    projectPoint(at: XYZ) {
      if (!voxels) return;
      const p = new T.Vector3(...at).sub(voxels.anchor).project(camera);
      if (Math.abs(p.z) > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1) return;
      return [(p.x + 1) / 2, (1 - p.y) / 2] as const;
    },
    tintUnitFaces(colorAt: (x: number, y: number, z: number) => number | undefined) {
      voxels?.tintUnitFaces(colorAt);
      render();
    },
    pickBlockAt(clientX: number, clientY: number) {
      if (!voxels || previewing) return null;
      if (!cast({ clientX, clientY }, true)) return null;
      return voxels.pick(raycaster);
    },
    pickWorkplaneAt(clientX: number, clientY: number): XYZ | null {
      if (!voxels?.workplane || previewing || !cast({ clientX, clientY })) return null;
      const target = voxels.target(raycaster);
      return target && !target.hit ? target.at : null;
    },
    cancelSelectionDrag,
    setBuildMode,
    setBuildAction(action: 'place' | 'erase') {
      aimAction = action;
      build.setAction(action);
      if (aimActive) render();
    },
    setSpectator: flight.setSpectator,
    cameraFrame,
    setSmartSelection(config: SmartSelection | null, label = '选择方块') {
      if (config && !smart.enabled) interrupt();
      smartLabel = label;
      smart.set(config);
      if (aimActive) render();
    },
    setSmartMask(value: ReadonlyMap<string, number> | null) {
      annotation.show(value, voxels);
      render();
    },
    // Moving the tinted overlay never changes the real voxel model or hit rays.
    groupGhost(cells: readonly XYZ[] | null, delta: XYZ) {
      if (cells !== null) {
        groupPreview.show(
          cells.length ? new Map(cells.map((p) => [p.join(','), 0x4deab0])) : null,
          voxels,
        );
      }
      groupPreview.move(delta);
      render();
    },
    pointOnLevel(clientX: number, clientY: number, level: number): XYZ | null {
      if (!voxels || previewing || !cast({ clientX, clientY }, true)) return null;
      const plane = new T.Plane(new T.Vector3(0, 1, 0), voxels.anchor.y - level - 0.5);
      const hit = raycaster.ray.intersectPlane(plane, new T.Vector3());
      if (!hit) return null;
      const x = Math.floor(hit.x + voxels.anchor.x),
        z = Math.floor(hit.z + voxels.anchor.z);
      return [x, z].every((k) => Number.isInteger(k) && k >= -2147483648 && k <= 2147483647)
        ? [x, level, z]
        : null;
    },
    horizonPointAt(clientX: number, clientY: number) {
      if ((horizon || backdrop) && voxels && cast({ clientX, clientY }, true))
        return (
          horizonPoint(horizon, raycaster, voxels.anchor) ??
          (backdrop?.visible ? horizonPoint(backdrop, raycaster, voxels.anchor) : undefined)
        );
    },
    cancelBuildStroke: build.cancel,
    cancelGesture: interrupt,
    selectAt(clientX: number, clientY: number) {
      if (!voxels || !cast({ clientX, clientY })) return null;
      const hit = voxels.pick(raycaster);
      if (hit) selectBlock(hit);
      return hit ?? null;
    },
    setBoxMode(value: boolean, mode: SelectionGesture = 'replace') {
      if (value) setBuildMode(false);
      if (!value) cancelSelectionDrag();
      modeWhenBoxing = mode;
      boxing = value;
    },
    setTerrainBrush(config: TerrainBrushConfig | null) {
      if (brushDragging !== undefined) cancelTerrain();
      if (config) setBuildMode(false);
      terrainBrush = config;
      if (!config) {
        cancelTerrain();
        brushDragging = undefined;
        brushStartWorld = null;
        brushStartScene = null;
        terrainGizmo.visible = false;
        dragLine.visible = false;
      } else {
        (outerRing.material as T.LineBasicMaterial).color.setHex(brushColors[config.tool]);
        outerRing.scale.setScalar(Math.max(0.5, config.radius));
        innerRing.scale.setScalar(
          Math.max(0.25, config.radius * Math.max(0.25, 1 - config.strength * 0.55)),
        );
      }
      syncLeftButton();
      render();
    },
    setSelection(selection: Selection | null, summary: MaskSummary | null = null, hit?: BlockHit) {
      if (hit) {
        block = hit;
        outline.visible = !!voxels && !summary;
        if (voxels) outline.box.copy(voxels.cellBox(hit)).expandByScalar(0.015);
      }
      maskSummary = summary;
      mask.draw(summary, voxels?.rangeBox);
      highlight(selection);
    },
    loadWorld(world: VoxelPreview | null, preserve: boolean | 'rebase' = false, plane?: Workplane) {
      if (!world) voxelMaterials.cache.clear();
      fallbackMenu.close();
      interrupt();
      down = null;
      const next = world
        ? buildVoxels(
            world,
            render,
            preserve === true ? voxels?.anchor : undefined,
            plane,
            voxelMaterials,
          )
        : undefined;
      const destination = horizonWindow(world);
      streamed = !!world?.edit?.worldProject;
      const carry =
        preserve === 'rebase' ? handoffHorizon(liveWindow, destination, collectHorizon) : [];
      generation++;
      liveWindow = destination;
      clearHorizon();
      removeSkyline();
      if (next && carry.length) {
        horizon = horizonMesh(carry, next.anchor, horizonMaterial);
        horizonBatch = carry;
        scene.add(horizon);
      }
      if (voxels && next && preserve === 'rebase') {
        // A streamed window can have a different local origin. Keep the orbit
        // centre and eye in world space, including while right-button flying.
        const shift = voxels.anchor.clone().sub(next.anchor);
        camera.position.add(shift);
        controls.target.add(shift);
        if (range) frameBox.box.translate(shift);
        fillBox.position.add(shift);
        mask.draw(maskSummary, next.rangeBox);
      }
      if (voxels) {
        scene.remove(voxels.group);
        voxels.dispose();
      }
      voxels = next;
      groupPreview.show(null);
      if (!preserve) annotation.show(null);
      else annotation.refresh(next);
      buildBounds = next?.workplane ? plane : undefined;
      grid.visible = gridEnabled && !next?.workplane;
      if (next?.workplane) next.workplane.grid.visible = gridEnabled;
      ground.visible = display === 'lit' && !next?.workplane;
      const locked = world?.edit?.protected;
      previewing = !!world?.edit?.pending;
      lockedBox.visible = !!locked;
      if (next && locked) lockedBox.box.copy(next.rangeBox(...locked)).expandByScalar(0.055);
      if (next) {
        scene.add(next.group);
        next.display(display);
      }
      for (const mesh of model.meshes.values()) mesh.visible = !next;
      block = null;
      outline.visible = false;
      frameBox.visible = fillBox.visible = preserve && !!range && !maskSummary;
      if (!preserve) {
        range = null;
        maskSummary = null;
        mask.draw(null);
      }
      (outline.material as T.LineBasicMaterial).depthTest = !next;
      outline.renderOrder = next ? 2 : 0;
      if (preserve) {
        renderer.shadowMap.needsUpdate = true;
        render();
        return;
      }
      scale = next ? Math.max(0.12, next.box.getSize(new T.Vector3()).length() / 23) : 1;
      controls.minZoom = 0.5;
      controls.maxZoom = next ? Math.max(8, scale * 12) : 6;
      controls.maxDistance = Math.max(250, scale * 200);
      ortho.far = perspective.far = Math.max(600, scale * 300);
      grid.scale.setScalar(Math.max(1, Math.ceil(scale / 4)));
      ground.scale.setScalar(Math.max(1, scale));
      sun.position.set(-12, 23, 13).multiplyScalar(scale);
      const radius = scale * 19;
      Object.assign(sun.shadow.camera, {
        left: -radius,
        right: radius,
        top: radius,
        bottom: -radius,
        far: scale * 70,
      });
      sun.shadow.camera.updateProjectionMatrix();
      renderer.shadowMap.needsUpdate = true;
      resize();
      setView('iso');
    },
    clearBlock: () => selectBlock(null),
    applyPacks(packs: readonly PackSource[], signal: AbortSignal) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      return voxels?.applyPacks(packs, gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS), signal);
    },
    setView,
    setSpeed: flight.setSpeed,
    returnToFrame(frame: CameraFrame) {
      if (!voxels) return;
      project(frame.view);
      camera.position.fromArray(frame.eye).sub(voxels.anchor);
      controls.target.fromArray(frame.target).sub(voxels.anchor);
      camera.zoom = frame.zoom;
      camera.updateProjectionMatrix();
      controls.update();
      options.onViewChange?.(frame.view);
      render();
    },
    setCityExtent(radius: number, focus = false) {
      if (!voxels || !Number.isFinite(radius) || radius <= 0) return;
      const depth = Math.min(32768, radius);
      const span = depth * 3.2 * Math.max(1, canvas.clientHeight / Math.max(1, canvas.clientWidth));
      const aspectZoom = (ortho.top - ortho.bottom) / span;
      controls.minZoom = Math.min(controls.minZoom, aspectZoom);
      controls.maxDistance = Math.max(controls.maxDistance, span * 2);
      const far = Math.max(perspective.far, span * 4);
      if (ortho.far !== far || perspective.far !== far) {
        ortho.far = perspective.far = far;
        ortho.updateProjectionMatrix();
        perspective.updateProjectionMatrix();
      }
      if (!focus) return;
      // Preserve the geographic focus. Changing the scale must not request
      // an unloaded or empty chunk at the centre of the global bounds.
      project('iso');
      ortho.zoom = aspectZoom;
      ortho.position
        .set(0.68, 1.25, 0.9)
        .normalize()
        .multiplyScalar(span * 1.3)
        .add(controls.target);
      ortho.updateProjectionMatrix();
      controls.update();
      options.onViewChange?.('iso');
      render();
    },
    setSkyline(tile?: HorizonTile) {
      if (!backdrop && !tile?.faces?.length) return;
      const next =
        voxels && tile?.faces?.length
          ? horizonMesh([tile], voxels.anchor, horizonMaterial)
          : undefined;
      removeSkyline();
      backdrop = next;
      if (next) {
        next.visible = display !== 'wire' && lodEnabled;
        scene.add(next);
      }
      render();
    },
    setHorizon(
      tiles: readonly HorizonTile[],
      collect?: (cx: number, cz: number) => readonly HorizonTile[],
    ) {
      if (!horizon && !tiles.length) return;
      // A post-install editor refresh may immediately follow a warm handoff.
      // Only immutable WorldMeshes entries are eligible for this shortcut.
      if (
        collect &&
        horizon &&
        horizonBatch?.length === tiles.length &&
        tiles.every((t, i) => t === horizonBatch![i])
      ) {
        collectHorizon = collect;
        return;
      }
      clearHorizon();
      if (voxels && tiles.length) {
        const far = Math.max(controls.maxDistance + 1200, perspective.far, ortho.far);
        if (ortho.far !== far || perspective.far !== far) {
          ortho.far = perspective.far = far;
          ortho.updateProjectionMatrix();
          perspective.updateProjectionMatrix();
        }
        horizon = horizonMesh(tiles, voxels.anchor, horizonMaterial);
        if (collect) horizonBatch = tiles;
        collectHorizon = collect;
        scene.add(horizon);
      }
      render();
    },
    worldFrame() {
      const origin: XYZ = voxels?.anchor.toArray() ?? [0, 0, 0];
      const span =
        camera === ortho
          ? (ortho.top - ortho.bottom) / ortho.zoom
          : 2 *
            perspective.position.distanceTo(controls.target) *
            Math.tan(T.MathUtils.degToRad(perspective.getEffectiveFOV() / 2));
      return {
        origin,
        generation,
        span: span * Math.max(1, canvas.clientWidth / Math.max(1, canvas.clientHeight)),
        pixelsPerBlock: canvas.clientHeight / Math.max(0.001, span),
        atZoomLimit:
          camera === ortho
            ? ortho.zoom <= controls.minZoom
            : camera.position.distanceTo(controls.target) >= controls.maxDistance - 0.001,
      };
    },
    // Match the map's north-up transform. The cursor is a fraction of this
    // canvas's CSS size; projection calculations must not use device pixels.
    alignMap(at: XYZ, pixelsPerBlock: number, u: number, v: number) {
      if (
        !voxels ||
        !Number.isFinite(pixelsPerBlock) ||
        pixelsPerBlock <= 0 ||
        !canvas.clientHeight
      )
        return;
      setView('top');
      const zoom = (pixelsPerBlock * (ortho.top - ortho.bottom)) / canvas.clientHeight;
      controls.minZoom = Math.min(controls.minZoom, zoom);
      controls.maxZoom = Math.max(controls.maxZoom, zoom);
      ortho.zoom = zoom;
      ortho.updateProjectionMatrix();
      const focus = new T.Vector3(...at).sub(voxels.anchor);
      const dist = ortho.position.distanceTo(controls.target);
      raycaster.setFromCamera(new T.Vector2(u * 2 - 1, 1 - v * 2), ortho);
      const shift = focus.clone().sub(raycaster.ray.at(dist, new T.Vector3()));
      ortho.position.add(shift);
      controls.target.add(shift);
      controls.update();
      render();
    },
    capture(): CameraPose {
      return {
        view: currentView,
        position: camera.position.toArray(),
        target: controls.target.toArray(),
        zoom: camera.zoom,
      };
    },
    restore(pose: CameraPose) {
      project(pose.view);
      camera.position.fromArray(pose.position);
      controls.target.fromArray(pose.target);
      camera.zoom = pose.zoom;
      camera.updateProjectionMatrix();
      controls.update();
      render();
    },
    setMode(mode: Mode) {
      if (mode !== 'select') setBuildMode(false);
      activeMode = mode;
      syncLeftButton();
    },
    showParts(hidden: ReadonlySet<PartId>, selected: SceneId) {
      if (voxels) return;
      let dirty = false;
      for (const [id, mesh] of model.meshes) {
        const visible = !hidden.has(id);
        if (mesh.visible !== visible) dirty = true;
        mesh.visible = visible;
      }
      if (dirty) renderer.shadowMap.needsUpdate = true;
      outline.visible = selected !== 'scene' && !hidden.has(selected);
      outline.box.copy(model.bounds.get(selected)!).expandByScalar(0.06);
      render();
    },
    focus(id: SceneId) {
      build.cancel();
      flight.stop();
      const box = voxels
        ? maskSummary?.bounds
          ? voxels.rangeBox(...maskSummary.bounds)
          : range
            ? frameBox.box
            : block
              ? voxels.cellBox(block)
              : voxels.box
        : model.bounds.get(id)!;
      const offset = camera.position.clone().sub(controls.target);
      box.getCenter(controls.target);
      const diameter = box.getSize(new T.Vector3()).length();
      if (camera instanceof T.PerspectiveCamera) {
        const angle = Math.atan(
          Math.tan(T.MathUtils.degToRad(camera.fov / 2)) * Math.min(camera.aspect, 1),
        );
        offset.setLength((diameter * 0.55) / Math.sin(angle));
      } else {
        camera.zoom = T.MathUtils.clamp(
          (Math.min(camera.top, camera.right) * 1.75) / diameter,
          0.5,
          controls.maxZoom,
        );
      }
      camera.position.copy(controls.target).add(offset);
      camera.updateProjectionMatrix();
      controls.update();
      render();
    },
    showGrid(enabled: boolean) {
      gridEnabled = enabled;
      grid.visible = enabled && !voxels?.workplane;
      if (voxels?.workplane) voxels.workplane.grid.visible = enabled;
      render();
    },
    setDisplay(mode: Display) {
      display = mode;
      voxels?.display(mode);
      flat.wireframe = mode === 'wire';
      model.meshes.forEach((mesh) => {
        mesh.material = mode === 'lit' ? model.material : flat;
      });
      ground.visible = mode === 'lit' && !voxels?.workplane;
      render();
    },
    dispose() {
      submission.dispose();
      fallbackMenu.close();
      inputLifetime.abort();
      smart.cancel();
      annotation.dispose();
      groupPreview.dispose();
      removeSkyline();
      clearHorizon();
      build.dispose();
      if (timer !== undefined) clearTimeout(timer);
      voxels?.dispose();
      voxelMaterials.dispose();
      horizonMaterial.dispose();
      flight.dispose();
      canvas.removeEventListener('pointerdown', startPick);
      canvas.removeEventListener('pointerdown', terrainDown, true);
      canvas.removeEventListener('pointermove', terrainHover);
      canvas.removeEventListener('pointerup', terrainUp, true);
      canvas.removeEventListener('lostpointercapture', terrainUp);
      canvas.removeEventListener('pointerdown', corner, true);
      canvas.removeEventListener('pointermove', extend);
      canvas.removeEventListener('pointerup', finish, true);
      canvas.removeEventListener('lostpointercapture', finish);
      lockedBox.dispose();
      aimed.dispose();
      outerRing.geometry.dispose();
      outerRing.material.dispose();
      innerRing.geometry.dispose();
      innerRing.material.dispose();
      dragLineGeo.dispose();
      dragLineMat.dispose();
      feedback.cancel();
      earthwork.dispose();
      handles.dispose();
      window.removeEventListener('blur', cancelSelectionDrag);
      canvas.removeEventListener('pointercancel', finish, true);
      mask.dispose();
      dash.geometry.dispose();
      dashMat.dispose();
      frameBox.dispose();
      fillBox.geometry.dispose();
      fillBox.material.dispose();
      canvas.removeEventListener('pointerup', pick);
      sizes.disconnect();
      controls.removeEventListener('change', render);
      controls.dispose();
      outline.dispose();
      flat.dispose();
      model.dispose();
      grid.dispose();
      ground.geometry.dispose();
      ground.material.dispose();
      sun.shadow.dispose();
      renderer.dispose();
    },
  };
}
export * from './capture';
