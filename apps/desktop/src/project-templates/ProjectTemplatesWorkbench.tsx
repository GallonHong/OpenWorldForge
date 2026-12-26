import { FolderPlus, Plus } from 'lucide-react';
import { Foldout, Panel, Property, ToolButton } from '@owf/ui';
import {
  PROJECT_TEMPLATES,
  validateProjectCreate,
  type ProjectCreateIntent,
  type ProjectTemplateId,
  type RecentProjectEntry,
} from '../../../../packages/client/src/project-templates';
import './project-templates.css';

export interface ProjectTemplatesWorkbenchProps {
  intent: ProjectCreateIntent;
  existingNames: ReadonlySet<string>;
  recent: readonly RecentProjectEntry[];
  onIntentChange: (next: ProjectCreateIntent) => void;
  onCreate: () => void;
  onCancel: () => void;
  onOpenRecent: (id: string) => void;
}

export function ProjectTemplatesWorkbench({
  intent,
  existingNames,
  recent,
  onIntentChange,
  onCreate,
  onCancel,
  onOpenRecent,
}: ProjectTemplatesWorkbenchProps) {
  const check = validateProjectCreate(intent, existingNames);

  return (
    <Panel icon={FolderPlus} label="新建工程与工作平面">
      <div className="pt-panel">
        <div className="pt-grid" role="group" aria-label="工程模板">
          {(Object.keys(PROJECT_TEMPLATES) as ProjectTemplateId[]).map((id) => {
            const preset = PROJECT_TEMPLATES[id];
            return (
              <button
                key={id}
                type="button"
                className="pt-card"
                aria-pressed={intent.templateId === id}
                onClick={() =>
                  onIntentChange({
                    ...intent,
                    templateId: id,
                    origin: preset.defaultOrigin,
                    size: preset.defaultSize,
                    planeY: preset.defaultPlaneY,
                    surfaceBlock: preset.defaultSurfaceBlock,
                  })
                }
              >
                <span>{preset.name}</span>
                <span className="pt-muted">{preset.description}</span>
              </button>
            );
          })}
        </div>

        <Property label="预算估算">
          {check.ok ? `${check.estimatedCells} 格 / ${check.estimatedPages} 页` : '请先修正参数'}
        </Property>
        {!check.ok && (
          <div className="pt-alert" role="alert">
            {check.issues.join('；')}
          </div>
        )}

        <div style={{ display: 'flex', gap: 4 }}>
          <ToolButton icon={Plus} label="创建工程" disabled={!check.ok} onClick={onCreate} />
          <ToolButton icon={FolderPlus} label="取消" onClick={onCancel} />
        </div>

        <Foldout label={`最近工程 (${recent.length})`}>
          {recent.length === 0 ? (
            <p className="pt-muted">暂无最近工程</p>
          ) : (
            <div className="pt-grid">
              {recent.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="pt-card"
                  onClick={() => onOpenRecent(r.id)}
                >
                  <span>{r.displayName}</span>
                  <span className="pt-muted">
                    {r.platform} · {r.updatedAt}
                  </span>
                </button>
              ))}
            </div>
          )}
        </Foldout>
      </div>
    </Panel>
  );
}
