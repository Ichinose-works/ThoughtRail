import assert from "node:assert/strict";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";

const { chromium } = await desktopPlaywright();
const { js, css } = await buildBrowserFixture("sidebar-motion");
const browser = await chromium.launch({channel:"msedge",headless:true});
try {
  const page=await browser.newPage({viewport:{width:850,height:450}});
  await page.route("http://fixture.local/**",route=>{
    const pathname=new URL(route.request().url()).pathname;
    return route.fulfill(pathname==="/app.js" ? {contentType:"application/javascript",body:js}
      : pathname==="/app.css" ? {contentType:"text/css",body:css}
      : {contentType:"text/html; charset=utf-8",body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>'});
  });
  for (const option of ["with-title","without-quick-title"]) {
    await page.goto("http://fixture.local/?"+option);
    const scroll=page.locator(".single-view");
    await page.getByRole("button",{name:"快速记录样本"}).click();
    await scroll.locator(".cm-content").press("Control+End");
    await scroll.hover();
    await page.mouse.wheel(0,-10000);
    await page.waitForFunction(()=>document.querySelector(".single-view").scrollTop===0);
    await page.getByRole("button",{name:"单篇样本"}).click();
    await page.waitForTimeout(320);
    const position=await scroll.evaluate(root=>{
      const view=root.getBoundingClientRect(), title=root.querySelector(".document-title-row").getBoundingClientRect();
      return {scrollTop:root.scrollTop, entireTitle:title.top>=view.top && title.bottom<=view.bottom};
    });
    assert.deepEqual(position,{scrollTop:0,entireTitle:true},option);
    await page.getByRole("button",{name:"快速记录样本"}).click();
    await scroll.hover(); await page.mouse.wheel(0,280);
    await page.waitForFunction(()=>document.querySelector(".single-view").scrollTop>100);
    const read=()=>scroll.evaluate(root=>{
      const range=document.caretRangeFromPoint(root.getBoundingClientRect().left+55,root.getBoundingClientRect().top+10);
      return range?.startOffset;
    });
    const before=await read();
    await page.getByRole("button",{name:"单篇样本"}).click();
    await page.waitForTimeout(320);
    const after=await read();
    assert(before!==undefined && after!==undefined && Math.abs(after-before)<35,`中段阅读位置 ${before} → ${after}`);
    assert(await scroll.evaluate(el=>el.scrollTop>100));
    console.log(option,position,"中段位置",before,after);
  }
} finally { await browser.close(); }
