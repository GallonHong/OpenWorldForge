import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { VoxelInput } from '@owf/client';
import {
  isTauri,
  draftInput,
  listDrafts,
  discardDraft,
  DraftWriter,
  type DraftSource,
  type DraftEntry,
} from '../../../../packages/client/src/project-drafts';
import './project-drafts.css';

const explain = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function useProjectDrafts(input: DraftSource) {
  const [entries, setEntries] = useState<DraftEntry[]>([]);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const writer = useRef<DraftWriter | undefined>(undefined);
  const epoch = useRef(0);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    if (!isTauri()) return;
    const request = ++epoch.current;
    try {
      const rows = await listDrafts();
      if (request === epoch.current && mounted.current) {
        setEntries(rows);
        setListError('');
      }
    } catch (e) {
      if (request === epoch.current && mounted.current) setListError(explain(e));
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      epoch.current++;
    };
  }, [refresh]);
  const flush = useCallback(async () => {
    const current = writer.current;
    if (!current || !isTauri()) return true;
    if (!current.pending && !current.needed) return true;
    setBusy(true);
    const ok = await current.flush();
    if (current !== writer.current) return false;
    setBusy(false);
    return ok;
  }, []);
  useLayoutEffect(() => {
    setBusy(false);
    setError('');
    setStatus('');
    const next = new DraftWriter(
      input,
      (entry) => {
        epoch.current++;
        setEntries((rows) =>
          [entry, ...rows.filter((row) => row.key !== entry.key)].sort((a, b) => b.stamp - a.stamp),
        );
        setError('');
        setStatus('已保留本机草稿');
        void refresh();
      },
      (e) => {
        setStatus('');
        setError(explain(e));
      },
    );
    writer.current = next;
    return () => {
      next.invalidate();
      writer.current = undefined;
    };
  }, [input.sourceKey, input.draftStamp]);
  useLayoutEffect(() => {
    writer.current?.update(input);
    void flush();
  }, [
    flush,
    input.sourceKey,
    input.draftStamp,
    input.edit?.token,
    input.edit?.revision,
    input.edit?.dirty,
  ]);
  async function discard(entry: DraftEntry) {
    if (removing || busy) return;
    setRemoving(true);
    try {
      await discardDraft(entry);
      if (!mounted.current) return;
      epoch.current++;
      await writer.current?.discarded(entry);
      setEntries((rows) =>
        rows.filter((row) => row.key !== entry.key || row.stamp !== entry.stamp),
      );
      setListError('');
      setStatus('已丢弃本机草稿，手动保存的工程保留');
    } catch (e) {
      setListError(explain(e));
    } finally {
      if (mounted.current) setRemoving(false);
    }
  }
  const firstWrite = useCallback(async () => {
    if (!writer.current) throw Error('工作副本尚未就绪，请重试');
    return writer.current.firstWrite();
  }, []);
  return { status, error, listError, busy, removing, flush, entries, discard, refresh, firstWrite };
}
export function RecentDrafts({
  drafts: d,
  onOpen,
  disabled,
}: {
  drafts: ReturnType<typeof useProjectDrafts>;
  onOpen: (input: Promise<VoxelInput>) => unknown;
  disabled?: boolean;
}) {
  const [pending, ask] = useState<DraftEntry>();
  if (!isTauri()) return null;
  const locked = disabled || d.busy || d.removing;
  return (
    <section className="project-drafts" aria-label="最近草稿">
      <div>
        <strong>本机草稿</strong>
        <button type="button" disabled={locked} onClick={() => void d.refresh()}>
          刷新
        </button>
      </div>
      {d.error && (
        <div role="alert">
          {d.error}
          <button type="button" disabled={locked} onClick={() => void d.flush()}>
            重试保存
          </button>
        </div>
      )}
      {d.listError && <span role="alert">{d.listError}</span>}
      {!d.entries.length && !d.listError && <small>开始编辑后会在本机保留草稿。</small>}
      <div className="project-draft-list">
        {d.entries.map((entry) => (
          <article key={entry.key}>
            <div>
              <strong title={entry.name}>{entry.name}</strong>
              <small>
                {new Date(entry.stamp).toLocaleString()} · {entry.revision} 次修订
              </small>
            </div>
            {pending?.key === entry.key && pending.stamp === entry.stamp ? (
              <div>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    ask(undefined);
                    void d.discard(entry);
                  }}
                >
                  确认丢弃
                </button>
                <button type="button" onClick={() => ask(undefined)}>
                  取消
                </button>
              </div>
            ) : (
              <div>
                <button type="button" disabled={locked} onClick={() => onOpen(draftInput(entry))}>
                  恢复
                </button>
                <button type="button" disabled={locked} onClick={() => ask(entry)}>
                  丢弃
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
