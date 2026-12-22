import { useState } from 'react';
import {
  Box,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Fence,
  House,
  Layers,
  ListTree,
  Mountain,
  PanelsTopLeft,
  Scan,
  SlidersHorizontal,
  Sprout,
  Trees,
  Waves,
  type LucideIcon,
} from 'lucide-react';
import { Foldout, Panel, Property, SearchField, ToolButton, VectorReadout } from '@owf/ui';
import { partIds, type SceneId, type PartId, type PartInfo } from '@owf/viewport';

const objects: Record<SceneId, { name: string; icon: LucideIcon; tint: string }> = {
  scene: { name: '松林小屋', icon: Layers, tint: '#87c9ff' },
  house: { name: '木屋主体', icon: House, tint: '#f1be79' },
  roof: { name: '瓦顶与烟囱', icon: PanelsTopLeft, tint: '#ef9373' },
  trees: { name: '松树群', icon: Trees, tint: '#82c79a' },
  fence: { name: '木栅栏', icon: Fence, tint: '#dfb885' },
  land: { name: '地表与小径', icon: Mountain, tint: '#c3cf88' },
  water: { name: '池塘', icon: Waves, tint: '#6bc6e0' },
  plants: { name: '花草与碎石', icon: Sprout, tint: '#9bcc80' },
};
export type Inspection = {
  sidebar: boolean;
  selected: SceneId;
  hidden: ReadonlySet<PartId>;
  choose: (id: SceneId) => void;
  toggle: (id: PartId) => void;
  showAll: () => void;
  focus: (id: SceneId) => void;
  details: ReadonlyMap<SceneId, PartInfo>;
};

function Outliner({ selected, hidden, choose, toggle, showAll, focus }: Inspection) {
  const [query, search] = useState('');
  const [expanded, expand] = useState(true);
  const filter = query.trim();
  const matches = partIds.filter(
    (id) => objects[id].name.includes(filter) || objects.scene.name.includes(filter),
  );
  const open = expanded || !!filter;
  function row(id: SceneId) {
    const { name, icon: Icon, tint } = objects[id];
    const root = id === 'scene';
    const invisible = !root && hidden.has(id);
    return (
      <div
        key={id}
        className={
          'object-row' +
          (root ? ' root' : '') +
          (invisible ? ' dim' : '') +
          (selected === id ? ' current' : '')
        }
      >
        {root && (
          <ToolButton
            label={open ? '折叠场景' : '展开场景'}
            aria-expanded={open}
            disabled={!!filter}
            compact
            icon={open ? ChevronDown : ChevronRight}
            onClick={() => expand(!open)}
          />
        )}
        <button
          className="object-name"
          aria-pressed={selected === id}
          onClick={() => choose(id)}
          onDoubleClick={() => {
            if (!invisible) focus(id);
          }}
          title={invisible ? name : name + ' · 双击聚焦'}
        >
          <Icon aria-hidden="true" style={{ color: selected === id ? 'currentColor' : tint }} />
          {name}
        </button>
        {root ? (
          <span className="count">{partIds.length}</span>
        ) : (
          <ToolButton
            label={(invisible ? '显示' : '隐藏') + name}
            compact
            icon={invisible ? EyeOff : Eye}
            onClick={() => toggle(id)}
          />
        )}
      </div>
    );
  }
  return (
    <Panel
      label="场景大纲"
      icon={ListTree}
      actions={
        <ToolButton
          compact
          icon={Eye}
          label="显示全部部件"
          disabled={!hidden.size}
          onClick={showAll}
        />
      }
    >
      <div className="filter-row">
        <SearchField label="搜索场景对象" value={query} onChange={search} />
      </div>
      <div className="scene-tree">
        {matches.length > 0 ? (
          <>
            {row('scene')}
            {open && matches.map(row)}
          </>
        ) : (
          <p className="empty">未找到匹配的对象</p>
        )}
      </div>
      <div className="outliner-count" role="status">
        {filter ? '匹配 ' + matches.length + ' 个部件' : '共 ' + partIds.length + ' 个部件'}
        <span>{partIds.length - hidden.size} 个可见</span>
      </div>
    </Panel>
  );
}

function Inspector({ selected, details, hidden, focus }: Inspection) {
  const info = details.get(selected)!;
  const { name, icon: Icon, tint } = objects[selected];
  const invisible = selected !== 'scene' && hidden.has(selected);
  return (
    <Panel
      label="细节"
      icon={SlidersHorizontal}
      actions={
        <ToolButton
          label="聚焦此对象"
          icon={Scan}
          compact
          disabled={invisible || (selected === 'scene' && hidden.size === partIds.length)}
          onClick={() => focus(selected)}
        />
      }
    >
      <div className="object-title">
        <Icon style={{ color: tint }} />
        <b>{name}</b>
        <span>{selected === 'scene' ? '场景' : invisible ? '已隐藏' : '部件'}</span>
      </div>
      <Foldout label="空间范围 · 格">
        <Property label="中心">
          <VectorReadout values={info.center} />
        </Property>
        <Property label="尺寸">
          <VectorReadout values={info.size} />
        </Property>
      </Foldout>
      <Foldout label="几何信息">
        <Property label="实例数">
          <Box size={13} />
          {info.count.toLocaleString('zh-CN')}
        </Property>
        <Property label="颜色数">{info.colors.length}</Property>
        <Property label="主要颜色">
          <div className="swatches">
            {info.colors.slice(0, 8).map((c) => (
              <span
                key={c.hex}
                title={c.hex + ' · ' + c.count + ' 个实例'}
                style={{ backgroundColor: c.hex }}
              />
            ))}
          </div>
        </Property>
      </Foldout>
    </Panel>
  );
}

export function ScenePanels(props: Inspection) {
  return (
    <aside aria-label="场景检查器" hidden={!props.sidebar}>
      <Outliner {...props} />
      <Inspector {...props} />
    </aside>
  );
}
