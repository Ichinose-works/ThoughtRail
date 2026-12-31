<p align="center"><img src="src-tauri/icons/128x128.png" width="80" height="80" alt=""></p>
<h1 align="center">ThoughtRail</h1>
<p align="center">先记下来，稍后再整理。面向 Windows 的本地写作与想法库。</p>
<p align="center"><a href="README.en.md">English</a> · <a href="#下载与安装">下载与安装</a> · <a href="CHANGELOG.md">版本变化</a> · <a href="docs/REUSABLE_TESTS.md">运行测试</a> · <a href="LICENSE">MIT</a></p>

写到一半突然有了别的想法，可以先写一篇没有标题的短稿。回看时用目录、标签和搜索找回它，再把几篇笔记放到一起，摘出片段组成侧稿。

- **记录**　单篇编辑、一图流（连续阅读）和专注，支持多窗口、图片、Markdown 与自动保存。
- **整理**　把资料放进文件夹或总集，把暂时不用的段落收进侧稿。正文里只是隐藏，位置不变，随时可以放回。
- **回看**　搜索正文、查看历史，按需使用 AI 拟题和语义搜索。外部工具也能通过[本地整理接口](docs/EXTERNAL_AGENT.md)调整目录。

## 下载与安装

1. 打开 [Releases](https://github.com/Ichinose-works/ThoughtRail/releases)，在最新版本下面的 Assets 里下载 `ThoughtRail_版本号_x64-setup.exe`。需要 64 位 Windows，在 Windows 11 上测试过。
2. 双击安装。只装给当前用户，不需要管理员权限。电脑缺少微软 WebView2 时，安装程序会联网下载。
3. 打开就能写。第一次运行会在「文档\ThoughtRail」里建一个默认想法库。想放到别处，按 Ctrl+K 找「切换想法库…」，可以新建，也可以打开已有的。

**安装包没有代码签名。** 下载或运行时，Windows 可能提示「Windows 已保护你的电脑」。确认文件来自上面的页面后，点「更多信息」，再点「仍要运行」。想核对文件，可以在 PowerShell 里运行 `Get-FileHash 文件路径`，和同页 `.sha256` 文件里的值比对。

**从旧版升级。** 先关掉 ThoughtRail，把整个想法库文件夹复制一份，再运行新的安装程序，它会装在原来的位置。升级后不要再用旧版本打开同一个库。

**恢复备份。** 程序里可以检验备份，但没有一键恢复，要手动换文件。先关掉所有 ThoughtRail 窗口，再选一种：

- **用复制的整个文件夹**：把现在的想法库文件夹改名，再把复制的那份放回原来的位置，用原来的名字。两份同时放着，程序会拒绝打开第二份。
- **用程序自己的备份**：先把整个想法库文件夹复制一份以防万一。在想法库的 `backups` 文件夹里找到要用的 `.sqlite3` 文件，复制出来替换想法库里的 `vault.sqlite3`。旁边如有 `vault.sqlite3-wal` 和 `vault.sqlite3-shm`，一并删掉。

卸载不会删除想法库文件夹。

## 从源码运行开发版

用于参与开发，建议使用合成的「渡口」样本。准备 Git、Node.js 与 npm、Rust stable MSVC、Visual Studio C++ 生成工具和 WebView2。参见 [Tauri 的 Windows 环境说明](https://v2.tauri.app/start/prerequisites/#windows)。

在 PowerShell 7 中运行以下命令。首次编译会下载依赖。

```powershell
git clone https://github.com/Ichinose-works/ThoughtRail.git
Set-Location ThoughtRail
npm ci
pwsh -File scripts/build-dev.ps1
pwsh -File scripts/launch-dev.ps1
```

窗口标题应显示「ThoughtRail 开发版」。在「开发批次」中打开 M37 的「摘录剪切练习」，选一段文字收进侧稿，在侧稿里改几个字，再点「放回正文」。改过的文字应回到原来的位置。

启动脚本会在 `.local/` 中创建或更新可重建的样本库。**请勿在这里保存自己的文稿。** 如果这台电脑已安装正式版，请先阅读[开发环境与数据说明](docs/REUSABLE_TESTS.md#人工验收库)。仅运行 `npm run dev` 会启动网页前端，桌面文件和窗口功能需要 Tauri。

## 数据与反馈

文稿保存在本地想法库中。启用外部 AI 服务时，请先核对所选服务和发送范围。程序会定期在库内自动备份，也可以在「设置 › 想法库与备份」里立即备份。为防硬盘损坏，请另外把整个想法库文件夹复制到别处。

[提交问题](https://github.com/Ichinose-works/ThoughtRail/issues)时，请写明系统版本、ThoughtRail 版本、复现步骤、预期与实际结果。可以用「记下刚才的问题」定位故障。先检查导出内容，避免上传私人文稿、库文件、密钥、完整日志或未遮盖的截图。

## 开发

前端使用 React、TypeScript 和 CodeMirror，桌面端使用 Tauri 2、Rust 和 SQLite。见[开发入口](AGENTS.md)、[测试与样本](docs/REUSABLE_TESTS.md)和[当前状态](docs/MAINTENANCE_PROGRESS.md)。

## 许可

ThoughtRail 自有代码采用 [MIT](LICENSE)。随源码分发的 [libsqlite3-sys](src-tauri/vendor/libsqlite3-sys/LICENSE) 与 [SQLCipher](src-tauri/vendor/libsqlite3-sys/sqlcipher/LICENSE) 保留各自许可。安装器模板和 CodeMirror 补丁见[第三方声明](THIRD_PARTY_NOTICES.md)。仓库包含一处 [SQLite 在 Windows 上的路径修正](src-tauri/vendor/README.md)。
