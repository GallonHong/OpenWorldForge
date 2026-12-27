import {
  Component,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Clipboard, Eye, EyeOff, Map, Plug, ScanLine, Unplug } from 'lucide-react';
import { Dialog, ToolButton } from '@owf/ui';
import { clientConfig, devAdapter, mcpAccess, type McpGrant } from './access';
import './mcp-controls.css';

function useGrant() {
  return useSyncExternalStore(mcpAccess.subscribe, mcpAccess.current);
}
const title = (grant: McpGrant) => (grant.domain === 'extraction' ? '提取' : '规划');
const localTime = (time: number) => new Date(time).toLocaleTimeString();
function summary(grant: McpGrant) {
  return title(grant) + (grant.lastRequest ? ' · 已收到调用' : ' · 等待调用');
}

export function McpShortcut({ open, footer = false }: { open: () => void; footer?: boolean }) {
  const grant = useGrant();
  const status = grant ? summary(grant) : '未启用';
  return (
    <button
      type="button"
      className={'ui-tool mcp-shortcut' + (grant ? ' is-live' : '')}
      aria-label={footer ? 'MCP 连接状态' : 'MCP'}
      aria-haspopup="dialog"
      title={
        grant
          ? status + ' · 本机端口 ' + grant.port + ' · 查看连接参数'
          : '查看规划和提取 MCP 的启用条件与连接方式'
      }
      onClick={open}
    >
      {footer ? <em aria-hidden="true" /> : <Plug aria-hidden="true" />}
      <span>MCP</span>
      {footer && (
        <span className="mcp-status" role="status">
          {status}
        </span>
      )}
    </button>
  );
}

// Secrets are read only on a user action. Expired or replaced grants cannot
// copy or reveal anything, even from a still-open detached window.
export function McpParameters({ grant, compact = false }: { grant: McpGrant; compact?: boolean }) {
  const [message, setMessage] = useState('');
  const [reveal, setReveal] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const isPlan = grant.domain !== 'extraction';
  const mode = isPlan ? 'planning' : 'guided';
  useEffect(() => {
    if (!reveal) return;
    const hide = () => setReveal(false);
    const timer = window.setTimeout(hide, 20000);
    const dialog = root.current?.closest('dialog');
    const view = root.current?.ownerDocument.defaultView;
    dialog?.addEventListener('close', hide);
    view?.addEventListener('blur', hide);
    return () => {
      window.clearTimeout(timer);
      dialog?.removeEventListener('close', hide);
      view?.removeEventListener('blur', hide);
    };
  }, [reveal, grant.readSecret]);
  async function copy(field: 'port' | 'secret' | 'config') {
    const secret = grant.readSecret();
    if (!secret) {
      setMessage('授权已失效，请重新启用。');
      return;
    }
    try {
      const value =
        field === 'port'
          ? String(grant.port)
          : field === 'secret'
            ? secret
            : clientConfig(grant, secret);
      await (root.current?.ownerDocument.defaultView?.navigator ?? navigator).clipboard.writeText(
        value,
      );
      setMessage(
        field === 'port'
          ? '已复制端口'
          : field === 'secret'
            ? '已复制临时密钥，仅供可信本机客户端使用'
            : '已复制含临时密钥的客户端配置。请仅在可信本机客户端使用。',
      );
    } catch {
      setMessage('剪贴板不可用。可点「显示临时密钥」手动复制。');
    }
  }
  const secret = reveal && grant.readSecret();
  return (
    <div className={'mcp-parameters' + (compact ? ' compact' : '')} ref={root}>
      <div className="mcp-status-line">
        <span
          className={isPlan ? 'mcp-port' : 'smart-port'}
          data-plan-port={isPlan ? grant.port : undefined}
          data-port={!isPlan ? grant.port : undefined}
        >
          本机端口 {grant.port}
        </span>
        <span>有效至 {localTime(grant.expiresAt)}</span>
        <span>
          {grant.lastRequest ? '上次调用 ' + localTime(grant.lastRequest) : '等待客户端首次调用'}
        </span>
      </div>
      <div className="mcp-actions">
        <ToolButton
          icon={Clipboard}
          label="复制端口"
          title="OWF_MCP_PORT"
          onClick={() => void copy('port')}
        />
        <ToolButton
          icon={Clipboard}
          label="复制临时密钥"
          title="OWF_MCP_TOKEN"
          onClick={() => void copy('secret')}
        />
        <ToolButton
          icon={Clipboard}
          label="复制客户端配置"
          title="包含本次会话的端口和临时密钥，仅供可信的本机客户端使用"
          onClick={() => void copy('config')}
        />
        <ToolButton
          icon={secret ? EyeOff : Eye}
          label={secret ? '隐藏临时密钥' : '显示临时密钥'}
          onClick={() => setReveal(!reveal)}
        />
      </div>
      {secret && (
        <input
          aria-label="临时密钥"
          readOnly
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      {message && <div role="status">{message}</div>}
      <details>
        <summary>连接说明 · 仅限本机</summary>
        <p>
          在 OWF 仓库根目录用 Node.js 启动 stdio 适配器。端口用于连接本机服务。
          {devAdapter
            ? '复制的配置已包含本机适配器的绝对路径。'
            : '从其他目录启动时，请将配置中的脚本改为绝对路径。'}
        </p>
        <code>node tools/mcp/extraction34.mjs</code>
        <code>
          OWF_MCP_MODE={mode} · OWF_MCP_PORT={grant.port}
        </code>
        <p>将复制的临时密钥设为 OWF_MCP_TOKEN。不要提交含密钥的配置。重启或过期后需重新复制。</p>
      </details>
    </div>
  );
}

export function GrantPanel({ port, compact }: { port: number; compact?: boolean }) {
  const grant = useGrant();
  return grant?.port === port ? (
    <McpParameters key={grant.expiresAt} grant={grant} compact={compact} />
  ) : null;
}

export function McpHub({
  close,
  blocked,
  extraction,
  description,
  authorize,
  choose,
  workspace,
}: {
  close: () => void;
  blocked?: string;
  extraction?: string;
  description?: string;
  authorize: (kind: 'planning' | 'extraction' | 'sample') => Promise<void> | void;
  choose?: () => void;
  workspace?: { title: string; focus: () => void };
}) {
  const grant = useGrant();
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  async function start(kind: Parameters<typeof authorize>[0]) {
    if (preparing) return;
    setPreparing(true);
    setError('');
    try {
      await authorize(kind);
    } catch (err) {
      setError(
        (kind === 'planning' ? '世界规划' : '提取 MCP') +
          '未打开。' +
          String(err instanceof Error ? err.message : err),
      );
    } finally {
      setPreparing(false);
    }
  }
  return (
    <Dialog title="MCP 连接" onClose={close}>
      <div className="mcp-hub">
        {grant ? (
          <section>
            <h3>
              <Plug />
              {title(grant)} MCP 已启用
            </h3>
            <p>
              {grant.domain === 'planning-preview'
                ? '仅可查看和试排，不应用到草稿。'
                : grant.domain === 'planning-draft'
                  ? '可在授权范围内应用到独立草稿。'
                  : '仅授权当前提取窗口，入库遵循该批次的规则。'}
            </p>
            <McpParameters key={grant.expiresAt} grant={grant} />
            <div className="mcp-actions">
              <ToolButton icon={Unplug} label="停用并撤销授权" onClick={grant.revoke} />
            </div>
          </section>
        ) : (
          <>
            <p>
              只在本机开放一个临时端口，有效期 30
              分钟。启用后可查看端口、复制临时密钥或客户端配置。关闭对应工作台即停用。
            </p>
            {blocked && <div role="alert">{blocked}</div>}
            <section>
              <h3>
                <Map />
                规划 MCP
              </h3>
              <p>
                空工程即可使用。打开世界规划并等待预览完成，允许查看独立草稿、取景与试排。需要应用修改时，在规划授权中另行开启。
              </p>
              <ToolButton
                label="启用规划 MCP"
                icon={Plug}
                disabled={!!blocked || preparing}
                onClick={() => void start('planning')}
              />
            </section>
            <section>
              <h3>
                <ScanLine />
                提取 MCP
              </h3>
              <p>授权整个提取窗口，可观察、打点、复核、将合格结果加入素材库和撤回本批。</p>
              {extraction ? <p className="mcp-reason">{extraction}</p> : <p>{description}</p>}
              <div className="mcp-actions">
                <ToolButton
                  label="启用提取 MCP"
                  icon={Plug}
                  disabled={!!blocked || !!extraction || preparing}
                  onClick={() => void start('extraction')}
                />
                {!!extraction && choose && (
                  <ToolButton
                    label="去框选"
                    icon={ScanLine}
                    disabled={!!blocked || preparing}
                    onClick={choose}
                  />
                )}
                <ToolButton
                  label="用连排商街示例启用"
                  icon={Plug}
                  disabled={!!blocked || preparing}
                  onClick={() => void start('sample')}
                />
              </div>
            </section>
            {preparing && <p role="status">正在读取选区…关闭此面板可取消。</p>}
            {error && <div role="alert">{error}</div>}
          </>
        )}
        {workspace && (
          <ToolButton
            label={'返回' + workspace.title}
            icon={ScanLine}
            onClick={() => {
              close();
              workspace.focus();
            }}
          />
        )}
      </div>
    </Dialog>
  );
}

// A bad draft or a failing native dialog must leave the editor usable.
export class StudioBoundary extends Component<
  { children: ReactNode; onFailure: (text: string) => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onFailure(error.message || '工作台加载失败，请重试。');
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
