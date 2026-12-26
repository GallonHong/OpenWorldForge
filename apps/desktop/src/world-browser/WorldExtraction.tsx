import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Expand, Scissors, X } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { XYZ } from '@owf/client';
import {
  districtSize,
  extractionModes,
  type ExtractionMode,
  outsideWindow,
  parseBookmark,
  selectionSize,
  type ExtractionSelection,
  type ExtractionBox,
  type WindowBookmark,
  type WorldExtraction,
} from '../../../../packages/client/src/world-browser';
import type {
  BrowserView,
  DesktopWorld,
} from '../../../../packages/client/src/world-browser/desktop';
import { autoScope } from '../../../../packages/client/src/world-browser/auto-scope';
import { suggestHeight } from '../../../../packages/client/src/world-browser/estimate';
import type { RoofScope } from '../../../../packages/client/src/world-browser/roof-scope';
import type { Inspection, Outline } from '../../../../packages/client/src/world-browser/preflight';
import type { DistrictInspection } from '../../../../packages/client/src/world-browser/district';
import type { Pair } from './overview';
import { entityReport } from '../../../../packages/client/src/extraction/entity-policy';
import { EntityDetails, modeHint } from '../extraction/EntityReport';

const storageKey = 'owf.browser.selection.v1';
type Expansion = Awaited<ReturnType<typeof autoScope>>;
type Checked = { snapshot: WorldExtraction; expansion?: Expansion };

// Publish a replacement box only after the same live reader verifies the full
// selection. No intermediate observation can be opened as a workbench source.
export async function checkAutoScope(
  reader: Pick<DesktopWorld, 'observe' | 'extract'>,
  view: BrowserView,
  scope: ExtractionSelection,
  signal: AbortSignal,
  onVerify: () => void,
) {
  signal.throwIfAborted();
  const expansion = await autoScope(reader, view, scope, signal);
  signal.throwIfAborted();
  onVerify();
  const snapshot = await reader.extract(view, expansion.selection, signal);
  signal.throwIfAborted();
  return { snapshot, expansion };
}

export interface ExtractionControls {
  pickRoof?: (point: Pair) => void;
  inspection?: Inspection;
  highlighted?: Outline;
  toggle: ReactNode;
  panel: ReactNode;
  selection?: ExtractionSelection;
  cutting: boolean;
  draw: (box: ExtractionBox, subtract?: boolean) => void;
}

function initial(view: BrowserView): ExtractionSelection {
  const [x, z] = view.center;
  const cx = Math.floor(x / 16),
    cz = Math.floor(z / 16);
  const y = view.tiles.find((t) => t.chunkX === cx && t.chunkZ === cz)?.top[
    x - cx * 16 + 16 * (z - cz * 16)
  ];
  const top = y === undefined || y === -2147483648 ? 64 : y;
  const floor = Math.max(top - 4, Math.floor(top / 16) * 16);
  return {
    bounds: [
      [x - 2, floor, z - 2],
      [x + 2, top, z + 2],
    ],
    subtract: [],
  };
}

function BoxFields({
  name,
  box,
  set,
}: {
  name: string;
  box: ExtractionBox;
  set: (box: ExtractionBox) => void;
}) {
  return (
    <div className="wb-points">
      {box.map((p, i) => (
        <div key={i} className="wb-row">
          <span>
            {name}
            {i ? '终点' : '起点'}
          </span>
          {p.map((v, k) => (
            <label key={k}>
              {'XYZ'[k]}
              <input
                type="number"
                aria-label={name + (i ? '终点' : '起点') + 'XYZ'[k]}
                step="1"
                value={Number.isFinite(v) ? v : ''}
                onChange={(e) => {
                  const next: ExtractionBox = [[...box[0]], [...box[1]]];
                  next[i]![k] = e.currentTarget.valueAsNumber;
                  set(next);
                }}
              />
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}

export function useWorldExtraction(
  view: BrowserView | undefined,
  busy: boolean,
  review: (
    selection: ExtractionSelection,
    saved?: WindowBookmark,
    confirm?: string,
    blindReference?: boolean,
  ) => Promise<WorldExtraction | undefined>,
  tools?: {
    map: boolean;
    bedrock: boolean;
    java112?: boolean;
    auto: (
      scope: ExtractionSelection,
    ) => Promise<Awaited<ReturnType<typeof checkAutoScope>> | undefined>;
    expand: (scope: ExtractionSelection, item: Outline) => Promise<ExtractionSelection | undefined>;
    locate: (point: Pair) => Promise<RoofScope | undefined>;
    inspect: (scope: ExtractionSelection) => Promise<Inspection | undefined>;
    district: (scope: ExtractionSelection) => Promise<DistrictInspection | undefined>;
  },
): ExtractionControls {
  const [roof, setRoof] = useState(false);
  const [inspection, setInspection] = useState<Inspection | DistrictInspection>();
  const district = inspection && 'district' in inspection ? inspection : undefined;
  const pane = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (district && pane.current) pane.current.scrollTop = pane.current.scrollHeight;
  }, [district]);
  const [previous, setPrevious] = useState<{ report: DistrictInspection; index: number }>();
  const [which, setWhich] = useState(0);
  const selected = inspection?.items[which];
  const [before, setBefore] = useState<ExtractionSelection>();
  const [open, setOpen] = useState(false);
  const [cutting, setCutting] = useState(false);
  const [selection, setSelection] = useState<ExtractionSelection>();
  const [checked, setChecked] = useState<Checked>();
  const autoResult = useRef<HTMLParagraphElement>(null);
  const check = checked?.snapshot;
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (checked?.expansion) autoResult.current?.scrollIntoView({ block: 'nearest' });
  }, [checked]);
  useEffect(() => {
    setChecked(undefined);
    setNotice('');
    setInspection(undefined);
    setPrevious(undefined);
    setBefore(undefined);
  }, [view]);
  useEffect(() => {
    if (!tools?.map) setRoof(false);
  }, [tools?.map]);
  function update(value: ExtractionSelection) {
    setInspection(undefined);
    setPrevious(undefined);
    setRoof(false);
    setBefore(undefined);
    setSelection(value);
    setChecked(undefined);
    setNotice('');
  }
  function draw(box: ExtractionBox, subtract = cutting) {
    if (!selection || busy) return;
    if (!subtract) update({ ...selection, bounds: box, subtract: [] });
    else if (selection.subtract.length < 63)
      update({ ...selection, subtract: [...selection.subtract, box] });
  }
  const toggle = (
    <ToolButton
      icon={Scissors}
      label="提取建筑"
      active={open}
      disabled={busy}
      onClick={() => {
        setRoof(false);
        if (!selection && view) update(initial(view));
        setOpen(!open);
      }}
    />
  );
  if (!open || !selection || !view) return { toggle, panel: null, cutting: false, draw };
  async function locate(point: Pair) {
    if (!tools || busy || !selection || selection.subtract.length) return;
    const result = await tools.locate(point);
    if (!result) return;
    update({ ...selection, ...result.selection });
    setBefore(selection);
    setCutting(false);
    setNotice(
      `屋面线索 ${result.roofColumns} 列 · 估计街面 Y ${result.ground} · 顶部 Y ${result.top}。已预留 8 格地下空间，请预检边界。`,
    );
  }
  let dims: XYZ | undefined,
    large: XYZ | undefined,
    error = '';
  try {
    large = districtSize(selection);
    dims = selectionSize(selection);
  } catch (e) {
    error = (e as Error).message;
  }
  async function inspect(wide: boolean) {
    if (!tools || busy || !selection) return;
    setChecked(undefined);
    setNotice('');
    setInspection(undefined);
    setRoof(false);
    const next = await (wide ? tools.district : tools.inspect)(selection);
    if (next) {
      setInspection(next);
      setWhich(0);
    }
  }
  async function autoCheck() {
    if (!tools || !selection || busy || !dims) return;
    setChecked(undefined);
    setNotice('');
    setRoof(false);
    const result = await tools.auto(selection);
    if (!result) return;
    if (result.expansion.rounds > 0) {
      update(result.expansion.selection);
      setBefore(selection);
      if (district) setPrevious({ report: district, index: which });
      setCutting(false);
    }
    setChecked(result);
  }
  function save() {
    if (!view || !check || !selection) return;
    try {
      const saved: WindowBookmark = {
        version: 1,
        center: view.center,
        selection,
        fingerprint: check.fingerprint,
      };
      localStorage.setItem(storageKey, JSON.stringify(saved));
      setNotice('已记住位置和选区。重开原世界后可核验恢复，未保存世界方块。');
    } catch {
      setNotice('无法保存选区记录，请检查本地存储空间');
    }
  }
  async function restore() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) {
        setNotice('没有已保存的世界选区');
        return;
      }
      const saved = parseBookmark(raw);
      setChecked(undefined);
      setNotice('');
      const result = await review(saved.selection, saved);
      if (result) {
        update(saved.selection);
        setChecked({ snapshot: result });
        setCutting(false);
      }
    } catch {
      setNotice('选区记录损坏，请重新框选');
    }
  }
  const mode = selection.mode ?? 'lossless';
  function changeMode(next: ExtractionMode, geometry: boolean) {
    if (!selection) return;
    const flags = { mode: geometry ? next : undefined, geometry: geometry || undefined };
    update({ ...selection, ...flags });
    if (before) setBefore({ ...before, ...flags });
  }
  const panel = (
    <fieldset ref={pane} disabled={busy} className="wb-extraction" aria-label="提取单栋">
      {tools && (
        <div className="wb-row wb-transfer" data-extraction-mode={mode}>
          {tools.bedrock ? (
            <label>
              提取模式{' '}
              <select
                aria-label="提取模式"
                value={mode}
                onChange={(e) => {
                  const next = e.currentTarget.value as ExtractionMode;
                  changeMode(next, next !== 'lossless');
                }}
              >
                {Object.entries(extractionModes).map(([value, name]) => (
                  <option key={value} value={value}>
                    {name}
                    {value === 'building' ? '（推荐）' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <strong>{tools.java112 ? 'Java 1.12.x · 旧版复核' : 'Java · 无损'}</strong>
          )}
          <label>
            <input
              type="checkbox"
              aria-label="几何识别"
              checked={!!selection.geometry}
              disabled={mode !== 'lossless'}
              onChange={(e) => changeMode(mode, e.currentTarget.checked)}
            />
            几何识别
          </label>
          <span>
            {tools.java112
              ? '歧义方块和旧方块实体仅供观察。通过核对的副本使用 Java 1.20.1 方块状态。'
              : modeHint[mode]}
            {selection.geometry
              ? '受阻格可参与识别，含受阻格的对象不能保存。'
              : tools.java112
                ? '遇到受阻格将停止提取，请先预检边界。'
                : '遇到不可迁移的实体将停止提取。'}
          </span>
        </div>
      )}
      <div className="wb-row">
        <button
          aria-pressed={!cutting && !roof}
          onClick={() => {
            setRoof(false);
            setCutting(false);
          }}
        >
          框选范围
        </button>
        {tools?.map && (
          <button
            aria-pressed={roof}
            disabled={!!selection.subtract.length}
            title="点击屋顶自动建议范围。已有扣除时请先保留原框或重置。"
            onClick={() => {
              setCutting(false);
              setRoof(!roof);
            }}
          >
            点屋顶选楼
          </button>
        )}
        <button
          aria-pressed={cutting}
          onClick={() => {
            setRoof(false);
            setCutting(true);
          }}
        >
          框选扣除
        </button>
        <button onClick={() => draw([[...selection.bounds[0]], [...selection.bounds[0]]], true)}>
          添加扣除坐标
        </button>
        <button
          onClick={() => {
            setCutting(false);
            update({ ...selection, ...initial(view) });
          }}
        >
          重置到中心
        </button>
        <button onClick={() => void restore()}>核验并恢复选区</button>
        <button
          disabled={!dims}
          title="用选区最高点和周边街面估算 Y 范围，向下预留 8 格。不会自动提取。"
          onClick={() => {
            try {
              const suggested = suggestHeight(view, selection);
              update({ ...selection, ...suggested });
              setNotice('已按地表估高，向下预留 8 格。请复核地下室和屋顶边界，再检查选区。');
            } catch (err) {
              setNotice('未更改选区。' + (err instanceof Error ? err.message : String(err)));
            }
          }}
        >
          按地表估高
        </button>
      </div>
      {roof ? (
        <p role="status">在地图上单击目标屋顶。遇到连排或遮挡时请核对建议范围。</p>
      ) : (
        <p>
          拖动框选或填写起止格，含两端。单件最多 65,536 格，水平各轴最多 128 格。街区分析最多
          1,000,000 格，水平各轴最多 256 格，高度最多 512 格。
        </p>
      )}
      <div className="wb-boxes">
        <BoxFields
          name="范围"
          box={selection.bounds}
          set={(bounds) => update({ ...selection, bounds })}
        />
        {selection.subtract.map((box, i) => (
          <div key={i} className="wb-row">
            <BoxFields
              name={'扣除' + (i + 1)}
              box={box}
              set={(next) =>
                update({
                  ...selection,
                  subtract: selection.subtract.map((b, j) => (j === i ? next : b)),
                })
              }
            />
            <ToolButton
              compact
              icon={X}
              label={'移除扣除' + (i + 1)}
              onClick={() =>
                update({ ...selection, subtract: selection.subtract.filter((_, j) => j !== i) })
              }
            />
          </div>
        ))}
      </div>
      <div className="wb-row">
        {dims ? (
          <span>
            {outsideWindow(view.center, selection) && '跨窗口街区 · '}
            {dims.join(' × ')} 格
          </span>
        ) : large ? (
          <span className="wb-district-size">
            街区范围 · {large.join(' × ')} 格 · 请先分析，再框回单栋
          </span>
        ) : (
          <span className="wb-error">{error}</span>
        )}
        {before && (
          <button
            onClick={() => {
              update(before);
              if (previous) {
                setInspection(previous.report);
                setWhich(previous.index);
              }
            }}
          >
            恢复原框
          </button>
        )}
        {tools && (
          <>
            <button
              disabled={!large}
              className={large && !dims ? 'wb-extract-go' : undefined}
              title="按原范围分片只读分析，框回单栋后另行核对。"
              onClick={() => void inspect(true)}
            >
              街区分析
            </button>
            <button disabled={!dims} onClick={() => void inspect(false)}>
              预检边界
            </button>
            <button
              className="wb-auto-check"
              disabled={!dims}
              title="只读补查框选中心建筑触边的方向，保留扣除和提取模式。核对成功后可恢复原框。"
              onClick={() => void autoCheck()}
            >
              <Expand size={14} aria-hidden="true" />
              自动扩框并核对
            </button>
          </>
        )}
        <button
          disabled={!dims}
          onClick={async () => {
            setNotice('');
            setChecked(undefined);
            const snapshot = await review(selection);
            if (snapshot) setChecked({ snapshot });
          }}
        >
          核对选区
        </button>
        {check && (
          <>
            <span>
              方块 {check.cells.filter((c) => c[1] !== 0).length} · 显式空气{' '}
              {check.cells.filter((c) => c[1] === 0).length} · 扣除 {check.holes.length} · 实体{' '}
              {check.entities?.length ?? 0}
            </span>
            <button onClick={save}>记住选区</button>
            <button
              className="wb-extract-go"
              onClick={() => void review(selection, undefined, check.fingerprint)}
            >
              {selection.geometry ? '送入智能工作台' : '送入单栋工作台'}
            </button>
            {selection.geometry && (
              <button
                title="先从空白标注目标，不展示识别候选"
                onClick={() => void review(selection, undefined, check.fingerprint, true)}
              >
                盲标参考
              </button>
            )}
          </>
        )}
      </div>
      {checked?.expansion && (
        <p
          ref={autoResult}
          role="status"
          className="wb-auto-result"
          data-auto-rounds={checked.expansion.rounds}
          data-auto-reason={checked.expansion.reason}
        >
          <strong>{checked.expansion.rounds ? '已核对扩展范围' : '已核对原框'}</strong>
          {' · '}
          {checked.expansion.reason}
        </p>
      )}
      {check?.mode && <EntityDetails src={check} report={entityReport(check)} />}
      {inspection && (
        <>
          <div
            className={`wb-row wb-probe${district ? ' wb-district' : ''}`}
            data-district-count={district?.total}
            data-district-tiles={district?.district.tiles}
          >
            <strong>
              {district ? '街区候选' : '只读预检'} · {inspection.total} 项
            </strong>
            {district ? (
              <span>
                {district.district.tiles} 片 · 已知 {district.district.known} 格 · 扣除{' '}
                {district.district.holes} 格 · 受阻 {district.district.blocked} 格 · 重叠{' '}
                {district.district.overlap} 格
              </span>
            ) : (
              <span>受阻 {inspection.blocked.length} 格</span>
            )}
            {selected && (
              <>
                <select
                  aria-label={district ? '街区候选' : '预检候选'}
                  value={which}
                  onChange={(e) => setWhich(Number(e.target.value))}
                >
                  {inspection.items.map((c, i) => (
                    <option key={i} value={i}>
                      {c.name} · {c.count} 格
                      {c.incomplete ? ' · 不完整' : c.notes.length ? ' · 待核' : ''}
                      {c.restricted ? ` · 受限 ${c.restricted} 格` : ''}
                    </option>
                  ))}
                </select>
                {selected.adjustment && (
                  <button
                    onClick={async () => {
                      const result =
                        selected.incomplete && tools
                          ? await tools.expand(selection, selected)
                          : selected.adjustment;
                      if (!result) return;
                      update({ ...selection, ...result });
                      if (district) setPrevious({ report: district, index: which });
                      setBefore(selection);
                      setCutting(false);
                      setNotice('已调整建议框。请重新核对实际范围，未提取或入库。');
                    }}
                  >
                    {selected.label}
                  </button>
                )}
              </>
            )}
          </div>
          {(inspection.note || selected) && (
            <p role="status">
              {[inspection.note, selected?.reason, selected?.notes[0]]
                .filter(Boolean)
                .join(' · ') ||
                (district ? '请先框回此栋，再核对选区。' : '请核对选区后进入工作台。')}
            </p>
          )}
          {selected && (district || !!selected.restricted) && (
            <p className="wb-district-box">
              候选边界 XYZ · ({selected.box[0].join(', ')}) 至 ({selected.box[1].join(', ')})
              {selected.restricted
                ? ` · 含 ${selected.restricted} 个受限实心格，含受限格的对象不能保存。`
                : ''}
            </p>
          )}
          {inspection.blocked.length > 0 && (
            <details className="wb-blockers">
              <summary>
                红色标记 · {inspection.blocked[0]!.reason}（{inspection.blocked[0]!.at.join(', ')}）
              </summary>
              {inspection.blocked.slice(0, 32).map(({ at, reason }) => (
                <div key={at.join(',')}>
                  {at.join(', ')} · {reason}
                </div>
              ))}
              {inspection.blocked.length > 32 && (
                <span>仅列前 32 格。请缩小范围查看其余位置。</span>
              )}
            </details>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </fieldset>
  );
  return {
    toggle,
    panel,
    selection,
    cutting,
    draw,
    inspection,
    highlighted: selected,
    pickRoof: tools?.map && roof ? (point) => void locate(point) : undefined,
  };
}
