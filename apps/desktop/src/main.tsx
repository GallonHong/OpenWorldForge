import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Box,
  Boxes,
  ChevronDown,
  Grid2x2,
  Mouse,
  RotateCcw,
  Scan,
  TriangleAlert,
} from 'lucide-react';
import { connect, type Connection } from '@owf/client';
import { createViewport, type View } from '@owf/viewport';
import './style.css';

function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<ReturnType<typeof createViewport> | null>(null);
  const [connection, setConnection] = useState<Connection>();
  const [error, setError] = useState<string>();
  const [grid, setGrid] = useState(true);
  const [wire, setWire] = useState(false);
  const [view, setView] = useState<View>('iso');

  useEffect(() => {
    const el = canvas.current!;
    let active = true;
    const lost = () => setError('三维视口连接中断，请重新加载。');
    el.addEventListener('webglcontextlost', lost);
    async function start() {
      try {
        const result = await connect();
        if (!active) return;
        viewer.current = createViewport(el);
        setConnection(result);
      } catch (err) {
        console.error(err);
        if (active) setError('无法初始化引擎或三维视口，请检查桌面服务和 WebGL 2 支持。');
      }
    }
    void start();
    return () => {
      active = false;
      el.removeEventListener('webglcontextlost', lost);
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, []);

  function orient(next: View) {
    setView(next);
    viewer.current?.setView(next);
  }
  const ready = !!connection && !error;
  return (
    <main>
      <header>
        <img width="29" height="29" src="/forge.svg" alt="" />
        <strong>OpenWorldForge</strong>
        <i />
        <span className="crumb">视口预览</span>
        <span className="right">
          <span className="tag">只读示例</span>
        </span>
      </header>
      <section aria-label="三维视口">
        <canvas ref={canvas} aria-label="松林小屋三维示例" />
        {error ? (
          <div className="notice" role="alert">
            <TriangleAlert />
            {error}
            <button onClick={() => location.reload()}>重新加载</button>
          </div>
        ) : !ready ? (
          <div className="notice" role="status">
            正在启动视口…
          </div>
        ) : (
          <>
            <div className="location">
              <Box size={19} />
              <b>松林小屋</b>
              <span> / 01</span>
            </div>
            <div className="tools">
              <label title="切换视角">
                <Scan size={16} />
                <select
                  aria-label="切换视角"
                  value={view}
                  onChange={(e) => orient(e.target.value as View)}
                >
                  <option value="iso">轴测</option>
                  <option value="front">正视</option>
                  <option value="top">俯视</option>
                </select>
                <ChevronDown size={13} />
              </label>
              <i />
              <button
                aria-label="网格"
                title="网格"
                aria-pressed={grid}
                onClick={() => {
                  viewer.current?.showGrid(!grid);
                  setGrid(!grid);
                }}
              >
                <Grid2x2 />
              </button>
              <button
                aria-label="线框"
                title="线框"
                aria-pressed={wire}
                onClick={() => {
                  viewer.current?.setWireframe(!wire);
                  setWire(!wire);
                }}
              >
                <Boxes />
              </button>
              <i />
              <button aria-label="复位视角" title="复位视角" onClick={() => orient('iso')}>
                <RotateCcw />
              </button>
            </div>
            <div className="hint">
              <Mouse size={15} />
              左键旋转
              <i />
              右键平移
              <i />
              滚轮缩放
            </div>
          </>
        )}
      </section>
      <footer>
        <span role="status" data-source={connection?.source}>
          <em className={error ? 'bad' : ready ? 'ok' : ''} />
          {error
            ? '启动失败'
            : !connection
              ? '正在连接'
              : connection.source === 'desktop'
                ? 'Rust 引擎已连接'
                : '浏览器模拟数据'}
        </span>
        {ready && connection && (
          <>
            <i />
            <span>WebGL 2</span>
            <span className="right">页边长 {connection.info.pageEdge} 格</span>
            <i />
            <span>v{connection.info.engineVersion}</span>
          </>
        )}
      </footer>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
