// Focused, headless React/viewport integration. Rust mask rules have their
// own session tests. Only the read-only IPC response and library backend are
// stubbed; React, history, IndexedDB, viewport and schematic encoding are real.
import { chromium } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const root = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const req = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
const { createServer } = req('vite');
const entry = '/src/editor-selection-probe.tsx';
const body = String.raw`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {EditorSelectionPanel,SelectionDetail,useEditorSelection} from './extraction/EditorSelection';
import {pos,volume} from '../../../packages/client/src/extraction';
import {flushSelectionJournal} from './extraction/selection-journal';
window.flushSelection=flushSelectionJournal;
window.events=[];
window.saved=[];
window.__TAURI_INTERNALS__={invoke:async(cmd,payload)=>{
 if(cmd==='cancel_observation')return;
 if(cmd!=='inspect_observation')throw Error(cmd);
 const {selection,confirmSelection,input}=payload;
 if(!selection||input.history||selection.op!=='mask')throw Error('bad request');
 const {include,exclude}=selection.mask;
 const cells=[...new Set([...include,...selection.slots,...selection.shared])].filter(i=>!exclude.includes(i)).sort((a,b)=>a-b);
 return {candidates:[{kind:'set',id:'p0_0',manual:true,name:'窗户',cells,parent:null,
   reasons:confirmSelection?[]:['待核'],evidence:[],incomplete:false}]};
}};
const observe=async([min,max],signal)=>{
 const size=min.map((v,i)=>max[i]-v+1);
 if(window.stall)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
 const cells=Array.from({length:volume(size)},(_,i)=>{
    const [x,y,z]=pos(i,size,min);
    return [i,Number(y===65&&z===5&&x>=-17&&x<=-13)];
 });
 return {source:{platform:'java',dimension:'overworld',version:'1.20.1',sourceId:'test',displayName:'合成窗户',readOnly:true},
   fingerprint:'fixed',dataVersion:3465,min,size,cells,holes:[],palette:[{id:'minecraft:air'},{id:'minecraft:glass'}]};
};
const library={storeExtracted:async(batch,op,{bytes})=>{window.saved.push({batch,op,bytes:bytes.length});return {assetId:'fixture',version:1}}};
function App(){
 const [detail,open]=useState(false);
 const [edit,setEdit]=useState({revision:0,cursor:0,groups:[],pending:0});
 window.stepWorld=(cursor,cells=[],pending=0)=>setEdit(prev=>({revision:prev.revision+Number(cursor!==prev.cursor),cursor,pending,groups:cells.length?[{id:1,cells}]:[]}));
 const s=useEditorSelection({enabled:true,sourceKey:'synthetic-editor',revision:edit.revision,edit,observe,library,onHistory:e=>window.events.push(e)});
 window.s=s;
 return <><div id="main"><EditorSelectionPanel selection={s} onDetails={()=>open(true)}/></div>
 {detail&&<div id="detail" style={{height:540}}><button onClick={()=>open(false)}>关闭详情</button><SelectionDetail selection={s}/></div>}</>;
}
createRoot(document.getElementById('root')).render(<App/>);
`;
const server = await createServer({
  root,
  configFile: false,
  appType: 'custom',
  logLevel: 'error',
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 14773, strictPort: true },
  optimizeDeps: {
    include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
  plugins: [
    {
      name: 'selection-probe',
      resolveId(id) {
        if (id === entry) return root.replaceAll('\\', '/').replace(/\/$/, '') + entry;
      },
      load(id) {
        if (id.endsWith(entry)) return body;
      },
      configureServer(s) {
        s.middlewares.use((req, res, next) => {
          if (req.url !== '/') return next();
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end('<div id="root"></div><script type=module src="' + entry + '"></script>');
        });
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (err) => {
    errors.push(err.message);
    console.error(err.message);
  });
  await page.goto(server.resolvedUrls.local[0]);
  const idle = async () => {
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );
    await page.waitForFunction(() => window.s && !window.s.busy);
    console.log(await page.evaluate(() => window.s.notice));
  };
  const button = (name, scope = '#main') =>
    page.locator(scope).getByRole('button', { name, exact: true });
  await idle();
  await button('可见面框选').click();
  await page.evaluate(() =>
    window.s.config.onSelect(
      [
        [-17, 65, 5],
        [-16, 65, 5],
      ],
      false,
    ),
  );
  await idle();
  assert.equal(await page.evaluate(() => window.s.count), 2);
  await button('选区详情').click();
  await page.locator('#detail canvas').waitFor();
  await button('单选', '#detail').click();
  await button('扣除', '#detail').click();
  await page.evaluate(() => window.s.config.onPick([-16, 65, 5], false));
  await idle();
  assert.equal(await page.evaluate(() => window.s.count), 1);
  await page.getByText('关闭详情').click();
  await button('正点').click();
  await page.evaluate(() => window.s.config.onPick([-13, 65, 5], false));
  await idle();
  assert.deepEqual(await page.evaluate(() => window.s.selectedCells), [
    [-17, 65, 5],
    [-13, 65, 5],
  ]);
  assert.equal(await page.evaluate(() => window.events[2].undo()), true);
  await idle();
  assert.equal(await page.evaluate(() => window.s.count), 1);
  assert.equal(await page.evaluate(() => window.events[2].redo()), true);
  await idle();
  assert.equal(await page.evaluate(() => window.s.count), 2);
  await page.evaluate(() => {
    window.stall = true;
    window.s.config.onPick([-8, 65, 5], false);
  });
  await button('取消').click();
  await idle();
  assert.equal(await page.evaluate(() => window.s.count), 2);
  await page.evaluate(() => {
    window.stall = false;
  });
  await button('确认选区').click();
  await button('加入素材库').click();
  await idle();
  assert.equal(
    await page.evaluate(() => window.saved.length === 1 && window.saved[0].bytes > 30),
    true,
  );
  await page.waitForFunction(() => !!window.s.receipt);
  await page.reload();
  await page.waitForFunction(() => window.s?.receipt?.assetId === 'fixture');
  assert.equal(await page.evaluate(() => window.s.count), 2);
  // Translate this sparse selection twice. These events represent the same
  // native cursor as real edits, never extra selection undo commands.
  const move = async (cursor, cells = [], pending = 0) => {
    await page.evaluate(({ cursor, cells, pending }) => window.stepWorld(cursor, cells, pending), {
      cursor,
      cells,
      pending,
    });
    await idle();
  };
  const first = [
      [-17, 65, 5],
      [-13, 65, 5],
    ],
    second = [
      [-16, 65, 5],
      [-14, 65, 5],
    ],
    third = [
      [-15, 65, 5],
      [-13, 65, 5],
    ];
  const verifyCells = async (expected) =>
    assert.deepEqual(await page.evaluate(() => window.s.selectedCells), expected);
  const requestMove = () =>
    page.evaluate(async () => {
      const cells = window.s.selectedCells;
      let sent = false;
      await window.s.dispatchGroup(
        {
          action: 'group',
          op: { kind: 'transform', cells, delta: [1, 0, 0], rotation: 0, copy: false },
        },
        cells,
        () => {
          sent = true;
        },
      );
      if (!sent) throw Error('未提交分组预览');
    });
  await requestMove();
  await move(0, [], 2);
  assert.equal(await page.evaluate(() => window.s.colors.size), 0);
  await move(0);
  await verifyCells(first);
  await requestMove();
  await move(0, [], 2);
  await move(1, second);
  await verifyCells(second);
  await move(2, third);
  await verifyCells(third);
  await move(1, second);
  await verifyCells(second);
  await move(0);
  await verifyCells(first);
  assert.equal(await page.evaluate(() => window.s.frame.draft.exclude.length), 1);
  assert.equal(await page.evaluate(() => window.s.frame.draft.positive.length), 1);
  await move(1, second);
  await verifyCells(second);
  await move(2, third);
  await verifyCells(third);
  await move(3, [...third, [-14, 65, 5]]);
  await verifyCells([...third, [-14, 65, 5]].sort((a, b) => a[0] - b[0]));
  await move(2, third);
  await verifyCells(third);
  await move(1, second);
  await move(0);
  await verifyCells(first);
  await move(1, first);
  await verifyCells(first);
  await move(0);
  await verifyCells(first);
  assert.equal(await page.evaluate(() => window.events.length), 0);
  // Corrupt only this isolated Chromium profile. Stale metadata and
  // forged point coordinates must never revive the genuine import receipt.
  for (const stale of [false, true]) {
    await page.evaluate(async (stale) => {
      await window.flushSelection();
      await new Promise((resolve, reject) => {
        const open = indexedDB.open('owf-extraction-checkpoints');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('jobs', 'readwrite');
          const request = tx.objectStore('jobs').openCursor();
          request.onsuccess = () => {
            const row = request.result;
            if (!row) {
              tx.abort();
              return;
            }
            if (!String(row.key).startsWith('editor-selection.v2.project.')) {
              row.continue();
              return;
            }
            const entry = row.value;
            if (stale) entry.mark.version = 1;
            else entry.mark.draft.positive = [[0, 0, 0]];
            row.update(entry);
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => reject(tx.error ?? Error('selection checkpoint missing'));
        };
      });
    }, stale);
    await page.reload();
    await page.waitForFunction(() => window.s?.notice.includes('草稿版本或内容已变化'));
    assert.equal(await page.evaluate(() => window.s.count), 0);
    assert.equal(await page.evaluate(() => !!window.s.receipt), false);
  }
  assert.deepEqual(errors, []);
  console.log(
    'selection UI, detail, marker history, cancel, schematic receipt and recovery passed',
  );
} finally {
  await browser?.close();
  await server.close();
}
