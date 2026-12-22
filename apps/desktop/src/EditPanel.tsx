import { useState } from 'react';
import { BoxSelect, Pipette, Eraser, Box, Check, X } from 'lucide-react';
import type { Brush, EditAction, Selection, VoxelPreview, XYZ } from '@owf/client';
import type { BlockHit } from '@owf/viewport';
import { ToolButton } from '@owf/ui';
import './edit.css';

const brushes: [string, Brush][] = [
  ['圆石', { id: 'minecraft:cobblestone' }],
  ['石砖', { id: 'minecraft:stone_bricks' }],
  ['橡木板', { id: 'minecraft:oak_planks' }],
  ['金块', { id: 'minecraft:gold_block' }],
  ['草方块', { id: 'minecraft:grass_block' }],
  ['玻璃', { id: 'minecraft:glass' }],
  ['淡蓝玻璃', { id: 'minecraft:light_blue_stained_glass' }],
  ['玻璃板', { id: 'minecraft:glass_pane', properties: { west: 'true', east: 'true' } }],
  ['水', { id: 'minecraft:water', properties: { level: '0' } }],
  ['橡树叶', { id: 'minecraft:oak_leaves' }],
  ['石砖台阶 · 下', { id: 'minecraft:stone_brick_slab', properties: { type: 'bottom' } }],
  ['石砖台阶 · 上', { id: 'minecraft:stone_brick_slab', properties: { type: 'top' } }],
  ...['north', 'east', 'south', 'west'].map((facing, i): [string, Brush] => [
    '橡木楼梯 · ' + ['北', '东', '南', '西'][i],
    { id: 'minecraft:oak_stairs', properties: { facing, half: 'bottom', shape: 'straight' } },
  ]),
  ['橡木栅栏', { id: 'minecraft:oak_fence', properties: { west: 'true', east: 'true' } }],
  ['红色地毯', { id: 'minecraft:red_carpet' }],
  ['积雪', { id: 'minecraft:snow', properties: { layers: '3' } }],
  ['橡木活板门', { id: 'minecraft:oak_trapdoor', properties: { open: 'false', half: 'bottom' } }],
];

export function sizeOf(box: Selection) {
  return box.min.map((x, i) => box.max[i]! - x + 1);
}
export function targetBox(hit: BlockHit | null, box: Selection | null): Selection | null {
  return box ?? (hit ? { min: hit.at, max: hit.at } : null);
}
export function EditPanel({
  hit,
  box,
  data,
  change,
  run,
  busy,
}: {
  hit: BlockHit | null;
  box: Selection | null;
  data: VoxelPreview;
  change: (value: Selection) => void;
  run: (action: EditAction) => void;
  busy: boolean;
}) {
  const [idx, setIndex] = useState(0);
  const [sample, pick] = useState<Brush>();
  const [op, select] = useState('fill');
  const target = targetBox(hit, box);
  const selected = hit ? data.palette[hit.state] : undefined;
  const brush = idx < 0 ? sample : brushes[idx]?.[1];
  const size = target ? sizeOf(target) : [];
  const valid = target && size.every((n) => n > 0) && size.reduce((a, b) => a * b, 1) <= 65536;
  if (data.edit?.pending) return <div className="edit-note">正在预览 · 请在视口确认或取消</div>;
  if (!target) return null;
  function preview(erase: boolean) {
    if (!target || !brush || !valid) return;
    let region = target;
    if (!erase && op === 'place' && hit) {
      const at: XYZ = [...hit.at];
      const axis = hit.face >> 1;
      at[axis] = at[axis]! + (hit.face % 2 ? 1 : -1);
      region = { min: at, max: at };
    }
    const filter =
      !erase && op === 'match' && selected
        ? { id: selected.id, properties: selected.properties }
        : undefined;
    run({
      action: 'preview',
      stroke: {
        ...region,
        brush: erase ? { id: 'minecraft:air' } : brush,
        filter,
        pattern:
          !erase && (op === 'shell' || op === 'walls' || op === 'outline' || op === 'line')
            ? op
            : 'fill',
        empty_only: !erase && op === 'place',
      },
    });
  }
  const needsHit = (op === 'match' || op === 'place') && !selected;
  return (
    <div className="edit-panel">
      <div className="selection-head">
        <BoxSelect />
        选区 <b>{valid ? size.join(' × ') + ' 格' : '范围无效或超过 65,536 格'}</b>
      </div>
      {(['min', 'max'] as const).map((end, i) => (
        <div className="corner" key={end}>
          <span>{i ? '终点' : '起点'}</span>
          {target[end].map((v, a) => (
            <label key={a}>
              {'XYZ'[a]}
              <input
                key={v}
                aria-label={(i ? '终点' : '起点') + 'XYZ'[a]}
                defaultValue={v}
                type="number"
                min={-2147483648}
                max={2147483647}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                onBlur={(e) => {
                  if (
                    !e.currentTarget.validity.valid ||
                    !Number.isInteger(e.currentTarget.valueAsNumber)
                  ) {
                    e.currentTarget.value = String(v);
                    return;
                  }
                  const updated: XYZ = [...target[end]];
                  updated[a] = e.currentTarget.valueAsNumber;
                  change({ ...target, [end]: updated });
                }}
              />
            </label>
          ))}
        </div>
      ))}
      <div className="edit-row">
        <select
          aria-label="编辑材质"
          value={idx}
          onChange={(e) => setIndex(Number(e.target.value))}
        >
          {sample && <option value={-1}>取样 · {sample.id}</option>}
          {brushes.map(([name], i) => (
            <option value={i} key={name}>
              {name}
            </option>
          ))}
        </select>
        <ToolButton
          compact
          icon={Pipette}
          label="吸取方块"
          disabled={!selected}
          onClick={() => {
            if (selected) {
              pick({ id: selected.id, properties: selected.properties });
              setIndex(-1);
            }
          }}
        />
      </div>
      <div className="edit-row">
        <select aria-label="编辑方式" value={op} onChange={(e) => select(e.target.value)}>
          <option value="fill">填充选区</option>
          <option value="shell">空心外壳</option>
          <option value="walls">四面墙</option>
          <option value="outline">立体边框</option>
          <option value="line">对角连线</option>
          <option value="match">替换同状态</option>
          <option value="place">贴面放置</option>
        </select>
        <ToolButton
          label="预览"
          icon={Box}
          disabled={busy || !valid || needsHit}
          onClick={() => preview(false)}
        />
        <ToolButton
          compact
          label="预览删除"
          icon={Eraser}
          disabled={!valid || busy}
          onClick={() => preview(true)}
        />
      </div>
      {needsHit && <small>请重新点选源方块</small>}
    </div>
  );
}
export function ConfirmEdit({
  count,
  busy,
  run,
}: {
  count: number;
  busy: boolean;
  run: (a: EditAction) => void;
}) {
  return (
    <div className="confirm-edit">
      <b>预览 · {count.toLocaleString()} 格</b>
      <ToolButton
        label="应用修改"
        icon={Check}
        disabled={busy}
        onClick={() => run({ action: 'commit' })}
      />
      <ToolButton
        label="取消预览"
        icon={X}
        disabled={busy}
        onClick={() => run({ action: 'cancel' })}
      />
    </div>
  );
}
