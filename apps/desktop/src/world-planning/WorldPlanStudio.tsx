import { useContext, useEffect, useRef, useState } from 'react';
import { Box, Grid3X3, Layers3, MountainSnow, RotateCcw, Undo2 } from 'lucide-react';
import { Dialog, Separator, ToolButton } from '@owf/ui';
import { createViewport, type LodStats, type View } from '@owf/viewport';
import {
  cancelWorldPlan,
  isWorldPlan,
  meshWorldPlan,
  previewWorldPlan,
  riverValleyExample,
  type PlanDocument,
  isTownHouse,
  type XYZ,
  type AssetLibraryStore,
  type VoxelPreview,
} from '@owf/client';
import { ArtworkPacks } from '../BlockArtwork';
import { WorldPlanner } from './WorldPlanner';
import { uses, purposes } from './joint-edit';
import { placeInfo } from './town-map';
import './plan-scene.css';

const key = 'owf.world-planning.river-valley.v1';
function loadDraft() {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { doc: riverValleyExample() };
    const doc: unknown = JSON.parse(raw);
    if (isWorldPlan(doc)) return { doc };
  } catch {
    /* Preserve the unavailable draft until the user explicitly saves. */
  }
  return {
    doc: riverValleyExample(),
    warning: '本机草稿不可用，正在显示河谷示例。保存新草稿将替换原记录。',
  };
}
export function saveWorldPlan(doc: PlanDocument) {
  if (!isWorldPlan(doc)) throw new Error('草稿有无效的区域参数');
  localStorage.setItem(key, JSON.stringify(doc));
}

type Viewport = ReturnType<typeof createViewport>;
type Model = {
  data: VoxelPreview;
  doc: PlanDocument;
  leaks: number;
  places?: { name: string; at: XYZ }[];
};
const noop = () => {};
function positionScene(viewport: Viewport, view: View) {
  viewport.setView(view);
  if (view !== 'iso') return;
  // Look down from the west bank so the floor of the lake and tree line stay visible.
  const pose = viewport.capture();
  const [x, y, z] = pose.target;
  const offset = (pose.position[2] - z) / 36;
  viewport.restore({
    ...pose,
    zoom: 1.34,
    position: [x - 22 * offset, y + 40 * offset, z + 36 * offset],
  });
}
function PlanScene({
  model,
  close,
  copy,
}: {
  model: Model;
  close: () => void;
  copy: (doc: PlanDocument) => Promise<void>;
}) {
  const packs = useContext(ArtworkPacks);
  const [coverage, setCoverage] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<Viewport | null>(null);
  const [lod, setLod] = useState(true);
  const [view, setView] = useState<View>('iso');
  const [placeIndex, setPlaceIndex] = useState('');
  const [stats, setStats] = useState<LodStats>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const height = model.data.max[1] - model.data.min[1] + 1;
  const reason = model.leaks
    ? '有 ' + model.leaks + ' 处湖岸或水位风险，调整后可创建副本。'
    : height > 61
      ? '地形高 ' + height + ' 格，128 × 128 蓝图最多 61 层。请降低峰高或减小湖深。'
      : '';
  useEffect(() => {
    let instance: Viewport | undefined;
    try {
      instance = createViewport(canvas.current!, {
        onBlock: noop,
        onSelection: noop,
        onPick: noop,
        onFlight: noop,
        onRotate: noop,
        onSpeed: noop,
        onLodChange: setStats,
      });
      viewport.current = instance;
      instance.showGrid(false);
      instance.loadWorld(model.data);
      instance.setMode('select');
      positionScene(instance, 'iso');
      setStats(instance.lodStats());
    } catch (e) {
      setMessage('三维显示失败 · ' + String(e));
    }
    return () => {
      viewport.current = null;
      instance?.dispose();
    };
  }, [model]);
  useEffect(() => {
    const task = new AbortController();
    const request = viewport.current?.applyPacks(packs, task.signal);
    setCoverage(packs.length ? '正在加载贴图…' : '未启用资源包 · 示意色');
    request
      ?.then((report) => {
        if (!task.signal.aborted && packs.length)
          setCoverage(
            report?.total
              ? '贴图覆盖 ' +
                  Math.floor((report.matched * 100) / report.total) +
                  '%' +
                  (report.matched < report.total ? ' · 缺失处用示意色' : '')
              : '无匹配贴图 · 示意色',
          );
      })
      .catch(() => {
        if (!task.signal.aborted) setCoverage('贴图不可用 · 示意色');
      });
    return () => task.abort();
  }, [packs, model]);
  function focusPlace(value: string) {
    const viewer = viewport.current;
    if (!viewer) return;
    if (!value) {
      orient('iso');
      return;
    }
    const place = model.places?.[Number(value)];
    if (!place) return;
    positionScene(viewer, 'iso');
    const camera = viewer.capture();
    const origin = viewer.worldFrame().origin;
    const target: XYZ = [
      place.at[0] + 0.5 - origin[0],
      place.at[1] + 1.5 - origin[1],
      place.at[2] + 0.5 - origin[2],
    ];
    const position = camera.position.map((p, i) => p - camera.target[i]! + target[i]!) as XYZ;
    viewer.restore({ ...camera, target, position, zoom: 4.6 });
    setView('iso');
    setPlaceIndex(value);
  }
  function orient(next: View) {
    setPlaceIndex('');
    setView(next);
    if (viewport.current) positionScene(viewport.current, next);
  }
  async function create() {
    if (busy || reason) return;
    setBusy(true);
    setMessage('');
    try {
      await copy(model.doc);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title="三维规划预览"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="plan-scene">
        <div className="plan-scene-bar" role="group" aria-label="规划视角">
          <ToolButton icon={Undo2} label="返回圈选" disabled={busy} onClick={close} />
          <Separator />
          <ToolButton
            icon={MountainSnow}
            label="轴测"
            active={view === 'iso'}
            onClick={() => orient('iso')}
          />
          <ToolButton
            icon={Grid3X3}
            label="俯视"
            active={view === 'top'}
            onClick={() => orient('top')}
          />
          <ToolButton
            icon={Box}
            label="透视"
            active={view === 'perspective'}
            onClick={() => orient('perspective')}
          />
          <ToolButton icon={RotateCcw} label="复位视角" compact onClick={() => orient(view)} />
          <ToolButton
            icon={Layers3}
            label="自动 LOD"
            title="远景简化，放大后恢复完整方块。关闭时显示全部精细网格。"
            active={lod}
            onClick={() => {
              viewport.current?.setLod(!lod);
              setLod(!lod);
            }}
          />
          {!!model.places?.length && (
            <select
              className="town-camera"
              aria-label="定位场所"
              value={placeIndex}
              onChange={(e) => focusPlace(e.target.value)}
            >
              <option value="">城镇全景</option>
              {model.places.map((place, i) => (
                <option key={i} value={String(i)}>
                  {place.name} · {place.at[0]}, {place.at[2]}
                </option>
              ))}
            </select>
          )}
        </div>
        <canvas ref={canvas} aria-label="规划地形三维视口" />
        <div className="plan-scene-stats">
          <output aria-label="远景细节统计">
            {stats && (
              <>
                简化 {stats.simplified} / {stats.total} 页　·　网格{' '}
                {stats.visibleTriangles.toLocaleString()} / {stats.fullTriangles.toLocaleString()}{' '}
                三角形
              </>
            )}
          </output>
          <output aria-label="规划贴图覆盖">{coverage}</output>
          <span>Alt + 左键旋转 · 中键平移 · 滚轮缩放</span>
        </div>
        <div className="plan-scene-actions">
          <span role="status" className={message || reason ? 'plan-scene-warning' : undefined}>
            {message ||
              reason ||
              (busy
                ? '正在生成全精度蓝图…'
                : '只读预览。创建副本会保存本机草稿，并以完整方块打开独立的 Java 蓝图。')}
          </span>
          <ToolButton
            icon={Box}
            label="保存草稿并打开副本"
            disabled={busy || !!reason}
            onClick={() => void create()}
          />
        </div>
      </div>
    </Dialog>
  );
}

export function WorldPlanStudio({
  library,
  startMcp,
  onClose,
  onCopy,
  onDirty,
}: {
  startMcp?: boolean;
  onClose: () => void;
  onCopy: (doc: PlanDocument) => Promise<void>;
  library?: AssetLibraryStore;
  onDirty: (dirty: boolean) => void;
}) {
  const [initial] = useState(loadDraft);
  const [warning, setWarning] = useState(initial.warning);
  const [model, setModel] = useState<Model>();
  useEffect(
    () => () => {
      cancelWorldPlan();
      onDirty(false);
    },
    [onDirty],
  );
  return (
    <>
      <WorldPlanner
        initial={initial.doc}
        startMcp={startMcp && !initial.warning}
        library={library}
        onDirty={onDirty}
        onClose={onClose}
        onSave={saveWorldPlan}
        onPreview={previewWorldPlan}
        onOpen3D={async (doc, report) => {
          const data = await meshWorldPlan(doc);
          setModel({
            doc,
            data,
            places: [
              ...(report.city?.joint?.objects ?? [])
                .filter((o) => o.state !== 'removed')
                .flatMap((o) =>
                  o.doors.map((d) => ({
                    name:
                      uses[o.use] +
                      ' · ' +
                      purposes[d.purpose] +
                      '门 Y ' +
                      d.at[1] +
                      (d.reserved ? '（预留）' : ''),
                    at: d.at,
                  })),
                ),
              ...(report.city?.places ?? []).map((p) => ({
                name: placeInfo[p.kind].name,
                at: p.at,
              })),
              ...(doc.city?.assets ?? []).filter(isTownHouse).flatMap((a) => {
                const house = report.city?.buildings.find(
                  (b) => b.assetId === a.id && b.version === a.version,
                );
                return house ? [{ name: '内置样板 · ' + a.name, at: house.entrance }] : [];
              }),
            ],
            leaks: report.columns.filter((c) => c[4]).length,
          });
        }}
      />
      {warning && (
        <Dialog title="世界规划草稿" onClose={() => setWarning(undefined)}>
          {warning}
          {startMcp && <p>规划 MCP 尚未启用。核对当前草稿后，可在「规划 MCP」中手动启用。</p>}
        </Dialog>
      )}
      {model && <PlanScene model={model} close={() => setModel(undefined)} copy={onCopy} />}
    </>
  );
}
