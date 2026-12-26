import { useEffect, useState, type ReactNode } from 'react';
import { Scissors, X } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { XYZ } from '@owf/client';
import {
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
import type { BrowserView } from '../../../../packages/client/src/world-browser/desktop';
import { suggestHeight } from '../../../../packages/client/src/world-browser/estimate';
import type { RoofScope } from '../../../../packages/client/src/world-browser/roof-scope';
import type { Inspection, Outline } from '../../../../packages/client/src/world-browser/preflight';
import type { Pair } from './overview';
import { entityReport } from '../../../../packages/client/src/extraction/entity-policy';
import { EntityDetails, modeHint } from '../extraction/EntityReport';

const storageKey = 'owf.browser.selection.v1';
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
  ) => Promise<WorldExtraction | undefined>,
  tools?: {
    map: boolean;
    bedrock: boolean;
    expand: (scope: ExtractionSelection, item: Outline) => Promise<ExtractionSelection | undefined>;
    locate: (point: Pair) => Promise<RoofScope | undefined>;
    inspect: (scope: ExtractionSelection) => Promise<Inspection | undefined>;
  },
): ExtractionControls {
  const [roof, setRoof] = useState(false);
  const [inspection, setInspection] = useState<Inspection>();
  const [which, setWhich] = useState(0);
  const selected = inspection?.items[which];
  const [before, setBefore] = useState<ExtractionSelection>();
  const [open, setOpen] = useState(false);
  const [cutting, setCutting] = useState(false);
  const [selection, setSelection] = useState<ExtractionSelection>();
  const [check, setCheck] = useState<WorldExtraction>();
  const [notice, setNotice] = useState('');
  useEffect(() => {
    setCheck(undefined);
    setNotice('');
    setInspection(undefined);
  }, [view]);
  useEffect(() => {
    if (!tools?.map) setRoof(false);
  }, [tools?.map]);
  function update(value: ExtractionSelection) {
    setInspection(undefined);
    setRoof(false);
    setBefore(undefined);
    setSelection(value);
    setCheck(undefined);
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
    error = '';
  try {
    dims = selectionSize(selection);
  } catch (e) {
    error = (e as Error).message;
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
      setCheck(undefined);
      setNotice('');
      const result = await review(saved.selection, saved);
      if (result) {
        update(saved.selection);
        setCheck(result);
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
    <fieldset disabled={busy} className="wb-extraction" aria-label="提取单栋">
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
            <strong>Java · 无损</strong>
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
            {modeHint[mode]}
            {selection.geometry
              ? '受阻格可参与识别，含受阻格的对象不能保存。'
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
          拖动框选或填写两个对角坐标，起止格均包含。超出当前 3 × 3 区块时自动补读，水平各轴最多 128
          格，总计最多 65,536 格。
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
        ) : (
          <span className="wb-error">{error}</span>
        )}
        {before && <button onClick={() => update(before)}>恢复原框</button>}
        {tools && (
          <button
            disabled={!dims}
            onClick={async () => {
              setCheck(undefined);
              setNotice('');
              setInspection(undefined);
              setRoof(false);
              const next = await tools.inspect(selection);
              if (next) {
                setInspection(next);
                setWhich(0);
              }
            }}
          >
            预检边界
          </button>
        )}
        <button
          disabled={!dims}
          onClick={async () => {
            setNotice('');
            setCheck(undefined);
            setCheck(await review(selection));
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
          </>
        )}
      </div>
      {check?.mode && <EntityDetails src={check} report={entityReport(check)} />}
      {inspection && (
        <>
          <div className="wb-row wb-probe">
            <strong>只读预检 · {inspection.total} 项</strong>
            <span>受阻 {inspection.blocked.length} 格</span>
            {selected && (
              <>
                <select
                  aria-label="预检候选"
                  value={which}
                  onChange={(e) => setWhich(Number(e.target.value))}
                >
                  {inspection.items.map((c, i) => (
                    <option key={i} value={i}>
                      {c.name} · {c.count} 格
                      {c.incomplete ? ' · 不完整' : c.notes.length ? ' · 待核' : ''}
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
                .join(' · ') || '请核对选区后进入工作台。'}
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
