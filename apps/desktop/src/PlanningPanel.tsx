import { useState, useEffect, useMemo, useRef } from 'react';
import { Map, Warehouse } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { EditAction, Selection } from '@owf/client';
import type { LoadedWorld } from './WorldPanels';
import { SuitabilityWorkbench } from './suitability';
import { PlacementReviewWorkbench, defaultPlacementSettings } from './placement-review';
import {
  querySuitability,
  SUITABILITY_PRESETS,
  type SuitabilityReport,
  type SuitabilityWeights,
} from '../../../packages/client/src/suitability';
import {
  queryPlacement,
  centerScope,
  placementPreview,
  type PlacementRequest,
  type PlacementReport,
} from '../../../packages/client/src/placement-review';
import './planning.css';

type PlanningMode = 'suitability' | 'placement';
export interface PlanningPanelProps {
  world: LoadedWorld;
  selection: Selection | null;
  run: (action: EditAction) => Promise<void>;
  focus: (range: Selection) => void;
  busy: boolean;
  onClose: () => void;
  initialMode?: PlanningMode;
  assetId?: number;
  hasHoles?: boolean;
  onImport?: (file: File) => Promise<void>;
  error?: string;
}

function scopeProblem(scope: Selection, hasHoles: boolean, placement: boolean) {
  if (hasHoles) return '选区含孔洞或间隙。请重新框选完整长方体。';
  const [x, y, z] = scope.min.map((n, i) => scope.max[i]! - n + 1);
  if (!x || !y || !z || x < 0 || y < 0 || z < 0) return '范围无效，请重新框选。';
  if (x > 256 || z > 256) return '地形分析最多覆盖 256 × 256 列，请缩小选区。';
  if (placement && x * y * z > 65_536)
    return '仓库规划最多读取 65,536 格。请框选包含地表、道路和建筑净空的小范围。';
  return '';
}
type SessionProps = PlanningPanelProps & { scope: Selection; problem: string; label: string };

function Rating({
  world,
  scope,
  problem,
  busy,
  focus,
  onClose,
  sample,
}: { sample: boolean } & SessionProps) {
  const [weights, setWeights] = useState<SuitabilityWeights>(SUITABILITY_PRESETS.warehouse);
  const [report, setReport] = useState<SuitabilityReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const { token, revision } = world.data.edit!;
  const invalid = !sample ? problem : '';
  useEffect(() => {
    if (invalid) return;
    let live = true;
    setLoading(true);
    setError('');
    setReport(null);
    querySuitability({ token, revision, scope: sample ? null : scope, weights, sample })
      .then(
        (data) => {
          if (live) setReport(data);
        },
        (reason) => {
          if (live) setError(String(reason));
        },
      )
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [token, revision, scope, weights, sample, invalid]);
  return (
    <SuitabilityWorkbench
      report={invalid ? null : report}
      weights={weights}
      onWeightsChange={(w) => setWeights({ ...w })}
      error={invalid || error}
      busy={busy || (!invalid && loading)}
      onFocus={
        sample
          ? undefined
          : (at) => {
              onClose();
              focus({ min: [...at], max: [...at] });
            }
      }
    />
  );
}

function WarehousePlanning({
  world,
  scope,
  problem,
  label,
  run,
  busy,
  onImport,
  assetId,
  error,
}: SessionProps) {
  const edit = world.data.edit!;
  const assets = useMemo(
    () =>
      (edit.assets ?? []).map((a) => ({
        assetId: a.id,
        version: a.version,
        name: a.name,
        size: a.size,
      })),
    [edit.assets],
  );
  const [settings, setSettings] = useState(() =>
    defaultPlacementSettings(
      assetId == null ? assets.at(-1) : assets.find((a) => a.assetId === assetId),
    ),
  );
  const [result, setResult] = useState<{
    request: PlacementRequest;
    report: PlacementReport;
  } | null>(null);
  const [failure, setFailure] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  useEffect(() => {
    if (!error) setDismissed(undefined);
  }, [error]);
  const file = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  const scopeKey = [...scope.min, ...scope.max].join('/');
  useEffect(() => {
    sequence.current++;
    setWaiting(false);
    setResult(null);
    setFailure('');
  }, [scopeKey]);
  const pendingImport = useRef<{ previous: Set<number>; example: boolean } | null>(null);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  useEffect(() => {
    const request = pendingImport.current;
    if (!request) return;
    const added = assets.find((a) => !request.previous.has(a.assetId));
    if (!added) return;
    pendingImport.current = null;
    setSettings((s) => ({
      ...defaultPlacementSettings(added, request.example ? [2, 0, 0] : null, s.road),
      weights: s.weights,
      searchBudget: s.searchBudget,
    }));
  }, [assets]);

  function clear() {
    sequence.current++;
    setWaiting(false);
    setResult(null);
    setFailure('');
    setDismissed(error);
  }
  async function send(task: () => Promise<void>) {
    const generation = ++sequence.current;
    setWaiting(true);
    setFailure('');
    try {
      await task();
    } catch (reason) {
      if (generation === sequence.current) setFailure(String(reason));
    } finally {
      if (generation === sequence.current) setWaiting(false);
    }
  }
  function importWarehouse(input?: File) {
    if (!onImport) return;
    clear();
    void send(async () => {
      const before = sequence.current;
      const source =
        input ??
        (await (
          await import('../../../packages/client/src/placement-review/example')
        ).exampleWarehouse());
      if (before !== sequence.current) return;
      pendingImport.current = { previous: new Set(assets.map((a) => a.assetId)), example: !input };
      await onImport(source);
    });
  }
  function plan() {
    clear();
    const request = { token: edit.token, revision: edit.revision, scope, settings };
    void send(async () => {
      const generation = sequence.current;
      const report = await queryPlacement(request);
      if (generation === sequence.current) setResult({ request, report });
    });
  }
  const active =
    result &&
    result.request.token === edit.token &&
    result.request.revision === edit.revision &&
    result.request.settings === settings &&
    result.request.scope.min.every(
      (v, i) => v === scope.min[i] && result.request.scope.max[i] === scope.max[i],
    ) &&
    assets.some((a) => a.assetId === settings.assetId && a.version === settings.version)
      ? result
      : null;
  const plane = edit.project?.planeY;
  const suggestedRoad =
    edit.project?.surfaceBlock &&
    plane != null &&
    plane - 1 >= scope.min[1] &&
    plane - 1 <= scope.max[1]
      ? ([
          Math.floor((scope.min[0] + scope.max[0] + 1) / 2),
          plane - 1,
          Math.min(scope.min[2] + 3, scope.max[2]),
        ] as const)
      : undefined;
  const isBedrock =
    edit.project?.platform === 'bedrock' ||
    world.data.source === 'bedrock' ||
    world.data.source === 'project_bedrock';
  return (
    <>
      {onImport && (
        <input
          hidden
          ref={file}
          aria-label="仓库文件"
          type="file"
          accept=".schem,.litematic,.nbt,.mcstructure"
          onChange={(e) => {
            const input = e.target.files?.[0];
            e.target.value = '';
            if (input) importWarehouse(input);
          }}
        />
      )}
      <PlacementReviewWorkbench
        assets={assets}
        settings={settings}
        onChange={(next) => {
          clear();
          setSettings(next);
        }}
        scope={problem ? null : scope}
        scopeLabel={label}
        suggestedRoad={suggestedRoad}
        existingRoads={edit.road?.spec.build ? edit.road.slices.length : 0}
        busy={busy || waiting}
        error={problem || failure || (dismissed === error ? undefined : error)}
        onImport={onImport ? () => file.current?.click() : undefined}
        onExample={onImport && !isBedrock ? () => importWarehouse() : undefined}
        onPlan={plan}
        onClear={clear}
        plan={active?.report ?? null}
        onPreview={(id) => {
          if (!active || problem || busy || waiting || edit.pending) return;
          void send(async () => {
            await run(placementPreview(active.request, active.report, id));
          });
        }}
      />
    </>
  );
}

export function PlanningPanel(props: PlanningPanelProps) {
  const { world, selection, hasHoles = false, busy, onClose } = props;
  const edit = world.data.edit;
  const [mode, setMode] = useState<PlanningMode>(props.initialMode ?? 'suitability');
  const [sample, setSample] = useState(false);
  const [centered, setCentered] = useState(false);
  const placement = mode === 'placement';
  const original = useMemo(
    () => selection ?? { min: world.data.min, max: world.data.max },
    [selection, world.data.min, world.data.max],
  );
  const center = useMemo(
    () =>
      placement && !selection && !hasHoles ? centerScope(original, edit?.project?.planeY) : null,
    [original, edit?.project?.planeY, placement, selection, hasHoles],
  );
  const scope = centered && center ? center : original;
  useEffect(() => {
    if (edit?.pending) onClose();
  }, [edit?.pending, onClose]);
  if (!edit) return <div role="alert">请先打开可编辑工程。</div>;
  if (edit.pending) return null;
  const problem = scopeProblem(scope, hasHoles, placement);
  const label =
    centered && center
      ? '中心区域 · 32 × 16 × 32'
      : selection
        ? '当前选区'
        : edit.project
          ? '工程范围'
          : '场景范围';
  const context = { ...props, scope, problem, label };
  const sessionKey = [edit.token, edit.revision, ...original.min, ...original.max, hasHoles].join(
    '/',
  );
  return (
    <div className="planning-panel">
      <div className="planning-bar">
        <ToolButton
          label="地形选址"
          icon={Map}
          active={!placement}
          onClick={() => setMode('suitability')}
          disabled={busy}
        />
        <ToolButton
          label="仓库接路"
          icon={Warehouse}
          active={placement}
          onClick={() => setMode('placement')}
          disabled={busy}
        />
        {center && (
          <div className="planning-source">
            <button
              type="button"
              disabled={busy}
              aria-pressed={centered}
              title={
                '本次规划范围 [' +
                center.min.join(', ') +
                '] 至 [' +
                center.max.join(', ') +
                ']，场景选区不变'
              }
              onClick={() => setCentered(!centered)}
            >
              {centered ? '返回完整范围' : '使用中心区域'}
            </button>
          </div>
        )}
        {!placement && (
          <div className="planning-source">
            <button
              type="button"
              disabled={busy}
              aria-pressed={!sample}
              onClick={() => setSample(false)}
            >
              当前范围
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={sample}
              onClick={() => setSample(true)}
            >
              手算对照
            </button>
          </div>
        )}
        <span>{!placement && sample ? '独立样本 · 1898' : label + ' · r' + edit.revision}</span>
      </div>
      {placement ? (
        <WarehousePlanning key={sessionKey} {...context} />
      ) : (
        <Rating key={sessionKey + '/' + sample} {...context} sample={sample} />
      )}
    </div>
  );
}
