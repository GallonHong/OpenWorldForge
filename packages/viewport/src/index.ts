import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createStudy, type SceneId, type PartId } from './study';
export { partIds, type PartId, type SceneId, type PartInfo } from './study';

export type View = 'iso' | 'front' | 'top';
export type Mode = 'select' | 'pan' | 'zoom';
export type Display = 'lit' | 'unlit' | 'wire';

type Options = {
  onPick: (id: SceneId) => void;
  onRotate: (directions: { x: number; y: number; z: number }[]) => void;
};

export function createViewport(canvas: HTMLCanvasElement, options: Options) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 260);
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = 0.5;
  controls.maxZoom = 6;
  controls.maxPolarAngle = Math.PI / 2 - 0.035;
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;
  const model = createStudy();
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
  grid.material.transparent = true;
  grid.material.opacity = 0.29;
  grid.position.y = -0.03;
  const ground = new T.Mesh(new T.PlaneGeometry(160, 160), new T.ShadowMaterial({ opacity: 0.34 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.015;
  ground.receiveShadow = true;
  const outline = new T.Box3Helper(new T.Box3(), 0xffb345);
  outline.visible = false;
  const flat = new T.MeshBasicMaterial();
  scene.add(sky, sun, ...model.meshes.values(), grid, ground, outline);
  const raycaster = new T.Raycaster();
  let down: { x: number; y: number } | null = null;
  function startPick(e: PointerEvent) {
    down =
      e.button === 0 && controls.mouseButtons.LEFT === T.MOUSE.ROTATE
        ? { x: e.clientX, y: e.clientY }
        : null;
  }
  function pick(e: PointerEvent) {
    const origin = down;
    down = null;
    if (!origin || Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 4) return;
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const visible = [...model.meshes.values()].filter((mesh) => mesh.visible);
    const hit = raycaster.intersectObjects(visible, false)[0];
    const id = [...model.meshes].find(([, mesh]) => mesh === hit?.object)?.[0];
    options.onPick(id ?? 'scene');
  }
  canvas.addEventListener('pointerdown', startPick);
  canvas.addEventListener('pointerup', pick);

  const axes = [new T.Vector3(1, 0, 0), new T.Vector3(0, 1, 0), new T.Vector3(0, 0, 1)];
  const render = () => {
    renderer.render(scene, camera);
    options.onRotate(
      axes.map((axis) => axis.clone().transformDirection(camera.matrixWorldInverse)),
    );
  };
  function setView(view: View) {
    controls.target.set(0, 4.6, 0);
    const offset = { iso: [25, 19, 36], front: [0, 0.04, 45], top: [0, 45, 0.001] } as const;
    camera.position.fromArray(offset[view]).add(controls.target);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.update();
    render();
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const aspect = w / h;
    const half = Math.max(13.4, 16.6 / aspect);
    camera.left = -half * aspect;
    camera.right = half * aspect;
    camera.top = half;
    camera.bottom = -half;
    camera.updateProjectionMatrix();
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
    setView,
    setMode(mode: Mode) {
      controls.mouseButtons.LEFT = {
        select: T.MOUSE.ROTATE,
        pan: T.MOUSE.PAN,
        zoom: T.MOUSE.DOLLY,
      }[mode];
    },
    showParts(hidden: ReadonlySet<PartId>, selected: SceneId) {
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
      const box = model.bounds.get(id)!;
      const offset = camera.position.clone().sub(controls.target);
      box.getCenter(controls.target);
      camera.position.copy(controls.target).add(offset);
      const diameter = box.getSize(new T.Vector3()).length();
      camera.zoom = T.MathUtils.clamp(
        (Math.min(camera.top, camera.right) * 1.75) / diameter,
        0.5,
        6,
      );
      camera.updateProjectionMatrix();
      controls.update();
      render();
    },
    showGrid(enabled: boolean) {
      grid.visible = enabled;
      render();
    },
    setDisplay(mode: Display) {
      flat.wireframe = mode === 'wire';
      model.meshes.forEach((mesh) => {
        mesh.material = mode === 'lit' ? model.material : flat;
      });
      ground.visible = mode === 'lit';
      render();
    },
    dispose() {
      canvas.removeEventListener('pointerdown', startPick);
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
