import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type CSSProperties,
} from 'react';
import {
  CaptureMaterials,
  captureSnapshot,
  renderCapture,
  renderMaterialCapture,
  resolvePixel,
  type CaptureView,
  type CaptureFrame,
} from '@owf/viewport';
import { ArtworkPacks } from '../BlockArtwork';
import { materialLabel } from './preview-materials';
import type { XYZ } from '@owf/client';
import { Select, ToolButton } from '@owf/ui';
import { Box, Layers, ZoomIn, ZoomOut, Crosshair, Scan, Eye } from 'lucide-react';
import { brushTint, type BrushInput } from '../../../../packages/client/src/extraction/benchmark';
import { slot } from '../../../../packages/client/src/extraction';
import type { SmartJob, SmartCandidate } from './SmartJob';

const views: Record<CaptureView, string> = {
  top: '俯视 +Y',
  front: '正视 +Z',
  right: '右视 +X',
  back: '后视 −Z',
  left: '左视 −X',
  bottom: '仰视 −Y',
};
const tones = [
  [85, 179, 231],
  [111, 203, 157],
  [206, 157, 246],
  [233, 176, 112],
  [223, 129, 152],
  [147, 164, 243],
];
export const chip = (i: number) => 'rgb(' + tones[i % tones.length]!.join(',') + ')';

type Props = {
  job: SmartJob;
  paint?: BrushInput;
  candidates: SmartCandidate[];
  active?: SmartCandidate;
  selected: number[];
  setPoints: (points: number[]) => void;
  mark: (id?: string) => void;
  highlighted?: string;
  onSelect: (id: string) => void;
  disabled: boolean;
};
type Pixel = { x: number; y: number };
type Gesture = { id: number; from: Pixel; to: Pixel; frameId: string };
export function SmartSurface({
  job,
  candidates,
  active,
  selected,
  setPoints,
  mark,
  highlighted,
  onSelect,
  paint,
  disabled,
}: Props) {
  const { src, blocks } = job;
  const [view, setView] = useState<CaptureView>('top');
  const [layer, setLayer] = useState<number>();
  const [zoom, setZoom] = useState(1);
  const [isolate, setIsolate] = useState(false);
  const [natural, setNatural] = useState(false);
  const [cursor, setCursor] = useState<Pixel>();
  const [drag, setDrag] = useState<Gesture>();
  const [message, setMessage] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const isolated = isolate ? active : undefined;
  const source = useMemo(() => {
    const base = captureSnapshot(isolated ? job.group(isolated) : blocks);
    // Keep the selected source window, including its empty margins, in all projections.
    const max = src.size.map((v, i) => src.min[i]! + v - 1) as XYZ;
    return { ...base, min: src.min, max, size: src.size };
  }, [isolated, job, blocks, src]);
  const axis =
    view === 'top' || view === 'bottom' ? 1 : view === 'left' || view === 'right' ? 0 : 2;
  const edge = Math.max(...src.size);
  const scale = Math.max(2, Math.min(64, 2 * Math.floor(512 / edge)));
  const frame = useMemo(
    () =>
      renderCapture(source, view, {
        size: edge * scale,
        padding: 0,
        slice: layer === undefined ? undefined : { axis, min: layer, max: layer },
      }),
    [source, view, axis, layer, edge, scale],
  );
  const c = frame.camera;
  // The untextured frame owns drag and picking. A delayed material update
  // may replace only its colours, never the selection or frame ID.
  const packs = useContext(ArtworkPacks);
  const materials = useMemo(
    () => (packs.length ? new CaptureMaterials(packs) : undefined),
    [packs],
  );
  const [appearance, setAppearance] = useState<{
    frame: CaptureFrame;
    materials: CaptureMaterials;
    rgba: Uint8ClampedArray;
    percent: number;
  }>();
  useEffect(() => {
    setAppearance(undefined);
    if (!materials) return;
    const abort = new AbortController();
    void renderMaterialCapture(
      source,
      view,
      { size: c.size, padding: c.padding, slice: c.slice ?? undefined },
      materials,
      abort.signal,
    )
      .then(({ frame: painted, material }) => {
        if (!abort.signal.aborted)
          setAppearance({ frame, materials, rgba: painted.rgba, percent: material.percent });
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setAppearance({ frame, materials, rgba: frame.rgba, percent: 0 });
      });
    return () => abort.abort();
  }, [source, view, frame, c, materials]);
  const applied =
    appearance?.frame === frame && appearance.materials === materials ? appearance : undefined;
  const rgba = applied?.rgba ?? frame.rgba;
  const material = materialLabel(packs, applied?.percent);
  const w = src.size[c.u]! * scale,
    h = src.size[c.v]! * scale,
    left = (c.size - w) / 2,
    top = (c.size - h) / 2;
  const ratio = w / h;
  const slots = useMemo(
    () => source.cells.map((cell) => slot(cell.at, src.size, src.min)),
    [source, src],
  );
  const membership = useMemo(() => {
    const bySlot = new Map<number, SmartCandidate>();
    const color = new Map<SmartCandidate, number>();
    candidates.forEach((item, i) => color.set(item, i));
    for (const item of [...candidates].sort((a, b) => b.cells.length - a.cells.length))
      for (const cell of item.cells) bySlot.set(cell, item);
    return { bySlot, color };
  }, [candidates]);
  const hit =
    cursor && cursor.x >= 0 && cursor.y >= 0 && cursor.x < w && cursor.y < h
      ? resolvePixel(source, frame, c.frameId, cursor.x + left, cursor.y + top)
      : null;
  const owner = hit ? membership.bySlot.get(slots[hit.id - 1]!) : undefined;
  const lit = highlighted ?? owner?.id;
  const restricted = useMemo(() => new Map(src.restricted), [src]);
  const issue = hit ? restricted.get(slots[hit.id - 1]!) : undefined;
  useEffect(() => {
    mark(owner?.id);
    return () => mark(undefined);
  }, [owner, mark]);
  useEffect(() => {
    setCursor(undefined);
    setDrag(undefined);
    setMessage('');
  }, [frame]);
  useEffect(() => {
    const cancel = () => {
      setDrag(undefined);
      setCursor(undefined);
    };
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext('2d')!;
    const image = ctx.createImageData(w, h);
    const current = new Set(active?.cells),
      chosen = new Set(selected);
    const styles = slots.map((s) => {
      const item = membership.bySlot.get(s);
      const role = paint?.marks.get(s);
      const color = role ? brushTint[role] : undefined;
      return {
        brush: color === undefined ? undefined : [color >> 16, (color >> 8) & 255, color & 255],
        restricted: restricted.has(s),
        selected: chosen.has(s),
        current: current.has(s),
        hover: !!item && item.id === lit,
        tint: item && !natural ? tones[membership.color.get(item)! % tones.length] : undefined,
      };
    });
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y + top) * c.size + x + left;
        const id = frame.ids[i]!;
        if (!id) continue;
        const style = styles[id - 1]!;
        const j = (y * w + x) * 4;
        const border =
          style.current &&
          (!x ||
            !y ||
            x === w - 1 ||
            y === h - 1 ||
            !styles[frame.ids[i - 1]! - 1]?.current ||
            !styles[frame.ids[i + 1]! - 1]?.current ||
            !styles[frame.ids[i - c.size]! - 1]?.current ||
            !styles[frame.ids[i + c.size]! - 1]?.current);
        const tint =
          style.brush ??
          (style.selected
            ? [255, 198, 80]
            : style.restricted
              ? [255, 75, 72]
              : border
                ? [255, 222, 135]
                : style.tint);
        const mix =
          style.brush || style.selected || border || style.restricted ? 0.95 : tint ? 0.55 : 0;
        const grid = scale >= 12 && (x % scale === 0 || y % scale === 0) && !border ? 0.74 : 1;
        const shade = style.hover ? 1.22 : !active || style.current || natural ? 1 : 0.68;
        for (let k = 0; k < 3; k++)
          image.data[j + k] =
            ((1 - mix) * rgba[i * 4 + k]! + mix * (tint?.[k] ?? 0)) * grid * shade;
        image.data[j + 3] = rgba[i * 4 + 3]!;
      }
    ctx.putImageData(image, 0, 0);
  }, [
    c,
    frame,
    rgba,
    slots,
    membership,
    active,
    selected,
    lit,
    natural,
    w,
    h,
    left,
    top,
    scale,
    restricted,
    paint?.marks,
  ]);

  function pixel(e: PointerEvent<HTMLCanvasElement>): Pixel {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.floor(((e.clientX - r.left) * w) / r.width),
      y: Math.floor(((e.clientY - r.top) * h) / r.height),
    };
  }
  function finish(e: PointerEvent<HTMLCanvasElement>) {
    if (!drag || drag.id !== e.pointerId) return;
    setDrag(undefined);
    const to = pixel(e);
    if (disabled || drag.frameId !== c.frameId || to.x < 0 || to.y < 0 || to.x >= w || to.y >= h)
      return;
    const { from } = drag;
    const cells = new Set<number>();
    // Only the nearest surface of each pixel is selectable. Mask indices stay in source space.
    for (let y = Math.min(from.y, to.y); y <= Math.max(from.y, to.y); y++)
      for (let x = Math.min(from.x, to.x); x <= Math.max(from.x, to.x); x++) {
        const id = frame.ids[(y + top) * c.size + x + left]!;
        if (id) cells.add(slots[id - 1]!);
      }
    if (!cells.size) {
      setMessage('未命中可见方块，可切换剖面');
      return;
    }
    if (paint) {
      setMessage('');
      paint.apply(cells);
      return;
    }
    if (e.shiftKey && cells.size === 1) {
      const item = membership.bySlot.get([...cells][0]!);
      if (item) onSelect(item.id);
      return;
    }
    const next = new Set(selected);
    for (const s of cells) {
      if (e.altKey || (cells.size === 1 && next.has(s) && !e.ctrlKey)) next.delete(s);
      else next.add(s);
    }
    if (next.size > 4096) {
      setMessage('单次最多选择 4,096 格，请缩小范围');
      return;
    }
    setMessage('');
    setPoints([...next]);
  }
  return (
    <div className="smart-surface">
      <div className="smart-row smart-viewbar">
        <Select
          label="识别视角"
          icon={Box}
          options={views}
          value={view}
          onChange={(v) => {
            setView(v);
            setLayer(undefined);
          }}
        />
        <label className="smart-plane">
          <Layers />
          <select
            aria-label="剖切层"
            value={layer ?? ''}
            onChange={(e) => setLayer(e.target.value === '' ? undefined : Number(e.target.value))}
          >
            <option value="">全部层</option>
            {Array.from({ length: src.size[axis] }, (_, i) => src.min[axis] + i).map((v) => (
              <option key={v} value={v}>
                {'XYZ'[axis]} = {v}
              </option>
            ))}
          </select>
        </label>
        <ToolButton
          label="隔离"
          icon={Scan}
          active={!!isolated}
          disabled={!active}
          onClick={() => setIsolate(!isolate)}
        />
        <ToolButton
          label={materials ? '查看原貌' : '示意色'}
          icon={Eye}
          active={natural}
          onClick={() => setNatural(!natural)}
        />
        <span className="smart-space" />
        <ToolButton
          label="缩小视图"
          compact
          icon={ZoomOut}
          disabled={zoom === 1}
          onClick={() => setZoom(zoom / 2)}
        />
        <button className="smart-fit" title="复位视图" onClick={() => setZoom(1)}>
          {zoom * 100}%
        </button>
        <ToolButton
          label="放大视图"
          compact
          icon={ZoomIn}
          disabled={zoom >= 8}
          onClick={() => setZoom(zoom * 2)}
        />
      </div>
      <div className="smart-stage">
        <div
          className="smart-image"
          style={{ '--smart-ratio': ratio, '--smart-zoom': zoom } as CSSProperties}
        >
          <canvas
            ref={canvas}
            width={w}
            height={h}
            aria-label={paint ? '人工基准视图' : '智能识别视图'}
            tabIndex={0}
            data-points={selected.length}
            data-hit-restricted={!!issue}
            onPointerDown={(e) => {
              if (e.button !== 0 || !e.isPrimary || disabled) return;
              e.currentTarget.focus({ preventScroll: true });
              const point = pixel(e);
              if (point.x < 0 || point.y < 0 || point.x >= w || point.y >= h) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ id: e.pointerId, from: point, to: point, frameId: c.frameId });
            }}
            onPointerMove={(e) => {
              const point = pixel(e);
              setCursor(point);
              if (drag?.id === e.pointerId) setDrag({ ...drag, to: point });
            }}
            onPointerUp={finish}
            onPointerLeave={() => setCursor(undefined)}
            onPointerCancel={() => setDrag(undefined)}
            onLostPointerCapture={() => setDrag(undefined)}
            onKeyDown={(e) => {
              if (drag && e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setDrag(undefined);
              }
            }}
          />
          {drag && (
            <i
              className="smart-rect"
              style={{
                left: (Math.min(drag.from.x, drag.to.x) * 100) / w + '%',
                top: (Math.min(drag.from.y, drag.to.y) * 100) / h + '%',
                width: (Math.abs(drag.from.x - drag.to.x) * 100) / w + '%',
                height: (Math.abs(drag.from.y - drag.to.y) * 100) / h + '%',
              }}
            />
          )}
        </div>
        {!frame.included && <span className="smart-blank">该剖面没有可见方块</span>}
      </div>
      <div className="smart-row smart-coords">
        <Crosshair />
        {hit ? (
          <>
            <span title={issue}>
              {hit.at.join(', ')} · {issue ? '受阻 · ' + issue : hit.stateName}
              {hit.transparent ? ' · 透明层' : ''}
              {hit.edge ? ' · 边缘' : ''}
            </span>
            {owner && <span>{owner.name} · Shift 单击切换</span>}
          </>
        ) : (
          <span>
            {message ||
              (paint
                ? '单击逐格标注 · 拖动框选当前可见面'
                : '单击选点，再点取消 · 拖框选可见面 · Alt 扣点')}
          </span>
        )}
        <span aria-label="剖面材质" title={material}>
          {material}
        </span>
      </div>
    </div>
  );
}
