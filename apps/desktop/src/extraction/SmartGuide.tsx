import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Aperture, Box, Eraser, Eye, FileDown, Plus, Scan, Undo2 } from 'lucide-react';
import { usePreviewMaterials } from './preview-materials';
import { ToolButton } from '@owf/ui';
import { createViewport, type BlockHit } from '@owf/viewport';
import { brushTint, type BrushInput } from '../../../../packages/client/src/extraction/benchmark';
import { pos, slot } from '../../../../packages/client/src/extraction';
import { explain, type SmartAction, type SmartCandidate, type SmartJob } from './SmartJob';
import { guideAction, guideScene, emptyGuide, groups, marker, type Tool } from './guide-tools';

type Props = {
  job: SmartJob;
  paint?: BrushInput;
  active?: SmartCandidate;
  disabled: boolean;
  onCreate: () => void;
  onEdit: (action: SmartAction) => void;
  exportBlocked?: boolean;
  onExport: () => void;
};
export function SmartGuide({
  job,
  active,
  disabled,
  onCreate,
  onEdit,
  onExport,
  paint,
  exportBlocked,
}: Props) {
  const { src } = job;
  const scene = useMemo(() => guideScene(src, job.blocks), [job, src]);
  const [cut, setCut] = useState(scene.high);
  const [isolate, setIsolate] = useState(false);
  const [natural, setNatural] = useState(false);
  const [tool, setTool] = useState<Tool>('positive');
  const [error, setError] = useState('');
  const [message, say] = useState('');
  const [hover, setHover] = useState<BlockHit | null>(null);
  const [ready, setReady] = useState(false);
  const loaded = useRef(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const viewer = useRef<ReturnType<typeof createViewport> | null>(null);
  const guide = active?.guidance ?? emptyGuide;
  const count = guide.positive.length + guide.negative.length + guide.shared.length;
  const locked =
    !!active && (!active.guidance || !!active.guidance.edited || !active.reasons.length);
  const restricted = useMemo(() => new Map(src.restricted), [src]);
  const mask = useMemo(() => new Set(active?.cells), [active]);
  const only = active && isolate ? mask : undefined;
  const dots = useMemo(
    () =>
      groups
        .flatMap((kind) => guide[kind].map((id) => ({ id, kind, at: pos(id, src.size, src.min) })))
        .filter((p) => p.at[1] <= cut && (!only || only.has(p.id))),
    [src, guide, cut, only],
  );
  const world = useMemo(() => scene.preview(cut, only), [scene, cut, only]);
  const shown = world.pages.length > 0;
  const click = useRef<(hit: BlockHit | null) => void>(() => {});
  const position = useRef<() => void>(() => {});
  const timer = useRef(0);
  const batch = useRef(0);
  position.current = () => {
    window.clearTimeout(timer.current);
    cancelAnimationFrame(batch.current);
    const nodes = labels.current?.children;
    if (!nodes || !dots.length) return;
    const visible: { id: number; node: HTMLElement; u: number; v: number }[] = [];
    dots.forEach(({ id, at: [x, y, z] }, i) => {
      const node = nodes[i] as HTMLElement | undefined;
      if (!node) return;
      const p = viewer.current?.projectPoint([x + 0.5, y + 0.5, z + 0.5]);
      node.hidden = !p;
      if (p) {
        node.style.left = p[0] * 100 + '%';
        node.style.top = p[1] * 100 + '%';
        visible.push({ id, node, u: p[0], v: p[1] });
      }
    });
    // After an orbit, never present a rear point as a front point. Use the
    // same ray path as a click and spread checks across frames on dense maps.
    timer.current = window.setTimeout(() => {
      const r = canvas.current?.getBoundingClientRect();
      if (!r) return;
      let i = 0;
      const check = () => {
        const end = performance.now() + 5;
        while (i < visible.length) {
          const { node, id, u, v } = visible[i++]!;
          const hit = viewer.current?.pickBlockAt(r.left + u * r.width, r.top + v * r.height);
          node.hidden = !hit || slot(hit.at, src.size, src.min) !== id;
          if (performance.now() >= end) break;
        }
        if (i < visible.length) batch.current = requestAnimationFrame(check);
      };
      check();
    }, 85);
  };
  click.current = (hit) => {
    if (disabled || error) return;
    if (!hit) {
      say('未命中方块，旋转视角或调低揭顶高度后重试');
      return;
    }
    try {
      const id = slot(hit.at, src.size, src.min);
      if (hit.at[1] > cut || !scene.occupied[id] || (only && !only.has(id))) return;
      if (paint) {
        say('');
        paint.apply([id]);
        return;
      }
      const action = guideAction(active, tool, id);
      say('');
      onEdit(action);
    } catch (e) {
      say(explain(e));
    }
  };

  useLayoutEffect(() => {
    const el = canvas.current!;
    let frame = 0;
    const clear = () => {
      cancelAnimationFrame(frame);
      setHover(null);
    };
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      if (e.buttons) {
        setHover(null);
        return;
      }
      frame = requestAnimationFrame(() =>
        setHover(viewer.current?.pickBlockAt(e.clientX, e.clientY) ?? null),
      );
    };
    try {
      const noop = () => {};
      const v = createViewport(el, {
        freeOrbit: true,
        onBlock: (hit) => click.current(hit),
        onPick: noop,
        onSpeed: noop,
        onSelection: noop,
        onFlight: noop,
        onRotate: () => position.current(),
      });
      viewer.current = v;
      v.setLod(false);
      v.setDisplay('unlit');
      v.showGrid(false);
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerleave', clear);
      el.addEventListener('wheel', clear);
      return () => {
        cancelAnimationFrame(frame);
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerleave', clear);
        el.removeEventListener('wheel', clear);
        window.clearTimeout(timer.current);
        cancelAnimationFrame(batch.current);
        viewer.current = null;
        loaded.current = false;
        v.dispose();
      };
    } catch (e) {
      setError('无法打开三维视口 · ' + explain(e));
    }
  }, []);
  useLayoutEffect(() => {
    const v = viewer.current;
    if (!v) return;
    setHover(null);
    say('');
    try {
      v.loadWorld(world, loaded.current);
      loaded.current = true;
      setReady(true);
      setError('');
    } catch (e) {
      setError('无法显示该层 · ' + explain(e));
    }
  }, [world]);
  const material = usePreviewMaterials(viewer, world, error);
  useLayoutEffect(() => {
    const v = viewer.current;
    if (!v || error) return;
    const colors = new Map(dots.map(({ id, kind }) => [id, marker[kind].color]));
    v.tintUnitFaces((x, y, z) => {
      const id = slot([x, y, z], src.size, src.min);
      const role = paint?.marks.get(id);
      if (role) return brushTint[role];
      return (
        colors.get(id) ??
        (restricted.has(id) ? 0xff4b48 : !natural && mask.has(id) ? 0x32adff : undefined)
      );
    });
    position.current();
  }, [world, mask, dots, src, error, restricted, paint?.marks, natural]);
  useLayoutEffect(() => {
    setTool('positive');
    setIsolate(false);
    say('');
  }, [active?.id]);

  const hint = !active
    ? '新建 · 先点主体'
    : !active.guidance
      ? '普通候选 · 新建蒙版后可点选'
      : !active.reasons.length
        ? '已确认 · 新建或撤销确认'
        : guide.edited
          ? '已手调 · 撤销调整后可细化'
          : '细化 · ' + active.cells.length + ' 格';
  const index = hover ? slot(hover.at, src.size, src.min) : undefined;
  const issue = index === undefined ? undefined : restricted.get(index);
  const view = (kind: 'iso' | 'top') => {
    viewer.current?.setView(kind);
    setHover(null);
  };
  return (
    <div className="smart-surface smart-guide">
      {!paint && (
        <div className="smart-row guide-bar">
          <ToolButton
            label="新建蒙版"
            icon={Plus}
            active={!active}
            disabled={disabled}
            onClick={() => {
              onCreate();
              setTool('positive');
              say('');
            }}
          />
          {groups.map((k) => (
            <button
              key={k}
              className={'guide-tool guide-' + k}
              aria-label={marker[k].label}
              aria-pressed={tool === k}
              title={
                k === 'positive'
                  ? '包含这个主体'
                  : k === 'negative'
                    ? '排除这个对象'
                    : '让共墙等部位可由多件共享'
              }
              disabled={disabled || locked || (k !== 'positive' && !count)}
              onClick={() => {
                setTool(k);
                say('');
              }}
            >
              <b>{marker[k].sign}</b>
              {marker[k].label} {guide[k].length}
            </button>
          ))}
          <ToolButton
            label="删点"
            icon={Eraser}
            disabled={disabled || locked || !count}
            active={tool === 'erase'}
            onClick={() => {
              setTool('erase');
              say('');
            }}
          />
          <span className="smart-space" />
          <span className="smart-count">{count} / 64</span>
        </div>
      )}
      <div className="smart-row guide-bar guide-viewbar">
        <ToolButton label="复位视角" icon={Box} compact onClick={() => view('iso')} />
        <ToolButton label="俯视" icon={Aperture} compact onClick={() => view('top')} />
        {!paint && (
          <ToolButton
            label="查看原貌"
            icon={Eye}
            compact
            title="隐藏蓝色蒙版，保留标记与受阻提示"
            active={natural}
            onClick={() => setNatural(!natural)}
          />
        )}
        <ToolButton
          label="隔离蒙版"
          icon={Scan}
          compact
          disabled={!active}
          active={!!only}
          onClick={() => setIsolate(!isolate)}
        />
        <label>
          揭顶 Y{' '}
          <input
            type="range"
            min={scene.low}
            max={scene.high}
            value={cut}
            aria-label="揭顶高度 Y"
            disabled={scene.low === scene.high}
            onChange={(e) => setCut(e.currentTarget.valueAsNumber)}
          />
          <output>{cut}</output>
        </label>
        <ToolButton
          label="恢复全部高度"
          icon={Undo2}
          compact
          disabled={cut === scene.high}
          onClick={() => setCut(scene.high)}
        />
        {!paint && (
          <ToolButton
            label="导出标注记录"
            icon={FileDown}
            disabled={
              disabled ||
              exportBlocked ||
              !active?.guidance ||
              !active.manual ||
              !!active.reasons.length ||
              active.incomplete
            }
            title="人工确认完整蒙版后，可另存为本机 JSON"
            onClick={onExport}
          />
        )}
      </div>
      <div className="smart-stage guide-stage">
        <canvas
          ref={canvas}
          aria-label={paint ? '人工基准三维视口' : '三维蒙版视口'}
          tabIndex={0}
          data-ready={ready && !error}
          data-hit={index ?? ''}
          data-hit-restricted={!!issue}
          data-hit-at={hover?.at.join(',') ?? ''}
          data-hit-face={hover?.face ?? ''}
          data-mask={active?.guidance ? active.id : ''}
          data-mask-size={active?.guidance ? mask.size : 0}
          data-cut-y={cut}
          data-positive={guide.positive.length}
          data-negative={guide.negative.length}
          data-shared={guide.shared.length}
          data-tool={tool}
          onPointerDown={(e) => e.currentTarget.focus({ preventScroll: true })}
        />
        <div ref={labels} className="guide-dots" aria-hidden="true">
          {dots.map(({ kind, id }) => (
            <b key={id} className={'guide-' + kind} data-slot={id}>
              {marker[kind].sign}
            </b>
          ))}
        </div>
        <div className="guide-badge">{paint ? '手工参考 · 单击逐格标注' : hint}</div>
        {(!shown || error) && (
          <div className="smart-blank" role="status">
            {error || '当前剖层为空，请升高揭顶高度或取消隔离'}
          </div>
        )}
        <div className="guide-help">
          {tool === 'erase' ? '点选可见标记删除' : '单击标记'} · 拖动旋转 · 右键平移 · 滚轮缩放
        </div>
      </div>
      <div className="smart-row smart-coords">
        <span role="status" title={message || issue}>
          {message ||
            (hover
              ? 'X ' +
                hover.at[0] +
                ' · Y ' +
                hover.at[1] +
                ' · Z ' +
                hover.at[2] +
                '　' +
                (issue ? '受阻 · ' + issue : world.palette[hover.state]?.id)
              : natural
                ? '已隐藏蓝色蒙版，标记和受阻提示仍可见'
                : '蓝色为当前范围，揭顶仅影响显示和拾取')}
        </span>
        {count > dots.length && <span>已隐藏 {count - dots.length} 点</span>}
        {!error && (
          <span aria-label="引导材质" title={material}>
            {material}
          </span>
        )}
      </div>
    </div>
  );
}
