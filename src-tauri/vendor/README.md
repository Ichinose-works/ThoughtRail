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

# wry 输入法焦点修正

`wry` 来自 crates.io 0.55.1（原 crate checksum：
`186f9871daa55fd9c016578b810d149de58367113db7fb72b462d2323ce19514`），是 Tauri 2.11.5 使用的版本。
未带入示例、更新记录和仓库配置，其余文件与原包一致。唯一改动见 [wry-ime-focus.patch](wry-ime-focus.patch)：

- 窗口激活时不再当场把焦点交给网页，等激活结束后再交。原来的时机会让 Windows 输入法框架随后换掉输入目标，
  同一应用的窗口之间来回切换时，每隔一次候选窗就跑到主屏左上角，正文也收不到拼音。
  移植自 [wry PR #1924](https://github.com/tauri-apps/wry/pull/1924)，截至 2026-12-30 未合入，0.58.3 也没有。
  另加了一处判断：网页已销毁时忽略迟到的消息。
- 开始拖动窗口时不再重新设置焦点，随 [wry PR #1910](https://github.com/tauri-apps/wry/pull/1910)（已随 0.57.2 发布）。

代价：点标题栏激活窗口时，松开鼠标后光标才回到正文。

升级 Tauri 时先看 #1924 是否合入。合入后移除这份副本，再用微软拼音在两扇窗口之间用 Alt+Tab 来回切换，
每次都打字，确认候选窗始终跟着光标。
