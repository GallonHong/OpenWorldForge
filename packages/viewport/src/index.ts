import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createStudy } from './study';

export type View = 'iso' | 'front' | 'top';

export function createViewport(canvas: HTMLCanvasElement) {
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
  scene.add(sky, sun, model, grid, ground);

  const render = () => renderer.render(scene, camera);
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
    setView,
    showGrid(enabled: boolean) {
      grid.visible = enabled;
      render();
    },
    setWireframe(enabled: boolean) {
      model.material.wireframe = enabled;
      render();
    },
    dispose() {
      sizes.disconnect();
      controls.removeEventListener('change', render);
      controls.dispose();
      model.geometry.dispose();
      model.material.dispose();
      model.dispose();
      grid.dispose();
      ground.geometry.dispose();
      ground.material.dispose();
      sun.shadow.dispose();
      renderer.dispose();
    },
  };
}
