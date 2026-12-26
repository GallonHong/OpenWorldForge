import { useEffect, useState } from 'react';
import { Check, RotateCcw, Star } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import {
  canonicalIdentityKey,
  changeProperty,
  displayName,
  recordForEntry,
  typedValues,
  type CatalogBlockEntry,
  type MaterialSelectionRecord,
  type PropertyValue,
} from '../../../../packages/client/src/block-catalog';
import { CatalogThumbnail } from '../CatalogThumbnail';
import type { BlockCatalogWorkbenchProps } from './BlockCatalogWorkbench';

type Props = Pick<
  BlockCatalogWorkbenchProps,
  'packs' | 'busy' | 'probe' | 'platform' | 'onUse' | 'onAssignSlot' | 'onToggleFavorite' | 'hotbar'
> & {
  entry?: CatalogBlockEntry;
  record: MaterialSelectionRecord;
  onChange: (record: MaterialSelectionRecord) => void;
  slot: number;
  onSlotChange: (index: number) => void;
};

const labels: Record<string, string> = {
  facing: '朝向',
  weirdo_direction: '朝向',
  half: '半部',
  upside_down_bit: '倒置',
  shape: '形状',
  waterlogged: '含水',
  wood_type: '木种',
  color: '颜色',
  axis: '轴向',
  'minecraft:vertical_half': '半部',
  top_slot_bit: '上半部',
};
const compass: Record<string, string> = {
  east: '→ 东',
  west: '← 西',
  south: '↓ 南',
  north: '↑ 北',
};

function describe(name: string, value: PropertyValue) {
  // Match the stair facing convention used by viewport/shapes.ts.
  const direction =
    name === 'weirdo_direction'
      ? ['east', 'west', 'south', 'north'][Number(value)]
      : name === 'facing'
        ? String(value)
        : undefined;
  return direction && compass[direction] ? compass[direction] + ' · ' + value : String(value);
}

function useQualification({ record, platform, probe, entry }: Props) {
  const [result, setResult] = useState<{
    record: MaterialSelectionRecord;
    probe: Props['probe'];
    verdict: Awaited<ReturnType<Props['probe']>>;
  }>();
  useEffect(() => {
    setResult(undefined);
    if (!entry || record.platform !== platform) return;
    let active = true;
    probe(record).then(
      (verdict) => {
        if (active) setResult({ record, probe, verdict });
      },
      (error) => {
        if (active)
          setResult({
            record,
            probe,
            verdict: { canPlace: false, canExport: false, reason: String(error) },
          });
      },
    );
    return () => {
      active = false;
    };
  }, [entry, record, platform, probe]);
  if (!entry || record.platform !== platform) {
    return {
      canPlace: false,
      canExport: false,
      reason: '原方块与当前平台或目录不匹配，请重新选择',
    };
  }
  return result?.record === record && result.probe === probe ? result.verdict : undefined;
}

export function BlockStateEditor(props: Props) {
  const {
    entry,
    record,
    onChange,
    slot,
    onSlotChange,
    packs,
    hotbar,
    onUse,
    onAssignSlot,
    onToggleFavorite,
    busy,
  } = props;
  const verdict = useQualification(props);
  const favorite = hotbar.favorites.includes(record.id);
  const allowed = !busy && !!verdict?.canPlace;
  return (
    <section className="bc-inspector" aria-label="状态与选材">
      <div className="bc-details">
        <div className="bc-row">
          {entry && <CatalogThumbnail record={record} packs={packs} size={48} />}
          <div className="bc-name">
            <strong>{entry ? displayName(entry, record.properties) : record.id}</strong>
            <div className="bc-muted">{entry?.enName}</div>
          </div>
          {entry && (
            <ToolButton
              compact
              active={favorite}
              icon={Star}
              label={favorite ? '取消收藏' : '收藏此方块'}
              disabled={busy}
              onClick={() => onToggleFavorite(record.id)}
            />
          )}
        </div>
        <code className="bc-identity">{canonicalIdentityKey(record)}</code>
        {entry && (
          <>
            <div className="bc-row bc-heading">
              <strong>方块状态</strong>
              <span className="bc-muted">{entry.stateCount} 种</span>
              <ToolButton
                compact
                label="恢复默认状态"
                icon={RotateCcw}
                onClick={() => onChange(recordForEntry(entry))}
              />
            </div>
            {entry.properties.map(({ name }) => {
              const values = typedValues(entry, name);
              const current = record.properties[name];
              const known = current !== undefined && values.includes(current);
              return (
                <label key={name} className="bc-property" title={name}>
                  <span>{labels[name] ?? name}</span>
                  <select
                    aria-label={name}
                    value={known ? String(current) : ''}
                    onChange={(event) => {
                      const value = values.find((v) => String(v) === event.target.value);
                      if (value === undefined) return;
                      const changed = changeProperty(entry, record, name, value);
                      if (changed) onChange(changed);
                    }}
                  >
                    {!known && (
                      <option value="" disabled>
                        {current === undefined ? '缺少属性' : '无效值 ' + current}
                      </option>
                    )}
                    {values.map((value) => (
                      <option key={String(value)} value={String(value)}>
                        {describe(name, value)}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </>
        )}
      </div>
      <div className="bc-verdict" role="status">
        <div className="bc-muted">
          {record.platform === 'java' ? 'Java' : '基岩'} {record.version} · .{record.targetFormat}
        </div>
        {verdict ? (
          <>
            <span className={verdict.canPlace ? 'bc-good' : 'bc-error'}>
              {verdict.canPlace ? '可放置' : '仅可查看'}
            </span>
            {' · '}
            {verdict.canExport ? '可导出' : '导出未通过验证'}
            {verdict.reason && <div className="bc-error">{verdict.reason}</div>}
          </>
        ) : (
          '正在校验状态…'
        )}
      </div>
      <div className="bc-actions">
        <div className="bc-row">
          <select
            aria-label="目标快捷槽"
            value={slot}
            onChange={(e) => onSlotChange(Number(e.target.value))}
          >
            {hotbar.slots.map((s, i) => (
              <option key={i} value={i}>
                槽 {i + 1}
                {s ? ' · 已用' : ''}
              </option>
            ))}
          </select>
          <button type="button" disabled={!allowed} onClick={() => onAssignSlot(slot, record)}>
            放入槽 {slot + 1}
          </button>
        </div>
        <button
          type="button"
          className="bc-primary"
          disabled={!allowed}
          onClick={() => onUse(record)}
        >
          <Check aria-hidden="true" />
          使用此方块
        </button>
      </div>
    </section>
  );
}
