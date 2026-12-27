import { Detachable } from '../workspace/Detachable';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createViewport, getInputSettings, subscribeInputSettings, keyLabel } from '@owf/viewport';
import { sourceBlocks } from '../../../../packages/client/src/extraction';
import { explain } from './SmartJob';
import { guideScene } from './guide-tools';
import { usePreviewMaterials } from './preview-materials';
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
  ['single', '单选', '点击一个方块，Alt 单击临时扣除'],
  ['visible', '可见面框选', '拖框只选眼前可见的实心方块'],
  ['volume', '三维框选', '拖框或分别点两个角，可转动镜头。选中框内所有实心方块，包括被遮挡的部分'],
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
          {(
            [
              ['replace', '替换选区'],
              ['add', '补选'],
              ['subtract', '扣除'],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={s.action === id}
              onClick={() => s.setAction(id)}
            >
              {label}
            </button>
          ))}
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
          {!!s.frame?.sharedReview?.length && (
            <button type="button" aria-pressed={s.wallOnly} onClick={() => s.showWall(!s.wallOnly)}>
              {s.wallOnly ? '显示完整选区' : '核对共墙'}
            </button>
          )}
          {s.firstCorner && (
            <button type="button" onClick={s.cancelCorner}>
              取消第一角
            </button>
          )}
          {s.locate && (
            <button type="button" onClick={s.locate} title={s.issueAt?.join(', ')}>
              定位方块
            </button>
          )}
          {s.viewAsset && (
            <button type="button" onClick={s.viewAsset}>
              在素材库中查看
            </button>
          )}
          {(s.stale || (s.incomplete && !s.fileEdge && s.retry !== 'budget')) && (
            <button type="button" onClick={s.expand}>
              {s.stale ? '重新核对' : s.retry === 'read' ? '重试补读' : '扩框补读'}
            </button>
          )}
          {s.canTakePart && (
            <button type="button" title="只保存手选格，不能据此判断整栋完整" onClick={s.asPart}>
              作为局部素材
            </button>
          )}
          {s.needsConfirm && !s.firstCorner && (
            <button type="button" onClick={s.confirm}>
              确认选区
            </button>
          )}
        </>
      )}
      {!!s.count && !s.busy && (
        <details className="selection-refine">
          <summary>修正范围</summary>
          <div>
            {(
              [
                ['single', '单选'],
                ['visible', '可见面框选'],
                ['volume', '三维框选'],
                ['positive', '正点'],
                ['negative', '负点'],
                ['shared', '共享点'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-label={'修正范围 · ' + label}
                aria-pressed={s.mode === id}
                onClick={() => s.setMode(id)}
              >
                {label}
              </button>
            ))}
            {(['replace', 'add', 'subtract'] as const).map((id) => (
              <button
                type="button"
                key={id}
                aria-label={
                  '修正范围 · ' + (id === 'replace' ? '替换选区' : id === 'add' ? '补选' : '扣除')
                }
                aria-pressed={s.action === id && s.manual}
                onClick={() => {
                  if (!s.manual) s.setMode('single');
                  s.setAction(id);
                }}
              >
                {id === 'replace' ? '替换选区' : id === 'add' ? '补选' : '扣除'}
              </button>
            ))}
          </div>
        </details>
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
  const [natural, setNatural] = useState(false);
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
  const material = usePreviewMaterials(viewer, world, error);
  useLayoutEffect(() => {
    viewer.current?.setSmartSelection(s.detailConfig);
  }, [s.detailConfig]);
  useLayoutEffect(() => {
    viewer.current?.tintUnitFaces((x, y, z) => {
      const tint = s.colors.get([x, y, z].join(','));
      return natural && tint === 0x32adff ? undefined : tint;
    });
  }, [s.colors, world, natural]);
  return (
    <section className="editor-selection editor-selection-detail" aria-label="选区详情">
      <SelectionTools selection={s} />
      <div className="editor-selection-camera">
        <button type="button" aria-label="详情撤销" disabled={s.busy} onClick={s.requestUndo}>
          撤销
        </button>
        <button type="button" aria-label="详情重做" disabled={s.busy} onClick={s.requestRedo}>
          重做
        </button>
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
        <button
          type="button"
          aria-pressed={natural}
          onClick={() => setNatural((v) => !v)}
          title="隐藏蓝色选区，保留标记与受阻提示"
        >
          查看原貌
        </button>
        {!error && (
          <span className="preview-material" aria-label="详情材质" title={material}>
            {material}
          </span>
        )}
      </div>
      <canvas ref={canvas} tabIndex={0} aria-label="选区独立三维视图" />
      {error && <span role="alert">{error}</span>}
      <SelectionSummary selection={s} />
      <SelectionActions selection={s} />
    </section>
  );
}
