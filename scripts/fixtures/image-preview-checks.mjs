import assert from "node:assert/strict";

/** Use the complete mouse path. Locator.click can skip the gap that caused the toolbar to disappear. */
export async function checkNarrowImageTools(page, output) {
  const figure = page.locator(".tr-image-preview").filter({ has: page.locator('img[alt="竖图"]') });
  const picture = figure.locator("img"), pane = page.locator("[data-editor-viewport]");
  const control = label => figure.getByRole("button", { name: label, exact: true });
  const width = () => picture.evaluate(image => image.getBoundingClientRect().width);
  // Only the source line of this picture; the fixture also holds a separately sized copy.
  const readBody = () => page.evaluate(() => window.resourceProbe.body().split("\n").find(line => line.startsWith("![竖图]")));
  const visible = () => figure.locator("figcaption").evaluate(el => getComputedStyle(el).opacity === "1" && getComputedStyle(el).pointerEvents === "auto");
  const travel = async (label, pause = false) => {
    const a = await picture.boundingBox(), p = await pane.boundingBox();
    const start = { x: Math.max(p.x + 1, a.x + a.width / 2),
      y: (Math.max(p.y + 1, a.y) + Math.min(p.y + p.height - 1, a.y + a.height)) / 2 };
    await page.mouse.move(start.x, start.y);
    if (!await visible()) {
      const hit = await page.evaluate(({x,y}) => document.elementFromPoint(x,y)?.outerHTML.slice(0, 180), start);
      throw new Error("Hover missed the visible image " + JSON.stringify({start, image:a, pane:p, hit}));
    }
    const b = await control(label).boundingBox(), end = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    const hit = await figure.locator("figcaption").evaluate(el => {
      const r = el.getBoundingClientRect(), owner = el.closest("[data-editor-viewport]"), p = owner.getBoundingClientRect();
      return r.left >= p.left - 1 && r.right <= p.left + owner.clientWidth + 1 && r.top >= p.top - 1 && r.bottom <= p.top + owner.clientHeight + 1;
    });
    assert.ok(hit, label + " toolbar stays inside the visible pane");
    for (let i = 1; i <= 18; i++) {
      await page.mouse.move(start.x + (end.x - start.x) * i / 18, start.y + (end.y - start.y) * i / 18);
      if (pause && i === 8) await page.waitForTimeout(300);
      assert.ok(await visible(), label + " toolbar remains visible throughout the pointer path");
    }
    assert.equal(await page.evaluate(({x,y}) => document.elementFromPoint(x,y)?.closest("button")?.getAttribute("aria-label"), end), label);
  };
  await page.getByRole("button", { name: "正文显示" }).click();
  const slider = page.getByRole("slider", { name: "图片预览限高" });
  await slider.press("Home");
  for (let i = 5; i < 33; i++) await slider.press("ArrowRight");
  await page.getByRole("button", { name: "完成" }).click();
  await pane.evaluate(el => { el.style.height = "600px"; });
  await page.waitForFunction(() => Math.abs(document.querySelector('img[alt="竖图"]').getBoundingClientRect().width - 30.33) < .2);
  await picture.scrollIntoViewIfNeeded();
  const original = await width();
  await travel("缩小显示尺寸", true);
  // M35: an unsized picture can be enlarged beyond its default up to its own pixels or the editor width.
  assert.ok(await control("放大显示尺寸").isEnabled(), "plus can enlarge an unsized portrait");
  await page.mouse.down(); await page.mouse.up();
  assert.ok(await width() < original - 4, "minus shrinks a 30 px portrait");
  assert.match(await readBody(), /tr-width=24/);
  const reduced = await width();
  await travel("放大显示尺寸");
  await page.mouse.down(); await page.mouse.up();
  assert.match(await readBody(), /tr-width=30"/);
  assert.ok(Math.abs(await width() - 30) < .2, "plus shows the stored width without a height bound");
  assert.ok(await control("放大显示尺寸").isEnabled(), "plus continues towards the picture's 200 pixels");
  await travel("恢复图片默认尺寸");
  await page.mouse.down(); await page.mouse.up();
  assert.doesNotMatch(await readBody(), /tr-width=/);
  await travel("编辑图片 Markdown");
  await page.mouse.down(); await page.mouse.up();
  assert.ok(await page.evaluate(() => {
    const view = window.resourceProbe.view(), line = view.state.doc.lineAt(view.state.selection.main.head);
    return line.text.includes("![竖图]") && line.to === view.state.selection.main.head;
  }));
  await page.evaluate(() => window.resourceProbe.view().dispatch({ selection: { anchor: 0 } }));
  await figure.focus(); await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "缩小显示尺寸");
  await page.keyboard.press("Enter"); assert.ok(await width() < original);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "缩小显示尺寸");
  await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
  assert.ok(Math.abs(await width() - 30) < .2);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "放大显示尺寸");
  await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
  assert.doesNotMatch(await readBody(), /tr-width=/);
  assert.ok(Math.abs(await width() - original) < .2, "restore returns to the default size");
  await page.evaluate(() => window.resourceProbe.view().focus());
  // An embedded editor can be much narrower than its window. Put the tiny
  // portrait at both edges of the same short, right-aligned scroll pane.
  await pane.evaluate(el => { el.style.width = "104px"; el.style.height = "120px"; el.style.marginLeft = "auto"; });
  await page.waitForFunction(() => document.querySelector('img[alt="竖图"]').clientWidth < 6);
  const edges = [];
  for (const edge of ["bottom", "top"]) {
    await picture.evaluate(async (img, edge) => {
      const host = img.closest("[data-editor-viewport]"), pane = host.getBoundingClientRect(), box = img.getBoundingClientRect();
      host.scrollTop += edge === "bottom" ? box.bottom - pane.bottom + 2 : box.top - pane.top - 2;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, edge);
    const rect = await picture.boundingBox();
    await page.mouse.move(rect.x - 20, rect.y + rect.height / 2);
    await page.mouse.move(rect.x + 12, rect.y + rect.height / 2);
    assert.ok(await visible(), "the narrow image has a usable hit target outside its pixels");
    await travel("编辑图片 Markdown", true);
    edges.push({edge, imageWidth: await width(), toolbar: await figure.locator("figcaption").boundingBox()});
    await page.screenshot({ path: output + "/narrow-tools-" + edge + ".png" });
  }
  return { original, reduced, edges };
}
