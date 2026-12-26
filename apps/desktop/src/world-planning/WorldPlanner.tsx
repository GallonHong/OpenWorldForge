import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Box,
  Check,
  CornerUpLeft,
  Eye,
  Grid2X2,
  MountainSnow,
  Workflow,
  Map,
  Redo2,
  RefreshCw,
  Save,
  Undo2,
  X,
} from 'lucide-react';
import { Dialog, Separator, ToolButton } from '@owf/ui';
import {
  createRegion,
  labels,
  MAX_REGIONS,
  MAX_VERTICES,
  record,
  travel,
  SIZE,
  type DraftHistory,
} from './plan-edit';
import { PlanMap, type Drag, type Drawing } from './plan-map';
import { RegionControls, tools } from './region-controls';
import {
  riverValleyExample,
  type GridPoint,
  type PlanDocument,
  type PlanKind,
  type PlanPreview,
  type PlanRegion,
  type WorldPlannerProps,
} from './types';
import { MaterialWorkbench } from '../graph-canvas/MaterialWorkbench';
import { issueFor } from '../graph-canvas/graph-model';
import './world-planner.css';

type Result = { doc: PlanDocument; preview?: PlanPreview; error?: string };

export function WorldPlanner({
  initial,
  onPreview,
  onSave,
  onOpen3D,
  onClose,
  onDirty,
}: WorldPlannerProps) {
  const [history, setHistory] = useState<DraftHistory>(() => ({
    past: [],
    now: { doc: initial, selection: initial.regions[0]?.id },
    future: [],
  }));
  const { doc, selection } = history.now;
  const active = doc.regions.find((r) => r.id === selection);
  const [saved, setSaved] = useState(initial);
  const [saveAfterEdit, setSaveAfterEdit] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [drawing, setDrawing] = useState<Drawing>();
  const [drag, setDrag] = useState<Drag>();
  const [outlines, setOutlines] = useState(true);
  const [showGraph, setShowGraph] = useState(false);
  const graphOpen = showGraph && !!active;
  const [grid, setGrid] = useState(true);
  const [result, setResult] = useState<Result>();
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const current = result?.doc === doc ? result : undefined;
  const busy = !!drawing || !!drag || opening;
  const preview = current?.preview;
  const unsaved = doc !== saved || !!drawing || !!drag;
  useEffect(() => {
    onDirty(unsaved);
  }, [onDirty, unsaved]);
  const limit =
    MAX_VERTICES - (drawing?.hole && active ? active.outer.length + active.holes.flat().length : 0);

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(async () => {
      try {
        const sample = await onPreview(doc);
        if (sample.columns.length !== SIZE * SIZE) throw new Error('地表列数与规划窗口不一致');
        if (live) setResult({ doc, preview: sample });
      } catch (reason) {
        if (live) setResult({ doc, error: String(reason) });
      }
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [doc, onPreview, retry]);
  useEffect(() => {
    const cancel = () => setDrag(undefined);
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, []);

  function focusMap() {
    panel.current?.querySelector<SVGSVGElement>('.wp-overlay')?.focus({ preventScroll: true });
  }
  function reset() {
    setNotice('');
    setError('');
    setDrag(undefined);
    setDrawing(undefined);
  }
  function commit(next: PlanDocument, id?: number) {
    reset();
    setHistory((s) => record(s, { doc: next, selection: id }));
  }
  function select(id?: number) {
    setHistory((s) => ({ ...s, now: { ...s.now, selection: id } }));
    if (id !== undefined) setOutlines(true);
  }
  function update(region: PlanRegion) {
    commit(
      { ...doc, regions: doc.regions.map((r) => (r.id === region.id ? region : r)) },
      region.id,
    );
  }
  function remove() {
    if (!active || busy) return;
    const regions = doc.regions.filter((r) => r !== active);
    commit({ ...doc, regions }, regions[0]?.id);
  }
  function navigate(redo: boolean) {
    if (busy) return;
    reset();
    setHistory((s) => travel(s, redo));
  }
  function start(kind: PlanKind, hole = false) {
    reset();
    setOutlines(true);
    setDrawing({ kind, hole, points: [] });
    focusMap();
  }
  function finish() {
    if (!drawing || drawing.points.length < 3) return;
    if (drawing.hole && active) update({ ...active, holes: [...active.holes, drawing.points] });
    else {
      const region = createRegion(doc, drawing.kind, drawing.points);
      commit({ ...doc, regions: [...doc.regions, region] }, region.id);
    }
    focusMap();
  }
  function point(p: GridPoint) {
    if (!drawing) return;
    const { points } = drawing;
    const duplicate = points.findIndex(([x, z]) => x === p[0] && z === p[1]);
    if (duplicate === 0 && points.length >= 3) finish();
    else if (duplicate < 0 && points.length < limit)
      setDrawing({ ...drawing, points: [...points, p] });
  }
  function back() {
    if (drawing) setDrawing({ ...drawing, points: drawing.points.slice(0, -1) });
  }
  function save(close = false) {
    if (busy) return;
    const incomplete = doc.regions.find((r) => r.graph && issueFor(r.graph.edges));
    if (incomplete) {
      setConfirm(false);
      select(incomplete.id);
      setShowGraph(true);
      setError('请先修复材质图连线');
      return;
    }
    try {
      onSave(doc);
      setSaved(doc);
      setError('');
      setNotice('已保存到本机');
      if (close) onClose();
    } catch (reason) {
      setConfirm(false);
      setError('保存失败 · ' + String(reason));
    }
  }
  useEffect(() => {
    if (!saveAfterEdit) return;
    setSaveAfterEdit(false);
    save();
  }, [saveAfterEdit]);
  function close() {
    if (opening) return;
    if (drawing || drag) reset();
    else if (graphOpen) setShowGraph(false);
    else if (doc !== saved) setConfirm(true);
    else onClose();
  }
  async function open3D() {
    if (!preview || busy) return;
    setOpening(true);
    setError('');
    try {
      await onOpen3D(doc, preview);
    } catch (reason) {
      setError('无法打开三维预览 · ' + String(reason));
    } finally {
      setOpening(false);
    }
  }
  function shortcut(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.altKey || e.defaultPrevented || opening) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (ctrl && key === 's') {
      if (e.target instanceof HTMLInputElement) {
        // Commit the pending field on blur before taking the save snapshot.
        panel.current?.focus({ preventScroll: true });
        setSaveAfterEdit(true);
      } else save();
    } else if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
      return;
    else if (ctrl && (key === 'z' || key === 'y')) {
      if (drawing && key === 'z' && !e.shiftKey) back();
      else navigate(key === 'y' || e.shiftKey);
    } else if (!ctrl && key === 'escape' && (drawing || drag)) reset();
    else if (!ctrl && drawing && key === 'backspace') back();
    else if (!ctrl && drawing && key === 'enter' && e.target instanceof SVGSVGElement) finish();
    else if (!ctrl && key === 'delete' && !e.repeat && !graphOpen) remove();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  const unavailable = doc.regions.length >= MAX_REGIONS;
  return (
    <>
      <Dialog title="世界规划" onClose={close}>
        <div className="wp-editor" tabIndex={-1} ref={panel} onKeyDown={shortcut}>
          <div className="wp-toolbar" role="group" aria-label="规划工具">
            {graphOpen && active ? (
              <>
                <ToolButton icon={Map} label="返回地图" onClick={() => setShowGraph(false)} />
                <Separator />
                <strong className="wp-graph-name">材质图 · {active.name}</strong>
              </>
            ) : (
              (Object.keys(labels) as PlanKind[]).map((kind) => (
                <ToolButton
                  key={kind}
                  data-kind={kind}
                  icon={tools[kind]}
                  label={labels[kind]}
                  title={unavailable ? '最多 12 个区域' : '点画' + labels[kind]}
                  active={drawing?.kind === kind && !drawing.hole}
                  disabled={busy || unavailable}
                  onClick={() => start(kind)}
                />
              ))
            )}
            <Separator />
            <ToolButton
              compact
              icon={Undo2}
              label="撤销"
              shortcut="Ctrl+Z"
              disabled={busy || !history.past.length}
              onClick={() => navigate(false)}
            />
            <ToolButton
              compact
              icon={Redo2}
              label="重做"
              shortcut="Ctrl+Y"
              disabled={busy || !history.future.length}
              onClick={() => navigate(true)}
            />
            <div className="wp-push" />
            {!graphOpen && (
              <>
                <ToolButton
                  icon={Grid2X2}
                  label="网格"
                  active={grid}
                  onClick={() => setGrid(!grid)}
                />
                <ToolButton
                  icon={Eye}
                  label="轮廓"
                  active={outlines}
                  disabled={!!drawing || !!drag}
                  onClick={() => setOutlines(!outlines)}
                />
              </>
            )}
          </div>
          {graphOpen && active ? (
            <div className="wp-graph-holder" inert={opening}>
              <MaterialWorkbench
                key={active.id}
                region={active}
                onChange={update}
                preview={preview}
                error={current?.error}
              />
            </div>
          ) : (
            <div className="wp-body">
              <div className="wp-map-area">
                <div className="wp-instruction">
                  {drawing ? (
                    <>
                      <span>
                        {drawing.hole ? '扣洞' : labels[drawing.kind]} · {drawing.points.length} /{' '}
                        {limit} 点
                      </span>
                      <ToolButton
                        icon={CornerUpLeft}
                        label="撤回一点"
                        shortcut="Backspace"
                        disabled={!drawing.points.length}
                        onClick={back}
                      />
                      <ToolButton
                        icon={Check}
                        label="闭合"
                        shortcut="Enter"
                        disabled={drawing.points.length < 3}
                        onClick={finish}
                      />
                      <ToolButton icon={X} label="取消绘制" shortcut="Esc" onClick={reset} />
                    </>
                  ) : (
                    <span>
                      {drag
                        ? '松开更新预览，Esc 取消拖动'
                        : !outlines
                          ? '轮廓已隐藏，开启后可编辑区域'
                          : '选择上方工具点画区域，拖动轮廓或顶点调整范围'}
                    </span>
                  )}
                  {!drawing && (
                    <ToolButton
                      label="材质图"
                      icon={Workflow}
                      title={active ? '编辑选中区域的材质图' : '请先选择一个区域'}
                      disabled={busy || !active}
                      onClick={() => setShowGraph(true)}
                    />
                  )}
                </div>
                <div inert={opening} className="wp-map-wrapper">
                  <PlanMap
                    regions={doc.regions}
                    selection={selection}
                    preview={preview}
                    drawing={drawing}
                    drag={drag}
                    grid={grid}
                    outlines={outlines}
                    onSelect={select}
                    onPoint={point}
                    onFinish={finish}
                    onDrag={setDrag}
                    onMove={update}
                  />
                </div>
                <div className="wp-state" role="status">
                  {drawing ? (
                    drawing.hole ? (
                      '在选中区域内点画，至少三点，点首点或按 Enter 闭合。'
                    ) : (
                      '单击加点，至少三点，点首点或按 Enter 闭合。'
                    )
                  ) : !current ? (
                    '正在更新地形预览…'
                  ) : current.error ? (
                    <>
                      <span className="wp-warning" title={current.error}>
                        仅显示轮廓 · {current.error}
                      </span>
                      <ToolButton
                        compact
                        icon={RefreshCw}
                        label="重试预览"
                        onClick={() => {
                          setResult(undefined);
                          setRetry((n) => n + 1);
                        }}
                      />
                    </>
                  ) : preview?.columns.some((c) => c[4]) ? (
                    <span className="wp-warning">红色标记为相邻地表的外泄风险，未模拟流体。</span>
                  ) : (
                    '河谷 · 只读地形预览'
                  )}
                </div>
              </div>
              <RegionControls
                doc={doc}
                active={active}
                locked={busy}
                onSelect={select}
                onUpdate={update}
                onSeed={(seed) => commit({ ...doc, seed }, selection)}
                onDelete={remove}
                onHole={() => active && start(active.kind, true)}
              />
            </div>
          )}
          <div className="wp-actions">
            {!graphOpen && (
              <ToolButton
                icon={MountainSnow}
                label="河谷示例"
                title="恢复示例，可撤销"
                disabled={busy}
                onClick={() => {
                  const example = riverValleyExample();
                  commit(example, example.regions[0]?.id);
                  setOutlines(true);
                }}
              />
            )}
            <span role="status" title={error} className={error ? 'wp-warning' : ''}>
              {error || notice || (doc !== saved ? '草稿未保存' : '独立草稿 · 不写入世界')}
            </span>
            <div className="wp-push" />
            <ToolButton
              icon={Save}
              label="保存草稿"
              shortcut="Ctrl+S"
              disabled={busy}
              onClick={() => save()}
            />
            <ToolButton
              icon={Box}
              label="三维预览"
              title={preview ? '只读三维预览' : '需要当前草稿的地形预览'}
              disabled={!preview || busy}
              onClick={() => void open3D()}
            />
          </div>
        </div>
      </Dialog>
      {confirm && (
        <Dialog title="草稿尚未保存" onClose={() => setConfirm(false)}>
          <p>退出世界规划前，要将修改保存到本机吗？</p>
          <div className="wp-actions">
            <ToolButton icon={CornerUpLeft} label="继续编辑" onClick={() => setConfirm(false)} />
            <ToolButton icon={X} label="放弃修改" onClick={onClose} />
            <ToolButton icon={Save} label="保存并退出" onClick={() => save(true)} />
          </div>
        </Dialog>
      )}
    </>
  );
}
