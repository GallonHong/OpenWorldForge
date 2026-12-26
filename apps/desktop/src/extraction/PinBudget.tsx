import { useState } from 'react';
import { Scan } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { SmartAction, SmartCandidate } from './SmartJob';

function count(p: SmartCandidate['guidance']) {
  return p ? p.positive.length + p.negative.length + p.shared.length : 0;
}

export function PinBudget({
  item,
  disabled,
  onEdit,
}: {
  item: SmartCandidate;
  disabled: boolean;
  onEdit: (action: SmartAction) => void;
}) {
  const pins = item.guidance;
  const used = count(pins);
  const original = count(item.suggested);
  const recommended = item.recommendedPins ?? original;
  const [value, set] = useState(
    String(pins ? Math.min(64, Math.max(used + 2, recommended)) : original || recommended),
  );
  if (!recommended || (pins ? pins.edited || !item.reasons.length : item.manual)) return null;
  const target = Number(value);
  const valid = Number.isInteger(target) && target > used && target <= 64;
  const action = () => {
    if (disabled || !valid) return;
    onEdit({
      op: 'suggest',
      ids: [item.id],
      ...(original === target && !pins ? {} : { pinBudget: target }),
    });
  };
  return (
    <div className="smart-pin-budget">
      <div className="smart-row">
        <label>
          目标总点数
          <input
            aria-label="目标总点数"
            type="number"
            min={used + 1}
            max={64}
            step={1}
            value={value}
            onChange={(e) => set(e.currentTarget.value)}
            disabled={disabled || used >= 64}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                action();
              }
            }}
          />
        </label>
        <ToolButton
          label={pins ? '自动补点' : '用自动点生成蒙版'}
          icon={Scan}
          compact
          disabled={disabled || !valid}
          title={
            pins
              ? '保留已有点，按当前蒙版分布补点并重新分割'
              : '从候选复制独立蒙版。点数含正点、负点和共墙点'
          }
          onClick={action}
        />
      </div>
      <p className={valid ? '' : 'smart-warning'}>
        {used >= 64
          ? '已到 64 点上限，可删点后调整。'
          : !valid
            ? '请填写 ' + (used + 1) + ' 到 64 的整数。'
            : (pins ? '已有 ' + used + ' 点 · ' : '') +
              '建议起始 ' +
              recommended +
              ' 点 · 只补有依据的实心格'}
      </p>
    </div>
  );
}
