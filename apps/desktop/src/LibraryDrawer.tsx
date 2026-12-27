import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import {
  BoxSelect,
  ChevronDown,
  Clock,
  Layers,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  buildPlaceholderSvg,
  svgToDataUrl,
  type AssetLibraryStore,
  type LibraryAssetEntry,
  type LibraryBatchFailure,
  type LibraryFormat,
  type LibraryVersionRef,
  type PartSource,
  type EntranceMark,
  type ThumbnailQueue,
} from '@owf/client';
import { ToolButton } from '@owf/ui';
import { clamp } from './layout';
import { FacadeReview } from './asset-editor/FacadeReview';
import './library.css';

export const LIBRARY_DRAG_MIME = 'application/x-owf-library-ref';
const PAGE_SIZE = 12;

function formatBytes(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function ThumbnailImage({ entry, thumbs }: { entry: LibraryAssetEntry; thumbs: ThumbnailQueue }) {
  const placeholder = svgToDataUrl(buildPlaceholderSvg(entry.format, entry.platform));
  const [src, setSrc] = useState(placeholder);

  useEffect(() => {
    let active = true;
    void thumbs
      .load({ assetId: entry.assetId, version: entry.latestVersion })
      .then((url) => {
        if (active) setSrc(url);
      })
      .catch(() => {
        if (active) setSrc(placeholder);
      });
    return () => {
      active = false;
    };
  }, [entry.assetId, entry.latestVersion, thumbs, placeholder]);

  return <img src={src} alt="" className="lib-thumb" width={96} height={72} draggable={false} />;
}

export interface LibraryDrawerProps {
  focusAsset?: LibraryVersionRef & { name: string };
  placement?: { at: readonly number[]; stale: boolean; clear: () => void };
  open: boolean;
  store: AssetLibraryStore;
  thumbs: ThumbnailQueue;
  canPlace: boolean;
  busy: boolean;
  onClose: () => void;
  onPlace: (ref: LibraryVersionRef) => void;
  onMaster: (ref: LibraryVersionRef) => void;
  onNotice?: (message: string) => void;
  onWorldOpen?: () => void;
}

export function LibraryDrawer({
  focusAsset,
  placement,
  open,
  store,
  thumbs,
  canPlace,
  busy,
  onClose,
  onPlace,
  onMaster,
  onNotice,
  onWorldOpen,
}: LibraryDrawerProps) {
  const [addMenu, showAddMenu] = useState(false);
  const addRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) showAddMenu(false);
  }, [open]);
  const verRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<'all' | 'recent' | 'favorites'>('all');
  const [search, setSearch] = useState('');
  const [format, setFormat] = useState<'' | LibraryFormat>('');
  const [activeTag, setActiveTag] = useState('');
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<LibraryAssetEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [selectedVersion, setSelectedVersion] = useState<number>();
  const [renameDraft, setRenameDraft] = useState('');
  const [tagsDraft, setTagsDraft] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [failures, setFailures] = useState<LibraryBatchFailure[]>([]);
  const [source, setSource] = useState<PartSource>();
  const [reviewable, setReviewable] = useState<string>();
  const [entrance, setEntrance] = useState<EntranceMark>();
  const importing = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number>();
  const [report, setReport] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [preferredHeight, setPreferredHeight] = useState<number>();
  const [windowHeight, setWindowHeight] = useState(window.innerHeight);
  const resize = useRef<{ id: number; y: number; height: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const measure = () => setWindowHeight(window.innerHeight);
    measure();
    window.addEventListener('resize', measure);
    return () => {
      resize.current = null;
      window.removeEventListener('resize', measure);
    };
  }, [open]);

  const selected = items.find((i) => i.assetId === selectedId);
  useEffect(() => {
    if (!focusAsset) return;
    setView('all');
    setFormat('');
    setActiveTag('');
    setPage(0);
    setSearch(focusAsset.name);
    setSelectedId(focusAsset.assetId);
    setSelectedVersion(focusAsset.version);
    setRefresh((v) => v + 1);
  }, [focusAsset]);
  const effectiveVersion =
    selected && selectedVersion && selected.versions.includes(selectedVersion)
      ? selectedVersion
      : selected?.latestVersion;

  useEffect(() => {
    if (!open) return;
    let active = true;
    void Promise.all([
      store.listAssets({
        view,
        search,
        format: format || undefined,
        tag: activeTag || undefined,
        offset: page * PAGE_SIZE,
        limit: PAGE_SIZE,
      }),
      store.listAssets({ limit: 200 }),
    ])
      .then(([res, full]) => {
        if (!active) return;
        setItems(res.items);
        setTotal(res.total);
        const tagSet = new Set<string>();
        for (const entry of full.items) {
          for (const t of entry.tags) tagSet.add(t);
        }
        setAllTags([...tagSet].sort((a, b) => a.localeCompare(b, 'zh-CN')).slice(0, 12));
        setError('');
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [open, store, view, search, format, activeTag, page, refresh]);

  const tagsKey = selected?.tags.join('\u0000') ?? '';

  useEffect(() => {
    setRenameDraft(selected?.name ?? '');
  }, [selected?.assetId, selected?.name]);

  useEffect(() => {
    setTagsDraft(selected ? selected.tags.join('，') : '');
  }, [selected?.assetId, tagsKey]);

  useEffect(() => {
    setSource(undefined);
    setEntrance(undefined);
    if (!open || !selectedId || !effectiveVersion) return;
    let current = true;
    void store.getVersion({ assetId: selectedId, version: effectiveVersion }).then(
      ({ version }) => {
        if (current) {
          setSource(version.part);
          setReviewable(
            version.format === 'schem' ? `${version.assetId}@${version.version}` : undefined,
          );
          setEntrance(version.entrance);
        }
      },
      (err: unknown) => {
        if (current) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      current = false;
    };
  }, [open, store, selectedId, effectiveVersion, refresh]);

  useEffect(() => () => importing.current?.abort(), []);

  if (!open) return null;

  async function importFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (!files.length || importing.current) return;
    setError('');
    setFailures([]);
    setReport('');
    const controller = new AbortController();
    importing.current = controller;
    setProgress(0);
    try {
      const result = await store.addBatch(files, setProgress, controller.signal);
      const parts = result.added.filter((item) => item.version.part);
      const latest = parts.length ? result.added.at(-1) : result.added[0];
      if (latest) {
        setSelectedId(latest.entry.assetId);
        setSelectedVersion(latest.version.version);
        setPage(0);
        setRefresh((n) => n + 1);
      }
      const unknown = parts.filter((item) => item.version.part?.frontAxis === 'unknown').length;
      const message = [
        controller.signal.aborted ? '已停止' : '',
        `已添加 ${result.added.length} 项到素材库`,
        result.failed.length ? `跳过 ${result.failed.length} 项` : '',
        parts.length ? `${parts.length} 件来源朝向与入口待核（${unknown} 件朝向未知）` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      if (parts.length || controller.signal.aborted) {
        setReport(message);
        if (latest) {
          setView('all');
          setSearch('');
          setFormat('');
          setActiveTag('');
        }
      }
      setFailures(result.failed);
      onNotice?.(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setRefresh((n) => n + 1);
    } finally {
      importing.current = null;
      setProgress(undefined);
    }
  }

  async function addVersion(file: File) {
    if (!selected) return;
    setError('');
    try {
      const updated = await store.createVersion(selected.assetId, file);
      setSelectedVersion(updated.version.version);
      setRefresh((n) => n + 1);
      onNotice?.(`已为「${selected.name}」创建新版本 v${updated.version.version}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function toggleFavorite(entry: LibraryAssetEntry) {
    try {
      await store.setFavorite(entry.assetId, !entry.favorite);
      setRefresh((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function commitRename() {
    if (!selected || !renameDraft.trim() || renameDraft.trim() === selected.name) return;
    try {
      await store.renameAsset(selected.assetId, renameDraft);
      setRefresh((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function commitTags() {
    if (!selected) return;
    const parsed = tagsDraft
      .split(/[，,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await store.setTags(selected.assetId, parsed);
      setRefresh((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function removeSelected() {
    if (!selected) return;
    const name = selected.name;
    try {
      await store.removeAsset(selected.assetId);
      setSelectedId(undefined);
      setSelectedVersion(undefined);
      setRefresh((n) => n + 1);
      onNotice?.(`已从素材库移除「${name}」（原文件与已保存工程不受影响）`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape' && addMenu) {
      e.preventDefault();
      e.stopPropagation();
      showAddMenu(false);
      return;
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (failures.length) {
        setFailures([]);
      } else if (error) {
        setError('');
      } else if (report) {
        setReport('');
      } else if (search) {
        setSearch('');
        setPage(0);
      } else {
        onClose();
      }
    }
  }

  function handleDrop(e: DragEvent<HTMLElement>) {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files?.length) {
      void importFiles(e.dataTransfer.files);
    }
  }

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // Keep space for the viewport, toolbars and footer even at the minimum window size.
  const maxHeight = Math.max(0, Math.min(windowHeight - 260, Math.floor(windowHeight * 0.65)));
  const minHeight = Math.min(180, maxHeight);
  const defaultHeight = clamp(Math.round(windowHeight / 3), 212, 340);
  const height = clamp(preferredHeight ?? defaultHeight, minHeight, maxHeight);

  return (
    <section
      className={dragOver ? 'library-drawer drag-over' : 'library-drawer'}
      aria-label="本地素材库"
      style={{ height }}
      onKeyDown={handleKeyDown}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div
        className="divider rows"
        role="separator"
        tabIndex={0}
        aria-label="素材库高度"
        aria-orientation="horizontal"
        aria-valuemin={minHeight}
        aria-valuemax={maxHeight}
        aria-valuenow={height}
        title="拖动或按上下键调整素材库高度，双击复位"
        onDoubleClick={() => setPreferredHeight(undefined)}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
          resize.current = { id: e.pointerId, y: e.clientY, height };
        }}
        onPointerMove={(e) => {
          const drag = resize.current;
          if (drag?.id !== e.pointerId) return;
          setPreferredHeight(
            clamp(Math.round(drag.height + drag.y - e.clientY), minHeight, maxHeight),
          );
        }}
        onLostPointerCapture={() => {
          resize.current = null;
        }}
        onKeyDown={(e) => {
          const next =
            e.key === 'Home'
              ? minHeight
              : e.key === 'End'
                ? maxHeight
                : e.key === 'ArrowUp'
                  ? height + 12
                  : e.key === 'ArrowDown'
                    ? height - 12
                    : null;
          if (next === null) return;
          e.preventDefault();
          e.stopPropagation();
          setPreferredHeight(clamp(next, minHeight, maxHeight));
        }}
      />
      <div className="lib-toolbar">
        <div className="lib-tabs" role="tablist" aria-label="素材库视图">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'all'}
            className={view === 'all' ? 'active' : ''}
            onClick={() => {
              setView('all');
              setPage(0);
            }}
          >
            <Layers size={13} />
            全部
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'recent'}
            className={view === 'recent' ? 'active' : ''}
            onClick={() => {
              setView('recent');
              setPage(0);
            }}
          >
            <Clock size={13} />
            最近使用
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'favorites'}
            className={view === 'favorites' ? 'active' : ''}
            onClick={() => {
              setView('favorites');
              setPage(0);
            }}
          >
            <Star size={13} />
            我的收藏
          </button>
        </div>

        <label className="lib-search">
          <Search size={13} />
          <input
            ref={searchRef}
            type="search"
            placeholder="搜索素材名称或标签"
            aria-label="搜索素材库"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />
        </label>

        <select
          aria-label="按格式筛选素材"
          value={format}
          onChange={(e) => {
            setFormat(e.target.value as '' | LibraryFormat);
            setPage(0);
          }}
        >
          <option value="">全部格式</option>
          <option value="schem">Java .schem</option>
          <option value="nbt">Java .nbt</option>
          <option value="litematic">Java .litematic</option>
          <option value="mcstructure">基岩 .mcstructure</option>
        </select>

        <input
          ref={addRef}
          type="file"
          hidden
          multiple
          accept=".schem,.litematic,.nbt,.mcstructure,.owfpart.json,.jsonl"
          aria-label="添加素材到素材库"
          onChange={(e) => {
            const list = e.currentTarget.files;
            if (list) void importFiles(list);
            e.currentTarget.value = '';
          }}
        />
        <ToolButton
          compact
          icon={Plus}
          label="＋ 添加"
          title="添加 .schem / .nbt / .litematic / .mcstructure 或导入 .owfpart.json 与 .jsonl（Java 来源，转换为 .schem，每文件最多 16 MiB）"
          disabled={progress !== undefined}
          onClick={() => (onWorldOpen ? showAddMenu((v) => !v) : addRef.current?.click())}
        />
        <ToolButton
          compact
          icon={ChevronDown}
          label="收起"
          title="收起素材库（Ctrl+Space / Esc）"
          onClick={onClose}
        />
      </div>

      {placement && (
        <div className="lib-tags" aria-label="素材放置目标" role="group">
          <span role="status">
            {placement.stale
              ? '工程已变化，请重新指定位置'
              : '放置预览 · ' + placement.at.join(', ')}
          </span>
          <button type="button" className="lib-chip" onClick={placement.clear}>
            取消指定位置
          </button>
        </div>
      )}
      {addMenu && onWorldOpen && (
        <div role="group" className="lib-tags" aria-label="添加来源">
          <button
            type="button"
            disabled={progress !== undefined}
            onClick={() => {
              showAddMenu(false);
              addRef.current?.click();
            }}
          >
            素材文件
          </button>
          <button
            type="button"
            disabled={busy || progress !== undefined}
            onClick={() => {
              showAddMenu(false);
              onWorldOpen();
            }}
          >
            世界存档
          </button>
        </div>
      )}
      {allTags.length > 0 && (
        <div className="lib-tags" role="group" aria-label="标签筛选">
          <button
            type="button"
            className={!activeTag ? 'lib-chip active' : 'lib-chip'}
            onClick={() => {
              setActiveTag('');
              setPage(0);
            }}
          >
            全部标签
          </button>
          {allTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={activeTag === tag ? 'lib-chip active' : 'lib-chip'}
              onClick={() => {
                setActiveTag(activeTag === tag ? '' : tag);
                setPage(0);
              }}
            >
              {tag}
            </button>
          ))}
        </div>
      )}

      {progress !== undefined && (
        <div className="lib-alert" role="status">
          <span>正在添加素材，已处理 {progress} 项</span>
          <button
            type="button"
            onClick={() => importing.current?.abort()}
            title="保留已添加的素材，在本项结束后停止"
          >
            停止添加
          </button>
        </div>
      )}
      {report && (
        <div className="lib-alert" role="status">
          <span>{report}</span>
          <button type="button" aria-label="关闭导入统计" onClick={() => setReport('')}>
            <X size={12} />
          </button>
        </div>
      )}
      {(error || failures.length > 0) && (
        <div className="lib-alert" role="alert">
          <div>
            {error && <span>{error}</span>}
            {failures.map((f, i) => (
              <span key={i}>
                添加失败：{f.name}（{f.reason}）
              </span>
            ))}
          </div>
          <button
            type="button"
            aria-label="关闭素材库提示"
            onClick={() => {
              setError('');
              setFailures([]);
            }}
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div className="lib-body">
        <div className="lib-grid" role="listbox" aria-label="素材库列表">
          {items.length === 0 ? (
            <div className="lib-empty">
              {search || format || activeTag || view !== 'all'
                ? '没有符合条件的素材，可清除筛选或切换视图。'
                : '素材库为空。点击“＋ 添加”或拖入 .schem / .nbt / .litematic / .mcstructure / .owfpart.json / .jsonl 文件。'}
            </div>
          ) : (
            items.map((entry) => {
              const isSelected = entry.assetId === selectedId;
              const version = isSelected
                ? (effectiveVersion ?? entry.latestVersion)
                : entry.latestVersion;
              return (
                <div
                  key={entry.assetId}
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={0}
                  draggable={canPlace && !busy}
                  className={isSelected ? 'lib-card selected' : 'lib-card'}
                  onClick={() => {
                    setSelectedId(entry.assetId);
                    setSelectedVersion(entry.latestVersion);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' && canPlace && !busy) {
                      onPlace({ assetId: entry.assetId, version });
                    }
                  }}
                  onDragStart={(e) => {
                    const ref: LibraryVersionRef = {
                      assetId: entry.assetId,
                      version,
                    };
                    e.dataTransfer.setData(LIBRARY_DRAG_MIME, JSON.stringify(ref));
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                >
                  <ThumbnailImage entry={entry} thumbs={thumbs} />
                  <div className="lib-card-meta">
                    <strong title={entry.name}>{entry.name}</strong>
                    <small>
                      {entry.platform === 'bedrock' ? '基岩' : 'Java'} · {entry.format} · v
                      {entry.latestVersion}
                    </small>
                  </div>
                  <button
                    type="button"
                    className={entry.favorite ? 'lib-fav active' : 'lib-fav'}
                    aria-label={entry.favorite ? `取消收藏 ${entry.name}` : `收藏 ${entry.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleFavorite(entry);
                    }}
                  >
                    <Star size={12} fill={entry.favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {selected && effectiveVersion !== undefined && (
          <aside className="lib-detail" aria-label="素材详情">
            <div className="lib-detail-head">
              <input
                type="text"
                aria-label="重命名素材"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => void commitRename()}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
              <span className="lib-size">
                {selected.size ? selected.size.join('×') : '未知尺寸'} ·{' '}
                {formatBytes(selected.bytes)}
              </span>
            </div>

            <div className="lib-detail-row">
              <label>
                版本
                <select
                  aria-label="选择素材版本"
                  value={effectiveVersion}
                  onChange={(e) => setSelectedVersion(Number(e.target.value))}
                >
                  {selected.versions.map((v) => (
                    <option key={v} value={v}>
                      v{v}
                      {v === selected.latestVersion ? '（最新）' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <input
                type="text"
                aria-label="编辑素材标签"
                placeholder="标签（逗号分隔）"
                value={tagsDraft}
                onChange={(e) => setTagsDraft(e.target.value)}
                onBlur={() => void commitTags()}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
            </div>

            {source && (
              <span className="lib-size" title={source.issues.join('、') || undefined}>
                来源朝向 {source.frontAxis === 'unknown' ? '未知' : source.frontAxis} ·
                {entrance ? '已标入口' : '朝向与入口待核'}
                {source.issues.length > 0 && ` · ${source.issues.length} 项来源提示`}
              </span>
            )}
            {entrance && (
              <span className="lib-size">
                入口 {entrance.local.join(', ')} · 朝向 {entrance.face} · 通行待核
              </span>
            )}
            {reviewable === `${selected.assetId}@${effectiveVersion}` && (
              <FacadeReview
                key={`${selected.assetId}@${effectiveVersion}`}
                store={store}
                entry={selected}
                version={effectiveVersion}
                onSaved={() => setRefresh((r) => r + 1)}
              />
            )}
            <div className="lib-detail-actions">
              <input
                ref={verRef}
                type="file"
                hidden
                accept=".schem,.litematic,.nbt,.mcstructure,.owfpart.json"
                aria-label="上传新版本文件"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (file) void addVersion(file);
                }}
              />
              <ToolButton
                compact
                icon={Layers}
                label="放置"
                title={canPlace ? '从素材库放置到当前工程预览' : '请先打开可编辑世界或结构'}
                disabled={!canPlace || busy}
                onClick={() => onPlace({ assetId: selected.assetId, version: effectiveVersion })}
              />
              <ToolButton
                compact
                icon={BoxSelect}
                label="载入母版"
                title="在方块细节中关联放置，或预览单个实例升级"
                disabled={!canPlace || busy}
                onClick={() => onMaster({ assetId: selected.assetId, version: effectiveVersion })}
              />
              <ToolButton
                compact
                icon={Upload}
                label="新版本"
                title="显式创建不可变新版本（不覆盖旧版本）"
                onClick={() => verRef.current?.click()}
              />
              <ToolButton
                compact
                icon={Trash2}
                label="移除"
                title="仅移除库记录，不删除源文件或已保存工程"
                onClick={() => void removeSelected()}
              />
            </div>
          </aside>
        )}
      </div>

      {total > PAGE_SIZE && (
        <div className="lib-pager">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            上一页
          </button>
          <span>
            {page + 1} / {pageCount}（共 {total} 项）
          </span>
          <button
            type="button"
            disabled={page + 1 >= pageCount}
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  );
}
