import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [root, output] = process.argv.slice(2);
if (!root || !output) throw new Error('Expected isolated library path and evidence path');
const db = new DatabaseSync(path.join(root, 'vault.sqlite3'), { readOnly: true });
const documents = db.prepare(`SELECT id, title, body, folder_id, status, blank_draft_number,
  blank_draft_recyclable, draft_visible, draft_closed, draft_session FROM documents ORDER BY sequence`).all()
  .map(({ body, ...doc }) => ({ ...doc, bodyLength: body.length, bodyHash: createHash('sha256').update(body).digest('hex') }));
const result = {
  manifest: JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')),
  integrity: db.prepare('PRAGMA integrity_check').all(), documents,
  testBodies: db.prepare('SELECT id, body FROM documents WHERE blank_draft_number > 6').all(),
  histories: db.prepare('SELECT document_id, COUNT(*) AS count FROM revisions GROUP BY document_id').all(),
  maintenance: db.prepare('SELECT * FROM embedding_index_maintenance').get(),
  jobs: db.prepare('SELECT id, document_id, kind, status, attempt_count FROM ai_jobs').all(),
  candidates: db.prepare('SELECT id, document_id, status, ai_job_id FROM polish_candidates').all()
};
db.close();
writeFileSync(output, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ documents: documents.filter(doc => doc.blank_draft_number > 6), integrity: result.integrity }, null, 2));
