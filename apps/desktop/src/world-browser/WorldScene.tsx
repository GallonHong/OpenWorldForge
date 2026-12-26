import { useLayoutEffect, useRef, useState } from 'react';
import { createViewport, type BlockHit, type View } from '@owf/viewport';
import type { VoxelPreview, XYZ } from '@owf/client';
import { locateWorldCoord } from '../../../../packages/client/src/world-browser';
import type { BrowserView } from '../../../../packages/client/src/world-browser/desktop';

import type { ExtractionControls } from './WorldExtraction';
type Viewer = ReturnType<typeof createViewport>;
function align(
  viewer: Viewer,
  world: VoxelPreview,
  [x, z]: [number, number],
  top: number | undefined,
  view: View,
) {
  viewer.setView(view);
  const pose = viewer.capture();
  // buildVoxels centers X/Z and takes the minimum Y as its local floor.
  const target: XYZ = [
    x - (world.min[0] + world.max[0]) / 2,
    top !== undefined && top !== -2147483648 ? top + 1 - world.min[1] : pose.target[1],
    z - (world.min[2] + world.max[2]) / 2,
  ];
  const position = pose.position.map((n, i) => n + target[i]! - pose.target[i]!) as XYZ;
  viewer.restore({ ...pose, position, target });
}

export function WorldScene({
  view,
  busy,
  extraction,
}: {
  view: BrowserView;
  busy: boolean;
  extraction?: ExtractionControls;
}) {
  const current = useRef(extraction);
  current.current = extraction;
  const ref = useRef<HTMLCanvasElement>(null);
  const editor = useRef<Viewer | null>(null);
  const [hit, setHit] = useState<BlockHit | null>(null);
  const [failure, setFailure] = useState('');
  const [ready, setReady] = useState<BrowserView>();
  const { center, preview, tiles } = view;
  const { chunkX, chunkZ } = locateWorldCoord(...center);
  const tile = tiles.find((t) => t.chunkX === chunkX && t.chunkZ === chunkZ);
  const top = tile?.top[center[0] - chunkX * 16 + 16 * (center[1] - chunkZ * 16)];
  const selectView = (kind: View) => {
    if (editor.current && preview) align(editor.current, preview, center, top, kind);
  };
  useLayoutEffect(() => {
    const canvas = ref.current!;
    try {
      const noop = () => {};
      const viewer = createViewport(canvas, {
        onBlock: setHit,
        onSelection: (box, gesture) => {
          if (box && current.current?.selection)
            current.current.draw([box.min, box.max], gesture === 'subtract');
        },
        onPick: noop,
        onFlight: noop,
        onRotate: noop,
        onSpeed: noop,
      });
      editor.current = viewer;
      viewer.showGrid(false);
      viewer.setDisplay('unlit');
      return () => {
        editor.current = null;
        viewer.dispose();
      };
    } catch (e) {
      setFailure('无法启动三维视口：' + String(e));
    }
  }, []);
  useLayoutEffect(() => {
    const viewer = editor.current,
      canvas = ref.current;
    if (!viewer || !canvas || !preview) return;
    try {
      setFailure('');
      viewer.loadWorld(preview);
      align(viewer, preview, center, top, 'top');
      const rect = canvas.getBoundingClientRect();
      const actual = viewer.pickBlockAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (actual) viewer.setSelection(null, null, actual);
      setHit(actual);
      setReady(view);
    } catch (e) {
      setFailure('无法显示当前窗口：' + String(e));
    }
  }, [view, preview, center, top]);
  useLayoutEffect(() => {
    const viewer = editor.current;
    if (!viewer) return;
    const bounds = extraction?.selection?.bounds;
    viewer.setBoxMode(!!bounds && !busy, extraction?.cutting ? 'subtract' : 'replace');
    viewer.setSelection(bounds ? { min: bounds[0], max: bounds[1] } : null);
  }, [view, busy, extraction?.cutting, extraction?.selection]);
  const material = hit && preview?.palette[hit.state];
  return (
    <div className="wb-stage">
      <canvas
        tabIndex={0}
        ref={ref}
        aria-label="只读世界三维视口"
        data-ready={ready === view && !busy && !failure}
        data-center={center.join(',')}
      />
      {failure && (
        <div className="wb-error" role="alert">
          {failure}
        </div>
      )}
      <div className="wb-scene-tools wb-row">
        <button onClick={() => selectView('top')}>俯视</button>
        <button onClick={() => selectView('iso')}>等轴</button>
        <button onClick={() => selectView('perspective')}>透视</button>
        <span data-world-pick="" aria-live="polite">
          {hit && material
            ? `X ${hit.at[0]} · Y ${hit.at[1]} · Z ${hit.at[2]}　${material.id}`
            : '未命中方块 · 点击地表查看坐标'}
        </span>
      </div>
    </div>
  );
}
