import { useState } from 'react';
import type {
  ComparedWorld,
  VersionChoice,
} from '../../../../packages/client/src/world-browser/sync';

export function WorldSyncPanel({
  job,
  busy,
  error,
  onApply,
  onClose,
}: {
  job: ComparedWorld;
  busy: boolean;
  error: string;
  onApply: (answers: VersionChoice[]) => void;
  onClose: () => void;
}) {
  const { copied, identical, canReplay, conflicts } = job.review;
  const [selected, select] = useState(0);
  const [answers, update] = useState(() => new Map<number, boolean>());
  const row = conflicts[selected];
  function choose(keep: boolean) {
    const next = new Map(answers).set(selected, keep);
    update(next);
    const unseen = conflicts.findIndex((_, i) => !next.has(i));
    if (unseen >= 0) select(unseen);
  }
  return (
    <section className="wb-host wb-start" aria-label="同步复核">
      <div className="wb-intro">
        <h2>同步到独立工程</h2>
        <strong>{job.session.source.descriptor.displayName}</strong>
        <p>
          可直接迁移 {copied} 格 · 两版相同 {identical} 格 · 需复核 {conflicts.length} 格
        </p>
        <p>新工程将以这份存档为基础。旧工程和两份游戏存档都会保留。</p>
        {!canReplay && <p>合并修改会记作新操作，原有的分步撤销记录留在旧工程中。</p>}
        {row && (
          <section className="world-conflict">
            <div className="wb-row">
              <button disabled={busy || selected === 0} onClick={() => select(selected - 1)}>
                上一处
              </button>
              <span>
                第 {selected + 1} / {conflicts.length} 处
              </span>
              <button
                disabled={busy || selected + 1 === conflicts.length}
                onClick={() => select(selected + 1)}
              >
                下一处
              </button>
            </div>
            <p>
              方块 {row.at.join(', ')} ·{' '}
              {row.dependency
                ? '附近支撑发生变化，位置 ' + row.dependency.join(', ')
                : '两边都改了这处方块'}
            </p>
            <p>
              原版 {row.before} <br />
              工程 {row.edited} <br />
              新版 {row.incoming}
            </p>
            <div className="wb-row">
              <button
                disabled={busy || !row.canKeep}
                aria-pressed={answers.get(selected) === true}
                onClick={() => choose(true)}
              >
                采用工程修改
              </button>
              <button
                disabled={busy}
                aria-pressed={answers.get(selected) === false}
                onClick={() => choose(false)}
              >
                保留新版
              </button>
            </div>
            {!row.canKeep && <p>该位置未读全或含受保护数据，保留新版才能避免损失。</p>}
            <button
              disabled={busy || answers.size === conflicts.length}
              onClick={() => update(new Map(conflicts.map((_, i) => [i, answers.get(i) ?? false])))}
            >
              其余冲突保留新版
            </button>
          </section>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="wb-row">
          <button type="button" onClick={onClose} disabled={busy}>
            取消同步
          </button>
          <button
            type="button"
            disabled={busy || answers.size !== conflicts.length}
            onClick={() =>
              onApply(conflicts.map((c, i) => ({ at: c.at, keepEdit: !!answers.get(i) })))
            }
          >
            {busy ? '正在核验…' : '生成独立工程'}
          </button>
        </div>
      </div>
    </section>
  );
}
