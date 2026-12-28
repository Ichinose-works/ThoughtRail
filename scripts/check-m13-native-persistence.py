"""Read-only native acceptance snapshot; never mutates a library."""
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

vault = Path(sys.argv[1]).resolve()
destination = Path(sys.argv[2])
with sqlite3.connect((vault / "vault.sqlite3").as_uri() + "?mode=ro", uri=True) as connection:
    connection.row_factory = sqlite3.Row
    documents = [dict(row) for row in connection.execute(
        "SELECT id,title,body,folder_id,status,draft_closed,draft_visible FROM documents ORDER BY id"
    )]
    resources = [dict(row) for row in connection.execute(
        "SELECT id,relative_path,sha256,size_bytes FROM file_snapshots ORDER BY id"
    )]
    for resource in resources:
        data = (vault / resource["relative_path"]).read_bytes()
        assert len(data) == resource["size_bytes"]
        assert hashlib.sha256(data).hexdigest() == resource["sha256"]
    result = {"documents": documents, "fileSnapshots": resources}
if len(sys.argv) > 3:
    before = json.loads(Path(sys.argv[3]).read_text(encoding="utf-8"))
    # Successful close deliberately finishes draft sessions; content/resources must be unchanged.
    stable = lambda rows: [{k: v for k, v in row.items() if k != "draft_closed"} for row in rows]
    assert stable(before["documents"]) == stable(documents), "Document data changed across restart"
    assert before["fileSnapshots"] == resources, "File snapshots changed across restart"
destination.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"PASS: {len(documents)} documents, {len(resources)} verified file snapshots")
