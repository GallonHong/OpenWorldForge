import { Detachable } from './workspace/Detachable';
import { useBarPosition } from './editor/ContextBar';
import { useState, useImperativeHandle, type Ref } from 'react';
import {
  BoxSelect,
  Pipette,
  Eraser,
  Box,
  Check,
  X,
  Copy,
  ClipboardPaste,
  RotateCw,
  FlipHorizontal2,
  FlipVertical2,
  TriangleAlert,
} from 'lucide-react';
import type {
  Brush,
  EditAction,
  Selection,
  VoxelPreview,
  XYZ,
  Orientation,
  MaterialSelectionRecord,
} from '@owf/client';
import type { MaterialTools } from './Materials';
import type { BlockHit } from '@owf/viewport';
import { ToolButton } from '@owf/ui';
import './edit.css';
import { MaskDetails, type SelectedMask } from './SelectionTools';

export function adjacentBlock(hit: BlockHit): XYZ {
  const at: XYZ = [...hit.at];
  const axis = hit.face >> 1;
  at[axis] = at[axis]! + (hit.face % 2 ? 1 : -1);
  return at;
}

export const brushes: [string, Brush][] = [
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
export type EditCommands = { paste: (at?: XYZ) => void };
function VectorRow({
  label,
  value,
  update,
}: {
  label: string;
  value: XYZ;
  update: (point: XYZ) => void;
}) {
  return (
    <div className="corner">
      <span>{label}</span>
      {value.map((v, i) => (
        <label key={i}>
          {'XYZ'[i]}
          <input
            key={v}
            aria-label={label + 'XYZ'[i]}
            defaultValue={v}
            type="number"
            min={-2147483648}
            max={2147483647}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const n = e.currentTarget.valueAsNumber;
              if (!e.currentTarget.validity.valid || !Number.isInteger(n)) {
                e.currentTarget.value = String(v);
                return;
              }
              const next: XYZ = [...value];
              next[i] = n;
              update(next);
            }}
          />
        </label>
      ))}
    </div>
  );
}
export function EditPanel({
  commands,
  materials,
  openMaterials,
  mask,
  activate,
  onLocate,
  hit,
  box,
  data,
  change,
  run,
  busy,
}: {
  commands: Ref<EditCommands>;
  materials: MaterialTools;
  openMaterials: () => void;
  mask?: SelectedMask;
  activate: (id: number) => void;
  onLocate?: (at: XYZ) => void;
  hit: BlockHit | null;
  box: Selection | null;
  data: VoxelPreview;
  change: (value: Selection) => void;
  run: (action: EditAction, material?: MaterialSelectionRecord) => void;
  busy: boolean;
}) {
  const { current: material, preset: idx, access } = materials;
  const [op, select] = useState('fill');
  const target = targetBox(hit, box);
  const selected = hit ? data.palette[hit.state] : undefined;
  const brush: Brush | undefined = material
    ? { id: material.id, properties: material.properties }
    : brushes[idx]?.[1];
  const legacyBedrock = access?.platform === 'bedrock' && access.sourceVersion !== 18087969;
  const oldPreset =
    legacyBedrock &&
    !material &&
    brush &&
    !['minecraft:glass', 'minecraft:gold_block', 'minecraft:cobblestone'].includes(brush.id);
  const size = target ? sizeOf(target) : [];
  const valid =
    target &&
    (mask
      ? mask.summary.totalCells > 0
      : size.every((n) => n > 0) && size.reduce((a, b) => a * b, 1) <= 65536);
  const [delta, setDelta] = useState<XYZ>([1, 0, 0]);
  const [step, setStep] = useState<XYZ>();
  const [copies, setCopies] = useState(2);
  const [seed, setSeed] = useState<{ box: string; at: XYZ }>();
  const key = JSON.stringify([target, hit?.at]);
  const [rotation, rotate] = useState<Orientation['rotation']>(0);
  const [mirror, flip] = useState<Orientation['mirror']>('none');
  const [air, includeAir] = useState(false);
  const [empty, onlyEmpty] = useState(false);
  const [diagonal, connect] = useState(false);
  const [strict, strictBounds] = useState(false);
  const clip = data.edit?.clipboard;
  const orientation: Orientation =
    mask && op === 'move'
      ? { rotation: 0, mirror: 'none', include_air: air }
      : { rotation, mirror, include_air: air };
  const unsupported = !!mask && !['fill', 'match', 'move', 'paste'].includes(op);
  const moving = op === 'move' || op === 'transform';
  const paste = op === 'paste',
    array = op === 'array',
    flood = op === 'flood';
  const basic = !moving && !paste && !array && !flood;
  const start = seed?.box === key ? seed.at : (hit?.at ?? target?.min);
  const stride: XYZ = step ?? [size[0] ?? 1, 0, 0];
  function pasteAtSelection(at = target?.min) {
    if (!at || !clip || busy) return;
    const configured = op === 'paste';
    select('paste');
    if (!configured) {
      rotate(0);
      flip('none');
      includeAir(false);
      onlyEmpty(false);
    }
    run({
      action: 'tool',
      tool: {
        mode: 'paste',
        target: at,
        orientation: configured ? orientation : { rotation: 0, mirror: 'none', include_air: false },
        empty: configured && empty,
      },
    });
  }
  useImperativeHandle(commands, () => ({ paste: pasteAtSelection }));
  function chooseMode(next: string) {
    select(next);
    rotate(next === 'transform' ? 90 : 0);
    flip('none');
    includeAir(false);
    onlyEmpty(false);
    if (next === 'array') setStep(undefined);
    if (next === 'flood') setSeed(undefined);
  }
  if (data.edit?.pending) return <div className="edit-note">正在预览 · 请在视口确认或取消</div>;
  if (!target) return null;
  function preview(erase: boolean) {
    if (!target || !brush || !valid) return;
    if (!erase) {
      if (paste) return pasteAtSelection();
      if (moving)
        return run({
          action: 'tool',
          tool: {
            mode: 'move',
            source: target,
            delta: op === 'move' ? delta : [0, 0, 0],
            orientation,
          },
        });
      if (array)
        return run({
          action: 'tool',
          tool: { mode: 'array', source: target, step: stride, copies, include_air: air, empty },
        });
      if (flood && start)
        return run(
          {
            action: 'tool',
            tool: { mode: 'flood', source: target, seed: start, brush, diagonal, strict },
          },
          material ?? undefined,
        );
    }
    let region = target;
    if (!erase && op === 'place' && hit) {
      const at = adjacentBlock(hit);
      region = { min: at, max: at };
    }
    const filter =
      !erase && op === 'match' && selected
        ? { id: selected.id, properties: selected.properties }
        : undefined;
    run(
      {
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
      },
      erase ? undefined : (material ?? undefined),
    );
  }
  const needsHit = (op === 'match' || op === 'place') && !selected;
  const locked = data.edit?.protected;
  // For sparse selection trust the measured mask, not its bounding box.
  const protectedCell = mask
    ? mask.summary.conflict
    : locked && target.min.every((lo, i) => lo <= locked[1][i]! && target.max[i]! >= locked[0][i]!)
      ? (target.min.map((lo, i) => Math.max(lo, locked[0][i]!)) as XYZ)
      : null;
  const detachableContent = (
    <div className="edit-panel">
      <div className="selection-head">
        <BoxSelect />
        选区{' '}
        <b>
          {mask
            ? mask.summary.totalCells + ' 格 · 非空气 ' + mask.summary.nonAirCells
            : valid
              ? size.join(' × ') + ' 格'
              : '范围无效或超过 65,536 格'}
        </b>
      </div>
      {mask && <MaskDetails selected={mask} activate={activate} />}
      {protectedCell && onLocate && (
        <div className="edit-row">
          <button
            type="button"
            className="ms-chip"
            disabled={busy}
            onClick={() => onLocate(protectedCell)}
          >
            定位保护格
          </button>
          {!mask && <small>选区含受保护方块，请调整范围。</small>}
        </div>
      )}
      <div className="edit-row tool-picker">
        <ToolButton
          compact
          label="复制选区"
          shortcut="Ctrl+C"
          icon={Copy}
          disabled={!valid || busy}
          onClick={() => run({ action: 'copy', source: target })}
        />
        <ToolButton
          compact
          label="粘贴设置"
          shortcut="Ctrl+V 预览"
          icon={ClipboardPaste}
          active={paste}
          disabled={!clip || busy}
          onClick={() => chooseMode('paste')}
        />
        <select aria-label="编辑方式" value={op} onChange={(e) => chooseMode(e.target.value)}>
          <optgroup label="方块">
            <option value="fill">填充选区</option>
            <option value="shell" disabled={!!mask}>
              空心外壳
            </option>
            <option value="walls" disabled={!!mask}>
              四面墙
            </option>
            <option value="outline" disabled={!!mask}>
              立体边框
            </option>
            <option value="line" disabled={!!mask}>
              对角连线
            </option>
            <option value="match">替换同状态</option>
            <option value="place" disabled={!!mask}>
              贴面放置
            </option>
          </optgroup>
          <optgroup label="选区工具">
            <option value="paste" disabled={!clip}>
              粘贴副本
            </option>
            <option value="move">移动选区</option>
            <option value="transform" disabled={!!mask}>
              旋转与镜像
            </option>
            <option value="array" disabled={!!mask}>
              线性阵列
            </option>
            <option value="flood" disabled={!!mask}>
              洪水填充
            </option>
          </optgroup>
        </select>
      </div>
      {paste ? (
        <VectorRow label="目标" value={target.min} update={(min) => change({ min, max: min })} />
      ) : (
        (['min', 'max'] as const).map((end, i) => (
          <VectorRow
            key={end}
            label={i ? '终点' : '起点'}
            value={target[end]}
            update={(p) => change({ ...target, [end]: p })}
          />
        ))
      )}
      {op === 'move' && <VectorRow label="位移" value={delta} update={setDelta} />}
      {(paste || (moving && !mask)) && (
        <div className="edit-row">
          <ToolButton
            compact
            label="顺时针旋转"
            icon={RotateCw}
            onClick={() => rotate(((rotation + 90) % 360) as Orientation['rotation'])}
          />
          <select
            aria-label="旋转角度"
            value={rotation}
            onChange={(e) => rotate(Number(e.target.value) as Orientation['rotation'])}
          >
            {[0, 90, 180, 270].map((n) => (
              <option key={n} value={n}>
                Y 轴 {n}°
              </option>
            ))}
          </select>
          <ToolButton
            icon={FlipHorizontal2}
            label="镜像 X"
            active={mirror === 'x'}
            onClick={() => flip(mirror === 'x' ? 'none' : 'x')}
          />
          <ToolButton
            icon={FlipVertical2}
            label="镜像 Z"
            active={mirror === 'z'}
            onClick={() => flip(mirror === 'z' ? 'none' : 'z')}
          />
        </div>
      )}
      {array && (
        <>
          <VectorRow label="步距" value={stride} update={setStep} />
          <label className="edit-row copies">
            新增副本
            <input
              type="number"
              aria-label="新增副本数"
              min={1}
              max={256}
              value={Number.isNaN(copies) ? '' : copies}
              onChange={(e) => setCopies(e.currentTarget.valueAsNumber)}
            />
            <span>份 · 不含原件</span>
          </label>
        </>
      )}
      {flood && start && (
        <>
          <VectorRow label="种子" value={start} update={(at) => setSeed({ box: key, at })} />
          <div className="edit-row">
            <select
              aria-label="填充连通性"
              value={diagonal ? '26' : '6'}
              onChange={(e) => connect(e.target.value === '26')}
            >
              <option value="6">6 邻域 · 共面</option>
              <option value="26">26 邻域 · 含对角</option>
            </select>
            <label>
              <input
                type="checkbox"
                checked={strict}
                onChange={(e) => strictBounds(e.target.checked)}
              />
              触边拒绝
            </label>
          </div>
        </>
      )}
      {(paste || moving || array) && (
        <div className="edit-row flags">
          <label>
            <input type="checkbox" checked={air} onChange={(e) => includeAir(e.target.checked)} />
            包含空气
          </label>
          {!moving && (
            <label>
              <input
                type="checkbox"
                checked={empty}
                onChange={(e) => onlyEmpty(e.target.checked)}
              />
              仅填空位
            </label>
          )}
        </div>
      )}
      {(basic || flood) && (
        <div className="edit-row">
          <select
            aria-label="编辑材质"
            value={material ? -1 : idx}
            onChange={(e) => materials.selectQuick(e.target.value)}
          >
            {material && <option value={-1}>当前 · {materials.name}</option>}
            <optgroup label="常用预设">
              {brushes.map(([name, brush], i) => {
                if (
                  access?.platform === 'bedrock' &&
                  !['cobblestone', 'gold_block', 'glass'].includes(brush.id.slice(10)) &&
                  !(
                    legacyBedrock &&
                    ['minecraft:oak_stairs', 'minecraft:light_blue_stained_glass'].includes(
                      brush.id,
                    )
                  )
                )
                  return null;
                return (
                  <option key={name} value={i}>
                    {name}
                  </option>
                );
              })}
            </optgroup>
            {materials.quick.length > 0 && (
              <optgroup label="当前工程可用方块">
                {materials.quick.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.zhName} · {e.bareId}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <ToolButton
            label="搜索与选材"
            icon={BoxSelect}
            compact
            disabled={busy}
            onClick={openMaterials}
          />
          <ToolButton
            compact
            icon={Pipette}
            label="吸取方块"
            disabled={!selected || busy}
            onClick={() => {
              if (hit) void materials.sample(hit.at);
            }}
          />
        </div>
      )}
      {oldPreset && (basic || flood) && (
        <small>旧工程预设仅限工作副本，无法确认基岩版导出。请选择方块库中的原生状态。</small>
      )}
      <div className="edit-row">
        <small className="tool-summary">
          {paste
            ? '剪贴板 ' + (clip?.join(' × ') ?? '为空')
            : moving
              ? '先镜像，再绕 Y 轴旋转'
              : array
                ? '副本沿步距依次排列'
                : flood
                  ? '仅填充连通的同状态方块'
                  : clip
                    ? '已复制 ' + clip.join(' × ')
                    : 'Ctrl + C 复制'}
        </small>
        <ToolButton
          label="预览"
          icon={Box}
          disabled={
            busy ||
            !valid ||
            needsHit ||
            unsupported ||
            (paste && !clip) ||
            (array && (!Number.isInteger(copies) || copies < 1 || copies > 256))
          }
          onClick={() => preview(false)}
        />
        {basic && (
          <ToolButton
            compact
            label="预览删除"
            icon={Eraser}
            disabled={!valid || busy}
            onClick={() => preview(true)}
          />
        )}
      </div>
      {unsupported && <small>请选择填充、匹配替换或移动。</small>}
      {needsHit && <small>请重新点选源方块</small>}
    </div>
  );
  return (
    <Detachable id="edit" title="方块编辑">
      {detachableContent}
    </Detachable>
  );
}
export function ConfirmEdit({
  warning,
  count,
  busy,
  run,
}: {
  warning: string | undefined;
  count: number;
  busy: boolean;
  run: (a: EditAction) => void;
}) {
  const { panel, style, grip } = useBarPosition();
  return (
    <div className="confirm-edit" ref={panel} style={style}>
      {grip}
      {warning && (
        <span className="transform-warning">
          <TriangleAlert />
          {warning}
        </span>
      )}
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
