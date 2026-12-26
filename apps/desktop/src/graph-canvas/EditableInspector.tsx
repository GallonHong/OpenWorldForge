import { useState } from 'react';
import { Blend, Trash2, Sprout, Shapes } from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import type { EditableMaterialGraph as Graph, MaterialNode as Node } from '@owf/client';
import { Integer } from '../world-planning/region-controls';
import { MAX_SEED } from '../world-planning/plan-edit';
import {
  activeIds,
  caption,
  channel,
  channelNames,
  createNode,
  inputs,
  help,
  inputName,
  linkIssue,
  nodeNames,
  operations,
  outputs,
  replaceInput,
  type Kind,
} from './editable';

type Props = {
  graph: Graph;
  node: Node;
  change: (graph: Graph) => void;
  select: (id: string) => void;
  remove: () => void;
};
export function NodeHelp({ kind }: { kind: Kind | 'mask' }) {
  const [purpose, example] = help[kind];
  return (
    <div className="mg-purpose">
      <p>{purpose}</p>
      <p>
        <b>例如</b>
        {example}
      </p>
    </div>
  );
}
type Output = Extract<Node, { kind: 'output' }>;
function CoverControls({ node, update }: { node: Output; update: (n: Output) => void }) {
  const [last, setLast] = useState({ vegetation: 30, decoration: 12 });
  function set(field: 'vegetation' | 'decoration', amount: number) {
    const next = { ...node };
    if (amount > 0) next[field] = amount;
    else {
      setLast((v) => ({ ...v, [field]: node[field] || v[field] }));
      delete next[field];
    }
    update(next);
  }
  return (
    <>
      <div className="mg-row mg-buttons">
        <ToolButton
          label="地表植物"
          icon={Sprout}
          active={!!node.vegetation}
          onClick={() => set('vegetation', node.vegetation ? 0 : last.vegetation)}
        />
        <ToolButton
          label="地表装饰"
          icon={Shapes}
          active={!!node.decoration}
          onClick={() => set('decoration', node.decoration ? 0 : last.decoration)}
        />
      </div>
      {!!node.vegetation && (
        <Integer
          label="植物密度 %"
          value={node.vegetation}
          max={100}
          update={(amount) => set('vegetation', amount)}
        />
      )}
      {!!node.decoration && (
        <Integer
          label="装饰密度 %"
          value={node.decoration}
          max={100}
          update={(amount) => set('decoration', amount)}
        />
      )}
      <p>
        仅点缀刷到的地表，避开道路、水面、树位和预留区。草方块和泥土优先放蕨，其余可用地表可放苔藓地毯。密度为
        0 时关闭。
      </p>
    </>
  );
}

export function EditableInspector({ graph: g, node: n, change, select, remove }: Props) {
  const active = activeIds(g);
  const update = (node: Node) =>
    change({ ...g, nodes: g.nodes.map((old) => (old.id === node.id ? node : old)) });
  const palette = g.nodes.find((node) => node.kind === 'palette' && active.has(node.id));
  const range = g.nodes.find((node) => node.kind === 'range');
  const direct =
    !!range && !!palette && g.edges.some(([from, to]) => from === range.id && to === palette.id);
  const output = outputs[n.kind];
  return (
    <>
      <div className="mg-actions">
        <select
          aria-label="添加节点"
          value=""
          disabled={g.nodes.length >= 32}
          onChange={(e) => {
            const next = createNode(g, e.target.value as Exclude<Kind, 'output'>);
            select(next.id);
            change({ ...g, nodes: [...g.nodes, next] });
          }}
        >
          <option disabled value="">
            {g.nodes.length >= 32 ? '已达 32 个节点' : '＋ 添加节点 · ' + g.nodes.length + '/32'}
          </option>
          {(
            ['height', 'range', 'noise', 'slope', 'altitude', 'invert', 'mix', 'palette'] as const
          ).map((k) => (
            <option key={k} value={k}>
              {nodeNames[k]}
            </option>
          ))}
        </select>
        <ToolButton
          icon={Trash2}
          label="删除节点"
          disabled={n.kind === 'output'}
          title={n.kind === 'output' ? '需要保留「生成结果」' : '移除当前节点和相连的线 · Delete'}
          onClick={remove}
        />
      </div>
      <div className="mg-row mg-buttons">
        <ToolButton
          icon={Blend}
          active={direct}
          disabled={!range || !palette || direct}
          label="跳过筛选"
          title={
            !range
              ? '请先添加圈选区域'
              : !palette
                ? '先把「按比例混合方块」接到「生成结果」'
                : direct
                  ? '已经跳过筛选，重新接线或撤销可恢复'
                  : '用整个圈选区域铺方块，保留其余节点'
          }
          onClick={() => {
            if (range && palette) {
              select(palette.id);
              change(replaceInput(g, palette.id, 'mask', range.id));
            }
          }}
        />
        <ToolButton
          label="植物与装饰"
          icon={Sprout}
          active={n.kind === 'output'}
          onClick={() => select(g.nodes.find((item) => item.kind === 'output')!.id)}
          title="选择生成结果，设置蕨和苔藓地毯的密度"
        />
        <span>{direct ? '使用整个圈选区域' : active.size + ' 个节点生效'}</span>
      </div>
      <Foldout label="节点设置">
        <Property label="当前节点">
          <select aria-label="当前节点" value={n.id} onChange={(e) => select(e.target.value)}>
            {g.nodes.map((item) => (
              <option key={item.id} value={item.id}>
                {caption(item, g)}
              </option>
            ))}
          </select>
        </Property>
        <Integer
          label="随机种子"
          value={g.seed}
          max={MAX_SEED}
          update={(seed) => change({ ...g, seed })}
        />
      </Foldout>
      <Foldout key={n.id} label={caption(n, g)}>
        {!active.has(n.id) && <p className="mg-disconnected">未连到「生成结果」，暂不影响地面。</p>}
        <NodeHelp kind={n.kind} />
        {inputs[n.kind].map((port) => {
          const value = g.edges.find(([, id, p]) => id === n.id && p === port)?.[0] ?? '';
          return (
            <Property key={port} label={inputName(port) + '输入'}>
              <select
                aria-label={inputName(port) + '输入来源'}
                value={value}
                onChange={(e) => change(replaceInput(g, n.id, port, e.target.value || undefined))}
              >
                <option value="">未连接</option>
                {g.nodes
                  .filter((src) => src.id !== n.id && outputs[src.kind] === channel(port))
                  .map((src) => {
                    const cycle = !!linkIssue(replaceInput(g, n.id, port, src.id));
                    return (
                      <option key={src.id} value={src.id} disabled={cycle}>
                        {caption(src, g)}
                        {cycle ? ' · 会连成环' : ''}
                      </option>
                    );
                  })}
              </select>
            </Property>
          );
        })}
        {output && (
          <Property label="输出">
            <span className="mg-channel" data-type={output}>
              {channelNames[output]}
            </span>
          </Property>
        )}
        {n.kind === 'output' && <CoverControls node={n} update={update} />}
        {n.kind === 'slope' && (
          <Integer
            label="最小坡度 °"
            max={90}
            value={n.min}
            update={(min) => update({ ...n, min })}
          />
        )}
        {n.kind === 'altitude' && (
          <>
            <Integer
              label="最低海拔"
              min={-2048}
              max={n.max}
              value={n.min}
              update={(min) => update({ ...n, min })}
            />
            <Integer
              label="最高海拔"
              min={n.min}
              max={2048}
              value={n.max}
              update={(max) => update({ ...n, max })}
            />
          </>
        )}
        {n.kind === 'noise' && (
          <>
            <Integer
              label="斑块大小 / 格"
              min={1}
              max={128}
              value={n.scale}
              update={(scale) => update({ ...n, scale })}
            />
            <Integer
              label="斑块稀疏度"
              max={100}
              value={n.threshold}
              update={(threshold) => update({ ...n, threshold })}
            />
          </>
        )}
        {n.kind === 'mix' && (
          <Property label="组合方式">
            <select
              aria-label="组合方式"
              value={n.op}
              onChange={(e) => update({ ...n, op: e.target.value as typeof n.op })}
            >
              {Object.entries(operations).map(([op, label]) => (
                <option key={op} value={op}>
                  {label}
                </option>
              ))}
            </select>
          </Property>
        )}
      </Foldout>
    </>
  );
}
