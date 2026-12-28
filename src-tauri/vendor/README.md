# SQLite Windows 路径修正

`libsqlite3-sys` 来自 crates.io 0.38.2（原 crate checksum：
`f1d20bef17f513b9b3004532233187769cd072d790971f4e4da0e346eb6401e8`）。
保留上游许可及构建设置；没有升级 rusqlite，也没有更改 SQL、WAL/FULL 或 SQLite 数据格式。

唯一行为差异是 `sqlite3/sqlite3.c` 的 `winIsUNCPath`：移植 SQLite 已发布
3.53.3 中排除 `\\?\C:\…` 本地盘符路径的判断，保留真正 UNC 与测试覆盖开关。
来源：[SQLite 3.53.3 os_win.c](https://github.com/sqlite/sqlite/blob/version-3.53.3/src/os_win.c#L3975)。
SQLite 报告的版本仍为 3.53.2；此应用构建包含上述修正，不能只按版本字符串推断是否修复。

在 Windows 本地路径测试中，原始依赖在
12 线程、独立小库、规范本地路径的并发打开/读取中可复现约 10 秒后 SQLITE_PROTOCOL；
普通盘符路径同样测试没有报错。保留原路径而修正识别，避免通过截掉前缀破坏长路径或库身份。

截至 2026-10-07，crates.io 最新绑定仍为 0.38.2，尚未携带该修正，故使用本地 patch。
将来绑定自带该上游判断后，先运行 `cargo run --release --example wal_connection_probe`
及规范路径读写/备份回归，再移除本地 patch。不要仅为消除 vendor 而退回有缺陷版本。
