import { Detachable } from '../workspace/Detachable';
import { useBarPosition } from '../editor/ContextBar';
import { memo, useSyncExternalStore } from 'react';
import {
  buildHint,
  getInputSettings,
  keyLabel,
  slotActions,
  subscribeInputSettings,
} from '@owf/viewport';
import { Blocks, RotateCw, Box, Eraser } from 'lucide-react';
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
  action?: 'place' | 'erase';
  onAction?: (mode: 'place' | 'erase') => void;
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
  const { keys } = useSyncExternalStore(subscribeInputSettings, getInputSettings, getInputSettings);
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
            <kbd>{keyLabel(keys[slotActions[i]!])}</kbd>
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
  action = 'place',
  onAction,
}: FreeBuildWorkbenchProps) {
  const settings = useSyncExternalStore(subscribeInputSettings, getInputSettings, getInputSettings);
  const hint =
    buildHint(settings).replace('当前工具', action === 'place' ? '放置或拖铺' : '擦除') +
    ' · B 框选 · Q 选择';
  const { panel, style, grip } = useBarPosition<HTMLElement>();
  const detachableContent = (
    <section ref={panel} style={style} className="fb-panel" aria-label="自由建造" title={hint}>
      <div className="fb-row">
        {grip}
        <div className="fb-material" title={current ? details(current) : '打开方块库选择建造材质'}>
          {current && <CatalogThumbnail record={current} packs={packs} size={24} />}
          <span>{current ? materialName(current) : '尚未选材'}</span>
        </div>
        {settings.primary === 'tool' && onAction && (
          <div className="fb-tool-toggle" role="group" aria-label="左键建造工具">
            <ToolButton
              label="放置方块"
              icon={Box}
              active={action === 'place'}
              disabled={busy}
              onClick={() => onAction('place')}
            />
            <ToolButton
              label="擦除方块"
              icon={Eraser}
              active={action === 'erase'}
              disabled={busy}
              onClick={() => onAction('erase')}
            />
          </div>
        )}
        <ToolButton label="方块库" icon={Blocks} disabled={busy} onClick={onCatalog} />
        <ToolButton
          label="绕 Y 旋转"
          icon={RotateCw}
          shortcut={keyLabel(settings.keys.rotate)}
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
          {hint}
        </div>
      )}
    </section>
  );
  return (
    <Detachable id="build" title="自由建造" width={540} height={260}>
      {detachableContent}
    </Detachable>
  );
}
