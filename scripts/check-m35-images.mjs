// M35 browser check in installed Edge: image sizes, "+" up to its limit, "复制图片", and space past the end.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";

const { chromium } = await desktopPlaywright();
const { js, css } = await buildBrowserFixture("m35-images");
const out = process.env.THOUGHTRAIL_M35_OUTPUT || "output/playwright/m35-images";
await mkdir(out, { recursive: true });
const server = createServer((req, res) => {
  res.setHeader("Content-Type", req.url === "/js" ? "text/javascript" : req.url === "/css" ? "text/css" : "text/html; charset=utf-8");
  res.end(req.url === "/js" ? js : req.url === "/css" ? css : req.url === "/reader" ? "<html><body>另一个页面</body></html>" :
    '<html><head><link rel="stylesheet" href="/css"></head><body><div id="root"></div><script type="module" src="/js"></script></body></html>');
});

/**
 * Headless Edge may write to the Windows clipboard. Keep the author's clipboard in memory (never on disk or
 * in the log) and put it back afterwards, but only while the clipboard still holds the test picture.
 */
const guardScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace M35 -Name Clip -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();'
function Send($value) { [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush() }
function Inspect {
  $result = @{ sequence = [M35.Clip]::GetClipboardSequenceNumber(); formatCount = 0; image = $null }
  $data = [Windows.Forms.Clipboard]::GetDataObject()
  if ($data) { $result.formatCount = @($data.GetFormats($false)).Count; $result.png = $data.GetDataPresent('PNG') }
  if ([Windows.Forms.Clipboard]::ContainsImage()) {
    $bitmap = [Windows.Forms.Clipboard]::GetImage(); $pixel = $bitmap.GetPixel([int]($bitmap.Width / 2), [int]($bitmap.Height / 2))
    $result.image = @{ width = $bitmap.Width; height = $bitmap.Height; pixel = @($pixel.R, $pixel.G, $pixel.B) }; $bitmap.Dispose()
  }
  return $result
}
$copy = New-Object Windows.Forms.DataObject; $kept = 0; $skipped = 0
$source = [Windows.Forms.Clipboard]::GetDataObject()
if ($source) { foreach ($format in $source.GetFormats($false)) {
  try {
    $value = $source.GetData($format, $false)
    if ($null -eq $value) { $skipped++; continue }
    if ($value -is [IO.Stream]) { $memory = New-Object IO.MemoryStream; $value.CopyTo($memory); $memory.Position = 0; $value = $memory }
    $copy.SetData($format, $false, $value); $kept++
  } catch { $skipped++ }
} }
$start = [M35.Clip]::GetClipboardSequenceNumber()
Send @{ ready = $true; kept = $kept; skipped = $skipped }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  # A busy clipboard must not end the guard before it can restore.
  if ($line -eq 'inspect') {
    try { $state = Inspect; $state.changed = $state.sequence -ne $start; Send $state } catch { Send @{ error = "$_" } }
    continue
  }
  if ($line -like 'restore *') {
    $expected = $line.Substring(8)
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
      try {
        if ([M35.Clip]::GetClipboardSequenceNumber() -eq $start) { Send @{ changed = $false; restored = $false }; break }
        $state = Inspect
        $ours = $state.image -and ("" + $state.image.width + "x" + $state.image.height) -eq $expected
        if (-not $ours) { Send @{ changed = $true; restored = $false; reason = 'clipboard no longer holds the test picture' }; break }
        if ($kept -gt 0) { [Windows.Forms.Clipboard]::SetDataObject($copy, $true, 10, 100) } else { [Windows.Forms.Clipboard]::Clear() }
        Send @{ changed = $true; restored = $true; formats = $kept; unrestorable = $skipped }; break
      } catch { if ($attempt -eq 4) { Send @{ changed = $true; restored = $false; reason = "$_" } } else { Start-Sleep -Milliseconds 200 } }
    }
    break
  }
}
`;
function startClipboardGuard() {
  if (process.platform !== "win32") return null;
  const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-EncodedCommand", Buffer.from(guardScript, "utf16le").toString("base64")], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const lines = createInterface({ input: child.stdout }), waiting = [];
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  lines.on("line", line => waiting.shift()?.resolve(JSON.parse(line)));
  child.on("exit", () => { for (const pending of waiting.splice(0)) pending.reject(new Error("clipboard guard exited: " + stderr.slice(0, 400))); });
  const next = () => new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  const ask = command => { const reply = next(); child.stdin.write(command + "\n"); return reply; };
  return { ready: next(), inspect: () => ask("inspect"), restore: expected => ask("restore " + expected), child };
}

const close = (actual, expected, tolerance = .6) => Math.abs(actual - expected) <= tolerance;
let browser, guard, lastWritten = "none";
const errors = [], result = {};
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({ viewport: { width: 1100, height: 950 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(origin); await page.waitForFunction(() => window.m35);
  result.browser = browser.version();
  const frames = (count = 6) => page.evaluate(async count => { for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame); }, count);
  const pictures = Object.fromEntries((await page.evaluate(() => window.m35.pictures)).map(picture => [picture.name, picture]));
  const markdown = (name, width) => "![" + name + "](thoughtrail-asset://" + pictures[name].id + (width ? ' "tr-width=' + width + '"' : "") + ")";
  const show = async (mode, bodies, pane) => { await page.evaluate(({ mode, bodies, pane }) => window.m35.show(mode, bodies, pane), { mode, bodies, pane }); await frames(); };
  const settled = () => page.waitForFunction(() => window.m35.view()?.dom.dataset.imagesPending === "false").then(() => frames(8));
  /** Scrolls a picture into view and reads its rendered size, its row, and CodeMirror's height for that row. */
  const measure = name => page.evaluate(async name => {
    const view = window.m35.view(), from = view.state.doc.toString().indexOf("![" + name + "]");
    view.dispatch({ effects: view.constructor.scrollIntoView(from, { y: "center" }) });
    for (const deadline = performance.now() + 8000; performance.now() < deadline;) {
      await new Promise(requestAnimationFrame);
      const image = document.querySelector('img[alt="' + name + '"]');
      if (image?.complete && image.naturalWidth) {
        await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
        const box = image.getBoundingClientRect(), row = image.closest(".tr-image-block").getBoundingClientRect();
        return { width: box.width, height: box.height, row: row.height, heightMap: view.lineBlockAt(from).height };
      }
    }
    throw new Error("picture not shown: " + name);
  }, name);
  const sourceLine = name => page.evaluate(name => window.m35.bodies()[0].split("\n").find(line => line.startsWith("![" + name + "]")), name);

  // 1. Default sizes. Expected values follow the confirmed rule, not the implementation.
  const names = ["横图", "方图", "竖图916", "竖图13", "竖图110", "照片", "网图", "动图"];
  const gallery = names.flatMap(name => [name + " 说明", markdown(name)]).join("\n");
  const expectSizes = async (label, expected, rowOf) => {
    const sizes = {};
    for (const [name, [width, height]] of Object.entries(expected)) {
      const size = sizes[name] = await measure(name);
      assert.ok(close(size.width, width) && close(size.height, height), label + ": " + name + " should be " + width + "×" + height + ", got " + JSON.stringify(size));
      assert.ok(close(size.row, rowOf(height), 1), label + ": " + name + " row " + size.row);
    }
    return sizes;
  };
  await show("editor", [gallery], { width: 1000, height: 900 }); await settled();
  result.ordinary = await expectSizes("900 px pane", {
    横图: [294, 135], 方图: [135, 135], 竖图916: [135, 240], 竖图13: [120, 360], 竖图110: [36, 360],
    照片: [216, 135], 网图: [135, 216], 动图: [60, 40] }, height => height + 16);
  await page.locator("[data-editor-viewport]").evaluate(element => { element.scrollTop = 0; }); await frames();
  await page.screenshot({ path: out + "/sizes-900.png" });
  // A short pane: the compact height shrinks to 116 as before; a portrait row takes at most half of 400.
  await show("editor", [gallery], { width: 1000, height: 400 }); await settled();
  result.shortPane = await expectSizes("400 px pane", {
    横图: [252.6, 116], 方图: [116, 116], 竖图916: [103.5, 184], 竖图13: [61.3, 184], 竖图110: [18.4, 184],
    照片: [185.6, 116], 网图: [115, 184], 动图: [60, 40] }, height => height + 16);
  // The editor-height percentage still overrides the rule: every unsized picture shares one 164 px bound at 20 %.
  await show("editor", [gallery], { width: 1000, height: 900 }); await settled();
  await page.locator(".app-shell").evaluate(element => element.style.setProperty("--editor-image-height-percent", "20"));
  await page.waitForFunction(() => Math.abs(document.querySelector('img[alt="方图"]')?.getBoundingClientRect().height - 164) < 1);
  result.percent20 = await expectSizes("20 % setting", { 横图: [357.2, 164], 方图: [164, 164], 竖图916: [92.3, 164], 竖图13: [54.7, 164] },
    height => height + 16);
  await page.locator(".app-shell").evaluate(element => element.style.removeProperty("--editor-image-height-percent"));

  // 2. CodeMirror's estimate for a picture that has not been drawn equals the drawn row.
  const prose = Array.from({ length: 160 }, (_, index) => "铺垫文字第 " + (index + 1) + " 行").join("\n");
  for (const pane of [{ width: 1000, height: 900 }, { width: 1000, height: 400 }]) {
    await show("editor", [prose + "\n" + gallery], pane); await settled();
    const estimates = await page.evaluate(names => {
      const view = window.m35.view(), text = view.state.doc.toString();
      return names.map(name => { const from = text.indexOf("![" + name + "]");
        return { name, drawn: !!view.contentDOM.querySelector('.tr-image-preview[data-image-from="' + from + '"]'), estimate: view.lineBlockAt(from).height }; });
    }, names);
    const compared = [];
    for (const { name, drawn, estimate } of estimates) {
      assert.equal(drawn, false, name + " must still be off screen when its estimate is read");
      const size = await measure(name);
      compared.push({ name, estimate, row: size.row });
      assert.ok(close(estimate, size.row, 1), pane.height + " px pane: estimate " + estimate + " for " + name + " differs from the drawn row " + size.row);
    }
    result["estimate" + pane.height] = compared;
  }

  // 3. "+" up to the limit, then "恢复". The keyboard path also checks the toolbar order.
  const figure = name => page.locator(".tr-image-preview").filter({ has: page.locator('img[alt="' + name + '"]') });
  const control = (name, label) => figure(name).getByRole("button", { name: label, exact: true });
  const pressControl = async (name, label) => {
    await measure(name); // CodeMirror only draws pictures near the visible part.
    await figure(name).focus();
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === label) { await page.keyboard.press("Enter"); await frames(); return; }
    }
    throw new Error(label + " is not reachable on " + name);
  };
  const contentWidth = () => page.evaluate(() => window.m35.view().contentDOM.clientWidth);
  const grow = async name => {
    const picture = pictures[name], steps = [];
    assert.ok(await control(name, "放大显示尺寸").isEnabled(), name + ": plus starts enabled");
    for (let step = 0; step < 30 && await control(name, "放大显示尺寸").isEnabled(); step++) {
      await pressControl(name, "放大显示尺寸");
      const stored = Number((await sourceLine(name)).match(/tr-width=(\d+)/)?.[1]);
      // A growing picture can add a scrollbar, so the editor width is read at every step.
      const size = await measure(name), available = await contentWidth();
      steps.push({ stored, available, width: Math.round(size.width * 10) / 10, height: Math.round(size.height * 10) / 10 });
      assert.ok(close(size.width, Math.min(stored, picture.width, available)), name + ": stored " + stored + " shows " + size.width);
      assert.ok(close(size.height, size.width * picture.height / picture.width, 1), name + ": a stored width has no height bound");
    }
    return { available: steps.at(-1).available, steps, limit: steps.at(-1).width, title: await control(name, "放大显示尺寸").getAttribute("title") };
  };
  await show("editor", [["竖图13 说明", markdown("竖图13"), "竖图916 说明", markdown("竖图916"), "后文"].join("\n")], { width: 1000, height: 900 });
  await settled();
  const narrow = await grow("竖图13");
  assert.equal(narrow.limit, 600); assert.equal(narrow.title, "已是原图宽度");
  await measure("竖图13"); await page.screenshot({ path: out + "/plus-limit-original.png" });
  const wide = await grow("竖图916");
  assert.ok(close(wide.limit, wide.available), "the 1080 px picture stops at the editor width");
  assert.equal(wide.title, "已达编辑区预览上限，双击可查看原图");
  for (const name of ["竖图13", "竖图916"]) {
    await pressControl(name, "恢复图片默认尺寸");
    assert.doesNotMatch(await sourceLine(name), /tr-width=/);
  }
  const restored = { 竖图13: await measure("竖图13"), 竖图916: await measure("竖图916") };
  assert.ok(close(restored.竖图13.width, 120) && close(restored.竖图916.height, 240), "恢复 returns to the default sizes");
  result.plus = { narrow, wide, restored };
  // A width stored before the upgrade shows as stored, also in a short pane.
  for (const height of [900, 400]) {
    await show("editor", [["前文", markdown("竖图916", 480), "后文"].join("\n")], { width: 1000, height }); await settled();
    const size = await measure("竖图916");
    assert.ok(close(size.width, 480) && close(size.height, 853.3), height + " px pane: tr-width=480 shows 480 × 853, got " + JSON.stringify(size));
    result["storedWidth" + height] = size;
  }

  // 4. "复制图片". Read the clipboard back from a second page, like pasting into another program.
  guard = startClipboardGuard();
  result.clipboardGuard = guard ? await guard.ready : "not on Windows";
  const reader = await context.newPage(); await reader.goto(origin + "/reader");
  const readClipboard = async () => {
    await reader.bringToFront();
    const pasted = await reader.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      if (!item.types.includes("image/png")) return { types: item.types };
      const blob = await item.getType("image/png"), bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
      const context = canvas.getContext("2d"); context.drawImage(bitmap, 0, 0);
      const pixel = [...context.getImageData(bitmap.width >> 1, bitmap.height >> 1, 1, 1).data].slice(0, 3);
      const signature = [...new Uint8Array(await blob.slice(0, 8).arrayBuffer())].join(",");
      const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      return { types: item.types, width: bitmap.width, height: bitmap.height, pixel, png: signature === "137,80,78,71,13,10,26,10", digest };
    });
    await page.bringToFront();
    return pasted;
  };
  const menuItems = () => page.locator('[role="menu"]').waitFor().then(() => page.evaluate(() => [...document.querySelectorAll('[role="menu"] > *')].map(item =>
    item.getAttribute("role") === "menuitem" ? item.textContent + (item.disabled ? "（停用）" : "") : "—")));
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  const notice = page.locator(".resource-copy-notice");
  // A successful copy shows nothing, so count settled clipboard writes instead.
  await page.evaluate(() => {
    const clipboard = navigator.clipboard, write = clipboard.write.bind(clipboard);
    window.m35Copies = { settled: 0, failed: 0 };
    clipboard.write = items => write(items).then(() => { window.m35Copies.settled++; },
      error => { window.m35Copies.settled++; window.m35Copies.failed++; throw error; });
  });
  const copiesSoFar = () => page.evaluate(() => window.m35Copies.settled);
  const copied = before => page.waitForFunction(before => window.m35Copies.settled > before, before)
    .then(() => page.waitForTimeout(300)).then(() => page.evaluate(() => window.m35Copies));
  const near = (actual, expected, tolerance) => actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance);
  const rgb = hex => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
  await show("editor", [["前文", markdown("竖图916"), "照片", markdown("照片"), "网图", markdown("网图"), "动图", markdown("动图"),
    "缺失", "![缺失](thoughtrail-asset://00000000-0000-4000-8000-00000000ffff)", "---", "后文"].join("\n")], { width: 1000, height: 900 });
  await settled();
  const copies = [];
  const cases = [
    { name: "竖图916", tolerance: 0 },
    { name: "照片", tolerance: 8 },
    { name: "网图", tolerance: 8 },
    // The first GIF frame is red; the second is blue.
    { name: "动图", tolerance: 0 }
  ];
  for (const [index, { name, tolerance }] of cases.entries()) {
    await page.bringToFront();
    await figure(name).scrollIntoViewIfNeeded();
    await figure(name).click({ button: "right", position: { x: 4, y: 4 } });
    assert.deepEqual(await menuItems(), ["复制图片", "选择整个对象", "编辑源码", "—", "删除此处图片"]);
    assert.equal(await focused(), "复制图片");
    if (index === 0) await page.screenshot({ path: out + "/menu-mouse.png" });
    const before = await copiesSoFar();
    await page.getByRole("menuitem", { name: "复制图片", exact: true }).click();
    assert.equal((await copied(before)).failed, 0, name + " copied");
    assert.equal(await notice.count(), 0, name + ": a successful copy shows no notice");
    if (index === 0) await page.screenshot({ path: out + "/copy-silent.png" });
    const pasted = await readClipboard(), picture = pictures[name];
    assert.ok(pasted.png && pasted.types.includes("image/png"), name + " pasted as PNG: " + JSON.stringify(pasted));
    assert.deepEqual([pasted.width, pasted.height], [picture.width, picture.height], name + " keeps its original pixels");
    assert.ok(near(pasted.pixel, rgb(picture.color), tolerance), name + " colour " + pasted.pixel + " vs " + picture.color);
    lastWritten = pasted.width + "x" + pasted.height;
    // Recorded, not asserted: whether a paste back into ThoughtRail could match the stored resource byte for byte.
    pasted.sameBytesAsOriginal = pasted.digest === await page.evaluate(name => window.m35.digest(name), name);
    const system = guard ? await guard.inspect() : null;
    copies.push({ name, pasted, system });
  }
  result.copies = copies;

  // Keyboard: Shift+F10 opens the menu on the focused picture; arrows, Home/End and Escape work; Enter copies.
  await figure("照片").focus(); await page.keyboard.press("Shift+F10"); await page.locator('[role="menu"]').waitFor();
  assert.equal(await focused(), "复制图片");
  const walk = [];
  for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "End", "Home", "ArrowUp"]) { await page.keyboard.press(key); walk.push(await focused()); }
  assert.deepEqual(walk, ["选择整个对象", "编辑源码", "删除此处图片", "复制图片", "删除此处图片", "复制图片", "删除此处图片"]);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator('[role="menu"]').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("tr-image-preview")), true, "Escape returns focus to the picture");
  const beforeKeyboard = await copiesSoFar();
  await page.keyboard.press("Shift+F10"); await page.locator('[role="menu"]').waitFor(); await page.keyboard.press("Enter");
  assert.equal((await copied(beforeKeyboard)).failed, 0, "Enter copies");
  assert.equal(await notice.count(), 0, "a keyboard copy shows no notice either");
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("tr-image-preview")), true, "focus stays on the picture after copying");
  const keyboardPaste = await readClipboard();
  assert.deepEqual([keyboardPaste.width, keyboardPaste.height], [320, 200]);
  lastWritten = "320x200";
  result.keyboard = { walk, pasted: keyboardPaste };

  // An unavailable picture offers no copy; the rule menu is unchanged.
  await page.locator(".tr-image-preview--missing").click({ button: "right" });
  assert.deepEqual(await menuItems(), ["复制图片（停用）", "选择整个对象", "编辑源码", "—", "删除此处图片"]);
  assert.equal(await page.getByRole("menuitem", { name: "复制图片" }).getAttribute("title"), "图片暂不可用，无法复制");
  assert.equal(await focused(), "选择整个对象");
  await page.keyboard.press("Escape");
  await page.locator(".tr-horizontal-rule").click({ button: "right" });
  assert.deepEqual(await menuItems(), ["选择整个对象", "编辑源码", "删除此处分隔线"]);
  await page.keyboard.press("Escape");

  // A failed write explains itself and stays until closed. Without window focus the clipboard refuses.
  await reader.bringToFront();
  const beforeFailure = await copiesSoFar();
  await figure("竖图916").dispatchEvent("contextmenu", { clientX: 40, clientY: 40 });
  await page.getByRole("menuitem", { name: "复制图片", exact: true }).dispatchEvent("click");
  const refused = (await copied(beforeFailure)).failed > 0;
  await page.bringToFront();
  let failure;
  if (refused) {
    await page.locator('.resource-copy-notice[role="alert"]').waitFor();
    failure = { role: await notice.getAttribute("role"), text: await notice.textContent(), genuine: true };
  } else {
    lastWritten = "1080x1920";
    assert.equal(await notice.count(), 0, "the unrefused copy stayed silent");
    // Headless Edge did not refuse; reproduce the WebView2 refusal so the message itself is still checked.
    await page.evaluate(() => { navigator.clipboard.write = () => Promise.reject(new DOMException("Document is not focused.", "NotAllowedError")); });
    await figure("竖图916").click({ button: "right", position: { x: 4, y: 4 } });
    await page.getByRole("menuitem", { name: "复制图片", exact: true }).click();
    await page.locator('.resource-copy-notice[role="alert"]').waitFor();
    failure = { role: "alert", text: await notice.textContent(), genuine: false };
  }
  assert.ok(failure.text.includes("图片未能复制") && failure.text.includes("系统剪贴板拒绝写入"), failure.text);
  await page.screenshot({ path: out + "/copy-failure.png" });
  await page.waitForTimeout(4300);
  assert.equal(await page.locator('.resource-copy-notice[role="alert"]').count(), 1, "a failure stays until it is closed");
  await page.locator(".resource-copy-notice button").click();
  assert.equal(await notice.count(), 0);
  result.failure = failure;
  if (guard) { result.clipboardRestore = await guard.restore(lastWritten); guard = null; }
  await page.reload(); await page.waitForFunction(() => window.m35);

  // Menu placement at the window edges (a picture as wide as the editor, in a pane filling the window).
  await page.setViewportSize({ width: 900, height: 600 });
  await show("editor", ["前文\n".repeat(30) + markdown("横图", 4096) + "\n" + "后文\n".repeat(30)], { width: 900, height: 600 }); await settled();
  const edges = [];
  for (const corner of ["bottom-right", "top-left"]) {
    // Put the picture's corner at the window's corner, then click right there.
    await figure("横图").evaluate((element, corner) => {
      const pane = element.closest("[data-editor-viewport]"), box = element.getBoundingClientRect();
      pane.scrollTop += corner === "bottom-right" ? box.bottom - (innerHeight - 2) : box.top - 2;
    }, corner);
    await frames();
    const box = await figure("横图").boundingBox();
    const point = corner === "bottom-right" ? { x: Math.min(box.x + box.width, 900) - 3, y: Math.min(box.y + box.height, 600) - 3 } : { x: box.x + 3, y: box.y + 3 };
    await page.mouse.click(point.x, point.y, { button: "right" });
    await page.locator('[role="menu"]').waitFor(); const menu = await page.locator('[role="menu"]').boundingBox();
    assert.ok(menu.x >= 0 && menu.y >= 0 && menu.x + menu.width <= 900 && menu.y + menu.height <= 600, corner + " menu inside the window " + JSON.stringify(menu));
    edges.push({ corner, point, menu });
    await page.screenshot({ path: out + "/menu-" + corner + ".png" });
    await page.keyboard.press("Escape");
  }
  result.edges = edges;
  await page.setViewportSize({ width: 1100, height: 950 });

  // 5. No space past the end (author, 2026-11-30): a short draft has no scrollbar, and at full scroll
  // the last line sits just above the info bar (or the bottom edge in flow).
  const lines = count => Array.from({ length: count }, (_, index) => "末尾空间检查第 " + (index + 1) + " 行").join("\n");
  const scrollState = (selector, lastText) => page.locator(selector).first().evaluate((element, lastText) => {
    const bar = element.querySelector(".statusbar");
    const last = [...element.querySelectorAll(".cm-line")].filter(line => line.textContent === lastText).at(-1);
    const box = element.getBoundingClientRect();
    return { overflow: element.scrollHeight - element.clientHeight, clientHeight: element.clientHeight, scrollTop: element.scrollTop,
      marked: document.querySelector("[data-scroll-past-end]") !== null,
      footerGap: bar ? box.bottom - bar.getBoundingClientRect().bottom : null,
      lastLineBottom: last ? last.getBoundingClientRect().bottom - box.top : null,
      bottomGap: last ? (bar ? bar.getBoundingClientRect().top : box.bottom) - last.getBoundingClientRect().bottom : null };
  }, lastText);
  const nearBottom = (state, limit) => !state.marked && state.bottomGap !== null && state.bottomGap >= 0 && state.bottomGap <= limit;
  const toEnd = selector => page.locator(selector).first().evaluate(element => { element.scrollTop = element.scrollHeight; }).then(() => frames(8));
  const ends = {};
  for (const mode of ["single", "quick", "side"]) {
    // The side panel is about as tall as the window, as in the app.
    const pane = mode === "side" ? { width: 380, height: 860 } : undefined, selector = ".single-view";
    await show(mode, ["第一行\n第二行"], pane); await frames(8);
    const short = await scrollState(selector, "第二行");
    assert.ok(short.overflow <= 1 && !short.marked, mode + ": a short draft has no scrollbar " + JSON.stringify(short));
    if (short.footerGap !== null) assert.ok(Math.abs(short.footerGap) <= 1, mode + ": footer stays at the bottom");
    await page.screenshot({ path: out + "/end-short-" + mode + ".png" });
    await show(mode, [lines(70)], pane); await frames(8);
    await toEnd(selector);
    const long = await scrollState(selector, "末尾空间检查第 70 行");
    assert.ok(long.overflow > 1 && long.scrollTop > 0 && nearBottom(long, 80),
      mode + ": at full scroll the last line sits just above the info bar " + JSON.stringify(long));
    if (long.footerGap !== null) assert.ok(Math.abs(long.footerGap) <= 1, mode + ": footer stays at the bottom after scrolling");
    await page.screenshot({ path: out + "/end-long-" + mode + ".png" });
    // Typing past the viewport adds only the new lines; deleting them removes the scrollbar again.
    await show(mode, ["第一行\n第二行"], pane); await frames(8);
    await page.evaluate(text => { const view = window.m35.view(); view.dispatch({ changes: { from: view.state.doc.length, insert: text } }); }, "\n" + lines(70));
    await frames(8);
    await toEnd(selector);
    const grown = await scrollState(selector, "末尾空间检查第 70 行");
    await page.evaluate(() => { const view = window.m35.view(); view.dispatch({ changes: { from: view.state.doc.line(2).to, to: view.state.doc.length } }); });
    await frames(8);
    const shrunk = await scrollState(selector, "第二行");
    assert.ok(nearBottom(grown, 80) && shrunk.overflow <= 1 && !shrunk.marked,
      mode + ": follows typing " + JSON.stringify({ grown, shrunk }));
    ends[mode] = { short, long, grown, shrunk };
  }
  // Flow: a few short cards fit; many cards end with a small margin, and the proportional overview uses the real height.
  const overview = () => page.evaluate(() => {
    const scroller = document.querySelector(".flow-scroll"), top = scroller.getBoundingClientRect().top;
    const cards = [...document.querySelectorAll(".flow-scroll [data-index]")];
    const last = cards.sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index)).at(-1);
    const segments = [...document.querySelectorAll(".overview-rail__segment")].map(item => [parseFloat(item.style.top), parseFloat(item.style.height)]);
    const indicator = document.querySelector(".overview-rail__viewport");
    return { overflow: scroller.scrollHeight - scroller.clientHeight, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight,
      scrollTop: scroller.scrollTop, marked: document.querySelector("[data-scroll-past-end]") !== null,
      endSpace: document.querySelector(".flow-end-space").getBoundingClientRect().height,
      lastCardBottom: last.getBoundingClientRect().bottom - top + scroller.scrollTop,
      lastSegmentBottom: segments.length ? segments.at(-1)[0] + segments.at(-1)[1] : null,
      indicator: indicator ? [parseFloat(indicator.style.top), parseFloat(indicator.style.height)] : null };
  });
  await show("flow", ["第一张卡片", "第二张卡片"]); await frames(12);
  const fewCards = await overview();
  assert.ok(fewCards.overflow <= 1 && !fewCards.marked && fewCards.endSpace === 24, "flow: two short cards fit " + JSON.stringify(fewCards));
  await page.screenshot({ path: out + "/end-short-flow.png" });
  await show("flow", Array.from({ length: 12 }, () => lines(30))); await frames(12);
  await toEnd(".flow-scroll"); await frames(12); await toEnd(".flow-scroll");
  const manyCards = await overview();
  assert.ok(!manyCards.marked && manyCards.endSpace === 24, "flow: many cards keep only the small end margin " + JSON.stringify(manyCards));
  assert.ok(Math.abs(manyCards.lastSegmentBottom / 100 * manyCards.scrollHeight - manyCards.lastCardBottom) <= manyCards.scrollHeight * .02,
    "flow overview places the last card where it really is " + JSON.stringify(manyCards));
  assert.ok(close(manyCards.indicator[0] + manyCards.indicator[1], 100, 1), "the overview viewport reaches the end " + manyCards.indicator);
  const lastLine = await scrollState(".flow-scroll", "末尾空间检查第 30 行");
  assert.ok(nearBottom(lastLine, 120), "flow: at full scroll the last line sits near the bottom edge " + JSON.stringify(lastLine));
  await page.screenshot({ path: out + "/end-long-flow.png" });
  ends.flow = { fewCards, manyCards, lastLine };
  result.endSpace = ends;

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result, errors }));
} finally {
  if (guard) result.clipboardRestore = await guard.restore(lastWritten).catch(error => String(error));
  await writeFile(out + "/m35-images.json", JSON.stringify({ result, errors }, null, 2));
  await browser?.close(); server.close();
}
