import { Detachable } from '../workspace/Detachable';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createViewport, getInputSettings, subscribeInputSettings, keyLabel } from '@owf/viewport';
import { sourceBlocks } from '../../../../packages/client/src/extraction';
import { explain } from './SmartJob';
import { guideScene } from './guide-tools';
import type { EditorSelection } from './useEditorSelection';
import type { SelectionMode } from './selection-frame';
import './editor-selection.css';

export {
  useEditorSelection,
  type EditorSelection,
  type EditorSelectionInput,
} from './useEditorSelection';
export { fromObservation, type SelectionMode } from './selection-frame';
export type { Snapshot } from '../../../../packages/client/src/extraction';

type Props = { selection: EditorSelection };
const tools: [SelectionMode, string, string][] = [
  ['building', '建筑', '单击外墙或屋顶识别整栋，重新选取会替换当前蒙版'],
  ['object', '内饰', '单击目标家具或装饰，重新选取会替换当前蒙版'],
  ['positive', '正点', '点击主体，多个正点共同指定一个目标'],
  ['negative', '负点', '点击相邻楼或不要的部分'],
  ['shared', '共享点', '保留共墙等共享部分'],
  ['erase', '删点', '点击已放置的标记移除'],
  ['single', '单选', '点击一个方块补选，Alt 单击扣除'],
  ['visible', '可见面框选', '拖框只选眼前可见的实心方块'],
  ['volume', '三维框选', '从一个方块拖到另一个方块，包含遮挡在内的实心方块'],
];
function SelectionTools({ selection: s }: Props) {
  return (
    <div className="editor-selection-tools">
      <div role="group" aria-label="选取方式">
        {tools.map(([id, label, title]) => (
          <button
            key={id}
            type="button"
            title={title}
            aria-pressed={s.mode === id}
            onClick={() => s.setMode(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {s.manual && (
        <div role="group" aria-label="修正方式">
          <button type="button" aria-pressed={!s.subtract} onClick={() => s.setSubtract(false)}>
            补选
          </button>
          <button type="button" aria-pressed={s.subtract} onClick={() => s.setSubtract(true)}>
            扣除
          </button>
        </div>
      )}
      <small>{tools.find(([id]) => id === s.mode)?.[2]}</small>
    </div>
  );
}

export function SelectionActions({ selection: s }: Props) {
  return (
    <div className="editor-selection-actions" aria-label="选区操作">
      <span role="status">
        {s.count} 格 · {s.progress || s.notice}
      </span>
      {s.busy ? (
        <button type="button" onClick={s.cancel}>
          取消
        </button>
      ) : (
        <>
          {(s.incomplete || s.stale) && (
            <button type="button" onClick={s.expand}>
              扩框补读
            </button>
          )}
          {s.canTakePart && (
            <button type="button" title="只保存手选格，不能据此判断整栋完整" onClick={s.asPart}>
              作为局部素材
            </button>
          )}
          {s.needsConfirm && (
            <button type="button" onClick={s.confirm}>
              确认选区
            </button>
          )}
        </>
      )}
      <button
        type="button"
        className="editor-selection-store"
        disabled={!s.canSave}
        title={s.reason || '保存当前选区为独立素材'}
        onClick={s.save}
      >
        加入素材库
      </button>
      {s.reason && !s.busy && <small>{s.reason}</small>}
    </div>
  );
}
function SelectionSummary({ selection: s }: Props) {
  const d = s.frame?.draft;
  return (
    <div className="editor-selection-summary">
      {d && (
        <small>
          正点 {d.positive.length} · 负点 {d.negative.length} · 共享 {d.shared.length} · 补选{' '}
          {d.include.length} · 扣除 {d.exclude.length}
        </small>
      )}
      <button type="button" disabled={!s.count || s.busy} onClick={s.clear}>
        清空选区
      </button>
    </div>
  );
}
export function EditorSelectionPanel({
  selection,
  onDetails,
  hideActions,
}: {
  selection: EditorSelection;
  onDetails?: () => void;
  hideActions?: boolean;
}) {
  const detachableContent = (
    <section className="editor-selection" aria-label="智能选择">
      <SelectionTools selection={selection} />
      <SelectionSummary selection={selection} />
      {onDetails && (
        <button type="button" disabled={!selection.count} onClick={onDetails}>
          选区详情
        </button>
      )}
      {!hideActions && <SelectionActions selection={selection} />}
    </section>
  );
  return (
    <Detachable id="smart-selection" title="智能选择">
      {detachableContent}
    </Detachable>
  );
}

export function SelectionDetail({ selection }: Props) {
  if (!selection.frame)
    return <div className="editor-selection">在主视口中选中方块后，可在这里揭顶和精修。</div>;
  return <DetailScene selection={selection} />;
}
function DetailScene({ selection: s }: Props) {
  const { src, item } = s.frame!;
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<ReturnType<typeof createViewport> | null>(null);
  const loaded = useRef(false);
  const [error, setError] = useState('');
  const [isolate, setIsolate] = useState(false);
  const [cut, setCut] = useState<number>();
  const [mc, setMc] = useState(false);
  const settings = useSyncExternalStore(subscribeInputSettings, getInputSettings);
  const scene = useMemo(() => guideScene(src, sourceBlocks(src)), [src]);
  const height = Math.min(scene.high, Math.max(scene.low, cut ?? scene.high));
  const visible = isolate ? item.cells : undefined;
  const world = useMemo(
    () => scene.preview(height, visible && new Set(visible)),
    [scene, height, visible],
  );
  useLayoutEffect(() => {
    try {
      const noop = () => {};
      const v = createViewport(canvas.current!, {
        freeOrbit: true,
        onBlock: noop,
        onPick: noop,
        onSpeed: noop,
        onSelection: noop,
        onFlight: noop,
        onRotate: noop,
        onSpectator: (active) => setMc(active),
      });
      viewer.current = v;
      v.setLod(false);
      v.setDisplay('unlit');
      v.showGrid(false);
      return () => {
        v.dispose();
        viewer.current = null;
        loaded.current = false;
      };
    } catch (e) {
      setError('无法打开详情视口 · ' + explain(e));
    }
  }, []);
  useLayoutEffect(() => {
    const v = viewer.current;
    if (!v) return;
    try {
      v.loadWorld(world, loaded.current);
      loaded.current = true;
      setError('');
    } catch (e) {
      setError('无法查看此层 · ' + explain(e));
    }
  }, [world]);
  useLayoutEffect(() => {
    viewer.current?.setSmartSelection(s.config);
  }, [s.config]);
  useLayoutEffect(() => {
    viewer.current?.tintUnitFaces((x, y, z) => s.colors.get([x, y, z].join(',')));
  }, [s.colors, world]);
  return (
    <section className="editor-selection editor-selection-detail" aria-label="选区详情">
      <SelectionTools selection={s} />
      <div className="editor-selection-camera">
        <button type="button" onClick={() => viewer.current?.setSpectator(!mc)} aria-pressed={mc}>
          {mc ? '退出旁观' : '进入旁观'} · {keyLabel(settings.keys.spectator)}
        </button>
        <label>
          揭顶 Y {height}
          <input
            aria-label="揭顶高度"
            type="range"
            min={scene.low}
            max={scene.high}
            value={height}
            onChange={(e) => setCut(Number(e.target.value))}
          />
        </label>
        <button type="button" onClick={() => setCut(undefined)}>
          显示全部高度
        </button>
        <button type="button" aria-pressed={isolate} onClick={() => setIsolate((v) => !v)}>
          隔离选中
        </button>
      </div>
      <canvas ref={canvas} tabIndex={0} aria-label="选区独立三维视图" />
      {error && <span role="alert">{error}</span>}
      <SelectionSummary selection={s} />
      <SelectionActions selection={s} />
    </section>
  );
}
