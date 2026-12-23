import { useState } from 'react';
import { Package, Star } from 'lucide-react';
import { Foldout, Panel, Property, SearchField, Select, ToolButton } from '@owf/ui';
import {
  resolveThumbnail,
  searchCatalog,
  type BlockCatalog,
  type CatalogBlockEntry,
  type MaterialSelectionRecord,
  type Platform,
  type ProjectHotbarState,
} from '../../../../packages/client/src/block-catalog';
import './block-catalog.css';

export interface BlockCatalogWorkbenchProps {
  catalog: BlockCatalog;
  platform: Platform;
  packId: string;
  availableTextureIds: ReadonlySet<string>;
  hotbar: ProjectHotbarState;
  selectedBlockId: string | null;
  onPlatformChange: (p: Platform) => void;
  onSelectBlock: (entry: CatalogBlockEntry) => void;
  onToggleFavorite: (id: string) => void;
  onAssignSlot: (index: number, record: MaterialSelectionRecord) => void;
}

export function BlockCatalogWorkbench({
  catalog,
  platform,
  packId,
  availableTextureIds,
  hotbar,
  selectedBlockId,
  onPlatformChange,
  onSelectBlock,
  onToggleFavorite,
  onAssignSlot,
}: BlockCatalogWorkbenchProps) {
  const [query, setQuery] = useState('');
  const [activeSlot, setActiveSlot] = useState(0);
  const matches = searchCatalog(catalog, platform, query).slice(0, 24);
  const selected = selectedBlockId
    ? catalog.byPlatformId[platform].get(selectedBlockId)
    : undefined;

  return (
    <Panel icon={Package} label="离线方块库与选材">
      <div className="bc-panel">
        <Property label="目录统计">
          {platform === 'java'
            ? `Java ${catalog.stats.javaUniqueIds} ID / ${catalog.stats.javaTotalStates} 状态（可写 ${catalog.stats.javaWritableIds}）`
            : `基岩 ${catalog.stats.bedrockUniqueIds} ID / ${catalog.stats.bedrockTotalStates} 状态（可写 ${catalog.stats.bedrockWritableIds}）`}
        </Property>

        <Property label="目标平台">
          <Select
            icon={Package}
            label="选择平台"
            options={{ java: 'Java 版', bedrock: '基岩版' }}
            value={platform}
            onChange={onPlatformChange}
          />
        </Property>

        <SearchField label="搜索方块（中英文或 ID）" value={query} onChange={setQuery} />

        <div className="bc-grid" role="list" aria-label="方块卡片网格">
          {matches.map((entry) => {
            const thumb = resolveThumbnail(entry, packId, availableTextureIds);
            const fav = hotbar.favorites.includes(entry.id);
            return (
              <button
                key={entry.id}
                type="button"
                className="bc-card"
                aria-pressed={selectedBlockId === entry.id}
                onClick={() => onSelectBlock(entry)}
              >
                <span>
                  {fav ? '★ ' : ''}
                  {thumb.displayLabel}
                </span>
                <span className="bc-muted">
                  {entry.bareId} · {entry.stateCount} 状态
                </span>
              </button>
            );
          })}
        </div>

        {selected && (
          <Foldout label={`状态与收藏 · ${selected.zhName}`}>
            <Property label="标准 ID">{selected.id}</Property>
            <Property label="写入资格">{selected.writable ? '可写入' : '受限'}</Property>
            <div className="bc-row">
              <ToolButton
                compact
                icon={Star}
                label={hotbar.favorites.includes(selected.id) ? '取消收藏' : '收藏'}
                active={hotbar.favorites.includes(selected.id)}
                onClick={() => onToggleFavorite(selected.id)}
              />
              <button
                type="button"
                className="bc-slot"
                onClick={() =>
                  onAssignSlot(activeSlot, {
                    platform,
                    version: platform === 'java' ? '1.20.1' : '1.20.0',
                    id: selected.id,
                    properties: Object.fromEntries(
                      selected.properties.map((p) => [p.name, p.defaultValue]),
                    ),
                    targetFormat: platform === 'java' ? 'schem' : 'mcstructure',
                  })
                }
              >
                放入槽 {activeSlot + 1}
              </button>
            </div>
          </Foldout>
        )}

        <Foldout label="九槽快捷栏（按工程记忆）">
          <div className="bc-hotbar" role="group" aria-label="九槽快捷栏">
            {hotbar.slots.map((slot, idx) => (
              <button
                key={idx}
                type="button"
                className="bc-slot"
                aria-pressed={activeSlot === idx}
                title={slot?.id ?? `空槽 ${idx + 1}`}
                onClick={() => setActiveSlot(idx)}
              >
                {idx + 1}
              </button>
            ))}
          </div>
        </Foldout>
      </div>
    </Panel>
  );
}
