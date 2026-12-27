import { useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import type { EditAction } from '@owf/client';
import type { LoadedWorld } from '../WorldPanels';
import {
  DEFAULT_DISTRICT_SETTINGS,
  DistrictRequests,
  validGraphSettings,
  type DistrictGraphReport,
  type DistrictSettings,
} from '../../../../packages/client/src/district-graph';
import { DistrictGraphWorkbench } from './DistrictGraphWorkbench';

export interface DistrictHostProps {
  world: LoadedWorld;
  run: (action: EditAction) => Promise<void>;
  busy: boolean;
  error?: string;
  onClose: () => void;
  onExample: () => void;
}

export function DistrictRuntime(props: DistrictHostProps) {
  const edit = props.world.data.edit;
  useEffect(() => {
    if (edit?.pending) props.onClose();
  }, [edit?.pending, props.onClose]);
  if (edit?.pending) return null;
  const name = props.world.input.name;
  const key = JSON.stringify([edit?.token, edit?.revision, name, edit?.graphSettings]);
  return <DistrictSession key={key} {...props} />;
}

function DistrictSession({ world, run, busy, error, onExample }: DistrictHostProps) {
  const edit = world.data.edit;
  const initial = edit?.graphSettings;
  const [settings, setSettings] = useState<DistrictSettings>(initial ?? DEFAULT_DISTRICT_SETTINGS);
  const [requests] = useState(() =>
    edit ? new DistrictRequests(edit.token, edit.revision) : null,
  );
  const [report, setReport] = useState<DistrictGraphReport | null>(null);
  const [queued, setQueued] = useState(true);
  const [running, setRunning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState('');
  const [dismissed, setDismissed] = useState<string>();
  const [notice, setNotice] = useState('');
  const serial = useRef(0);
  useEffect(() => {
    return () => {
      serial.current++;
      void requests?.cancel().catch(() => {
        /* The session may have already been replaced. */
      });
    };
  }, [requests]);
  useEffect(() => {
    if (!error) setDismissed(undefined);
  }, [error]);

  function invalidate(message = '') {
    const turn = ++serial.current;
    setQueued(false);
    setRunning(false);
    setFailure('');
    setReport(null);
    setNotice(message);
    setDismissed(error);
    // Local invalidation is synchronous: a slow cancellation must not block a new generation.
    void requests?.cancel().catch((e) => {
      if (turn === serial.current) setNotice('旧结果已丢弃，宿主未确认取消：' + String(e));
    });
    return turn;
  }
  async function evaluate() {
    if (!requests || busy || submitting) return;
    const turn = invalidate();
    setRunning(true);
    try {
      const next = await requests.evaluate(settings);
      if (turn === serial.current && next) setReport(next);
    } catch (e) {
      if (turn === serial.current) setFailure(String(e));
    } finally {
      if (turn === serial.current) setRunning(false);
    }
  }
  async function preview() {
    if (!requests || !report || busy || running || submitting) return;
    const turn = ++serial.current;
    setSubmitting(true);
    setReport(null);
    try {
      const action = requests.takePreview(report);
      await run(action);
    } catch (e) {
      if (turn === serial.current) setFailure(String(e));
    } finally {
      if (turn === serial.current) setSubmitting(false);
    }
  }

  const supported =
    !!edit &&
    (world.data.source === 'schem' || /\.(?:schem|owfedit)$/i.test(world.input.name) || !!initial);
  const invalid = initial && !validGraphSettings(initial);
  const message = failure || (dismissed !== error ? error : undefined);
  // Only request a report. The user still owns preview and commit. Cancel the
  // timer on unmount, explicit run, cancellation or another parameter edit.
  useEffect(() => {
    if (!queued || busy || submitting || !supported || invalid || !requests) return;
    const turn = serial.current;
    const timer = window.setTimeout(
      () => {
        if (turn === serial.current) void evaluate();
      },
      settings === (initial ?? DEFAULT_DISTRICT_SETTINGS) ? 0 : 180,
    );
    return () => window.clearTimeout(timer);
  }, [queued, busy, submitting, supported, invalid, requests, settings, initial]);
  return (
    <div className="dg-runtime">
      <div className="dg-source">
        <strong title={world.input.name}>{world.input.name}</strong>
        <span>适用于河湾街区示例和它的工程副本。调整参数后自动计算。</span>
        <ToolButton
          icon={FolderOpen}
          label="打开河湾街区示例"
          disabled={busy || submitting}
          onClick={() => {
            invalidate();
            onExample();
          }}
        />
      </div>
      {!supported || invalid ? (
        <div className="dg-empty" role="alert">
          {invalid
            ? '工程中的生成参数无效，请检查工程版本。'
            : '当前场景不支持街区生成。请打开河湾街区示例或对应的 .owfedit 工程。'}
          {message && <span className="dg-bad">{message}</span>}
        </div>
      ) : (
        <DistrictGraphWorkbench
          settings={settings}
          report={report}
          busy={busy || submitting}
          running={running || queued}
          error={message}
          staleBanner={notice}
          onChange={(next) => {
            invalidate();
            setSettings(next);
            setQueued(true);
          }}
          onRun={() => void evaluate()}
          onPreview={() => void preview()}
          onCancel={() => invalidate('已取消本次计算，未写入场景。可以重新运行。')}
        />
      )}
    </div>
  );
}
