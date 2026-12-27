import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Clipboard, Plug, Unplug, X } from 'lucide-react';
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

export function PlanMcp(props: PlanPanel) {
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
    if (
      live.current ||
      props.disabled ||
      !props.preview ||
      (selected && props.selection === undefined)
    )
      return;
    setWorking(true);
    setStatus('');
    const region = selected ? props.selection : undefined;
    const session = new PlanningSession(() => state.current, write, setStatus, undefined, region);
    live.current = { session, selected: region };
    try {
      const connection = await openDesktopMcp(
        session.batchId,
        session.call,
        () => {
          if (live.current?.session === session) stop('授权已过期或被其他工作台替换');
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
    } catch {
      if (live.current?.session === session) stop('连接失败，请在桌面版检查规划服务');
    }
  }
  async function copy(secret: boolean) {
    if (!info || Date.now() >= info.expiresAt) return;
    try {
      await navigator.clipboard.writeText(secret ? info.secret : String(info.port));
      setStatus(secret ? '已复制临时密钥，仅供可信本机客户端使用' : '已复制端口');
    } catch {
      setStatus('无法写入剪贴板，请检查系统权限');
    }
  }
  return (
    <>
      <ToolButton
        compact
        icon={info ? Unplug : Plug}
        label="规划 MCP"
        active={!!info}
        title={info ? '本机规划授权中，打开可撤销' : '配置本机规划工具'}
        onClick={() => dialog.current?.showModal()}
      />
      <dialog
        ref={dialog}
        className="wp-mcp"
        aria-label="规划 MCP 授权"
        onKeyDown={(e) => e.stopPropagation()}
        onCancel={(e) => e.stopPropagation()}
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
        {info && (
          <>
            <div className="wp-mcp-row" data-plan-port={info.port}>
              <span>
                本机端口 {info.port} · 有效至 {new Date(info.expiresAt).toLocaleTimeString()}
              </span>
            </div>
            <div className="wp-mcp-row">
              <ToolButton
                icon={Clipboard}
                label="复制端口"
                title="OWF_MCP_PORT"
                onClick={() => void copy(false)}
              />
              <ToolButton
                icon={Clipboard}
                label="复制临时密钥"
                title="OWF_MCP_TOKEN"
                onClick={() => void copy(true)}
              />
            </div>
          </>
        )}
        <div className="wp-mcp-row">
          <span role="status">
            {status ||
              (!props.preview ? '请等待当前规划预览完成' : write ? '可应用到独立草稿' : '仅预览')}
          </span>
          {info ? (
            <ToolButton icon={Unplug} label="撤销规划授权" onClick={() => stop('规划授权已撤销')} />
          ) : (
            <ToolButton
              icon={Plug}
              label="启用规划 MCP"
              disabled={
                working ||
                props.disabled ||
                !props.preview ||
                (selected && props.selection === undefined)
              }
              onClick={() => void connect()}
            />
          )}
        </div>
      </dialog>
    </>
  );
}
