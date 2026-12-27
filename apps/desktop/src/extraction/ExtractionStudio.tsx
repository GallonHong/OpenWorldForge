import { useMemo, useRef, useState } from 'react';
import {
  Archive,
  Box,
  Camera,
  Check,
  Download,
  FolderPlus,
  Scissors,
  ScanSearch,
} from 'lucide-react';
import { Dialog, ToolButton } from '@owf/ui';
import { legacyCopyHint } from './EntityReport';
import { SmartStudio } from './SmartStudio';
import type { AssetLibraryStore, XYZ } from '@owf/client';
import {
  sourceBlocks,
  saveExtraction,
  splitBuildings,
  review,
  crop,
  encodePart,
  anchorShift,
  archive,
  exampleSeeds,
  type Snapshot,
  type Block,
  type Edit,
  type Split,
  type Owner,
  type Item,
} from '../../../../packages/client/src/extraction';
import { BuildingCapture, captureBuilding } from '../capture';
import { ReviewMap } from './ReviewMap';
import './extraction.css';

const roles = ['待核', 'A 栋', 'B 栋', '共享', '排除'];
function title(raw: string) {
  return (
    raw
      .trim()
      .replace(/[\\/:*?"<>|]/g, '_')
      .slice(0, 46) || '建筑副本'
  );
}
function firstSeeds(src: Snapshot, blocks: Block[]): [XYZ, XYZ] {
  if (src.source.sourceId === 'c7') return structuredClone(exampleSeeds);
  const byX = [...blocks].sort((a, b) => a.x - b.x || a.z - b.z || a.y - b.y);
  return [byX[0]!.at, byX.at(-1)!.at];
}
type ChangeSet = { changes: Edit[]; future: Edit[] };
function emptyHistory(): ChangeSet {
  return { changes: [], future: [] };
}
type Props = {
  src: Snapshot;
  library?: AssetLibraryStore;
  smart?: boolean;
  startMcp?: boolean;
  onClose: () => void;
  onStore: (name: string, bytes: Uint8Array) => Promise<void>;
  onOpen: (file: File) => Promise<void>;
};
export function ExtractionStudio({
  src,
  onClose,
  onStore,
  onOpen,
  smart = false,
  library,
  startMcp,
}: Props) {
  const direct = smart || !!src.geometry;
  const legacyHint = legacyCopyHint(src);
  const [recognizing, setRecognizing] = useState(direct);
  const [blind, setBlind] = useState(!!src.blindReference);
  const blocks = useMemo(() => sourceBlocks(src), [src]);
  const [side, setSide] = useState<1 | 2>(1);
  const [layer, setLayer] = useState<number | null>(null);
  const [isolate, setIsolate] = useState(false);
  const [picked, pick] = useState<Block>();
  const [seeds, setSeeds] = useState<[XYZ, XYZ]>(() => firstSeeds(src, blocks));
  const [split, setSplit] = useState<Split>();
  const [history, setHistory] = useState(emptyHistory);
  const [capture, setCapture] = useState(false);
  const [trim, setTrim] = useState(true);
  const [air, setAir] = useState(true);
  const [anchor, setAnchor] = useState<Partial<Record<1 | 2, XYZ>>>({});
  const [name, setName] = useState(title(src.source.displayName));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const result = useMemo(() => review(blocks, split, history.changes), [blocks, split, history]);
  const group = result.groups[side - 1]!;
  const includeAir = !split && air;
  const part = useMemo(
    () => (group.length ? crop(src, group, includeAir, trim) : null),
    [src, group, includeAir, trim],
  );
  const primary = group[0]?.at;
  const origin = anchor[side] ?? primary;
  const disabled = busy || !part || !!result.undecided || !confirmed;
  const coords = picked?.at;
  const partName = (id: number) => title(name) + (split ? (id === 1 ? '-A' : '-B') : '');
  function dirty() {
    setConfirmed(false);
    setStatus('');
    setAnchor({});
  }
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    try {
      await task();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  function correct(owner: Owner, plane = false) {
    if (!coords || busy) return;
    const [x, y, z] = coords;
    const min: XYZ = plane ? [src.min[0], y, src.min[2]] : [x, y, z];
    const max: XYZ = plane
      ? [src.min[0] + src.size[0] - 1, y, src.min[2] + src.size[2] - 1]
      : [x, y, z];
    dirty();
    setHistory({ changes: [...history.changes, { min, max, owner }], future: [] });
  }
  function changeHistory(undo: boolean) {
    const from = undo ? history.changes : history.future;
    const last = from.at(-1);
    if (!last) return;
    dirty();
    setHistory(
      undo
        ? { changes: from.slice(0, -1), future: [...history.future, last] }
        : { changes: [...history.changes, last], future: from.slice(0, -1) },
    );
  }
  function resetSplit() {
    setSide(1);
    setSplit(undefined);
    setHistory(emptyHistory());
    dirty();
    setIsolate(false);
  }
  function assignSeed(side: 0 | 1) {
    if (!coords) return;
    const next: [XYZ, XYZ] = [...seeds];
    next[side] = coords;
    setSeeds(next);
    resetSplit();
  }
  async function analyse() {
    const data = await splitBuildings(blocks, seeds);
    resetSplit();
    setSplit(data);
    setStatus('已提出候选边 ' + data.edges.length + ' 条。等距和不连通的格子请人工确认。');
  }
  function shareTies() {
    const indices = blocks
      .filter((_, i) => result.owners[i] === 0 && split?.distances[i]?.[0] != null)
      .map((b) => b.index);
    if (!indices.length) throw new Error('剩余待核格与种子不连通，请逐格指定或排除。');
    dirty();
    setHistory({
      changes: [...history.changes, { min: src.min, max: src.min, indices, owner: 3 }],
      future: [],
    });
  }
  async function output(action: 'open' | 'store' | 'download') {
    if (!part || !origin || disabled) return;
    anchorShift(part, origin);
    const { bytes, ext } = await encodePart(src, part);
    const file = partName(side) + ext;
    if (action === 'store') {
      await onStore(file, bytes);
      setStatus('已加入本机素材库。可在另一个工程中选择放置。');
    } else if (action === 'open') {
      await onOpen(new File([Uint8Array.from(bytes)], file));
    } else {
      setStatus(await saveExtraction(bytes));
    }
  }
  async function batch() {
    if (disabled) return;
    const request = new AbortController();
    abort.current = request;
    const signal = request.signal;
    try {
      const items: Item[] = [];
      const entries = [];
      const runId = crypto.randomUUID();
      for (const id of (split ? [1, 2] : [1]) as (1 | 2)[]) {
        const list = result.groups[id - 1]!;
        if (!list.length) throw new Error('存在空实例，请先调整归属');
        signal.throwIfAborted();
        const slice = crop(src, list, includeAir, trim);
        const transform = anchorShift(slice, anchor[id] ?? list[0]!.at);
        const file = await encodePart(src, slice);
        setStatus('正在拍摄 ' + partName(id));
        const shot = await captureBuilding(list, partName(id), { signal });
        const dir = id === 1 ? 'a/' : 'b/';
        items.push({ path: dir + 'building' + file.ext, body: file.bytes });
        for (const image of shot.images)
          items.push({ path: dir + image.filename, body: image.blob });
        items.push({ path: dir + 'capture.json', body: JSON.stringify(shot.manifest, null, 2) });
        entries.push({
          dir,
          name: partName(id),
          format: file.ext,
          transform,
          size: slice.size,
          solid: list.length,
          air: slice.cells.length - list.length,
          holes: slice.holes,
          entities: slice.entities.length,
          sourceIndices: list.map((b) => b.index),
        });
      }
      const report = {
        version: 1,
        runId,
        source: src.source.displayName,
        platform: src.source.platform,
        dimension: src.source.dimension,
        fingerprint: src.fingerprint,
        min: src.min,
        size: src.size,
        entries,
        seeds: split?.seeds,
        proposal: split?.owners,
        points: blocks.map((b) => b.at),
        corrections: history.changes,
        confirmed: result.owners,
        shared: result.shared,
        union: result.union,
        excluded: result.excluded,
        unresolved: result.undecided,
      };
      items.push({ path: 'manifest.json', body: JSON.stringify(report, null, 2) });
      const blob = await archive(items, signal);
      signal.throwIfAborted();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      signal.throwIfAborted();
      abort.current = null;
      setStatus('正在写出副本…');
      setStatus(await saveExtraction(bytes));
    } finally {
      abort.current = null;
    }
  }
  const allReviewed =
    !!part && result.undecided === 0 && (!split || result.groups.every((g) => g.length));
  const selectedIndex = blocks.findIndex((b) => b.index === picked?.index);
  if (src.geometry && !library)
    return (
      <Dialog title="智能识别工作台" onClose={onClose}>
        素材库尚未就绪，无法打开独立的几何识别批次。
      </Dialog>
    );
  if (recognizing && library)
    return (
      <SmartStudio
        src={src}
        startMcp={startMcp}
        library={library}
        blind={blind}
        onClose={
          direct
            ? onClose
            : () => {
                setRecognizing(false);
                setBlind(false);
              }
        }
      />
    );
  return (
    <Dialog
      title="单栋提取工作台"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="ex-work">
        <div className="ex-head">
          <input
            aria-label="副本名称"
            maxLength={46}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
          <span>
            {src.source.platform === 'java' ? 'Java' : '基岩'} · {src.size.join(' × ')} ·{' '}
            {blocks.length} 个方块
          </span>
          <ToolButton
            label="分栋复核"
            active={!capture}
            icon={Scissors}
            onClick={() => setCapture(false)}
          />
          {library && (
            <ToolButton
              label="智能识别"
              icon={ScanSearch}
              disabled={busy}
              onClick={() => setRecognizing(true)}
            />
          )}
          {library && (
            <ToolButton
              label="盲标参考"
              icon={ScanSearch}
              disabled={busy}
              title="先从空白开始，隐藏自动候选"
              onClick={() => {
                setBlind(true);
                setRecognizing(true);
              }}
            />
          )}
          <ToolButton
            label="摄影棚"
            active={capture}
            disabled={!group.length || busy}
            icon={Camera}
            onClick={() => setCapture(true)}
          />
        </div>
        {capture ? (
          <div className="ex-capture">
            <BuildingCapture blocks={group} name={partName(side)} />
          </div>
        ) : (
          <div className="ex-middle">
            <div className="ex-left">
              <div className="ex-row">
                <label>
                  剖切 Y{' '}
                  <select
                    aria-label="剖切 Y"
                    value={layer ?? ''}
                    onChange={(e) => {
                      setLayer(e.target.value === '' ? null : Number(e.target.value));
                      pick(undefined);
                    }}
                  >
                    <option value="">俯视全部</option>
                    {Array.from({ length: src.size[1] }, (_, i) => src.min[1] + i).map((y) => (
                      <option key={y}>{y}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={isolate}
                    onChange={(e) => setIsolate(e.target.checked)}
                  />
                  隔离当前栋
                </label>
                <button
                  disabled={busy || !history.changes.length}
                  onClick={() => changeHistory(true)}
                >
                  撤销纠错
                </button>
                <button
                  disabled={busy || !history.future.length}
                  onClick={() => changeHistory(false)}
                >
                  重做纠错
                </button>
              </div>
              <ReviewMap
                {...{
                  src,
                  blocks,
                  owners: result.owners,
                  layer,
                  isolated: isolate,
                  side,
                  seeds,
                  picked,
                  onPick: pick,
                }}
              />
              <div className="ex-summary">
                {[
                  'A 栋 ' + result.groups[0].length,
                  'B 栋 ' + result.groups[1].length,
                  '共享 ' + result.shared,
                  '待核 ' + result.undecided,
                  '排除 ' + result.excluded,
                  '回拼 ' + result.union,
                ].join('　')}
              </div>
            </div>
            <fieldset disabled={busy} className="ex-rail">
              <h3>主体种子</h3>
              {seeds.map((at, index) => (
                <button key={index} disabled={!coords} onClick={() => assignSeed(index as 0 | 1)}>
                  设为 {index ? 'B' : 'A'}　{at.join(', ')}
                </button>
              ))}
              <div className="ex-row">
                <button onClick={() => void run(analyse)} disabled={blocks.length < 2}>
                  双种子拆分
                </button>
                <button onClick={resetSplit}>恢复整栋</button>
              </div>
              <p>
                {split
                  ? '待核格包含等距边界或种子无法到达的部分。'
                  : '在剖面点选方块设置 A、B 种子。重新拆分将清除旧纠错。'}
              </p>
              <h3>归属修正</h3>
              <p>
                {picked
                  ? picked.at.join(', ') +
                    ' · ' +
                    roles[result.owners[selectedIndex]!] +
                    ' · ' +
                    (split?.distances[selectedIndex]?.map((d) => d ?? '不可达').join(' / ') ??
                      '未拆分')
                  : '请先点击地图上的方块'}
              </p>
              <div className="ex-row">
                {roles.map((label, i) => (
                  <button
                    key={label}
                    disabled={!picked || (!split && i !== 1 && i !== 4)}
                    onClick={() => correct(i as Owner)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                disabled={!split || !result.undecided}
                onClick={() => void run(async () => shareTies())}
              >
                等距待核格设为共享
              </button>
              <div className="ex-row">
                {([1, 2] as const).map((i) => (
                  <button
                    key={i}
                    disabled={!split || !picked || picked.y !== layer}
                    onClick={() => correct(i, true)}
                  >
                    整层归入 {i === 1 ? 'A' : 'B'}
                  </button>
                ))}
              </div>
              <h3>当前副本</h3>
              {legacyHint && <p>{legacyHint}</p>}
              {src.source.platform === 'java' && !src.dataVersion && (
                <p>来源未提供 Java 数据版本，导出将明确标为未知版本 0。</p>
              )}
              <div className="ex-row">
                {([1, 2] as const).map((i) => (
                  <button
                    key={i}
                    disabled={i === 2 && !split}
                    aria-pressed={side === i}
                    onClick={() => {
                      setSide(i);
                      setIsolate(true);
                    }}
                  >
                    {i === 1 ? '查看 A' : '查看 B'}
                  </button>
                ))}
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={trim}
                  onChange={(e) => {
                    setTrim(e.target.checked);
                    dirty();
                  }}
                />
                裁掉空白边缘
              </label>
              <label>
                <input
                  type="checkbox"
                  disabled={!!split}
                  checked={includeAir}
                  onChange={(e) => {
                    setAir(e.target.checked);
                    dirty();
                  }}
                />
                保留显式空气
              </label>
              <button
                disabled={!picked || !group.includes(picked)}
                onClick={() => {
                  setAnchor({ ...anchor, [side]: picked!.at });
                  setConfirmed(false);
                }}
              >
                用所选方块作锚点
              </button>
              <p>锚点 {origin?.join(', ') ?? '—'} · 记录到回拼清单</p>
              <p>
                {part
                  ? part.size.join(' × ') +
                    ' · 空气 ' +
                    (part.cells.length - group.length) +
                    ' · 孔洞 ' +
                    part.holes.length +
                    ' · 实体 ' +
                    part.entities.length
                  : '空实例'}
              </p>
              <p>
                孔洞不写入。{split ? '拆分后未分配的空气按孔洞导出。' : ''}
                {src.source.platform === 'java'
                  ? 'Java 使用 structure_void 表示孔洞。'
                  : '基岩副本不支持实体和附加层。'}
              </p>
            </fieldset>
          </div>
        )}
        <div className="ex-foot">
          <output>
            {status ||
              (!allReviewed
                ? '请处理未决格和空实例'
                : confirmed
                  ? '已确认 · 可保存独立副本'
                  : '先确认范围和归属，原始地图保持只读')}
          </output>
          {busy ? (
            <button onClick={() => abort.current?.abort()} disabled={!abort.current}>
              取消打包
            </button>
          ) : (
            <>
              <ToolButton
                label="确认归属"
                icon={Check}
                active={confirmed}
                disabled={!allReviewed}
                onClick={() => setConfirmed(true)}
              />
              <ToolButton
                label="加入素材库"
                icon={FolderPlus}
                disabled={disabled}
                onClick={() => void run(() => output('store'))}
              />
              <ToolButton
                label="打开副本"
                icon={Box}
                disabled={disabled}
                onClick={() => void run(() => output('open'))}
              />
              <ToolButton
                label="单栋导出"
                icon={Download}
                disabled={disabled}
                onClick={() => void run(() => output('download'))}
              />
              <ToolButton
                label="批量打包"
                icon={Archive}
                disabled={disabled}
                onClick={() => void run(batch)}
              />
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
