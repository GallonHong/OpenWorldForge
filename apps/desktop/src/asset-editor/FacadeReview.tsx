import { Detachable } from '../workspace/Detachable';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ScanLine, X, Undo2, Check, MapPin, CopyPlus, Layers, PaintBucket } from 'lucide-react';
import { blockColor } from '@owf/viewport';
import { BlockIcon, materialName } from '../BlockArtwork';
import { useFacadeTiles } from './facade-tiles';
import { ToolButton } from '@owf/ui';
import type { AssetLibraryStore, LibraryAssetEntry, EntranceMark } from '@owf/client';
import {
  decodeSchematic,
  encodeSchematic,
  type SchematicDocument,
} from '../../../../packages/client/src/archivox';
import {
  facadeIndex,
  facadePart,
  facadeProjection,
  facadeRoles,
  faces,
  canLabel,
  proposeFacade,
  styledBlocks,
  wallMaterials,
  type Face,
} from '../../../../packages/client/src/asset-editor/facade';
import './facade.css';

type Props = {
  store: AssetLibraryStore;
  entry: LibraryAssetEntry;
  version: number;
  onSaved?: () => void;
};
type Review = {
  entrance?: EntranceMark;
  doc: SchematicDocument;
  digest: string;
  revision: number;
  confirmed?: string;
  labels: Uint8Array;
};
const colors = ['#7c8999', '#f2b260', '#ed766e', '#a390e9', '#ffdb75', '#58cedd'];
const faceNames = ['南 +Z', '北 −Z', '东 +X', '西 −X', '屋顶'];
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function FacadeReview({ store, entry, version, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [face, setFace] = useState<Face>('+Z');
  const ref = { assetId: entry.assetId, version };
  async function open() {
    setWorking(true);
    setError('');
    try {
      const { version: info, entry: live } = await store.getVersion(ref);
      if (info.format !== 'schem') throw new Error('立面复核目前支持 Sponge 蓝图');
      const doc = await decodeSchematic(await store.getOriginalBytes(ref));
      const { width, height, length } = doc.size;
      if (
        info.facade !== undefined &&
        (info.facade.length !== width * height * length || !/^[0-5]+$/.test(info.facade))
      )
        throw new Error('此版本标注损坏，未覆盖原记录');
      const labels = info.facade ? Uint8Array.from(info.facade, Number) : proposeFacade(doc);
      const front = info.entrance?.face ?? info.part?.frontAxis;
      setFace(front && front !== 'unknown' ? front : '+Z');
      setReview({
        doc,
        labels,
        digest: info.digest,
        revision: live.revision ?? 0,
        confirmed: info.facade,
        entrance: info.entrance,
      });
      dialog.current?.showModal();
    } catch (e) {
      setError(message(e));
    } finally {
      setWorking(false);
    }
  }
  return (
    <>
      <ToolButton
        icon={ScanLine}
        label={working ? '正在分析…' : '识别与复核立面'}
        disabled={working}
        onClick={() => void open()}
      />
      {error && <span role="alert">{error}</span>}
      <Detachable id="facade" title="建筑立面复核" width={1080} height={740} active={!!review}>
        <dialog
          ref={dialog}
          className="facade-review"
          aria-label="建筑立面复核"
          onKeyDown={(e) => e.stopPropagation()}
          onClose={(e) => {
            if (!e.currentTarget.open) setReview(undefined);
          }}
        >
          {review && (
            <ReviewPanel
              store={store}
              entry={entry}
              version={version}
              onSaved={onSaved}
              initial={review}
              initialFace={face}
              close={() => dialog.current?.close()}
            />
          )}
        </dialog>
      </Detachable>
    </>
  );
}

function ReviewPanel({
  store,
  entry,
  version,
  onSaved,
  initial,
  initialFace,
  close,
}: Props & { initial: Review; initialFace: Face; close: () => void }) {
  const { doc } = initial;
  const [face, setFace] = useState(initialFace);
  const [role, setRole] = useState(1);
  const [entrance, setEntrance] = useState(initial.entrance);
  const [confirmedEntrance, setConfirmedEntrance] = useState(initial.entrance);
  const [picking, setPicking] = useState(false);
  const [labels, setLabels] = useState(initial.labels);
  const [confirmed, setConfirmed] = useState(initial.confirmed);
  const [revision, setRevision] = useState(initial.revision);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<keyof typeof wallMaterials>('minecraft:stone_bricks');
  const [focus, setFocus] = useState(0);
  const [mode, setMode] = useState<'original' | 'labels' | 'preview'>('labels');
  const [history, setHistory] = useState<{ at: number; old: number }[]>([]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height, offsets } = useMemo(() => facadeProjection(doc, face), [doc, face]);
  const { tiles, loading, hasPacks } = useFacadeTiles(doc.blocks, offsets, face);
  const encoded = useMemo(() => labels.join(''), [labels]);
  const saved = confirmed === encoded && confirmedEntrance === entrance;
  const counts = useMemo(() => {
    const c = facadeRoles.map(() => 0);
    for (const b of doc.blocks) {
      const n = labels[facadeIndex(doc, b)]!;
      c[n] = c[n]! + 1;
    }
    return c;
  }, [doc, labels]);
  const change = useMemo(
    () => (saved && role > 0 && role < 5 ? styledBlocks(doc, encoded, role, target) : undefined),
    [saved, doc, encoded, role, target],
  );
  const view = mode === 'preview' && !change ? 'labels' : mode;
  const blocks = view === 'preview' && change ? change.blocks : doc.blocks;
  const selected = blocks[offsets[focus]!];
  const shown = useMemo(() => {
    let textured = 0,
      total = 0;
    for (const i of offsets) {
      const b = blocks[i];
      if (b) {
        total++;
        if (tiles.has(b.state)) textured++;
      }
    }
    return { textured, total };
  }, [tiles, offsets, blocks]);
  const part = useMemo(() => facadePart(doc, labels, role, saved), [doc, labels, role, saved]);
  const scale = Math.max(1, Math.min(64, Math.floor(1536 / Math.max(width, height))));
  const projection = useMemo(() => {
    const base = document.createElement('canvas');
    base.width = width * scale;
    base.height = height * scale;
    const ctx = base.getContext('2d');
    if (!ctx) return base;
    ctx.imageSmoothingEnabled = false;
    const fallback = new Map<string, string>();
    offsets.forEach((index, i) => {
      const b = blocks[index];
      if (!b) return;
      const r = labels[facadeIndex(doc, b)]!;
      const x = (i % width) * scale,
        y = Math.floor(i / width) * scale;
      const tile = tiles.get(b.state);
      ctx.globalAlpha = 1;
      if (tile) ctx.drawImage(tile.image, x, y, scale, scale);
      else {
        let color = fallback.get(b.state);
        if (!color) {
          color = '#' + blockColor(b.state.split('[', 1)[0]!).toString(16).padStart(6, '0');
          fallback.set(b.state, color);
        }
        ctx.fillStyle = color;
        ctx.fillRect(x, y, scale, scale);
      }
      if (view === 'labels') {
        ctx.globalAlpha = tile ? (r === role ? 0.22 : 0.36) : 0.75;
        ctx.fillStyle = colors[r]!;
        ctx.fillRect(x, y, scale, scale);
        ctx.globalAlpha = 1;
        const neighbour = (j: number) => {
          const other = blocks[offsets[j]!];
          return other ? labels[facadeIndex(doc, other)] : undefined;
        };
        const line = Math.max(1, Math.floor(scale / 24));
        if (x === 0 || neighbour(i - 1) !== r) ctx.fillRect(x, y, line, scale);
        if (x + scale === base.width || neighbour(i + 1) !== r)
          ctx.fillRect(x + scale - line, y, line, scale);
        if (neighbour(i - width) !== r) ctx.fillRect(x, y, scale, line);
        if (neighbour(i + width) !== r) ctx.fillRect(x, y + scale - line, scale, line);
      }
      if (scale >= 12) {
        ctx.strokeStyle = '#14212e40';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, scale - 1, scale - 1);
      }
      if (
        view === 'labels' &&
        entrance &&
        face === entrance.face &&
        b.x === entrance.local[0] &&
        b.y === entrance.local[1] &&
        b.z === entrance.local[2]
      ) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#58f6af';
        ctx.beginPath();
        ctx.arc(
          ((i % width) + 0.5) * scale,
          (Math.floor(i / width) + 0.5) * scale,
          Math.max(1, scale * 0.21),
          0,
          2 * Math.PI,
        );
        ctx.fill();
        ctx.strokeStyle = '#082924';
        ctx.lineWidth = Math.max(1, scale / 28);
        ctx.stroke();
      }
    });
    return base;
  }, [doc, blocks, tiles, view, labels, role, scale, width, height, offsets, entrance, face]);
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, projection.width, projection.height);
    ctx.drawImage(projection, 0, 0);
    if (!selected) return;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1, Math.floor(scale / 24));
    const pad = ctx.lineWidth / 2;
    ctx.strokeRect(
      (focus % width) * scale + pad,
      Math.floor(focus / width) * scale + pad,
      scale - pad * 2,
      scale - pad * 2,
    );
  }, [projection, focus, selected, width, scale]);
  function mark(i: number, value: number) {
    const b = doc.blocks[offsets[i]!];
    if (!b || busy) return;
    if (view !== 'labels') {
      setStatus('切换到「标注」后可以修改部位。');
      return;
    }
    if (picking && face !== '+Y') {
      setEntrance({ face, local: [b.x, b.y, b.z] });
      setPicking(false);
      setStatus('入口已标记，保存后生效。通行性须在接路时复核。');
      return;
    }
    if (value !== 0 && !canLabel(b)) {
      setStatus('该格为受保护或未支持的方块，保留原貌。');
      return;
    }
    const at = facadeIndex(doc, b),
      old = labels[at]!;
    if (old === value) return;
    const next = labels.slice();
    next[at] = value;
    setLabels(next);
    setHistory((h) => [...h.slice(-255), { at, old }]);
    setStatus('');
  }
  function point(e: React.MouseEvent<HTMLCanvasElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.floor(((e.clientX - box.left) * width) / box.width),
      y = Math.floor(((e.clientY - box.top) * height) / box.height);
    return x >= 0 && x < width && y >= 0 && y < height ? x + y * width : -1;
  }
  async function save() {
    setBusy(true);
    try {
      const next = await store.confirmFacade(
        { assetId: entry.assetId, version },
        initial.digest,
        revision,
        encoded,
        entrance,
      );
      setRevision(next);
      setConfirmed(encoded);
      setConfirmedEntrance(entrance);
      setMode('original');
      setStatus('标注已保存到此版本。');
      onSaved?.();
    } catch (e) {
      setStatus(message(e));
    } finally {
      setBusy(false);
    }
  }
  async function makeCopy() {
    if (!change?.changed || !saved) return;
    setBusy(true);
    try {
      const bytes = await encodeSchematic(doc, change.blocks);
      const live = await store.getVersion({ assetId: entry.assetId, version });
      if (live.version.digest !== initial.digest || live.version.facade !== encoded)
        throw new Error('素材或标注已变化，请重新复核');
      const copy = await store.addAsset({
        name: 'facade.schem',
        displayName: entry.name.slice(0, 90) + ' · ' + facadeRoles[role] + '换材',
        bytes,
      });
      setStatus('已另存「' + copy.entry.name + '」，原件未改。');
      onSaved?.();
    } catch (e) {
      setStatus(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header>
        <ScanLine size={17} />
        <strong>立面复核</strong>
        <span>
          {entry.name} · v{version}
        </span>
        <small className="facade-size">
          {doc.size.width} × {doc.size.height} × {doc.size.length} 格
        </small>
        <ToolButton icon={X} compact label="关闭立面复核" disabled={busy} onClick={close} />
      </header>
      <div className="facade-content">
        <div className="facade-view">
          <div className="facade-controls">
            <div className="facade-faces" role="group" aria-label="投影方向">
              {faces.map((f, i) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={face === f}
                  onClick={() => {
                    setFace(f);
                    setPicking(false);
                    setFocus(0);
                  }}
                >
                  {faceNames[i]}
                </button>
              ))}
            </div>
            <div className="facade-faces" role="group" aria-label="显示效果">
              {(['original', 'labels', 'preview'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  disabled={v === 'preview' && !change}
                  aria-pressed={view === v}
                  onClick={() => {
                    setMode(v);
                    setStatus('');
                    setPicking(false);
                  }}
                >
                  {{ original: '原貌', labels: '标注', preview: '换材预览' }[v]}
                </button>
              ))}
            </div>
          </div>
          <div className="facade-surface">
            <canvas
              ref={canvas}
              data-textured={shown.textured}
              data-mode={view}
              aria-label="立面格点，方向键移动，回车标记，删除键保留"
              tabIndex={0}
              width={width * scale}
              height={height * scale}
              style={{ width: 'min(100%, ' + (360 * width) / height + 'px)' }}
              onMouseMove={(e) => {
                const i = point(e);
                if (i >= 0) setFocus(i);
              }}
              onClick={(e) => {
                const i = point(e);
                if (i >= 0) {
                  setFocus(i);
                  mark(i, role);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                mark(point(e), 0);
              }}
              onKeyDown={(e) => {
                const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
                const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
                if (dx || dy) {
                  e.preventDefault();
                  setFocus(
                    Math.min(height - 1, Math.max(0, Math.floor(focus / width) + dy)) * width +
                      Math.min(width - 1, Math.max(0, (focus % width) + dx)),
                  );
                }
                if (e.key === 'Enter' || e.key === 'Delete') {
                  e.preventDefault();
                  mark(focus, e.key === 'Delete' ? 0 : role);
                }
              }}
            />
          </div>
          <div className="facade-readout">
            {selected ? (
              <>
                <BlockIcon state={selected.state} size={27} />
                <span title={selected.state}>
                  {facadeRoles[labels[facadeIndex(doc, selected)]!]} ·{' '}
                  {materialName(selected.state)}
                </span>
                <small>{[selected.x, selected.y, selected.z].join(', ')}</small>
              </>
            ) : (
              <span>空白位置</span>
            )}
            <small title={selected ? tiles.get(selected.state)?.source : undefined}>
              {!hasPacks
                ? '示意色 · 可载入资源包'
                : loading
                  ? '读取贴图…'
                  : shown.textured === shown.total
                    ? '贴图已载入'
                    : '贴图 ' + shown.textured + ' / ' + shown.total + ' 格'}
            </small>
          </div>
        </div>
        <aside>
          <div className="facade-section">
            <Layers size={15} />
            <strong>建筑部位</strong>
            <small>{saved ? '已确认' : '待确认'}</small>
          </div>
          {facadeRoles.map((r, i) => (
            <button
              key={i}
              type="button"
              className="facade-role"
              aria-pressed={!picking && role === i}
              onClick={() => {
                setPicking(false);
                setMode('labels');
                setStatus('');
                setRole(i);
              }}
            >
              <i style={{ background: colors[i] }} />
              {r}
              <span>{counts[i]} 格</span>
            </button>
          ))}
          <button
            type="button"
            aria-pressed={picking}
            disabled={busy || face === '+Y'}
            onClick={() => {
              setMode('labels');
              setPicking(!picking);
              setStatus('');
            }}
          >
            <MapPin size={14} />
            {picking ? '点选门槛方块' : '标记入口'}
          </button>
          {entrance && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setEntrance(undefined);
                setPicking(false);
              }}
            >
              清除入口 {entrance.face} ({entrance.local.join(',')})
            </button>
          )}
          <button
            type="button"
            disabled={!history.length || busy}
            onClick={() => {
              const last = history.at(-1)!;
              setMode('labels');
              const next = labels.slice();
              next[last.at] = last.old;
              setLabels(next);
              setHistory(history.slice(0, -1));
              setStatus('');
            }}
          >
            <Undo2 size={14} />
            撤销打点
          </button>
          <button
            type="button"
            className="facade-primary"
            disabled={busy || saved}
            onClick={() => void save()}
          >
            <Check size={14} />
            确认并保存标注
          </button>
        </aside>
      </div>
      <footer>
        <div className="facade-copy">
          <PaintBucket size={15} />
          <strong>{part?.name ?? facadeRoles[role]}换材</strong>
          <span className="facade-material">{wallMaterials[target]}</span>
          <span>
            {change
              ? '替换 ' + change.changed + ' 格 · 跳过 ' + change.skipped + ' 格'
              : saved
                ? '请选择墙面、屋面、地基或窗框'
                : '保存标注后可换材'}
          </span>
          <button type="button" disabled={busy || !change?.changed} onClick={() => void makeCopy()}>
            <CopyPlus size={14} />
            另存为新素材
          </button>
        </div>
        <div className="facade-palette" role="group" aria-label="目标材质">
          {(Object.keys(wallMaterials) as (keyof typeof wallMaterials)[]).map((id) => (
            <button
              type="button"
              key={id}
              disabled={busy}
              aria-pressed={id === target}
              onClick={() => {
                setTarget(id);
                setStatus('');
                setPicking(false);
                if (change) setMode('preview');
              }}
            >
              <BlockIcon state={id} size={30} />
              <span>{wallMaterials[id]}</span>
            </button>
          ))}
        </div>
        <small>
          {view === 'labels' ? '左键标记，右键排除。' : '切回「标注」可重新打点。'}
          仅替换兼容的完整方块，单层墙的内外两面会一起变化。
        </small>
        {status && <div role="status">{status}</div>}
      </footer>
    </>
  );
}
