import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {build} from "esbuild";
const require=createRequire(import.meta.url),{chromium}=require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle=await build({entryPoints:["scripts/fixtures/m15-ai-read.tsx"],bundle:true,write:false,format:"esm",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}});
const config=JSON.parse(await readFile("src-tauri/tauri.conf.json","utf8"));
const server=createServer((req,res)=>{
  res.setHeader("Content-Security-Policy",Object.entries(config.app.security.csp).map(([k,v])=>`${k} ${v}`).join("; "));
  if(req.url==="/probe.js"){res.setHeader("Content-Type","text/javascript");res.end(bundle.outputFiles[0].text);}
  else{res.setHeader("Content-Type","text/html;charset=utf-8");res.end('<div id="root"></div><script type="module" src="/probe.js"></script>');}
});
let browser;
try {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch({channel:"msedge",headless:true});
  const context=await browser.newContext(),url=`http://127.0.0.1:${server.address().port}`;
  context.setDefaultTimeout(10000);
  const [a,b,c]=await Promise.all([context.newPage(),context.newPage(),context.newPage()]);
  await Promise.all([a.goto(url),b.goto(url),c.goto(`${url}?library=33333333-3333-4333-8333-333333333333`)]);
  for(const page of [a,b,c])await page.waitForFunction(()=>document.querySelector("output")?.textContent==="1");
  await a.getByRole("button",{name:"查看"}).click();await a.evaluate(()=>window.readProbe.flush());
  await b.waitForFunction(()=>document.querySelector("output")?.textContent==="0");
  assert.equal(await c.locator("output").textContent(),"1");
  await b.evaluate(()=>window.readProbe.next());await b.waitForFunction(()=>document.querySelector("output")?.textContent==="1");
  await a.getByRole("button",{name:"查看"}).click();await a.evaluate(()=>window.readProbe.flush());
  assert.equal(await b.locator("output").textContent(),"1");
  await b.getByRole("button",{name:"查看"}).click();await b.evaluate(()=>window.readProbe.flush());
  const d=await context.newPage();await d.goto(url);await d.waitForFunction(()=>window.readProbe);
  await d.evaluate(()=>window.readProbe.next());await d.waitForFunction(()=>document.querySelector("output")?.textContent==="0");
  const result={sameOriginStorageEvents:true,otherLibraryIsolated:true,newAttemptNotClearedByOldAck:true,newPageRestoresBaseline:true};
  await writeFile("src-tauri/target/m15-evidence/ai-read-browser.json",JSON.stringify(result,null,2));console.log(result);
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
