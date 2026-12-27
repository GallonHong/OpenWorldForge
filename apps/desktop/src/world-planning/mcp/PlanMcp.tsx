import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Plug, RefreshCw, Unplug, X } from 'lucide-react';
import { GrantPanel } from '../../mcp/McpControls';
import { ToolButton } from '@owf/ui';
import type { PlanDocument, PlanPreview, PackSource } from '@owf/client';
import { ArtworkPacks } from '../../BlockArtwork';
import { openDesktopMcp, type Connection } from '../../extraction/smart-mcp';
import { PlanningSession } from './planning';
import './plan-mcp.css';

export interface PlanPanel {
  packs?: readonly PackSource[];
  doc: PlanDocument;
  preview?: PlanPreview;
  disabled: boolean;
  selection?: number;
  commit: (next: PlanDocument, id?: number) => void;
  undo: () => void;
}

export function PlanMcp(
  props: PlanPanel & {
    startMcp?: boolean;
    previewError?: string;
    retryPreview: () => void;
  },
) {
  const packs = useContext(ArtworkPacks);
  const dialog = useRef<HTMLDialogElement>(null);
  const state = useRef(props);
  const live = useRef<{
    session: PlanningSession;
    connection?: Connection;
    selected?: number;
  } | null>(null);
  const [write, setWrite] = useState(false);
  const [selected, setSelected] = useState(false);
  const [working, setWorking] = useState(false);
  const [info, setInfo] = useState<Connection['info']>();
  const [status, setStatus] = useState('');
  const [queued, setQueued] = useState(!!props.startMcp);
  const [visible, setVisible] = useState(false);
  const [dialogError, setDialogError] = useState('');
  const blocked = props.previewError
    ? '规划预览失败。' + props.previewError
    : props.disabled
      ? '请先完成当前绘制、试排或预览，再返回规划地图。'
      : selected && props.selection === undefined
        ? '请先选择一个分区，或关闭范围限制。'
        : !props.preview
          ? '正在生成规划预览…'
          : '';
  function show() {
    const pane = dialog.current;
    if (!pane) return;
    try {
      if (!pane.open) pane.showModal();
      setVisible(true);
      setDialogError('');
    } catch {
      setDialogError('授权面板打开失败，请重新点击「规划 MCP」。');
      setQueued(false);
    }
  }
  useEffect(() => {
    // Wait for the parent world-planning dialog to enter the top layer.
    if (!props.startMcp) return;
    const timer = window.setTimeout(show, 0);
    return () => window.clearTimeout(timer);
  }, [props.startMcp]);
  useEffect(() => {
    if (!queued || !visible || !dialog.current?.open || blocked || working || live.current) return;
    void connect();
  }, [queued, visible, blocked, working, props.preview]);
  function stop(reason: string) {
    const active = live.current;
    live.current = null;
    active?.session.close();
    active?.connection?.close();
    setInfo(undefined);
    setWorking(false);
    setStatus(reason);
  }
  useLayoutEffect(() => {
    state.current = {
      ...props,
      packs,
      commit: (doc, id) => flushSync(() => props.commit(doc, id)),
      undo: () => flushSync(() => props.undo()),
    };
    const active = live.current;
    if (active?.selected !== undefined && active.selected !== props.selection)
      stop('选中区域已变化，授权已撤销');
    else active?.session.sync();
  });
  useLayoutEffect(
    () => () => {
      const active = live.current;
      live.current = null;
      active?.session.close();
      active?.connection?.close();
    },
    [],
  );
  async function connect() {
    if (live.current || blocked || !dialog.current?.open) return;
    setQueued(false);
    setWorking(true);
    setStatus('');
    const region = selected ? props.selection : undefined;
    let session: PlanningSession | undefined;
    try {
      session = new PlanningSession(() => state.current, write, setStatus, undefined, region);
      live.current = { session, selected: region };
      const connection = await openDesktopMcp(
        session.batchId,
        session.call,
        () => {
          if (live.current?.session === session) stop('授权已撤销或过期，请重新启用。');
        },
        write ? 'planning-draft' : 'planning-preview',
      );
      if (live.current?.session !== session) {
        connection.close();
        return;
      }
      live.current.connection = connection;
      setInfo(connection.info);
      setWorking(false);
      setStatus('本机连接已启用');
    } catch (e) {
      if (!session || live.current?.session === session)
        stop(
          '规划 MCP 启用失败，请检查桌面服务并重试。' +
            (e instanceof Error ? e.message : String(e)),
        );
    }
  }
  return (
    <>
      <ToolButton
        icon={info ? Unplug : Plug}
        label="规划 MCP"
        active={!!info}
        title={info ? '本机规划授权中，打开可撤销' : '配置本机规划工具'}
        onClick={show}
      />
      {dialogError && (
        <span className="wp-warning" role="alert">
          {dialogError}
        </span>
      )}
      <dialog
        ref={dialog}
        className="wp-mcp"
        aria-label="规划 MCP 授权"
        onKeyDown={(e) => e.stopPropagation()}
        onCancel={(e) => e.stopPropagation()}
        onClose={() => {
          // Moving a detachable studio closes and immediately reopens its dialogs.
          if (dialog.current?.open) return;
          setQueued(false);
          setVisible(false);
          if (live.current && !live.current.connection) stop('已取消启用。');
        }}
      >
        <div className="wp-mcp-row">
          <strong>规划 MCP</strong>
          <ToolButton icon={X} label="关闭授权面板" onClick={() => dialog.current?.close()} />
        </div>
        <p>
          仅持有临时密钥的本机客户端可以查看这份草稿的摘要、已绑定素材编号和带坐标的取景（含室内剖面）。首次查看和调整后自动返图。室内改造仍需你确认。工具不能保存草稿或写入原世界。
        </p>
        <p aria-label="返图材质">
          {packs?.length
            ? (packs.length === 1 && 'version' in packs[0]! && packs[0]!.version
                ? '本机原版材质已启用。'
                : '返图沿用当前 ' + packs.length + ' 个资源包的顺序。') +
              '仅发送合成画面和命中统计，缺失贴图的方块显示示意色。'
            : '当前使用示意色。需要原版贴图时，先在主窗口的「资源包」中载入原版客户端。'}
          道路和客流图使用图例色。
        </p>
        <label>
          <input
            type="checkbox"
            checked={write}
            onChange={(e) => {
              setQueued(false);
              if (live.current) stop('权限已变化，旧授权已撤销');
              setWrite(e.target.checked);
            }}
          />
          允许应用通过检查的预览，并撤销本次应用
        </label>
        <label>
          <input
            type="checkbox"
            checked={selected}
            disabled={!selected && props.selection === undefined}
            onChange={(e) => {
              setQueued(false);
              if (live.current) stop('范围已变化，旧授权已撤销');
              setSelected(e.target.checked);
            }}
          />
          仅调整选中区域的参数和地块
          {props.selection !== undefined ? `（编号 ${props.selection}）` : ''}
        </label>
        <p>
          {selected
            ? '不允许改全局主线。依赖这一区域的内容可能联动重算。切换选区即撤权。'
            : '所有分区和主线均可请求预览。'}
          更改授权、关闭世界规划或启用其他工作台的 MCP 将撤销连接。
        </p>
        <code>
          node tools/mcp/extraction34.mjs
          <br />
          OWF_MCP_MODE=planning
        </code>
        {info && <GrantPanel port={info.port} />}
        {!info && props.previewError && (
          <ToolButton label="重试预览" icon={RefreshCw} onClick={props.retryPreview} />
        )}
        <div className="wp-mcp-row">
          <span role="status">
            {working
              ? '正在启用规划 MCP…'
              : (!info && blocked) || status || (write ? '可应用到独立草稿' : '仅预览')}
          </span>
          {info ? (
            <ToolButton icon={Unplug} label="撤销规划授权" onClick={() => stop('规划授权已撤销')} />
          ) : (
            <ToolButton
              icon={Plug}
              label="启用规划 MCP"
              disabled={working || !!blocked}
              onClick={() => void connect()}
            />
          )}
        </div>
      </dialog>
    </>
  );
}
