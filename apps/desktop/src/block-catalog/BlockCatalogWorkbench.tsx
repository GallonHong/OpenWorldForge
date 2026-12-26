import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, Clock3, Layers, Star, Trash2 } from 'lucide-react';
import { SearchField, Select, ToolButton } from '@owf/ui';
import type { PackSource } from '@owf/client';
import {
  canonicalIdentityKey,
  displayName,
  recordForEntry,
  searchCatalog,
  type BlockCatalog,
  type MaterialSelectionRecord,
  type Platform,
  type ProjectHotbarState,
} from '../../../../packages/client/src/block-catalog';
import { CatalogThumbnail } from '../CatalogThumbnail';
import { BlockStateEditor } from './BlockStateEditor';
import './block-catalog.css';

type Qualification = { canPlace: boolean; canExport: boolean; reason?: string };
export interface BlockCatalogWorkbenchProps {
  catalog: BlockCatalog;
  platform: Platform;
  hotbar: ProjectHotbarState;
  current: MaterialSelectionRecord | null;
  capabilities: ReadonlyMap<string, Qualification>;
  probe: (record: MaterialSelectionRecord) => Promise<Qualification>;
  onUse: (record: MaterialSelectionRecord) => void;
  onAssignSlot: (index: number, record: MaterialSelectionRecord | null) => void;
  onToggleFavorite: (id: string) => void;
  packs: readonly PackSource[];
  busy: boolean;
  error?: string;
}

const categories = {
  all: '全部分类',
  stone: '石材',
  wood: '木材',
  building: '建筑构件',
  wool: '染色',
  nature: '自然',
  decor: '装饰',
  redstone: '功能',
};
const pageSize = 48;
type Collection = 'all' | 'recent' | 'favorites';

export function BlockCatalogWorkbench(props: BlockCatalogWorkbenchProps) {
  const { catalog, platform, hotbar, current, capabilities, packs, busy, error, onAssignSlot } =
    props;
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<keyof typeof categories>('all');
  const [collection, setCollection] = useState<Collection>('all');
  const [showAll, setShowAll] = useState(false);
  const [page, setPage] = useState(0);
  const [slot, setSlot] = useState(0);
  const [record, setRecord] = useState(current);
  const search = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const lookup = catalog.byPlatformId[platform];
  const entries = catalog[platform];
  const available = entries.filter((e) => capabilities.get(e.id)?.canPlace);
  const exportCount = entries.filter((e) => capabilities.get(e.id)?.canExport).length;
  const recent = new Map<string, MaterialSelectionRecord>();
  for (const r of hotbar.recent)
    if (r.platform === platform && !recent.has(r.id)) recent.set(r.id, r);
  const filtered = searchCatalog(catalog, platform, query, category).filter(
    (e) =>
      (showAll || capabilities.get(e.id)?.canPlace) &&
      (collection === 'all' ||
        (collection === 'recent' ? recent.has(e.id) : hotbar.favorites.includes(e.id))),
  );
  if (collection === 'recent') {
    const order = [...recent.keys()];
    filtered.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const index = Math.min(page, pages - 1);
  const matches = filtered.slice(index * pageSize, (index + 1) * pageSize);
  const focusedCard = matches.find((e) => e.id === record?.id) ?? matches[0];
  const active = record?.platform === platform ? lookup.get(record.id) : undefined;
  const version = platform === 'java' ? 'Java 1.20.1' : '基岩 1.20.0';
  useEffect(() => {
    const frame = requestAnimationFrame(() => search.current?.querySelector('input')?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  function toggle(mode: Collection) {
    setCollection(collection === mode ? 'all' : mode);
    setPage(0);
  }
  function loadSlot(i: number) {
    setSlot(i);
    const saved = hotbar.slots[i];
    if (saved) setRecord(saved);
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      e.stopPropagation();
      return;
    }
    if (
      e.key === 'Escape' &&
      e.target instanceof HTMLInputElement &&
      e.target.type === 'search' &&
      query
    ) {
      e.preventDefault();
      e.stopPropagation();
      setQuery('');
      setPage(0);
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      search.current?.querySelector('input')?.select();
      return;
    }
    if (
      e.target instanceof HTMLInputElement &&
      e.target.type === 'search' &&
      (e.key === 'Enter' || e.key === 'ArrowDown')
    ) {
      const first = grid.current?.querySelector<HTMLButtonElement>('.bc-card');
      if (first) {
        e.preventDefault();
        first.focus();
        if (e.key === 'Enter') first.click();
      }
      return;
    }
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    if (
      grid.current &&
      e.target instanceof HTMLButtonElement &&
      e.target.classList.contains('bc-card') &&
      e.key.startsWith('Arrow')
    ) {
      const items = Array.from(grid.current.querySelectorAll<HTMLButtonElement>('.bc-card'));
      const columns = getComputedStyle(grid.current).gridTemplateColumns.split(' ').length;
      const step: Record<string, number> = {
        ArrowRight: 1,
        ArrowLeft: -1,
        ArrowUp: -columns,
        ArrowDown: columns,
      };
      e.preventDefault();
      items[items.indexOf(e.target) + (step[e.key] ?? 0)]?.focus();
      return;
    }
    if (/^[1-9]$/.test(e.key)) {
      e.preventDefault();
      loadSlot(Number(e.key) - 1);
    }
  }
  return (
    <div className="bc-panel" onKeyDownCapture={keys}>
      <div className="bc-row bc-toolbar">
        <div ref={search}>
          <SearchField
            label="搜索方块（中英文或 ID）"
            value={query}
            onChange={(text) => {
              setQuery(text);
              setPage(0);
            }}
          />
        </div>
        <Select
          label="方块分类"
          icon={Layers}
          options={categories}
          value={category}
          onChange={(value) => {
            setCategory(value);
            setPage(0);
          }}
        />
        <ToolButton
          icon={Clock3}
          label="最近使用"
          active={collection === 'recent'}
          onClick={() => toggle('recent')}
        />
        <ToolButton
          icon={Star}
          label="收藏"
          active={collection === 'favorites'}
          onClick={() => toggle('favorites')}
        />
        <label className="bc-row">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => {
              setShowAll(e.target.checked);
              setPage(0);
            }}
          />
          显示全部
        </label>
      </div>
      {error && (
        <div role="alert" className="bc-error bc-message">
          {error}
        </div>
      )}
      <div className="bc-workspace">
        <section className="bc-browser" aria-label="方块目录">
          <div className="bc-row bc-summary">
            <strong>{version}</strong>
            <span>目录 {entries.length} ID</span>
            <span>可放置 {available.length}</span>
            <span>可导出 {exportCount}</span>
          </div>
          <div
            key={JSON.stringify([query, category, collection, showAll, index])}
            ref={grid}
            className="bc-grid"
            role="group"
            aria-label="方块卡片网格"
          >
            {matches.length === 0 && (
              <div className="bc-empty" role="status">
                {busy
                  ? '正在读取目录…'
                  : collection === 'recent'
                    ? '暂无匹配的最近记录'
                    : collection === 'favorites'
                      ? '暂无匹配的收藏'
                      : '没有匹配的方块'}
                {!busy && !showAll && (
                  <button type="button" onClick={() => setShowAll(true)}>
                    显示全部
                  </button>
                )}
              </div>
            )}
            {matches.map((entry) => {
              const candidate =
                (collection === 'recent' ? recent.get(entry.id) : undefined) ??
                recordForEntry(entry, query);
              const name = displayName(entry, candidate.properties);
              const capability = capabilities.get(entry.id);
              const summary = capability?.canPlace
                ? capability.canExport
                  ? '可放置 · 可导出'
                  : '可放置 · 导出未验证'
                : (capability?.reason ?? '资格未验证');
              return (
                <button
                  type="button"
                  className="bc-card"
                  tabIndex={entry === focusedCard ? 0 : -1}
                  key={entry.id}
                  aria-pressed={active?.id === entry.id}
                  title={[
                    name,
                    entry.enName,
                    canonicalIdentityKey(candidate),
                    version,
                    summary,
                  ].join('\n')}
                  onClick={() => setRecord(candidate)}
                >
                  <CatalogThumbnail record={candidate} packs={packs} />
                  {hotbar.favorites.includes(entry.id) && (
                    <Star className="bc-star" aria-label="已收藏" />
                  )}
                  <span>{name}</span>
                  <small>{capability?.canPlace ? entry.bareId : '仅可查看'}</small>
                </button>
              );
            })}
          </div>
          <div className="bc-row bc-pager">
            <span role="status">{filtered.length} 项</span>
            <ToolButton
              icon={ChevronLeft}
              label="上一页"
              compact
              disabled={!index}
              onClick={() => setPage(index - 1)}
            />
            <span>
              {index + 1} / {pages}
            </span>
            <ToolButton
              icon={ChevronRight}
              label="下一页"
              compact
              disabled={index + 1 >= pages}
              onClick={() => setPage(index + 1)}
            />
          </div>
        </section>
        {record ? (
          <BlockStateEditor
            {...props}
            entry={active}
            record={record}
            onChange={setRecord}
            slot={slot}
            onSlotChange={setSlot}
          />
        ) : (
          <div className="bc-empty">选择方块以查看状态</div>
        )}
      </div>
      <div className="bc-row bc-footer">
        <div className="bc-hotbar" role="group" aria-label="九槽快捷栏">
          {hotbar.slots.map((saved, i) => {
            const entry = saved && catalog.byPlatformId[saved.platform].get(saved.id);
            const name = saved ? (entry ? displayName(entry, saved.properties) : saved.id) : '空槽';
            return (
              <button
                key={i}
                type="button"
                className="bc-slot"
                aria-pressed={slot === i}
                aria-label={'调用槽 ' + (i + 1) + ' ' + name}
                title={
                  saved
                    ? [
                        name,
                        canonicalIdentityKey(saved),
                        saved.platform + ' ' + saved.version,
                        '调用后重新校验',
                      ].join('\n')
                    : '空槽 ' + (i + 1)
                }
                onClick={() => loadSlot(i)}
              >
                <kbd>{i + 1}</kbd>
                {saved && entry && <CatalogThumbnail record={saved} packs={packs} size={24} />}
                <span>{saved ? name : '—'}</span>
              </button>
            );
          })}
        </div>
        <ToolButton
          icon={Trash2}
          label={'清空槽 ' + (slot + 1)}
          disabled={busy || !hotbar.slots[slot]}
          onClick={() => onAssignSlot(slot, null)}
        />
      </div>
    </div>
  );
}
