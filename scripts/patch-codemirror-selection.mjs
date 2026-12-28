import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// rectanglesForRange measures DOM rectangles in screen coordinates, but
// elementAtHeight expects an offset from documentTop. With a toolbar or a
// scrolled outer view, a block widget elsewhere can split a plain text selection.
const dist = dirname(createRequire(import.meta.url).resolve('@codemirror/view'));
const original = 'view.elementAtHeight((top.bottom + bottom.top) / 2)';
const corrected = 'view.elementAtHeight((top.bottom + bottom.top) / 2 - view.documentTop)';

for (const name of ['index.js', 'index.cjs']) {
  const path = join(dist, name);
  const source = await readFile(path, 'utf8');
  if (source.includes(corrected)) continue;
  if (source.split(original).length !== 2) {
    throw new Error(`Review the CodeMirror selection coordinate fix for ${path}`);
  }
  await writeFile(path, source.replace(original, corrected));
}
