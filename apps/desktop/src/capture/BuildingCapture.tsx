import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Aperture, Camera, Layers, Scissors } from 'lucide-react';
import { Select, ToolButton } from '@owf/ui';
import {
  exportElevations,
  captureSnapshot,
  paintCapture,
  renderCapture,
  resolvePixel,
  type CaptureBlock,
  type CaptureView,
  type CaptureLayer,
  type CaptureSlice,
} from '@owf/viewport';
import './capture.css';

const views: Record<CaptureView, string> = {
  front: '正视 +Z',
  right: '右视 +X',
  back: '后视 −Z',
  left: '左视 −X',
  top: '俯视 +Y',
  bottom: '仰视 −Y',
};
const layers: Record<CaptureLayer, string> = {
  color: '示意色',
  white: '白模',
  depth: '深度',
  id: '编号',
};
type Props = { blocks: readonly CaptureBlock[]; name: string };
type Source = ReturnType<typeof captureSnapshot>;
type FileLink = { filename: string; blob: Blob; label: string };

function Download({ blob, filename, label }: FileLink) {
  const ref = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    const url = URL.createObjectURL(blob);
    ref.current!.href = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return (
    <a ref={ref} download={filename}>
      {label}
    </a>
  );
}

function Exports({ source, name, slice }: { source: Source; name: string; slice?: CaptureSlice }) {
  const [files, setFiles] = useState<FileLink[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  async function prepare() {
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError('');
    try {
      const { images, manifest } = await exportElevations(source, name, {
        slice,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      setFiles([
        ...images.map(({ filename, blob, view }) => ({ filename, blob, label: views[view] })),
        {
          filename: 'manifest-' + manifest.runId + '.json',
          blob: new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }),
          label: '统计清单 JSON',
        },
      ]);
    } catch (e) {
      if (!request.signal.aborted) setError(String(e));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="capture-tools">
      <ToolButton
        icon={Camera}
        label={busy ? '正在生成…' : slice ? '生成剖面四视图' : '生成四视图'}
        disabled={busy}
        onClick={prepare}
      />
      {files.map((file) => (
        <Download key={file.filename} {...file} />
      ))}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

function Studio({ name, source }: { name: string; source: Source }) {
  const [view, setView] = useState<CaptureView>('front');
  const [layer, setLayer] = useState<CaptureLayer>('color');
  const [cut, setCut] = useState<'none' | 'X' | 'Y' | 'Z'>('none');
  const [level, setLevel] = useState(0);
  const axis = Math.max(0, 'XYZ'.indexOf(cut)) as 0 | 1 | 2;
  const slice = cut === 'none' ? undefined : { axis, min: level, max: level };
  const frame = useMemo(() => renderCapture(source, view, { slice }), [source, view, cut, level]);
  const [selection, select] = useState<{ frameId: string; x: number; y: number }>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const { size, frameId } = frame.camera;
  useLayoutEffect(() => paintCapture(canvas.current!, frame, layer, true), [frame, layer]);
  const point = selection?.frameId === frameId ? selection : null;
  const hit = point && resolvePixel(source, frame, point.frameId, point.x, point.y);
  return (
    <section className="owf-capture" aria-label="单栋摄影棚">
      <div className="capture-tools">
        <Select label="拍摄方向" icon={Aperture} options={views} value={view} onChange={setView} />
        <Select
          label="摄影棚图层"
          icon={Layers}
          options={layers}
          value={layer}
          onChange={setLayer}
        />
        <Select
          label="剖面轴"
          icon={Scissors}
          options={{ none: '完整建筑', X: 'X 剖面', Y: 'Y 剖面', Z: 'Z 剖面' }}
          value={cut}
          onChange={(next) => {
            const i = 'XYZ'.indexOf(next);
            setLevel(i < 0 ? 0 : Math.floor((source.min[i]! + source.max[i]!) / 2));
            setCut(next);
          }}
        />
        {slice && (
          <label>
            {cut} = {level}
            <input
              aria-label="剖面位置"
              type="range"
              min={source.min[axis]}
              max={source.max[axis]}
              value={level}
              onChange={(e) => setLevel(Number(e.target.value))}
            />
          </label>
        )}
      </div>
      <div className="capture-image">
        <canvas
          ref={canvas}
          aria-label={name + ' · ' + views[view]}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const x = Math.floor(((event.clientX - rect.left) * size) / rect.width);
            const y = Math.floor(((event.clientY - rect.top) * size) / rect.height);
            if (x >= 0 && x < size && y >= 0 && y < size) select({ x, y, frameId });
          }}
        />
        {point && (
          <i
            style={{
              left: ((point.x + 0.5) / size) * 100 + '%',
              top: ((point.y + 0.5) / size) * 100 + '%',
            }}
          />
        )}
      </div>
      <output aria-live="polite">
        {!point ? (
          '点击画面查看方块坐标、页和命中面'
        ) : !hit ? (
          '该像素没有可见表面，遮挡或缺失处未知'
        ) : (
          <>
            #{hit.id} · {hit.stateName} · XYZ ({hit.at.join(', ')}) · 页 ({hit.page.join(', ')}) ·{' '}
            {['−X', '+X', '−Y', '+Y', '−Z', '+Z'][hit.face]} 面 · 深度 {hit.depth}
            {hit.transparent ? ' · 最近透明层' : ''}
            {hit.edge ? ' · 边缘请复核' : ''}
          </>
        )}
      </output>
      <div>
        {source.size.join(' × ')} 格 · {source.cells.length.toLocaleString()} 个方块 ·{' '}
        {source.materials.length} 种状态{slice ? ' · 剖面 ' + frame.included + ' 格' : ''}
      </div>
      <Exports key={name + '-' + cut + '-' + level} source={source} name={name} slice={slice} />
      <small>
        1024 × 1024 透明 PNG · 采用示意色与简化模型，未加载资源包。以 +Z
        为正面，朝向待确认。点选取最近面，包括玻璃。
      </small>
    </section>
  );
}

export function BuildingCapture({ blocks, name }: Props) {
  const result = useMemo(() => {
    try {
      return captureSnapshot(blocks);
    } catch (e) {
      return String(e);
    }
  }, [blocks]);
  return typeof result === 'string' ? (
    <span role="alert">{result}</span>
  ) : (
    <Studio key={result.revision} name={name} source={result} />
  );
}
