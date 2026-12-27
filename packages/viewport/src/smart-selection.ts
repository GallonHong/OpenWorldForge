import * as T from 'three';
import type { XYZ } from '@owf/client';
import type { buildVoxels } from './voxels';
export interface SmartSelection {
  mode: 'click' | 'visible' | 'volume';
  onPick: (at: XYZ, subtract: boolean) => void;
  onSelect: (cells: XYZ[], subtract: boolean) => void;
  onBox: (bounds: [XYZ, XYZ], subtract: boolean) => void;
  onError?: (message: string) => void;
}
type World = ReturnType<typeof buildVoxels>;
type Camera = T.PerspectiveCamera | T.OrthographicCamera;
type XY = { clientX: number; clientY: number };
const maxCells = 65536;
// Pages are local 16³ cubes. Encode XYZ in the low 12 bits and the draw
// batch in the next 12. Alpha separates a real hit at (0,0,0) from no hit.
export function decodeSelection(pixels: Uint8Array, surfaces: readonly { at: XYZ }[]) {
  const found = new Map<string, XYZ>();
  const visited = new Set<number>();
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue;
    const code = pixels[i]! | (pixels[i + 1]! << 8) | (pixels[i + 2]! << 16);
    if (visited.has(code)) continue;
    visited.add(code);
    const page = surfaces[code >> 12]?.at;
    if (!page) throw Error('视口数据已变化，请重新框选。');
    const cell: XYZ = [
      page[0] * 16 + (code & 15),
      page[1] * 16 + ((code >> 4) & 15),
      page[2] * 16 + ((code >> 8) & 15),
    ];
    found.set(cell.join(','), cell);
    if (found.size > maxCells) throw Error('可见面超过 65,536 格，请缩小选框。');
  }
  return [...found.values()];
}
export function visibleCells(
  renderer: T.WebGLRenderer,
  camera: Camera,
  world: World,
  a: XY,
  b: XY,
) {
  const rect = renderer.domElement.getBoundingClientRect();
  const buffer = renderer.getDrawingBufferSize(new T.Vector2());
  const bound = (v: number, max: number) => Math.min(max, Math.max(0, v));
  const x = (i: number) => bound(((i - rect.left) / rect.width) * buffer.x, buffer.x);
  const y = (i: number) => bound(((i - rect.top) / rect.height) * buffer.y, buffer.y);
  const left = Math.floor(x(Math.min(a.clientX, b.clientX))),
    top = Math.floor(y(Math.min(a.clientY, b.clientY)));
  const w = Math.ceil(x(Math.max(a.clientX, b.clientX))) - left,
    h = Math.ceil(y(Math.max(a.clientY, b.clientY))) - top;
  if (w <= 0 || h <= 0) return [];
  if (w * h > 8388608 || world.selectionSurfaces.length > 4096)
    throw Error('选框分辨率过高，请缩小范围。');
  const offscreen = camera.clone();
  offscreen.setViewOffset(buffer.x, buffer.y, left, top, w, h);
  const pass = new T.Scene();
  const target = new T.WebGLRenderTarget(w, h, {
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
  });
  const material = new T.ShaderMaterial({
    uniforms: { batch: { value: 0 } },
    vertexShader: `varying vec3 cell;
      void main(){cell=position-normal*0.0005;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader: `varying vec3 cell; uniform float batch;
      void main(){vec3 p=clamp(floor(cell),0.0,15.0);
        gl_FragColor=vec4((p.x+16.0*p.y)/255.0,(p.z+16.0*mod(batch,16.0))/255.0,floor(batch/16.0)/255.0,1.0);}`,
  });
  const glass = material.clone();
  glass.side = T.DoubleSide;
  const old = renderer.getRenderTarget(),
    alpha = renderer.getClearAlpha(),
    clear = renderer.getClearColor(new T.Color());
  try {
    world.selectionSurfaces.forEach(({ geometry, position, blend }, i) => {
      const mat = blend ? glass : material;
      const mesh = new T.Mesh(geometry, mat);
      mesh.position.copy(position);
      mesh.onBeforeRender = () => {
        mat.uniforms.batch!.value = i;
        mat.uniformsNeedUpdate = true;
      };
      pass.add(mesh);
    });
    renderer.setRenderTarget(target);
    renderer.setClearColor(0, 0);
    renderer.render(pass, offscreen);
    const data = new Uint8Array(w * h * 4);
    renderer.readRenderTargetPixels(target, 0, 0, w, h, data);
    return decodeSelection(data, world.selectionSurfaces);
  } finally {
    renderer.setRenderTarget(old);
    renderer.setClearColor(clear, alpha);
    target.dispose();
    material.dispose();
    glass.dispose();
    pass.clear();
  }
}

// An independent overlay also works on merged quads. It never joins picking.
export function smartMask(scene: T.Scene) {
  const geo = new T.BoxGeometry(1.014, 1.014, 1.014);
  const mat = new T.MeshBasicMaterial({ transparent: true, opacity: 0.62, depthWrite: false });
  let mesh: T.InstancedMesh | undefined;
  let cells: ReadonlyMap<string, number> | null = null;
  function show(value: typeof cells, world?: World) {
    cells = value;
    if (mesh) {
      scene.remove(mesh);
      mesh.dispose();
      mesh = undefined;
    }
    if (!world || !cells?.size) return;
    mesh = new T.InstancedMesh(geo, mat, cells.size);
    const matrix = new T.Matrix4(),
      color = new T.Color();
    let count = 0;
    for (const [key, hex] of cells) {
      const at = key.split(',').map(Number);
      if (at.length !== 3 || !at.every(Number.isInteger)) continue;
      const [x, y, z] = at as XYZ;
      mesh.setMatrixAt(
        count,
        matrix.makeTranslation(
          x + 0.5 - world.anchor.x,
          y + 0.5 - world.anchor.y,
          z + 0.5 - world.anchor.z,
        ),
      );
      mesh.setColorAt(count++, color.setHex(hex));
    }
    mesh.count = count;
    mesh.renderOrder = 7;
    scene.add(mesh);
  }
  return {
    show,
    move(delta: XYZ) {
      mesh?.position.fromArray(delta);
    },
    refresh(world?: World) {
      show(cells, world);
    },
    dispose() {
      show(null);
      geo.dispose();
      mat.dispose();
    },
  };
}
export function selectionTool(
  canvas: HTMLCanvasElement,
  options: {
    pick: (p: XY) => XYZ | undefined;
    visible: (a: XY, b: XY) => XYZ[];
    enabled: () => boolean;
    aiming: () => boolean;
  },
) {
  let config: SmartSelection | null = null;
  let start:
    (XY & { id: number; mode: SmartSelection['mode']; at?: XYZ; moved?: boolean }) | undefined;
  let frame: HTMLDivElement | undefined;
  function cancel() {
    if (!start) return false;
    const id = start.id;
    start = undefined;
    frame?.remove();
    frame = undefined;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    return true;
  }
  function down(e: PointerEvent) {
    if (!config || e.button !== 0 || !e.isPrimary || !options.enabled()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.buttons !== 1) return;
    const at = options.pick(e);
    start = { id: e.pointerId, clientX: e.clientX, clientY: e.clientY, at, mode: config.mode };
    canvas.focus({ preventScroll: true });
    if ((canvas.ownerDocument ?? document).pointerLockElement !== canvas)
      canvas.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!start || start.id !== e.pointerId) return;
    if (e.buttons !== 1) {
      cancel();
      return;
    }
    start.moved ||= Math.hypot(start.clientX - e.clientX, start.clientY - e.clientY) > 4;
    if (
      start.mode === 'click' ||
      options.aiming() ||
      !(canvas.ownerDocument ?? document).createElement
    )
      return;
    if (!frame) {
      frame = (canvas.ownerDocument ?? document).createElement('div');
      frame.style.cssText =
        'position:fixed;z-index:65;pointer-events:none;box-sizing:border-box;border:1px solid #55caff;background:#50abff29';
      (canvas.closest('dialog') ?? (canvas.ownerDocument ?? document).body).append(frame);
    }
    const r = canvas.getBoundingClientRect();
    const x = T.MathUtils.clamp(e.clientX, r.left, r.right),
      y = T.MathUtils.clamp(e.clientY, r.top, r.bottom);
    Object.assign(frame.style, {
      left: Math.min(x, start.clientX) + 'px',
      top: Math.min(y, start.clientY) + 'px',
      width: Math.abs(start.clientX - x) + 'px',
      height: Math.abs(start.clientY - y) + 'px',
    });
  }
  function end(e: PointerEvent) {
    if (!start || start.id !== e.pointerId) return;
    e.stopImmediatePropagation();
    const s = start;
    cancel();
    if (!config || !options.enabled() || e.type !== 'pointerup' || e.button !== 0 || e.buttons)
      return;
    const at = options.pick(e);
    const near = Math.hypot(s.clientX - e.clientX, s.clientY - e.clientY) <= 4;
    if (near && s.moved && !options.aiming()) return;
    if (options.aiming() || near) {
      if (at) config.onPick(at, false);
      return;
    }
    if (s.mode === 'volume') {
      if (!s.at || !at) {
        config.onError?.('请从方块拖到另一个方块。');
        return;
      }
      const a = s.at;
      config.onBox(
        [a.map((n, i) => Math.min(n, at[i]!)) as XYZ, a.map((n, i) => Math.max(n, at[i]!)) as XYZ],
        false,
      );
    } else if (s.mode === 'visible') {
      try {
        const cells = options.visible(s, e);
        if (cells.length) config.onSelect(cells, false);
        else config.onError?.('框内没有可见方块。');
      } catch (error) {
        config.onError?.(error instanceof Error ? error.message : '可见面框选失败');
      }
    }
  }
  return {
    down,
    move,
    end,
    cancel,
    set(next: SmartSelection | null) {
      if (next?.mode !== config?.mode) cancel();
      config = next;
    },
    get enabled() {
      return !!config;
    },
    subtract(e: PointerEvent) {
      const at = options.pick(e);
      if (at) config?.onPick(at, true);
    },
  };
}
