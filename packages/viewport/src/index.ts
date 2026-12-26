import * as T from 'three';
import type { LodStats } from './lod';
import { horizonMesh, type HorizonTile } from './horizon';
export type { HorizonTile } from './horizon';
export type { LodStats } from './lod';
import type { Workplane } from './workplane';
export type { Workplane } from './workplane';
import { maskOverlay } from './mask-overlay';
import type { SelectionGesture, MaskSummary } from '@owf/client';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createStudy, type SceneId, type PartId } from './study';
import { attachFlight } from './flight';
import { attachBuild, type BuildEvents } from './build-stroke';
export type { BuildStroke, BuildEvents } from './build-stroke';
import type { VoxelPreview, Selection, XYZ } from '@owf/client';
import type { PackSource } from '@owf/client';
export type { TextureReport } from './textures';
export {
  catalogThumbnail,
  thumbnailFaces,
  cubeThumbnailFaces,
  cubeSides,
} from './catalog-thumbnail';
import { buildVoxels, type BlockHit } from './voxels';
export { blockColor, type BlockHit } from './voxels';
export { speeds } from './flight';
export { partIds, type PartId, type SceneId, type PartInfo } from './study';

export type View = 'iso' | 'front' | 'top' | 'side' | 'perspective';
export type CameraPose = {
  view: View;
  position: [number, number, number];
  target: [number, number, number];
  zoom: number;
};
export type Mode = 'select' | 'pan' | 'zoom';
export type Display = 'lit' | 'unlit' | 'wire';
export type TerrainBrushConfig = {
  tool: 'raise' | 'lower' | 'flatten' | 'smooth';
  radius: number;
  strength: number;
  falloff: 'linear' | 'smooth';
};
export type TerrainStrokeEvent = {
  start: [number, number];
  end: [number, number];
  hitY: number;
};

type Options = BuildEvents & {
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
};

export function createViewport(canvas: HTMLCanvasElement, options: Options) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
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
  let voxels: ReturnType<typeof buildVoxels> | undefined;
  let horizon: ReturnType<typeof horizonMesh> | undefined;
  function clearHorizon() {
    if (!horizon) return;
    scene.remove(horizon);
    horizon.geometry.dispose();
    horizon.material.dispose();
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
  scene.add(frameBox, fillBox, lockedBox);
  const mask = maskOverlay(scene);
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
  const dragLineGeo = new T.BufferGeometry().setFromPoints([
    new T.Vector3(0, 0, 0),
    new T.Vector3(0, 0, 0),
  ]);
  const dragLineMat = new T.LineBasicMaterial({
    color: 0xfacc15,
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  });
  const dragLine = new T.Line(dragLineGeo, dragLineMat);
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
    outerRing.scale.setScalar(Math.max(0.5, terrainBrush.radius));
    innerRing.scale.setScalar(
      Math.max(0.25, terrainBrush.radius * Math.max(0.25, 1 - terrainBrush.strength * 0.55)),
    );
    (outerRing.material as T.LineBasicMaterial).color.setHex(brushColors[terrainBrush.tool]);
  }
  function terrainHover(e: PointerEvent) {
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
      const posAttr = dragLineGeo.getAttribute('position') as T.BufferAttribute;
      posAttr.setXYZ(0, brushStartScene.x, brushStartScene.y, brushStartScene.z);
      posAttr.setXYZ(1, pt.scene.x, pt.scene.y, pt.scene.z);
      posAttr.needsUpdate = true;
      dragLine.visible = true;
    }
    render();
  }
  function terrainDown(e: PointerEvent) {
    if (!terrainBrush || !voxels || previewing || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    down = null;
    const pt = pickTerrainPoint(e);
    if (!pt) return;
    brushDragging = e.pointerId;
    brushStartWorld = pt.world;
    brushStartScene = pt.scene.clone();
    brushStartY = pt.hitY;
    canvas.setPointerCapture(e.pointerId);
    updateBrushGizmo(pt.scene);
    const posAttr = dragLineGeo.getAttribute('position') as T.BufferAttribute;
    posAttr.setXYZ(0, pt.scene.x, pt.scene.y, pt.scene.z);
    posAttr.setXYZ(1, pt.scene.x, pt.scene.y, pt.scene.z);
    posAttr.needsUpdate = true;
    dragLine.visible = true;
    render();
  }
  function terrainUp(e: PointerEvent) {
    if (brushDragging !== e.pointerId) return;
    const sWorld = brushStartWorld;
    const hitY = brushStartY;
    brushDragging = undefined;
    brushStartWorld = null;
    brushStartScene = null;
    dragLine.visible = false;
    if (e.type === 'pointerup' && sWorld && terrainBrush && !previewing) {
      const pt = pickTerrainPoint(e);
      const endWorld = pt ? pt.world : sWorld;
      options.onTerrainStroke?.({ start: sWorld, end: endWorld, hitY });
    }
    render();
  }
  function syncLeftButton() {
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
    down =
      e.button === 0 && controls.mouseButtons.LEFT === T.MOUSE.ROTATE
        ? { x: e.clientX, y: e.clientY }
        : null;
  }
  function pick(e: PointerEvent) {
    const origin = down;
    down = null;
    if (previewing || !origin || Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 4) return;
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
  function cast(e: Pick<PointerEvent, 'clientX' | 'clientY'>) {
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
    if (build.enabled) return;
    const extendSelection =
      e.shiftKey && (block || range) && controls.mouseButtons.LEFT === T.MOUSE.ROTATE;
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
        : e.shiftKey && previous
          ? 'adjust'
          : modeWhenBoxing;
    savedRange = range;
    dragHit = target.hit;
    start = gesture === 'adjust' && previous ? previous : target.at;
    dragging = e.pointerId;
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
    if (e.type !== 'pointerup') {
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
  window.addEventListener('blur', cancelSelectionDrag);
  canvas.addEventListener('pointercancel', finish, true);
  canvas.addEventListener('pointerdown', terrainDown, true);
  canvas.addEventListener('pointermove', terrainHover);
  canvas.addEventListener('pointerup', terrainUp, true);
  canvas.addEventListener('lostpointercapture', terrainUp);
  canvas.addEventListener('pointerdown', corner, true);
  canvas.addEventListener('pointermove', extend);
  canvas.addEventListener('pointerup', finish, true);
  canvas.addEventListener('lostpointercapture', finish);
  canvas.addEventListener('pointerdown', startPick);
  canvas.addEventListener('pointerup', pick);

  const axes = [new T.Vector3(1, 0, 0), new T.Vector3(0, 1, 0), new T.Vector3(0, 0, 1)];
  let lodEnabled = true;
  const noWorld: LodStats = { total: 0, simplified: 0, fullTriangles: 0, visibleTriangles: 0 };
  let lodStats = noWorld;
  const invalidateShadows = () => {
    renderer.shadowMap.needsUpdate = true;
  };
  const render = () => {
    camera.updateMatrixWorld();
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
    renderer.render(scene, camera);
    options.onRotate(
      axes.map((axis) => axis.clone().transformDirection(camera.matrixWorldInverse)),
    );
  };
  const forward = new T.Vector3();
  let orbitDistance = 1;
  let flying = false;
  const flight = attachFlight(canvas, perspective, {
    available: () => camera === perspective,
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
    world: () => (flying || previewing || terrainBrush || boxing ? undefined : voxels),
  });
  function syncMiddleButton() {
    controls.mouseButtons.MIDDLE =
      build.enabled || camera === perspective ? T.MOUSE.PAN : T.MOUSE.DOLLY;
  }
  function setBuildMode(enabled: boolean) {
    if (enabled) {
      cancelSelectionDrag();
      down = null;
      boxing = false;
      terrainBrush = null;
      if (brushDragging !== undefined && canvas.hasPointerCapture(brushDragging))
        canvas.releasePointerCapture(brushDragging);
      brushDragging = undefined;
      brushStartScene = brushStartWorld = null;
      terrainGizmo.visible = dragLine.visible = false;
      syncLeftButton();
    }
    build.setEnabled(enabled);
    syncMiddleButton();
  }
  function project(view: View) {
    build.cancel();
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
    render();
  }
  setView('iso');
  resize();
  controls.addEventListener('change', render);
  const sizes = new ResizeObserver(resize);
  sizes.observe(canvas);
  return {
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
      if (!cast({ clientX, clientY })) return null;
      return voxels.pick(raycaster);
    },
    pickWorkplaneAt(clientX: number, clientY: number): XYZ | null {
      if (!voxels?.workplane || previewing || !cast({ clientX, clientY })) return null;
      const target = voxels.target(raycaster);
      return target && !target.hit ? target.at : null;
    },
    cancelSelectionDrag,
    setBuildMode,
    cancelBuildStroke: build.cancel,
    setBoxMode(value: boolean, mode: SelectionGesture = 'replace') {
      if (value) setBuildMode(false);
      if (!value) cancelSelectionDrag();
      modeWhenBoxing = mode;
      boxing = value;
    },
    setTerrainBrush(config: TerrainBrushConfig | null) {
      if (config) setBuildMode(false);
      terrainBrush = config;
      if (!config) {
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
      build.cancel();
      cancelSelectionDrag();
      down = null;
      const next = world
        ? buildVoxels(world, render, preserve === true ? voxels?.anchor : undefined, plane)
        : undefined;
      clearHorizon();
      if (voxels && next && preserve === 'rebase') {
        // A streamed window can have a different local origin. Keep the orbit
        // centre and eye in world space, including while right-button flying.
        const shift = voxels.anchor.clone().sub(next.anchor);
        camera.position.add(shift);
        controls.target.add(shift);
        range = null;
        maskSummary = null;
        mask.draw(null);
      }
      if (voxels) {
        scene.remove(voxels.group);
        voxels.dispose();
      }
      voxels = next;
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
    setHorizon(tiles: readonly HorizonTile[]) {
      if (!horizon && !tiles.length) return;
      clearHorizon();
      if (voxels && tiles.length) {
        horizon = horizonMesh(tiles, voxels.anchor);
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
      clearHorizon();
      build.dispose();
      voxels?.dispose();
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
      outerRing.geometry.dispose();
      outerRing.material.dispose();
      innerRing.geometry.dispose();
      innerRing.material.dispose();
      dragLineGeo.dispose();
      dragLineMat.dispose();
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
