"""Preserve the existing rich M18 synthetic library as the reusable developer fixture.

Idempotent: never replaces a prepared fixture or modifies the original M18 library.
"""
from pathlib import Path
import json
import shutil
import sqlite3

workspace = Path(__file__).resolve().parent.parent
source = workspace / "src-tauri/target/m18-evidence/native-fixture"
destination = workspace / ".local/acceptance"
name = "M18 资源与一图流.idea-vault"
target = destination / name
if target.exists():
    if not (destination / "fixture.json").is_file():
        raise SystemExit("已有目标但缺少夹具标识；保留现场，不自动覆盖。")
else:
    if not (source / name / "vault.sqlite3").is_file():
        raise SystemExit("未找到原 M18 合成库；不使用正式库代替。")
    destination.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source / name, target, ignore=shutil.ignore_patterns("vault.sqlite3*", "backups"))
    with sqlite3.connect((source / name / "vault.sqlite3").as_uri() + "?mode=ro", uri=True) as original:
        with sqlite3.connect(target / "vault.sqlite3") as clone:
            original.backup(clone)
    for original in source.iterdir():
        if original.is_file() and original.name != "fixture.json":
            shutil.copy2(original, destination / original.name)
    with sqlite3.connect(target / "vault.sqlite3") as clone:
        for identifier, filename in clone.execute("SELECT id,source_path FROM file_snapshots").fetchall():
            old = Path(filename)
            if old.parent.resolve() == source.resolve():
                clone.execute("UPDATE file_snapshots SET source_path=?1 WHERE id=?2", (str(destination / old.name), identifier))
        assert clone.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert not clone.execute("PRAGMA foreign_key_check").fetchall()
        count = clone.execute("SELECT count(*) FROM documents").fetchone()[0]
    (destination / "fixture.json").write_text(json.dumps({"synthetic": True, "source": str(source), "vault": str(target), "initialDocumentCount": count}, ensure_ascii=False, indent=2), encoding="utf-8")
print(target)
