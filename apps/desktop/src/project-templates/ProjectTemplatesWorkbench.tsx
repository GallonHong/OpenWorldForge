import { useEffect, useRef, useState } from 'react';
import { Box, FilePlus2, FolderOpen, Layers, LayoutGrid, Mountain, RotateCcw } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import {
  PROJECT_TEMPLATES,
  PROJECT_VERSIONS,
  validateProjectCreate,
  type Point3,
  type ProjectCreateIntent,
  type ProjectTemplateId,
  type ProjectPlatform,
} from '../../../../packages/client/src/project-templates';
import {
  recentProjects,
  type RecentProject,
} from '../../../../packages/client/src/project-templates/recent';
import './project-templates.css';

export interface ProjectTemplatesWorkbenchProps {
  onCreate: (intent: ProjectCreateIntent, folder: string) => void;
  onCancel: () => void;
  onExample: () => void;
  onOpen?: () => void;
  onRecent?: (project: RecentProject) => void;
  busy: boolean;
  error?: string;
}
const icons = { blank_world: LayoutGrid, superflat: Layers, building_workbench: Box };
const surfaces = [
  { name: '草方块', java: 'minecraft:grass_block', bedrock: 'minecraft:grass' },
  { name: '石砖', java: 'minecraft:stone_bricks', bedrock: 'minecraft:stonebrick' },
  ...[
    ['石头', 'stone'],
    ['圆石', 'cobblestone'],
    ['泥土', 'dirt'],
    ['玻璃', 'glass'],
  ].map(([name, id]) => ({ name, java: 'minecraft:' + id, bedrock: 'minecraft:' + id })),
];
const axes = ['X', 'Y', 'Z'] as const;
function presetFields(id: ProjectTemplateId) {
  const preset = PROJECT_TEMPLATES[id];
  return {
    id,
    origin: preset.defaultOrigin.map(String),
    size: preset.defaultSize.map(String),
    planeY: String(preset.defaultPlaneY),
    surface: preset.defaultSurfaceBlock ?? '',
    depth: '1',
  };
}
function integer(value: string) {
  return /^-?\d+$/.test(value) ? Number(value) : NaN;
}
function point(values: string[]): Point3 {
  return [integer(values[0]!), integer(values[1]!), integer(values[2]!)];
}

export function ProjectTemplatesWorkbench({
  onCreate,
  onCancel,
  onExample,
  onOpen,
  onRecent,
  busy,
  error,
}: ProjectTemplatesWorkbenchProps) {
  const [name, setName] = useState('未命名工程');
  const [folder, setFolder] = useState(() => {
    try {
      return localStorage.getItem('owf.project.folder') ?? '';
    } catch {
      return '';
    }
  });

  const [platform, setPlatform] = useState<ProjectPlatform>('java');
  const [draft, setDraft] = useState(() => presetFields('blank_world'));
  const nameInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => nameInput.current?.select());
    return () => cancelAnimationFrame(frame);
  }, []);
  const surface = surfaces.find((s) => s.java === draft.surface);
  const intent: ProjectCreateIntent = {
    displayName: name,
    templateId: draft.id,
    platform,
    version: PROJECT_VERSIONS[platform],
    size: point(draft.size),
    origin: point(draft.origin),
    planeY: integer(draft.planeY),
    surfaceBlock: surface?.[platform] ?? null,
    surfaceThickness: surface ? integer(draft.depth) : 0,
  };
  const check = validateProjectCreate(intent);
  const invalidFolder =
    !!folder &&
    validateProjectCreate({ ...intent, displayName: folder }).invalidFields.includes('displayName');
  const invalid = (field: string) => check.invalidFields.includes(field);
  const bounds = check.writableBounds;

  return (
    <form
      className="pt-panel"
      onSubmit={(e) => {
        e.preventDefault();
        if (!composing.current && !busy && check.ok && !invalidFolder) onCreate(intent, folder);
      }}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      onKeyDownCapture={(e) => {
        if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) {
          e.stopPropagation();
          return;
        }
      }}
    >
      <div className="pt-body">
        <div className="pt-grid" role="group" aria-label="工程模板">
          <strong className="pt-heading">工程模板</strong>
          {Object.values(PROJECT_TEMPLATES).map((preset) => {
            const Icon = icons[preset.id];
            return (
              <button
                key={preset.id}
                type="button"
                className="pt-card"
                disabled={busy}
                aria-label={preset.name}
                aria-pressed={draft.id === preset.id}
                title={preset.description}
                onClick={() => {
                  if (preset.id !== draft.id) setDraft(presetFields(preset.id));
                }}
              >
                <Icon aria-hidden="true" />
                <span>
                  {preset.name}
                  <small>{preset.defaultSize.join(' × ')}</small>
                </span>
              </button>
            );
          })}
          {onRecent && recentProjects().length > 0 && (
            <div className="pt-recent">
              <strong className="pt-heading">最近工程</strong>
              {recentProjects().map((r) => (
                <button
                  key={r.folder + '/' + r.file}
                  type="button"
                  disabled={busy}
                  title={(r.folder ? r.folder + '/' : '') + r.file}
                  onClick={() => onRecent(r)}
                >
                  {r.folder ? r.folder + '/' : ''}
                  {r.name}
                </button>
              ))}
            </div>
          )}
          <div className="pt-sources">
            {onOpen && (
              <ToolButton
                icon={FolderOpen}
                label="打开工程"
                title="重新选择本地 .owfedit 工程文件"
                onClick={onOpen}
                disabled={busy}
              />
            )}
            <ToolButton
              icon={Mountain}
              label="加载示例"
              title="打开内置示例场景"
              onClick={onExample}
              disabled={busy}
            />
          </div>
        </div>
        <fieldset className="pt-fields" disabled={busy}>
          <div className="pt-main">
            <label>
              工程名称
              <input
                ref={nameInput}
                value={name}
                aria-invalid={invalid('displayName')}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              平台
              <select
                aria-label="平台"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as ProjectPlatform)}
              >
                <option value="java">Java 版 · {PROJECT_VERSIONS.java}</option>
                <option value="bedrock">基岩版 · {PROJECT_VERSIONS.bedrock}</option>
              </select>
            </label>
          </div>
          <div className="pt-row pt-heading">
            <strong>可写范围</strong>
            <ToolButton
              icon={RotateCcw}
              label="恢复模板默认值"
              compact
              onClick={() => setDraft(presetFields(draft.id))}
            />
          </div>
          {(['size', 'origin'] as const).map((field) => {
            const label = field === 'size' ? '尺寸' : '最小角';
            return (
              <div key={field} className="pt-coordinates">
                <span>{label}</span>
                {axes.map((axis, i) => (
                  <label key={axis}>
                    <b>{axis}</b>
                    <input
                      type="text"
                      inputMode="numeric"
                      aria-label={label + ' ' + axis}
                      value={draft[field][i]}
                      aria-invalid={invalid(field + '.' + axis) || invalid(field)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          [field]: draft[field].map((v, j) => (i === j ? e.target.value : v)),
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            );
          })}
          <div className="pt-plane">
            <label>
              工作平面 Y
              <input
                type="text"
                inputMode="numeric"
                value={draft.planeY}
                aria-invalid={invalid('planeY')}
                onChange={(e) => setDraft({ ...draft, planeY: e.target.value })}
              />
            </label>
            {draft.id === 'blank_world' ? (
              <span className="pt-muted">空场景可在辅助网格上放置第一格。</span>
            ) : (
              <>
                <label>
                  地表方块
                  <select
                    aria-label="地表方块"
                    value={intent.surfaceBlock ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        surface: surfaces.find((s) => s[platform] === e.target.value)?.java ?? '',
                      })
                    }
                  >
                    {draft.id === 'building_workbench' && <option value="">无地基</option>}
                    {surfaces.map((s) => (
                      <option key={s.java} value={s[platform]}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
                {surface && (
                  <label>
                    地表厚度
                    <input
                      type="text"
                      inputMode="numeric"
                      value={draft.depth}
                      aria-invalid={invalid('surfaceThickness')}
                      onChange={(e) => setDraft({ ...draft, depth: e.target.value })}
                    />
                  </label>
                )}
              </>
            )}
          </div>
          <div role="status" className="pt-summary">
            {bounds ? (
              <>
                <div>
                  从 [{bounds.min.join(', ')}] 到 [{bounds.max.join(', ')}]
                </div>
                <div className="pt-muted">
                  {check.estimatedCells.toLocaleString('zh-CN')} 格 · {check.estimatedPages} 页
                  {surface && (
                    <>
                      {' '}
                      · 地表 Y={intent.planeY - 1} · 实铺{' '}
                      {check.surfaceCells.toLocaleString('zh-CN')} 格
                    </>
                  )}
                </div>
              </>
            ) : (
              <div role="alert" className="pt-alert">
                {check.issues.join('。')}
              </div>
            )}
          </div>
        </fieldset>
      </div>
      {invalidFolder && (
        <div role="alert" className="pt-alert pt-message">
          请输入一个合法的子目录名，或留空。
        </div>
      )}
      {error && (
        <div className="pt-alert pt-message" role="alert">
          {error}
        </div>
      )}
      <div className="pt-row pt-footer">
        <label className="pt-muted pt-folder">
          文档 / OpenWorldForge / Projects /
          <input
            aria-label="工程子目录"
            aria-invalid={invalidFolder}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="子目录（可选）"
          />
        </label>
        <button type="button" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="submit" disabled={!check.ok || busy || invalidFolder}>
          <FilePlus2 aria-hidden="true" />
          创建工程
        </button>
      </div>
    </form>
  );
}
