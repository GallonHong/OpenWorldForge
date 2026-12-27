import { chromium } from '@playwright/test';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const root = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const req = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
const { createServer } = req('vite');
const entry = '/src/replacement-probe.tsx';
const body = String.raw`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ReplacementReview} from './world-planning/joint-assets/ReplacementReview';
import {cityExample,jointProgram,previewReplacement,applyReplacement,confirmReplacement,replacementExample} from '@owf/client';
function App(){
 const [city,change]=useState(()=>{
   const c=cityExample(true).city;
   c.joint=jointProgram(c.zones[0].regionId);
   return c;
 });
 const market=city.joint.program[0];
 return <>
   <ReplacementReview city={city} objectId={market.id} disabled={false} onChange={change}/>
   <output id="bound">{market.assetId??'white'}</output>
   <output id="approvals">{city.joint.approvals?.length??0}</output>
 </>;
}
createRoot(document.getElementById('root')).render(<App/>);
const input=replacementExample("sealed");
previewReplacement(input).then(preview=>{
 const button=document.createElement('button');
 button.id='accept';
 button.textContent='测试指定差异';
 document.body.appendChild(button);
 button.onclick=async (e)=>{
  try {
   const receipt=confirmReplacement(preview,e);
   const changed=structuredClone(input);
   changed.instance.version+=1;
   const attempt=async source=>await applyReplacement(source,preview,receipt).then(()=>true,()=>false);
   const results=[await attempt(changed),await attempt(input),await attempt(input)];
   button.dataset.result=JSON.stringify(results);
  }catch(err){button.dataset.result=String(err);}
 };
});
`;
const server = await createServer({
  root,
  configFile: false,
  appType: 'custom',
  logLevel: 'error',
  esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 14783, strictPort: true },
  optimizeDeps: {
    include: ['react', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  },
  plugins: [
    {
      name: 'replacement-probe',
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

  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByText('替换素材与入口', { exact: true }).click();
  await page.getByLabel('替换素材版本').selectOption('sample');
  await button('绑定到当前建筑').click();
  await page.waitForFunction(() => document.getElementById('bound').innerText === 'slope-market');
  await page.getByText('练习双门替换', { exact: true }).click();
  await page.getByLabel('场景').selectOption('sealed');
  await page.getByText('0, 73, 5 · minecraft:stone → 空气').waitFor();
  await button('仅确认样板中的拆墙').click();
  await page.getByText(/已生成练习副本/).waitFor();
  assert.equal(await page.locator('#approvals').innerText(), '0');
  await page.locator('#accept').evaluate((el) => el.click());
  assert.match(await page.locator('#accept').getAttribute('data-result'), /玩家核对/);
  await page.locator('#accept').click();
  await page.waitForFunction(
    () => document.getElementById('accept').dataset.result === '[false,true,false]',
  );
  assert.deepEqual(errors, []);
  console.log(
    'Joint asset binding, exact wall deltas, real consent, stale and reused receipt checks passed',
  );
} finally {
  await browser?.close();
  await server.close();
}
