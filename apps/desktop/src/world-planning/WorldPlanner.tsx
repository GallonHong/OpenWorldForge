import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Box,
  Building2,
  Anchor,
  Mountain,
  LandPlot,
  Trees,
  Route,
  MapPinned,
  Waves,
  Network,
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
import { graphIssue, graphMessage } from '../graph-canvas/graph-model';
import { cityExample, bridgeExample, townExample, projectedRegions } from '@owf/client';
import { PlanMcp } from './mcp/PlanMcp';
import { NatureTools } from './terrain-tools';
import { CityFlow } from './CityFlow';
import { CityPanel, CityLayerButtons } from './CityPanel';
import { townJointExample, refreshJoint } from './joint-edit';
import { useCity } from './city-edit';
import './world-planner.css';

type Result = { doc: PlanDocument; preview?: PlanPreview; error?: string };

export function WorldPlanner({
  initial,
  startMcp,
  library,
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
  const previewError =
    current?.error &&
    graphMessage(
      current.error,
      doc.regions.find((r) => current.error?.includes('「' + r.name + '」'))?.graph ??
        active?.graph,
    );
  const preview = current?.preview;
  const [tab, setTab] = useState<'regions' | 'city' | 'nature'>(initial.city ? 'city' : 'regions');
  const [naturalPick, setNaturalPick] = useState<GridPoint>();
  const city = useCity(doc, preview, commit, selection, onPreview);
  const sketch = city.map.sketch;
  const locked = !!drawing || !!drag || opening || city.reading || city.testing || !!sketch;
  const inCityFlow = tab === 'city' && city.workflow;
  const showPreview = tab === 'city' ? city.display : preview;
  const waterfront = city.plan.zones.some((z) => z.style === 'waterfront');
  const busy = locked || !!city.pending;
  const conflict =
    preview?.nature?.conflicts[0] ??
    (preview &&
    doc.city?.joint &&
    (!preview.city?.joint?.selected || preview.city.joint.approvals.length)
      ? '联合方案仍待复核，请检查连接与差异。'
      : undefined) ??
    (preview?.city?.valid === false ? '城市方案有冲突，请打开「城市生成」检查。' : undefined);
  const unsaved = doc !== saved || !!drawing || !!drag || !!city.pending || !!sketch;
  function switchTab(next: typeof tab) {
    if (busy) return;
    setError('');
    setNotice('');
    setTab(next);
    city.setWorkflow(false);
    if (next === 'city') {
      setOutlines(true);
      if (!active?.enabled || active.kind !== 'reserve')
        select(doc.regions.find((r) => r.enabled && r.kind === 'reserve')?.id);
    }
  }
  function sampleCity(kind: 'joint' | 'manual' | 'auto' | 'bridge' | 'waterfront' | 'hillside') {
    city.setWorkflow(false);
    const example =
      kind === 'joint'
        ? townJointExample()
        : kind === 'waterfront' || kind === 'hillside'
          ? townExample(kind)
          : kind === 'bridge'
            ? bridgeExample()
            : cityExample(true, kind);
    city.setShow({ streets: true, lots: true, buildings: true, entrances: true });
    city.setLabels(true);
    city.discard();
    setOutlines(true);
    commit(example, example.regions[0]?.id);
  }
  useEffect(() => {
    onDirty(unsaved);
  }, [onDirty, unsaved]);
  const limit =
    MAX_VERTICES - (drawing?.hole && active ? active.outer.length + active.holes.flat().length : 0);

  useEffect(() => {
    let live = true;
    const watchdog = window.setTimeout(() => {
      if (!live) return;
      live = false;
      setResult({ doc, error: '等待地形预览超时，请重试预览或重新打开世界规划。' });
    }, 30000);
    const timer = window.setTimeout(async () => {
      try {
        const sample = await onPreview(doc);
        if (sample.columns.length !== SIZE * SIZE) throw new Error('地表列数与规划窗口不一致');
        if (live) setResult({ doc, preview: sample });
      } catch (reason) {
        if (live) setResult({ doc, error: String(reason) });
      } finally {
        window.clearTimeout(watchdog);
      }
    }, 120);
    return () => {
      live = false;
      window.clearTimeout(watchdog);
      window.clearTimeout(timer);
    };
  }, [doc, onPreview, retry]);
  useEffect(() => {
    const cancel = () => setDrag(undefined);
    if (!drag) return;
    const view = panel.current?.ownerDocument.defaultView ?? window;
    view.addEventListener('blur', cancel);
    return () => view.removeEventListener('blur', cancel);
  }, [!!drag]);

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
    if (
      next.city?.joint &&
      (next.city.joint.local || next.city.joint.selected || next.city.joint.approvals) &&
      (doc.seed !== next.seed ||
        JSON.stringify(doc.regions) !== JSON.stringify(next.regions) ||
        JSON.stringify(doc.nature) !== JSON.stringify(next.nature))
    )
      next = { ...next, city: refreshJoint(next.city) };
    setHistory((s) => record(s, { doc: next, selection: id }));
  }
  function select(id?: number) {
    setHistory((s) => ({ ...s, now: { ...s.now, selection: id } }));
    if (id !== undefined) setOutlines(true);
  }
  function update(region: PlanRegion) {
    if (
      (!region.enabled || region.kind !== 'reserve') &&
      doc.city?.zones.some((z) => z.regionId === region.id)
    ) {
      setError('请先在「城市生成」中移除此分区或移除城市。');
      return;
    }
    commit(
      { ...doc, regions: doc.regions.map((r) => (r.id === region.id ? region : r)) },
      region.id,
    );
  }
  function remove() {
    if (!active || busy) return;
    if (doc.city?.zones.some((z) => z.regionId === active.id)) {
      setError('此区域用于城市规划，请先在「城市生成」移除它。');
      return;
    }
    const regions = doc.regions.filter((r) => r !== active);
    commit({ ...doc, regions }, regions[0]?.id);
  }
  function navigate(redo: boolean) {
    if (busy) return;
    reset();
    city.discard();
    setNaturalPick(undefined);
    setHistory((s) => travel(s, redo));
  }
  function start(kind: PlanKind, hole = false) {
    reset();
    city.setWorkflow(false);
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
      if (tab === 'city') city.register(region.id);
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
    const incomplete = doc.regions.find((r) => r.graph && graphIssue(r.graph));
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
    if (opening || city.reading || city.testing) return;
    if (sketch) city.cancel();
    else if (inCityFlow) city.setWorkflow(false);
    else if (city.pending) setError('请先生成城市或放弃调整，再退出。');
    else if (drawing || drag) reset();
    else if (graphOpen) setShowGraph(false);
    else if (doc !== saved) setConfirm(true);
    else onClose();
  }
  async function open3D() {
    if (!preview || busy || conflict) return;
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
    const field = (e.target as Element).closest?.('input,textarea,select,[contenteditable=true]');
    const isMap = (e.target as Element).localName === 'svg';
    if (sketch && !field) {
      if (key === 'escape') city.cancel();
      else if (key === 'backspace' || (ctrl && key === 'z')) city.back();
      else if (key === 'enter' && isMap) city.finish();
      else return;
    } else if (ctrl && key === 's') {
      if (field) {
        // Commit the pending field on blur before taking the save snapshot.
        panel.current?.focus({ preventScroll: true });
        setSaveAfterEdit(true);
      } else save();
    } else if (field) return;
    else if (ctrl && (key === 'z' || key === 'y')) {
      if (drawing && key === 'z' && !e.shiftKey) back();
      else navigate(key === 'y' || e.shiftKey);
    } else if (!ctrl && key === 'escape' && (drawing || drag)) reset();
    else if (!ctrl && drawing && key === 'backspace') back();
    else if (!ctrl && drawing && key === 'enter' && isMap) finish();
    else if (!ctrl && key === 'delete' && !e.repeat && !graphOpen && tab === 'regions') remove();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  const unavailable = doc.regions.length >= MAX_REGIONS;
  return (
    <>
      <Dialog title="世界规划" onClose={close}>
        <div
          className="wp-editor"
          data-workspace={tab}
          tabIndex={-1}
          ref={panel}
          onKeyDown={shortcut}
        >
          <div className="wp-toolbar" role="group" aria-label="规划工具">
            {graphOpen && active ? (
              <>
                <ToolButton icon={Map} label="返回地图" onClick={() => setShowGraph(false)} />
                <Separator />
                <strong className="wp-graph-name">材质图 · {active.name}</strong>
              </>
            ) : tab === 'city' ? (
              <>
                <div className="town-samples" role="group" aria-label="推荐城镇">
                  <ToolButton
                    label="滨水山城"
                    icon={Network}
                    active={doc.regions[0]?.name === '滨水山城' && !!doc.city?.joint}
                    disabled={busy}
                    title="载入联合选址示例，替换当前草稿，可撤销"
                    onClick={() => sampleCity('joint')}
                  />
                  <ToolButton
                    label="渔港小镇"
                    icon={Anchor}
                    disabled={busy}
                    active={
                      doc.regions[0]?.name === '渔港小镇' &&
                      doc.city?.zones[0]?.style === 'waterfront'
                    }
                    title="载入沿岸小镇和内置设施，替换草稿，可撤销"
                    onClick={() => sampleCity('waterfront')}
                  />
                  <ToolButton
                    label="山城"
                    icon={Mountain}
                    disabled={busy}
                    active={
                      doc.regions[0]?.name === '山城' && doc.city?.zones[0]?.style === 'hillside'
                    }
                    title="载入沿地势展开的山城和内置设施，替换草稿，可撤销"
                    onClick={() => sampleCity('hillside')}
                  />
                </div>
                <Separator />
                <ToolButton
                  label={inCityFlow ? '返回地图' : '生成流程'}
                  active={inCityFlow}
                  icon={inCityFlow ? Map : Network}
                  disabled={locked}
                  onClick={() => city.setWorkflow(!inCityFlow)}
                />
                <ToolButton
                  label="圈选新区"
                  icon={LandPlot}
                  title="画一个新的城镇预留区"
                  disabled={busy || unavailable}
                  onClick={() => start('reserve')}
                />
                <ToolButton
                  label="绘制道路"
                  icon={Route}
                  title="点击路线的起点、转折点和终点，完成后保留手绘路线"
                  active={!!sketch}
                  disabled={locked || city.plan.streets.length >= 32 || !city.plan.zones.length}
                  onClick={() => {
                    city.begin();
                    focusMap();
                  }}
                />
                <ToolButton
                  label="商街示例"
                  icon={Building2}
                  title="载入自动商街和示例小店，替换当前草稿，可撤销"
                  disabled={busy}
                  onClick={() => sampleCity('auto')}
                />
                <ToolButton
                  label="手绘示例"
                  icon={MapPinned}
                  title="载入一条手绘主街，替换当前草稿，可撤销"
                  disabled={busy}
                  onClick={() => sampleCity('manual')}
                />
                <ToolButton
                  label="跨河商街"
                  icon={Waves}
                  title="载入跨河桥梁与东岸商街，替换当前草稿，可撤销"
                  disabled={busy}
                  onClick={() => sampleCity('bridge')}
                />
              </>
            ) : tab === 'nature' ? (
              <strong>地形生态 · 选择地图上的位置</strong>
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
            <PlanMcp
              startMcp={startMcp}
              previewError={previewError || current?.error}
              retryPreview={() => {
                setResult(undefined);
                setRetry((n) => n + 1);
              }}
              doc={doc}
              preview={preview}
              selection={selection}
              disabled={busy || graphOpen || inCityFlow || confirm}
              commit={commit}
              undo={() => navigate(false)}
            />
            {!graphOpen && !inCityFlow && (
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
              {inCityFlow ? (
                <div className="city-flow-wrap" inert={city.testing || opening || city.reading}>
                  <CityFlow editor={city} />
                </div>
              ) : (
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
                    ) : sketch ? (
                      <>
                        <span>
                          路线 {sketch.points.length} / 64 点 · 宽 {sketch.width} 格
                        </span>
                        <ToolButton
                          label="撤回一点"
                          icon={CornerUpLeft}
                          disabled={!sketch.points.length}
                          onClick={city.back}
                        />
                        <ToolButton
                          label="完成路线"
                          icon={Check}
                          disabled={sketch.points.length < 2}
                          onClick={city.finish}
                        />
                        <ToolButton label="取消路线" icon={X} onClick={city.cancel} />
                      </>
                    ) : tab === 'city' ? (
                      <CityLayerButtons editor={city} />
                    ) : tab === 'nature' ? (
                      <span>
                        {naturalPick
                          ? '选中列 X ' + naturalPick[0] + ' · Z ' + naturalPick[1]
                          : '单击地图选择一列，在右侧设置地形和生态。'}
                      </span>
                    ) : (
                      <span>
                        {drag
                          ? '松开更新预览，Esc 取消拖动'
                          : !outlines
                            ? '轮廓已隐藏，开启后可编辑区域'
                            : '选择上方工具点画区域，拖动轮廓或顶点调整范围'}
                      </span>
                    )}
                    {!drawing && tab === 'regions' && (
                      <ToolButton
                        label="材质图"
                        icon={Workflow}
                        title={active ? '编辑选中区域的材质图' : '请先选择一个区域'}
                        disabled={busy || !active}
                        onClick={() => setShowGraph(true)}
                      />
                    )}
                  </div>
                  <div inert={opening || city.reading || city.testing} className="wp-map-wrapper">
                    <PlanMap
                      regions={tab === 'nature' ? projectedRegions(doc) : doc.regions}
                      city={tab === 'city' ? city.map : undefined}
                      picked={tab === 'nature' ? naturalPick : undefined}
                      onPick={tab === 'nature' ? setNaturalPick : undefined}
                      selection={selection}
                      preview={showPreview}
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
                    ) : sketch ? (
                      '沿预留区内的道路中心点画，至少两点。按 Enter 完成，Esc 取消。'
                    ) : !current ? (
                      '正在更新地形预览…'
                    ) : current.error ? (
                      <>
                        <span className="wp-warning" title={previewError}>
                          仅显示轮廓 · {previewError}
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
                    ) : city.trial?.preview && tab === 'city' ? (
                      <span>试算结果 · 尚未应用到草稿</span>
                    ) : conflict ? (
                      <span className="wp-warning" title={conflict}>
                        {conflict}
                      </span>
                    ) : tab === 'city' ? (
                      <span>
                        {city.pending
                          ? city.plan.joint
                            ? '地图保留上次结果，请先试排，再应用预览。'
                            : '正在调整。地图保留上次结果，点击「生成城市」生效。'
                          : doc.city
                            ? waterfront
                              ? '滨水布局 · 没有合适水域时自动改为顺坡布局。点场所名查看用途。'
                              : '选择地块可查看建筑、入口或留空原因。手绘路线以蓝线标记。'
                            : '先圈选新区，或试试「渔港小镇」「山城」。'}
                      </span>
                    ) : preview?.columns.some((c) => c[4]) ? (
                      <span className="wp-warning">红色标记为相邻地表的外泄风险，未模拟流体。</span>
                    ) : (
                      '河谷 · 只读地形预览'
                    )}
                  </div>
                </div>
              )}
              <div className="wp-sidebar">
                <div className="wp-tabs" role="group" aria-label="规划页面">
                  {(
                    [
                      ['regions', '区域规划', LandPlot],
                      ['city', '城市生成', Building2],
                      ['nature', '地形生态', Trees],
                    ] as const
                  ).map(([key, name, icon]) => (
                    <ToolButton
                      key={key}
                      label={name}
                      icon={icon}
                      active={tab === key}
                      disabled={busy}
                      onClick={() => switchTab(key)}
                    />
                  ))}
                </div>
                {tab === 'city' ? (
                  <CityPanel
                    editor={city}
                    doc={doc}
                    preview={showPreview}
                    selection={selection}
                    library={library}
                    select={select}
                    locked={locked}
                  />
                ) : tab === 'nature' ? (
                  <div className="wp-inspector wp-nature">
                    <NatureTools
                      doc={doc}
                      active={active}
                      preview={preview}
                      picked={naturalPick}
                      locked={busy}
                      onChange={(next) => commit(next, selection)}
                    />
                  </div>
                ) : (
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
                )}
              </div>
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
                  city.discard();
                  setTab('regions');
                  setNaturalPick(undefined);
                  commit(example, example.regions[0]?.id);
                  setOutlines(true);
                }}
              />
            )}
            <span role="status" title={error} className={error ? 'wp-warning' : ''}>
              {error ||
                (city.pending ? '城市设置待应用' : notice) ||
                (doc !== saved ? '草稿未保存' : '独立草稿 · 不写入世界')}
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
              title={conflict || (preview ? '只读三维预览' : '需要当前草稿的地形预览')}
              disabled={!preview || busy || !!conflict}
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
