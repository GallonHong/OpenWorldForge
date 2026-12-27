import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { FileArchive, FolderOpen, Map as MapIcon, FileBox } from 'lucide-react';
import { ToolButton } from '@owf/ui';
import {
  discoverWorlds,
  type WorldChoice,
} from '../../../../packages/client/src/world-browser/world-discovery';
import {
  chooseFolder,
  fileGrant,
  forgetWorld,
  isWorldFile,
  readWorldDrop,
  recentWorlds,
  releaseFiles,
  type FolderAccess,
  type RecentWorld,
} from './world-launch';
import './world-start.css';

type Root = { id: string; name: string; choices: WorldChoice[]; access?: FolderAccess };
const pinned = 'owf.world-folders.v1';
const roots = new Map<string, Root>();
function currentRoots() {
  try {
    const raw = localStorage.getItem(pinned);
    if (raw && raw.length < 8192) {
      const saved = JSON.parse(raw);
      if (Array.isArray(saved))
        for (const r of saved.slice(0, 8))
          if (
            typeof r?.id === 'string' &&
            /^[a-f0-9-]{36}$/.test(r.id) &&
            typeof r.name === 'string' &&
            r.name.length <= 128 &&
            !roots.has(r.id)
          )
            roots.set(r.id, { id: r.id, name: r.name, choices: [] });
    }
  } catch {
    /* Folder labels are optional. Permissions are not persisted. */
  }
  return [...roots.values()];
}
function persistRoots() {
  try {
    localStorage.setItem(
      pinned,
      JSON.stringify([...roots.values()].map(({ id, name }) => ({ id, name }))),
    );
  } catch {
    /* current session only */
  }
}
function forgetRoot(r: Root) {
  for (const c of r.choices) releaseFiles(c.files);
  roots.delete(r.id);
  persistRoots();
}
const readError = (e: unknown) =>
  e instanceof Error
    ? ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'SecurityError'].includes(e.name)
      ? '无法读取所选位置，请重新授权该目录或选择存档副本。'
      : e.message
    : String(e);
const tag = (p: WorldChoice['platform'] | RecentWorld['platform']) =>
  p === 'java' ? 'Java' : p === 'unknown' ? '未识别' : '基岩版';
type Props = {
  mode: 'open' | 'library' | 'sync' | 'attach';
  initial?: File[];
  progress: string;
  error: string;
  readOnly: boolean;
  setReadOnly: (v: boolean) => void;
  onFile?: (f: File) => void;
  open: (files: File[], recent?: RecentWorld) => Promise<void>;
  exit: () => void;
  cancel: () => void;
};
export function WorldStart({
  mode,
  initial,
  progress,
  error,
  open,
  onFile,
  readOnly,
  setReadOnly,
  exit,
  cancel,
}: Props) {
  const privileged = mode === 'attach' || mode === 'sync';
  const folder = useRef<HTMLInputElement>(null),
    archive = useRef<HTMLInputElement>(null),
    regular = useRef<HTMLInputElement>(null),
    pin = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | undefined>(undefined);
  const selecting = useRef<{ recent?: RecentWorld; root?: Root }>({});
  const [choices, showChoices] = useState<WorldChoice[]>([]);
  const [source, setSource] = useState<RecentWorld>();
  const [recent, showRecent] = useState(recentWorlds);
  const [folders, showFolders] = useState(currentRoots);
  const [notice, say] = useState('');
  const [problem, fail] = useState('');
  const [retry, offer] = useState<() => void>();
  const busy = !!(notice || progress);
  const accepted = mode === 'open' && onFile;
  function chooseInput(input: HTMLInputElement | null, recent?: RecentWorld, root?: Root) {
    selecting.current = { recent, root };
    input?.click();
  }
  async function inspect(
    read: (signal: AbortSignal) => Promise<File[]>,
    options: { remember?: boolean; access?: FolderAccess; root?: Root; recent?: RecentWorld } = {},
  ) {
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    const signal = controller.signal;
    say('正在核对所选位置…');
    fail('');
    offer(undefined);
    showChoices([]);
    try {
      const files = await read(signal);
      signal.throwIfAborted();
      if (
        files.length === 1 &&
        !isWorldFile(files[0]!) &&
        !/^level\.dat$/i.test(files[0]!.name) &&
        !files[0]!.webkitRelativePath &&
        accepted &&
        !options.remember &&
        !options.recent
      ) {
        onFile(files[0]!);
        return;
      }
      const found = await discoverWorlds(files, signal, (msg) => {
        if (!signal.aborted) say(msg);
      });
      signal.throwIfAborted();
      if (options.remember) {
        const old = options.root;
        if (!old && roots.size >= 8) throw Error('最多保留 8 个常用目录，请先移除一个');
        const name = (
          options.access?.name ??
          files[0]?.webkitRelativePath?.split('/')[0] ??
          '已选择目录'
        ).slice(0, 128);
        if (old && old.name !== name) throw Error('重新授权的目录名称不同，请添加为新的常用目录。');
        if (old) forgetRoot(old);
        const row = {
          id: old?.id ?? crypto.randomUUID(),
          name,
          choices: found,
          access: options.access,
        };
        roots.set(row.id, row);
        persistRoots();
        showFolders([...roots.values()]);
      } else if (found.length === 1) {
        if (found[0]!.issue) throw Error(found[0]!.issue);
        await launch(found[0]!.files, options.recent);
      } else {
        setSource(options.recent);
        showChoices(found);
      }
    } catch (e) {
      if (!signal.aborted && !(e instanceof DOMException && e.name === 'AbortError')) {
        fail(readError(e));
        offer(() => () => void inspect(read, options));
      }
    } finally {
      if (task.current === controller) {
        task.current = undefined;
        say('');
      }
    }
  }
  async function launch(files: File[], recent?: RecentWorld) {
    offer(() => () => void launch(files, recent));
    fail('');
    say('');
    await open(files, recent);
  }
  function refresh(root?: Root) {
    if (root?.access) {
      void inspect(root.access.read, { remember: true, access: root.access, root });
      return;
    }
    // A one-shot directory grant must be refreshed with the same picker.
    // Do not silently switch to a broader handle after a previous denial.
    if (root) {
      chooseInput(pin.current, undefined, root);
      return;
    }
    const pending = chooseFolder();
    if (!pending) {
      chooseInput(pin.current, undefined, root);
      return;
    }
    void pending
      .then((access) => inspect(access.read, { remember: true, access, root }))
      .catch((e) => {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        fail(readError(e));
        offer(() => () => chooseInput(pin.current, undefined, root));
      });
  }
  useEffect(() => {
    if (initial?.length && !privileged) void inspect(async () => initial);
    return () => {
      task.current?.abort();
      task.current = undefined;
    };
  }, []);
  function filesChanged(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.currentTarget.files ?? []);
    const remember = e.currentTarget === pin.current;
    const options = selecting.current;
    selecting.current = {};
    e.currentTarget.value = '';
    if (files.length) void inspect(async () => files, { remember, ...options });
  }
  function stop() {
    task.current?.abort();
    task.current = undefined;
    say('');
    fail('');
    offer(undefined);
    cancel();
  }
  function locate(w: RecentWorld) {
    const files = fileGrant(w.id);
    if (files) void launch(Array.from(files), w);
    else chooseInput(w.archive ? archive.current : folder.current, w);
  }
  const worldRows = (rows: WorldChoice[], recent?: RecentWorld) =>
    rows.map((w, i) => (
      <div className="world-launch-row" key={i}>
        <span>
          <strong>{w.label}</strong>
          <small>
            {tag(w.platform)} · {w.version || '版本未知'} · {w.root}
          </small>
          {w.issue && <small className="wb-error">{w.issue}</small>}
        </span>
        <button
          type="button"
          disabled={busy || !!w.issue}
          onClick={() => void launch(w.files, recent)}
        >
          打开世界
        </button>
      </div>
    ));
  return (
    <section
      className="wb-host wb-start"
      aria-label="打开完整世界"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        if (!busy) void inspect((signal) => readWorldDrop(e.dataTransfer, signal));
      }}
    >
      <div className="wb-intro world-launch">
        <h2>
          <MapIcon size={21} aria-hidden="true" />
          {mode === 'sync'
            ? '选择新版存档'
            : mode === 'attach'
              ? '重新关联原存档'
              : mode === 'library'
                ? '从世界存档提取素材'
                : '打开世界'}
        </h2>
        {mode === 'sync' && (
          <p>对照原版、工程修改和新版存档。处理完冲突后生成独立工程，旧工程与原始文件保留。</p>
        )}
        {mode === 'library' && <p>在只读地图中选取建筑或内饰。退出后返回原工程。</p>}
        <p>
          选择或拖入含 level.dat 的 Java、基岩存档目录，也可打开 .zip 或
          .mcworld。请先关闭游戏，避免存档正在写入。
        </p>
        <div className="wb-row">
          <input
            type="file"
            data-world-folder=""
            hidden
            multiple
            ref={(el) => {
              folder.current = el;
              el?.setAttribute('webkitdirectory', '');
            }}
            onChange={filesChanged}
          />
          <input
            type="file"
            data-mcworld=""
            hidden
            accept=".mcworld,.zip"
            ref={archive}
            onChange={filesChanged}
          />
          <input
            type="file"
            data-world-root=""
            hidden
            multiple
            ref={(el) => {
              pin.current = el;
              el?.setAttribute('webkitdirectory', '');
            }}
            onChange={filesChanged}
          />
          <ToolButton
            icon={FolderOpen}
            label="选择世界目录"
            disabled={busy}
            onClick={() => chooseInput(folder.current)}
          />
          <ToolButton
            icon={FileArchive}
            label="打开 .mcworld 或 .zip"
            disabled={busy}
            onClick={() => chooseInput(archive.current)}
          />
          {accepted && (
            <>
              <input
                type="file"
                aria-label="打开工程或结构文件"
                accept=".mca,.mcstructure,.schem,.nbt,.litematic,.owfedit,.mcworld,.zip"
                ref={regular}
                hidden
                onChange={filesChanged}
              />
              <ToolButton
                icon={FileBox}
                label="打开工程、结构或区域"
                disabled={busy}
                onClick={() => chooseInput(regular.current)}
              />
            </>
          )}
          <button type="button" onClick={busy ? stop : exit}>
            {busy ? '取消加载' : '返回'}
          </button>
        </div>
        {mode === 'open' && (
          <label className="wb-readonly-choice">
            <input
              type="checkbox"
              checked={readOnly}
              onChange={(e) => setReadOnly(e.target.checked)}
              disabled={busy}
            />
            仅浏览和提取，保留当前工程
          </label>
        )}
        {(notice || progress) && (
          <div className="wb-progress" role="status">
            {progress || notice}
          </div>
        )}
        {!!(problem || error) && !busy && (
          <div className="wb-error" role="alert">
            {problem || error}
            {retry && (
              <button type="button" onClick={retry}>
                重试
              </button>
            )}
            <button type="button" onClick={exit}>
              取消
            </button>
          </div>
        )}
        {!!choices.length && (
          <section aria-label="选择存档">
            <h3>发现 {choices.length} 个世界</h3>
            {worldRows(choices, source)}
          </section>
        )}
        {!privileged && (
          <>
            <section aria-label="常用存档目录">
              <h3>
                常用存档目录
                <button type="button" disabled={busy} onClick={() => refresh()}>
                  添加目录
                </button>
              </h3>
              <small>只索引你选择的位置。重启后刷新时请重新选择目录。</small>
              {folders.map((root) => (
                <details key={root.id} open={!!root.choices.length}>
                  <summary>
                    {root.name} ·{' '}
                    {root.choices.length ? root.choices.length + ' 个世界' : '需重新授权'}
                  </summary>
                  <div className="wb-row">
                    <button type="button" disabled={busy} onClick={() => refresh(root)}>
                      刷新目录
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        forgetRoot(root);
                        showFolders([...roots.values()]);
                      }}
                    >
                      移除目录
                    </button>
                  </div>
                  {worldRows(root.choices)}
                </details>
              ))}
            </section>
            {!!recent.length && (
              <section aria-label="最近世界">
                <h3>最近世界</h3>
                {recent.map((w) => (
                  <div className="world-launch-row" key={w.id}>
                    {w.thumb ? (
                      <img src={w.thumb} alt="" width={48} height={48} />
                    ) : (
                      <MapIcon size={32} aria-hidden="true" />
                    )}
                    <span>
                      <strong>{w.name}</strong>
                      <small>
                        {tag(w.platform)} · {w.version} · X {w.at[0]} · Z {w.at[1]}
                      </small>
                    </span>
                    <button type="button" disabled={busy} onClick={() => locate(w)}>
                      {fileGrant(w.id) ? '回到上次位置' : '重新选择并定位'}
                    </button>
                    {fileGrant(w.id) && !!(error || problem) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => chooseInput(w.archive ? archive.current : folder.current, w)}
                      >
                        重新选择并定位
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        forgetWorld(w.id);
                        showRecent(recentWorlds());
                      }}
                    >
                      移除记录
                    </button>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
        <p className="wb-limit">
          主世界 · 兼容 Java 1.12.x 数字区块 · ZIP 按区域读取 · 基岩数据库分段读取至 256
          MiB。原存档保持不变。
        </p>
      </div>
    </section>
  );
}
