import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  PackageOpen,
  FolderOpen,
  Trash2,
  Layers,
  TriangleAlert,
  FileArchive,
  Box,
} from 'lucide-react';
import {
  archivePack,
  folderPack,
  installedVersions,
  vanillaPack,
  type ResourcePack,
  type VoxelPreview,
} from '@owf/client';
import { type TextureReport, type createViewport } from '@owf/viewport';
import { Dialog, ToolButton } from '@owf/ui';
import './resources.css';

type Layer = { pack: ResourcePack; enabled: boolean };
type Viewer = RefObject<ReturnType<typeof createViewport> | null>;
export function useResources(
  data: VoxelPreview | undefined,
  viewer: Viewer,
  desktop: boolean,
  needIcons = false,
  rendererRevision = 0,
) {
  const [versions, setVersions] = useState<string[]>([]);
  const [version, selectVersion] = useState('');
  const [layers, setLayers] = useState<Layer[]>([]);
  const [reading, setReading] = useState(false);
  const [mapping, setMapping] = useState(false);
  const [report, setReport] = useState<TextureReport>();
  const [error, setError] = useState('');
  const started = useRef(false);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    installedVersions()
      .then((ids) => {
        if (active) {
          setVersions(ids);
          selectVersion(ids[0] ?? '');
        }
      })
      .catch(() => {
        if (active) setError('检测原版客户端失败，可手动选择 JAR。');
      });
    return () => {
      active = false;
    };
  }, [desktop]);

  async function add(source: () => Promise<ResourcePack>) {
    if (reading) return;
    setReading(true);
    setError('');
    try {
      const pack = await source();
      if (pack.version) started.current = true;
      setLayers((prev) => {
        const item = { pack, enabled: true };
        if (pack.version) return [...prev.filter((l) => !l.pack.version), item];
        return [item, ...prev];
      });
    } catch (e) {
      setError('读取失败 · ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setReading(false);
    }
  }
  useEffect(() => {
    if ((data || needIcons) && version && !started.current && !reading) {
      started.current = true;
      void add(() => vanillaPack(version));
    }
  }, [data, needIcons, version, reading]);
  useEffect(() => {
    setReport(undefined);
    setMapping(false);
    if (!data || !viewer.current) return;
    const abort = new AbortController();
    const active = layers.filter((l) => l.enabled).map((l) => l.pack);
    const request = viewer.current.applyPacks(active, abort.signal);
    if (!request) return;
    setMapping(true);
    request
      .then((result) => {
        if (!abort.signal.aborted) setReport(result);
      })
      .catch((err) => {
        if (!abort.signal.aborted) setError(String(err));
      })
      .finally(() => {
        if (!abort.signal.aborted) setMapping(false);
      });
    return () => abort.abort();
  }, [layers, data, viewer, rendererRevision]);

  function move(index: number, step: number) {
    const result = [...layers];
    const [item] = result.splice(index, 1);
    result.splice(index + step, 0, item!);
    setLayers(result);
  }
  const summary = report
    ? Math.floor((100 * report.matched) / Math.max(report.total, 1)) + '%'
    : undefined;
  return {
    layers,
    versions,
    version,
    selectVersion,
    add,
    reading,
    busy: reading || mapping,
    move,
    report,
    error,
    summary,
    toggle: (index: number) =>
      setLayers(layers.map((l, i) => (i === index ? { ...l, enabled: !l.enabled } : l))),
    remove: (index: number) => setLayers(layers.filter((_, i) => i !== index)),
  };
}

export function Resources({
  state,
  close,
  preview,
  hasWorld,
}: {
  state: ReturnType<typeof useResources>;
  close: () => void;
  preview: () => void;
  hasWorld: boolean;
}) {
  const file = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const { layers, version, selectVersion, versions, add, report, error, busy, reading } = state;
  return (
    <Dialog title="资源包管理" onClose={close}>
      <div className="resource-manager">
        <input
          hidden
          ref={file}
          type="file"
          accept=".zip,.jar,.mcpack"
          aria-label="选择资源包文件"
          onChange={(e) => {
            const item = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (item) void add(() => archivePack(item));
          }}
        />
        <input
          hidden
          multiple
          type="file"
          aria-label="选择资源包目录"
          ref={(node) => {
            folder.current = node;
            node?.setAttribute('webkitdirectory', '');
          }}
          onChange={(e) => {
            const items = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = '';
            if (items.length) void add(async () => folderPack(items));
          }}
        />
        {versions.length > 0 && (
          <div className="pack-system">
            <Box />
            <span>本机原版</span>
            <select
              aria-label="本机 Java 版本"
              value={version}
              onChange={(e) => selectVersion(e.target.value)}
            >
              {versions.map((id) => (
                <option key={id} value={id}>
                  Java {id}
                </option>
              ))}
            </select>
            <button disabled={reading} onClick={() => void add(() => vanillaPack(version))}>
              载入原版
            </button>
          </div>
        )}
        <div className="pack-imports">
          <ToolButton
            icon={FileArchive}
            label="导入资源包"
            onClick={() => file.current?.click()}
            disabled={reading}
          />
          <ToolButton
            icon={FolderOpen}
            label="选择文件夹"
            onClick={() => folder.current?.click()}
            disabled={reading}
          />
          <small>JAR · ZIP · MCPACK</small>
        </div>
        <div className="pack-caption">
          <Layers />
          资源优先级<small>上方优先 · 即时应用</small>
        </div>
        <div className="pack-list">
          {layers.length === 0 && !reading && (
            <div className="pack-empty">
              <PackageOpen />
              选择本地资源包，或打开体素场景检测原版资源
            </div>
          )}
          {layers.map(({ pack, enabled }, i) => (
            <div className="pack-entry" key={pack.key}>
              <button
                className="pack-check"
                aria-pressed={enabled}
                aria-label={(enabled ? '停用 ' : '启用 ') + pack.name}
                title={enabled ? '停用资源包' : '启用资源包'}
                onClick={() => state.toggle(i)}
              >
                {enabled && <Check />}
              </button>
              <div className="pack-info">
                <strong title={pack.name}>{pack.name}</strong>
                <small>
                  {pack.edition === 'java' ? 'Java' : '基岩版'} ·{' '}
                  {pack.textureCount.toLocaleString()} 张方块贴图
                </small>
              </div>
              <ToolButton
                compact
                icon={ArrowUp}
                label={'上移 ' + pack.name}
                disabled={i === 0}
                onClick={() => state.move(i, -1)}
              />
              <ToolButton
                compact
                icon={ArrowDown}
                label={'下移 ' + pack.name}
                disabled={i === layers.length - 1}
                onClick={() => state.move(i, 1)}
              />
              <ToolButton
                compact
                icon={Trash2}
                label={'移除 ' + pack.name}
                onClick={() => state.remove(i)}
              />
            </div>
          ))}
        </div>
        {error && (
          <div className="pack-error" role="alert">
            <TriangleAlert />
            {error}
          </div>
        )}
        {busy ? (
          <p role="status">{reading ? '正在读取资源索引…' : '正在匹配方块贴图…'}</p>
        ) : report ? (
          <div className="pack-report">
            <span>
              可见表面覆盖率 <b>{state.summary}</b> · {report.layers} 个纹理层
            </span>
            {report.failed > 0 && <p>{report.failed} 张贴图读取失败，已尝试下层资源</p>}
            {report.warnings.length > 0 && (
              <details>
                <summary>解析提示 · {report.warnings.length}</summary>
                {report.warnings.map((message, index) => (
                  <code key={index}>{message}</code>
                ))}
              </details>
            )}
            {report.missing.length > 0 && (
              <details>
                <summary>查看示意色回退项（最多 100 项）</summary>
                {report.missing.map((id) => (
                  <code key={id}>{id}</code>
                ))}
              </details>
            )}
          </div>
        ) : (
          <p>
            {hasWorld
              ? '未启用资源时显示示意色。'
              : '松林小屋使用独立配色。请切换到体素场景查看贴图。'}
          </p>
        )}
        <div className="pack-bottom">
          <small>仅本机读取 · 自定义包仅本次有效</small>
          {!hasWorld && (
            <button onClick={preview} disabled={busy}>
              打开体素示例
            </button>
          )}
          <button onClick={close}>完成</button>
        </div>
      </div>
    </Dialog>
  );
}
