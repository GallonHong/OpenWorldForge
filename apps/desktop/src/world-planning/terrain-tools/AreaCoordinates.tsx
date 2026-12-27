import { useState } from 'react';
import { Property } from '@owf/ui';
type Point = [number, number];
export function AreaCoordinates({
  ring,
  disabled,
  choose,
}: {
  ring: Point[];
  disabled: boolean;
  choose: (outline: Point[]) => void;
}) {
  const current = ring.length
    ? [
        Math.min(...ring.map((p) => p[0])),
        Math.min(...ring.map((p) => p[1])),
        Math.max(...ring.map((p) => p[0])) - 1,
        Math.max(...ring.map((p) => p[1])) - 1,
      ].map(String)
    : ['', '', '', ''];
  const [draft, edit] = useState<string[]>();
  const fields = draft ?? current;
  const [x, z, right, bottom] = fields.map(Number) as [number, number, number, number];
  const valid =
    fields.every(
      (s) => s.trim() !== '' && Number.isSafeInteger(+s) && Math.abs(+s) <= 30_000_000,
    ) &&
    right >= x &&
    bottom >= z &&
    right - x < 126 &&
    bottom - z < 126;
  return (
    <details>
      <summary className="terrain-hint">按坐标圈地</summary>
      <p className="terrain-hint">填写两个角的世界坐标，包含边界方块。使用后以矩形替换草稿轮廓。</p>
      {['最小 X', '最小 Z', '最大 X', '最大 Z'].map((label, i) => (
        <Property key={label} label={label}>
          <input
            type="number"
            step={1}
            className="terrain-input"
            aria-label={'圈地' + label}
            disabled={disabled}
            value={fields[i]}
            onChange={(e) => edit(fields.map((v, j) => (j === i ? e.target.value : v)))}
          />
        </Property>
      ))}
      {draft && !valid && (
        <p className="terrain-hint">请按从小到大的顺序填写整数，宽深各不超过 126 格。</p>
      )}
      <div className="terrain-btn-row">
        <button
          className="terrain-mini-btn"
          disabled={disabled || !valid}
          onClick={() => {
            choose([
              [x, z],
              [right + 1, z],
              [right + 1, bottom + 1],
              [x, bottom + 1],
            ]);
            edit(undefined);
          }}
        >
          使用坐标范围
        </button>
        {draft && (
          <button className="terrain-mini-btn" disabled={disabled} onClick={() => edit(undefined)}>
            还原坐标
          </button>
        )}
      </div>
    </details>
  );
}
