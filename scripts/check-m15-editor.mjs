import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle = await build({ entryPoints: ["scripts/fixtures/m13-editor-stability.tsx"], bundle: true, write: false,
  format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const css = await readWorkspaceStyles();
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const server = createServer((req, res) => {
  res.setHeader("Content-Security-Policy", Object.entries(config.app.security.csp).map(([key, value]) => `${key} ${value}`).join("; "));
  if (req.url === "/fixture.js") { res.setHeader("Content-Type", "text/javascript"); res.end(bundle.outputFiles[0].text); }
  else if (req.url === "/fixture.css") { res.setHeader("Content-Type", "text/css"); res.end(css); }
  else { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); }
});
const results = [], errors = [];
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.stabilityProbe);
  const frames = () => page.evaluate(async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); });
  for (const mode of ["single", "quick", "flow"]) {
    for (const reverse of [false, true]) {
      await page.evaluate(mode => window.stabilityProbe.sample("plain", mode), mode); await frames();
      await page.evaluate(reverse => {
        const view = window.stabilityProbe.view(), from = view.state.doc.line(3).from, to = view.state.doc.line(5).to;
        view.dispatch({selection: reverse ? {anchor:to,head:from} : {anchor:from,head:to},scrollIntoView:true}); view.focus();
      }, reverse); await frames();
      const outside = [];
      // Repeated keydown without keyup also exercises a held shortcut.
      await page.keyboard.down("Control");
      for (let i = 0; i < 50; i++) {
        await page.keyboard.down("ArrowDown"); await frames();
        const position = await page.evaluate(() => {
          const probe = window.stabilityProbe, view = probe.view(), range = view.state.selection.main;
          const rect = probe.scroll().getBoundingClientRect(), a = view.coordsAtPos(range.from), b = view.coordsAtPos(range.to);
          const footer=probe.scroll().querySelector(".statusbar")?.getBoundingClientRect();
          return {from:a?.top,to:b?.bottom,top:rect.top,bottom:Math.min(rect.bottom,innerHeight,footer?.top??Infinity),scroll:probe.scroll().scrollTop};
        });
        if (position.from < position.top - 2 || position.to > position.bottom + 2) outside.push({i,...position});
      }
      await page.keyboard.up("ArrowDown"); await page.keyboard.up("Control");
      results.push({test:"move",mode,reverse,outside});
    }
    for (const kind of ["images", "files"]) {
      await page.evaluate(({kind,mode})=>window.stabilityProbe.sample(kind,mode),{kind,mode}); await frames();
      await page.evaluate(()=>{const v=window.stabilityProbe.view();v.dispatch({selection:{anchor:2}});v.focus();});
      await page.keyboard.press("ArrowDown"); await frames();
      results.push(await page.evaluate(({kind,mode})=>{
        const v=window.stabilityProbe.view();return {test:"resource",kind,mode,line:v.state.doc.lineAt(v.state.selection.main.head).number,
          sourceVisible:v.contentDOM.textContent.includes(kind==="files"?"thoughtrail-file://":"thoughtrail-asset://")};
      },{kind,mode}));
    }
    await page.evaluate(mode=>window.stabilityProbe.sample("notes",mode),mode); await frames();
    await page.evaluate(()=>{const v=window.stabilityProbe.view(),pos=v.state.doc.toString().indexOf("后续说明0")+3;v.dispatch({selection:{anchor:pos},scrollIntoView:true});v.focus();}); await frames();
    await page.getByRole("button",{name:"收起脚注 n0",exact:true}).click(); await frames();
    results.push(await page.evaluate(mode=>{
      const v=window.stabilityProbe.view(),body=v.state.doc.toString(),pos=v.state.selection.main.head;
      return {test:"fold",mode,pos,hiddenCaret:pos>body.indexOf("脚注说明0")&&pos<body.indexOf("[^n1]:")-2};
    },mode));
    for (const reverse of [false,true]) for (const direction of [-1,1]) {
      await page.evaluate(mode=>window.stabilityProbe.sample("plain",mode),mode);await frames();
      await page.evaluate(reverse=>{
        const v=window.stabilityProbe.view(),a=v.state.doc.line(20).from,b=v.state.doc.line(70).to;
        v.dispatch({selection:reverse?{anchor:b,head:a}:{anchor:a,head:b}});v.focus();
      },reverse);
      await page.keyboard.press(direction<0?"Control+ArrowUp":"Control+ArrowDown");await frames();
      const probe=await page.evaluate(direction=>{
        const v=window.stabilityProbe.view(),r=v.state.selection.main,point=v.coordsAtPos(direction<0?r.from:r.to);
        const root=window.stabilityProbe.scroll(),bounds=root.getBoundingClientRect(),footer=root.querySelector(".statusbar")?.getBoundingClientRect();
        return {point:point&&{top:point.top,bottom:point.bottom},top:bounds.top,bottom:Math.min(bounds.bottom,footer?.top??Infinity),reverse:r.anchor>r.head};
      },direction);
      results.push({test:"oversized",mode,direction,reverse,...probe});
      assert.equal(probe.reverse,reverse);assert.ok(probe.point&&probe.point.top>=probe.top-2&&probe.point.bottom<=probe.bottom+2);
    }
    const file="[文件.txt](thoughtrail-file://00000000-0000-4000-8000-000000000012)";
    await page.evaluate(({mode,file})=>window.stabilityProbe.custom(`开头\n${file}\n${file}\n中间正文\n正文[^1]\n\n[^1]: 说明\n    ${file}\n    尾`,mode),{mode,file});await frames();
    for(const target of [2,3,8]) for(const direction of [-1,1]) {
      await page.evaluate(({target,direction})=>{
        const v=window.stabilityProbe.view();v.dispatch({selection:{anchor:v.state.doc.line(target-direction).from},scrollIntoView:true});v.focus();
      },{target,direction});await frames();
      await page.keyboard.press(direction<0?"ArrowUp":"ArrowDown");await frames();
      const actual=await page.evaluate(()=>{const v=window.stabilityProbe.view();return v.state.doc.lineAt(v.state.selection.main.head).number;});
      results.push({test:"adjacent",mode,target,direction,actual});assert.equal(actual,target);
    }
    await page.evaluate(mode=>window.stabilityProbe.custom("*甲\n\n乙*\n~~丙\n\n丁~~\n普通\n---\n后文\n===\n尾",mode),mode);await frames();
    const style=await page.evaluate(()=>{
      const v=window.stabilityProbe.view(),range=v.contentDOM.getBoundingClientRect(),rule=v.contentDOM.querySelector(".tr-horizontal-rule")?.getBoundingClientRect();
      return {italic:[...v.contentDOM.querySelectorAll(".tr-emphasis")].map(x=>x.textContent).join(""),strike:[...v.contentDOM.querySelectorAll(".tr-strike")].map(x=>x.textContent).join(""),
        rule:!!rule,fits:!rule||rule.width<=range.width+1};
    });
    results.push({test:"styles",mode,...style});assert.equal(style.italic,"*甲乙*");assert.equal(style.strike,"~~丙丁~~");assert.ok(style.rule&&style.fits);
  }
  const report={results,errors};
  await mkdir("src-tauri/target/m15-evidence",{recursive:true});
  await writeFile(`src-tauri/target/m15-evidence/editor-${process.env.THOUGHTRAIL_EVIDENCE_NAME||"latest"}.json`,JSON.stringify(report,null,2));
  console.log(JSON.stringify({results:results.map(r=>r.test==="move"?{...r,outside:r.outside.length,first:r.outside[0],last:r.outside.at(-1)}:r),errors},null,2));
  assert.equal(errors.length,0);
  assert.ok(results.every(r=>r.test==="move"?r.outside.length===0:r.test==="resource"?r.line===2&&r.sourceVisible:r.test==="fold"?!r.hiddenCaret:true));
} finally { await browser?.close(); await new Promise(resolve=>server.close(resolve)); }
