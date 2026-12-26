import { memo } from 'react';
import { Blocks, RotateCw } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import {
  aliasFor,
  canonicalIdentityKey,
  nativeVariants,
  type MaterialSelectionRecord,
  type PackSource,
} from '@owf/client';
import { CatalogThumbnail } from '../CatalogThumbnail';
import './free-build.css';

export interface FreeBuildWorkbenchProps {
  slots: readonly (MaterialSelectionRecord | null)[];
  current: MaterialSelectionRecord | null;
  activeSlot: number;
  packs: readonly PackSource[];
  busy: boolean;
  status?: string;
  error?: string;
  onSlot: (index: number) => void;
  onCatalog: () => void;
  onRotate: () => void;
}

function materialName(record: MaterialSelectionRecord) {
  if (!record.id.startsWith('minecraft:')) return record.id;
  const id = record.id.slice('minecraft:'.length);
  return (
    (record.platform === 'bedrock' && nativeVariants(id, [record.properties])?.[0]?.label) ||
    aliasFor(id)?.zh ||
    id
  );
}
function details(record: MaterialSelectionRecord) {
  return [
    materialName(record),
    canonicalIdentityKey(record),
    record.platform + ' ' + record.version + ' · .' + record.targetFormat,
  ].join('\n');
}

// Keep thumbnail observers and label calculations independent of pointer status updates.
const Hotbar = memo(function Hotbar({
  slots,
  activeSlot,
  packs,
  busy,
  onSlot,
}: Pick<FreeBuildWorkbenchProps, 'slots' | 'activeSlot' | 'packs' | 'busy' | 'onSlot'>) {
  return (
    <div className="fb-hotbar" role="group" aria-label="建造九槽快捷栏">
      {Array.from({ length: 9 }, (_, i) => {
        const record = slots[i];
        const label = '快捷槽 ' + (i + 1) + ' ' + (record ? materialName(record) : '空槽');
        return (
          <button
            key={i}
            type="button"
            className="fb-slot"
            disabled={busy}
            aria-label={label}
            aria-pressed={activeSlot === i}
            title={record ? details(record) : label}
            onClick={() => onSlot(i)}
          >
            <kbd>{i + 1}</kbd>
            {record && <CatalogThumbnail record={record} packs={packs} size={26} />}
          </button>
        );
      })}
    </div>
  );
});

export function FreeBuildWorkbench({
  slots,
  current,
  activeSlot,
  packs,
  busy,
  status,
  error,
  onSlot,
  onCatalog,
  onRotate,
}: FreeBuildWorkbenchProps) {
  const hint = '左键放置或拖铺 · Shift 左键擦除 · 中键吸取 · R 旋转 · 1–9 换槽 · B 框选 · Q 选择';
  return (
    <section className="fb-panel" aria-label="自由建造" title={hint}>
      <div className="fb-row">
        <div className="fb-material" title={current ? details(current) : '打开方块库选择建造材质'}>
          {current && <CatalogThumbnail record={current} packs={packs} size={24} />}
          <span>{current ? materialName(current) : '尚未选材'}</span>
        </div>
        <ToolButton label="方块库" icon={Blocks} disabled={busy} onClick={onCatalog} />
        <ToolButton
          label="绕 Y 旋转"
          icon={RotateCw}
          shortcut="R"
          compact
          disabled={busy || !current}
          onClick={onRotate}
        />
      </div>
      <Hotbar slots={slots} activeSlot={activeSlot} packs={packs} busy={busy} onSlot={onSlot} />
      {error ? (
        <div className="fb-error" title={error} role="alert">
          {error}
        </div>
      ) : status ? (
        <div className="fb-status" title={status + '\n' + hint}>
          {status}
        </div>
      ) : (
        <div className="fb-tip" title={hint}>
          <span>
            左键放置<span className="fb-wide">或拖铺</span> · Shift 擦除 · 中键吸取
          </span>
          <span className="fb-wide"> · 1–9 换槽 · B 框选</span> · R 旋转 · Q 选择
        </div>
      )}
    </section>
  );
}
