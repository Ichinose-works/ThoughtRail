import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const require=createRequire(import.meta.url), {chromium}=require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE||'playwright');
const {marked}=await import(pathToFileURL(process.env.THOUGHTRAIL_MARKED_MODULE).href);
const root=path.resolve('src-tauri/target/m23-evidence/native');
const source=await readFile(path.join(root,'单篇-true.md'),'utf8'),html=marked.parse(source);
assert.ok(html.includes('<u>下划线</u>'));assert.ok(html.includes('<strong>粗体</strong>'));assert.ok(html.includes('<hr'));assert.ok(!html.includes('<h2>分隔线之前'));assert.ok(html.includes('绿色'));assert.ok(html.includes('<details>'));
await writeFile(path.join(root,'external-reader.html'),`<!doctype html><meta charset="utf-8"><style>body{font:18px/1.7 sans-serif;max-width:850px;margin:32px auto}u{text-underline-offset:3px}</style>${html}`);
const browser=await chromium.launch({channel:'msedge',headless:true});try{const page=await browser.newPage();await page.goto(pathToFileURL(path.join(root,'external-reader.html')).href);await page.locator('summary').click();assert.equal(await page.locator('img').evaluateAll(images=>images.filter(i=>i.complete&&i.naturalWidth>0).length),1);await page.screenshot({path:'output/playwright/m23/external-reader.png'});console.log(JSON.stringify({reader:'marked',underline:true,visibleComment:true,divider:true,details:true,portableImage:true,sourceUntouched:'verified by transfer test'}));}finally{await browser.close();}
