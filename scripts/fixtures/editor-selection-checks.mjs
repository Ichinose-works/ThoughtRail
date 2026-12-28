import assert from 'node:assert/strict';

async function loadBody(page, frames, mode, body) {
  await page.evaluate(({ mode, body }) => window.searchProbe.syntax(mode, body), { mode, body });
  await page.waitForFunction(body => window.searchProbe.view()?.state.doc.toString() === body, body);
  await frames();
}

export async function checkHeadingEndsHiddenParagraph(page, frames, mode) {
  const first = 'U~~审查~~', heading = '### 建议亲手试的三件事', source = `${first}\n${heading}`;
  const content = page.locator('.cm-content').first();
  async function read() {
    await frames();
    return page.evaluate(() => {
      const view = window.searchProbe.view(), lines = [...view.contentDOM.querySelectorAll('.cm-line')];
      const strike = lines[0].querySelector('.tr-strike');
      return {first: lines[0].textContent, strike: strike && getComputedStyle(strike).textDecorationLine,
        headingLevel3: lines[1].classList.contains('tr-heading-3'), source: view.state.doc.toString(), head: view.state.selection.main.head};
    });
  }
  await loadBody(page, frames, mode, '');
  await content.locator('.cm-line').first().click();
  await page.keyboard.insertText(first);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(heading);
  const atEnd = await read();
  assert.deepEqual(atEnd, {first:'审查', strike:'line-through', headingLevel3:true, source, head:source.length}, mode + ' heading end');
  await page.keyboard.press('Home');
  assert.equal((await read()).first, '审查', mode + ' heading start');
  await page.keyboard.press('ArrowLeft');
  assert.equal((await read()).first, first, mode + ' entering the preceding paragraph');
  await page.keyboard.press('ArrowRight');
  assert.equal((await read()).first, '审查', mode + ' returning to heading');

  // Change the heading into a plain continuation, then restore it by undo.
  await page.keyboard.down('Shift');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  await page.keyboard.press('Backspace');
  const continuation = await read();
  assert.equal(continuation.first, '审查', mode + ' ordinary continuation keeps first line hidden');
  assert.equal(continuation.headingLevel3, false);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('End');
  assert.deepEqual(await read(), atEnd, mode + ' restoring the heading restores the boundary');

  await page.keyboard.press('Enter');
  await page.keyboard.insertText('后文 **保留**');
  await page.keyboard.press('ArrowUp');
  assert.equal((await read()).first, '审查', mode + ' later prose is outside the marked paragraph');
  assert.equal(await content.locator('.cm-line').nth(2).textContent(), '后文 **保留**');
  await loadBody(page, frames, mode, first + '\n```\n### 注释里的字面标题\n```\n**续行**');
  const commentLine = content.locator('.cm-line').nth(2);
  await commentLine.click();
  assert.equal(await commentLine.evaluate(line => line.classList.contains('tr-heading')), false);
  assert.equal(await content.locator('.cm-line').nth(4).textContent(), '续行', mode + ' a literal heading in a comment does not end the paragraph');
  return {visibleOnHeading:atEnd.first, strike:atEnd.strike, headingLevel3:atEnd.headingLevel3,
    caretAtHeadingEnd:atEnd.head, sourceLength:source.length, ordinaryContinuation:continuation.first, undo:true, literalInComment:true};
}

export async function checkItalicComments(page, frames, mode) {
  const lines = ['*```中文与かな```* 普通', '```*反序かな*```', 'U*```隐藏かな```*', '', '*普通斜体*'];
  const body = lines.join('\n');
  await loadBody(page, frames, mode, body);
  await page.evaluate(() => {
    const view = window.searchProbe.view();
    view.dispatch({selection: {anchor: view.state.doc.length}});
    view.focus();
  });
  await frames();
  const colors = await page.evaluate(() => {
    const editor = window.searchProbe.view().contentDOM;
    return [...editor.querySelectorAll('.cm-line')].map(line => ({
      text: line.textContent,
      body: getComputedStyle(editor).color,
      comment: line.querySelector('.tr-comment') && getComputedStyle(line.querySelector('.tr-comment')).color,
      glyphs: [...line.querySelectorAll('.tr-emphasis-glyph')].map(glyph => ({
        color: getComputedStyle(glyph.firstElementChild ?? glyph).color,
        transform: getComputedStyle(glyph).transform,
      }))
    }));
  });
  assert.deepEqual(colors.map(row => row.text), [lines[0], lines[1], '```隐藏かな```', '', lines[4]]);
  for (const row of colors.filter(row => row.glyphs.length)) {
    if (row.comment) assert.notEqual(row.comment, row.body, `${mode} green comment must differ from body ink`);
    for (const glyph of row.glyphs) {
      assert.equal(glyph.color, row.comment ?? row.body, `${mode} italic glyph color in ${row.text}`);
      assert.notEqual(glyph.transform, 'none', `${mode} CJK italic shape in ${row.text}`);
    }
  }
  await page.evaluate(() => {
    const view = window.searchProbe.view();
    view.dispatch({selection: {anchor: view.state.doc.line(3).from + 5}});
  });
  await frames();
  assert.equal(await page.locator('.cm-content .cm-line').nth(2).textContent(), lines[2]);
  await page.keyboard.insertText('添');
  await page.keyboard.press('Control+z');
  assert.equal(await page.evaluate(() => window.searchProbe.view().state.doc.toString()), body);
  return colors.filter(row => row.glyphs.length).map(row => ({text: row.text, color: row.glyphs[0].color}));
}

async function selectText(page, frames, from, to, reverse, input) {
  const anchor = reverse ? to : from, head = reverse ? from : to;
  const points = await page.evaluate(({anchor, head}) => {
    const view = window.searchProbe.view();
    view.focus();
    view.dispatch({selection: {anchor}});
    return [anchor, head].map(pos => {
      const rect = view.coordsAtPos(pos);
      return {x: rect.left + 0.25, y: (rect.top + rect.bottom) / 2};
    });
  }, {anchor, head});
  if (input === 'pointer') {
    await page.mouse.move(points[0].x, points[0].y);
    await page.mouse.down();
    await page.mouse.move(points[1].x, points[1].y, {steps: 5});
    await page.mouse.up();
  } else {
    await page.keyboard.down('Shift');
    for (let i = from; i < to; i++) await page.keyboard.press(reverse ? 'ArrowLeft' : 'ArrowRight');
    await page.keyboard.up('Shift');
  }
  await frames();
  const result = await page.evaluate(() => {
    const view = window.searchProbe.view(), selection = view.state.selection.main;
    // Exercise the editor's real copy handler without writing to the system clipboard.
    const data = new DataTransfer();
    view.contentDOM.dispatchEvent(new ClipboardEvent('copy', {bubbles: true, cancelable: true, clipboardData: data}));
    const rects = [...view.dom.querySelectorAll('.cm-selectionBackground')].map(el => el.getBoundingClientRect());
    const bands = [...new Map(rects.map(r => [r.top, {top:r.top, bottom:r.bottom}])).values()].sort((a,b) => a.top-b.top);
    return {anchor: selection.anchor, head: selection.head, copied: data.getData('text/plain').replace(/\r\n/g, '\n'),
      nativeText: getSelection().toString(), bands: bands.length, documentTop: view.documentTop,
      gap: Math.max(0, ...bands.slice(1).map((band, index) => band.top - bands[index].bottom))};
  });
  assert.deepEqual([result.anchor, result.head], [anchor, head], `${input} ${reverse ? 'backward' : 'forward'}`);
  return result;
}

export async function checkMultilineSelections(page, frames, mode) {
  const cases = [
    {key: 'plain', paragraph: '正文记录文章', tail: '末段'},
    {key: 'later-rules', paragraph: '正文记录文章', tail: Array(16).fill('---').join('\n')},
    {key: 'soft-wrap', paragraph: '换行文字'.repeat(22), tail: '末段'},
    {key: 'scrolled', paragraph: '滚动后的选区', prefix: '前置行\n'.repeat(36), tail: Array(16).fill('---').join('\n')},
  ];
  const results = [];
  for (const {key, paragraph, prefix = '', tail} of cases) {
    const before = prefix + '起点\n', selected = '\n' + paragraph;
    const from = before.length, to = from + selected.length;
    await loadBody(page, frames, mode, before + selected + '\n' + tail);
    await page.evaluate(({from, mode}) => {
      const view = window.searchProbe.view();
      const scroll = view.dom.closest(mode === 'flow' ? '.flow-scroll' : '.single-view');
      scroll.scrollTop += view.coordsAtPos(from).top - scroll.getBoundingClientRect().top - 140;
    }, {from, mode});
    await frames();
    for (const input of key === 'soft-wrap' || key === 'scrolled' ? ['pointer'] : ['pointer', 'keyboard']) {
      for (const reverse of [false, true]) {
        const reading = await selectText(page, frames, from, to, reverse, input);
        const label = `${mode} ${key} ${input} ${reverse ? 'backward' : 'forward'}`;
        assert.equal(reading.copied, selected, label + ' clipboard');
        assert.equal(reading.nativeText, selected, label + ' native selection');
        assert.ok(reading.bands >= 2, label + ' spans multiple rows');
        assert.ok(reading.gap <= 1, `${label} has ${reading.gap}px between selected text lines`);
        if (key === 'scrolled') assert.ok(reading.documentTop < 0, label + ' scrolled above viewport');
        if (key === 'soft-wrap') assert.ok(reading.bands > 2, label + ' includes soft-wrapped rows');
        results.push({key, input, reverse, bands:reading.bands, gap:reading.gap});
      }
    }
    // Leaving and returning to the editor must preserve the actual oriented selection.
    await page.evaluate(() => window.searchProbe.view().contentDOM.blur());
    await frames();
    assert.deepEqual(await page.evaluate(() => {
      const editor = window.searchProbe.view(), selection = editor.state.selection.main;
      return [editor.hasFocus, selection.anchor, selection.head];
    }), [false, to, from]);
    await page.evaluate(() => window.searchProbe.view().focus());
    await frames();
    assert.equal(await page.evaluate(() => getSelection().toString()), selected);
  }
  return results;
}
