import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Boxes, Box, Scan, Layers, Mountain, RotateCcw, Copy } from 'lucide-react';
import { Panel, Property, Foldout, SearchField, ToolButton } from '@owf/ui';
import {
  chunkCoords,
  countMaterials,
  materialsCsv,
  type VoxelInput,
  type VoxelPreview,
  type Slice,
} from '@owf/client';
import { blockColor, type BlockHit, type TextureReport } from '@owf/viewport';
import './world.css';

export type LoadedWorld = { input: VoxelInput; data: VoxelPreview; slice?: Slice };
export const sourceNames = {
  schem: 'Java · Sponge 蓝图',
  nbt: 'Java · 结构模板',
  litematic: 'Java · Litematica',
  java: 'Java · 区域',
  bedrock: '基岩版 · 结构',
  demo: '体素示例',
  project_java: 'Java · 自建工程',
  project_bedrock: '基岩版 · 自建工程',
};
const faces = ['−X 西', '+X 东', '−Y 下', '+Y 上', '−Z 北', '+Z 南'];
function swatch(id: string, thumbnail?: string) {
  if (thumbnail) return <img className="block-swatch" alt="" src={thumbnail} />;
  return (
    <i
      className="block-swatch"
      style={{ backgroundColor: '#' + blockColor(id).toString(16).padStart(6, '0') }}
    />
  );
}

function thumbnail(report: TextureReport | undefined, index: number) {
  return [5, 0, 4, 1, 3, 2]
    .map((face) => report?.surfaces.get(index * 6 + face)?.thumbnail)
    .find(Boolean);
}

function MaterialLedger({ data, report }: { data: VoxelPreview; report?: TextureReport }) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const [copy, setCopy] = useState<{ rows: ReturnType<typeof countMaterials>; manual: boolean }>();
  const { palette, source } = data;
  const rows = useMemo(() => countMaterials({ palette, source }), [palette, source]);
  const filtered = useMemo(() => {
    const key = query.trim().toLowerCase();
    return rows.filter((row) => row.id.toLowerCase().includes(key));
  }, [rows, query]);
  async function copyTable() {
    try {
      await navigator.clipboard.writeText(materialsCsv(filtered));
      setCopy({ rows: filtered, manual: false });
    } catch {
      setCopy({ rows: filtered, manual: true });
    }
  }
  return (
    <Foldout label={'材料清单 · ' + rows.length + ' 种'}>
      <section className="material-ledger" aria-label="材料清单">
        <div className="ledger-tools">
          <SearchField
            label="按方块 ID 筛选"
            value={query}
            onChange={(value) => {
              setQuery(value);
              setLimit(60);
            }}
          />
          <ToolButton
            icon={Copy}
            compact
            label="复制筛选结果为 CSV"
            disabled={!filtered.length}
            onClick={() => void copyTable()}
          />
        </div>
        {copy?.rows === filtered &&
          (copy.manual ? (
            <textarea
              aria-label="手动复制材料 CSV"
              readOnly
              onFocus={(e) => e.currentTarget.select()}
              value={materialsCsv(filtered)}
            />
          ) : (
            <p role="status">已复制 {filtered.length} 种材料</p>
          ))}
        {filtered.length ? (
          <>
            <table aria-label="材料用量">
              <thead>
                <tr>
                  <th>方块 ID</th>
                  <th>格数</th>
                  {source !== 'bedrock' && source !== 'project_bedrock' && <th>预估用量</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, limit).map((row) => (
                  <tr key={row.id}>
                    <td title={row.id}>
                      <span>
                        {swatch(row.id, thumbnail(report, row.index))}
                        <span>{row.id.replace(/^minecraft:/, '')}</span>
                      </span>
                    </td>
                    <td>{row.cells.toLocaleString()}</td>
                    {source !== 'bedrock' && source !== 'project_bedrock' && (
                      <td>{row.items?.toLocaleString() ?? '—'}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {limit < filtered.length && (
              <button className="ledger-more" onClick={() => setLimit((n) => n + 60)}>
                显示更多（余 {filtered.length - limit} 种）
              </button>
            )}
            <p>
              {data.edit?.pending ? '含待应用的修改' : '当前显示范围'} ·{' '}
              {source === 'bedrock' || source === 'project_bedrock'
                ? '仅统计主层格数'
                : '按方块状态估算，未计箱内物品'}
            </p>
          </>
        ) : (
          <p>{rows.length ? '没有匹配的方块' : '当前范围没有材料'}</p>
        )}
      </section>
    </Foldout>
  );
}

export function WorldPanel({
  report,
  world,
  busy,
  chooseChunk,
  clip,
  desktop,
}: {
  world: LoadedWorld;
  report?: TextureReport;
  busy: boolean;
  chooseChunk: (slot: number) => void;
  clip: (slice?: Slice) => void;
  desktop: boolean;
}) {
  const { input, data, slice } = world;
  const { region, slot } = input;
  const [rangeError, setRangeError] = useState(false);
  const materials = data.palette
    .map((m, id) => ({ ...m, index: id }))
    .filter((m) => m.count > 0)
    .sort((a, b) => b.count - a.count);
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const low = Number(form.get('low')),
      high = Number(form.get('high'));
    setRangeError(low > high);
    if (low <= high) clip([low, high]);
  }
  return (
    <Panel label="世界数据" icon={Layers}>
      <div className="world-panel">
        <div className="object-title">
          <Mountain />
          <b title={input.name}>{input.name}</b>
        </div>
        <Property label="来源">
          {data.edit?.worldProject
            ? data.edit.worldProject.source.bedrock
              ? '基岩版 · 世界工程'
              : 'Java · 世界工程'
            : sourceNames[data.source]}
          {data.chunks > 0 && ' · ' + data.chunks + ' 区块'}
        </Property>
        {data.edit?.project && (
          <p className="world-note">
            版本 {data.edit.project.version} · 工作平面 Y={data.edit.project.planeY} · 可写{' '}
            {data.edit.project.size.join(' × ')}
          </p>
        )}
        {input.blueprint && (
          <>
            <Property label="蓝图版本">
              {input.blueprint.format === 'schem'
                ? 'Sponge v' + input.blueprint.version + ' · '
                : input.blueprint.format === 'litematic'
                  ? 'Litematica v' + input.blueprint.version + ' · '
                  : ''}
              Java {input.blueprint.dataVersion}
            </Property>
            {input.blueprint.entities > 0 && (
              <p className="world-note">已保护 {input.blueprint.entities} 个方块实体</p>
            )}
            {input.blueprint.format === 'schem' && input.blueprint.version !== 3 && (
              <p className="world-note">修改后将导出 Sponge v3 副本</p>
            )}
            {input.blueprint.warnings.map((warning, i) => (
              <p key={i} className="world-note">
                {warning}
              </p>
            ))}
          </>
        )}
        {region && (
          <label className="world-region">
            中心区块
            <select
              aria-label="中心区块"
              disabled={busy}
              value={slot}
              onChange={(e) => chooseChunk(Number(e.target.value))}
            >
              {region.slots.map((i) => (
                <option key={i} value={i}>
                  {chunkCoords(region, i)}
                </option>
              ))}
            </select>
          </label>
        )}
        <Property label="网格">
          {data.pages.length} 页 ·{' '}
          {data.pages.reduce((sum, p) => sum + p.quads.length, 0).toLocaleString()} 个面
          {data.pages.some((p) => p.parts?.length) && (
            <>
              {' '}
              · {data.pages.reduce((n, p) => n + (p.parts?.length ?? 0), 0).toLocaleString()} 异形格
            </>
          )}
        </Property>
        <Property label="占用范围">
          {data.min.map((n, i) => data.max[i]! - n + 1).join(' × ')} 格
        </Property>
        {desktop && (
          <form className="world-range" onSubmit={apply}>
            <label>Y</label>
            <input
              type="number"
              aria-label="起始高度"
              required
              min={-2147483648}
              max={2147483647}
              name="low"
              defaultValue={slice?.[0] ?? data.min[1]}
            />
            <span>–</span>
            <input
              type="number"
              aria-label="结束高度"
              required
              min={-2147483648}
              max={2147483647}
              name="high"
              defaultValue={slice?.[1] ?? data.max[1]}
            />
            <button disabled={busy}>应用</button>
            <ToolButton
              icon={RotateCcw}
              compact
              label="显示全部高度"
              disabled={busy}
              onClick={() => clip()}
            />
          </form>
        )}
        {rangeError && <p role="alert">起始高度不能大于结束高度</p>}
        <MaterialLedger key={input.name} data={data} report={report} />
        <Foldout label={'方块状态 · ' + materials.length} initial={false}>
          {materials.map((m, i) => (
            <div key={i} className="material-row" title={m.id + ' ' + JSON.stringify(m.properties)}>
              {swatch(m.id, thumbnail(report, m.index))}
              <span>{m.id.replace(/^minecraft:/, '')}</span>
              <small>{m.count.toLocaleString()}</small>
            </div>
          ))}
        </Foldout>
      </div>
    </Panel>
  );
}
export function BlockPanel({
  building,
  editor,
  report,
  data,
  hit,
  focus,
}: {
  data: VoxelPreview;
  hit: BlockHit | null;
  focus: () => void;
  editor?: ReactNode;
  building?: boolean;
  report?: TextureReport;
}) {
  const state = hit && data.palette[hit.state];
  const texture = hit && report?.surfaces.get(hit.state * 6 + hit.face);
  return (
    <Panel
      icon={Box}
      label="方块细节"
      actions={<ToolButton compact icon={Scan} label="聚焦方块" disabled={!hit} onClick={focus} />}
    >
      {editor}
      {hit && state ? (
        <div className="block-panel">
          <div className="state-title">
            {swatch(state.id, texture?.thumbnail)}
            <b>{state.id}</b>
          </div>
          <Foldout label="方块定位">
            <Property label="世界 XYZ">
              <code>{hit.at.join(', ')}</code>
            </Property>
            <Property label="页坐标">
              <code>{hit.page.join(', ')}</code>
            </Property>
            <Property label="页内 XYZ">
              <code>{hit.local.join(', ')}</code>
            </Property>
            <Property label="命中面">{faces[hit.face]}</Property>
          </Foldout>
          <div className="texture-source">
            <small>命中面材质 · {texture?.sourceName ?? '示意色'}</small>
            {texture && <code title={texture.path}>{texture.path.split('/').pop()}</code>}
          </div>
          <Foldout label="状态属性">
            {Object.entries(state.properties).map(([key, value]) => (
              <div className="state-pair" key={key}>
                <span>{key}</span>
                <code>{JSON.stringify(value)}</code>
              </div>
            ))}
            {!Object.keys(state.properties).length && <p>无额外属性</p>}
          </Foldout>
        </div>
      ) : (
        <div className="pick-guide">
          <Boxes />
          {building ? (
            <>
              <b>放置与擦除</b>
              <p>
                单击空格放置，按住左键沿起笔面铺设。
                <br />
                按住 Shift 擦除，Esc 取消当前笔划。
              </p>
            </>
          ) : (
            <>
              <b>{data.edit?.project && !data.pages.length ? '单击工作平面' : '单击一个方块'}</b>
              <p>
                {editor ? '按 B 拖动框选，再预览填充或删除。' : '查看世界坐标、命中面和状态属性。'}
                <br />按 F 聚焦，Esc 清除选择。
              </p>
            </>
          )}
        </div>
      )}
      <p className="world-note">
        {editor ? '工作副本 · 原始文件只读' : '只读预览'}
        {report?.matched ? ' · 贴图已启用' : ' · 示意色'}
        {data.secondary > 0 ? ' · ' + data.secondary + ' 格附加层未叠绘' : ''}
      </p>
    </Panel>
  );
}
