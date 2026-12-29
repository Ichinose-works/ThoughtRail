<p align="center"><img src="src-tauri/icons/128x128.png" width="80" height="80" alt=""></p>
<h1 align="center">ThoughtRail</h1>
<p align="center">先记下来，稍后再整理。面向 Windows 的本地写作与想法库。</p>
<p align="center"><a href="#试用开发版">试用开发版</a> · <a href="CHANGELOG.md">版本变化</a> · <a href="docs/REUSABLE_TESTS.md">运行测试</a> · <a href="LICENSE">MIT</a></p>

写到一半突然有了别的想法，可以先写一篇没有标题的短稿。回看时用目录、标签和搜索找回它，再把几篇笔记放到一起，摘出片段组成侧稿。

- **记录**　单篇编辑、一图流（连续阅读）和专注，支持多窗口、图片、Markdown 与自动保存。
- **整理**　把资料放进文件夹或总集，通过多段选区摘录文字。需要保留原文时，右键选「复制到《…》」。默认摘录快捷键会把选区移过去。
- **回看**　搜索正文、查看历史，按需使用 AI 拟题和语义搜索。外部工具也能通过[本地整理接口](docs/EXTERNAL_AGENT.md)调整目录。

## 试用开发版

当前提供源码。建议先在 Windows x64 上使用合成的「渡口」样本。准备 Git、Node.js 与 npm、Rust stable MSVC、Visual Studio C++ 生成工具和 WebView2。参见 [Tauri 的 Windows 环境说明](https://v2.tauri.app/start/prerequisites/#windows)。

在 PowerShell 7 中运行以下命令。首次编译会下载依赖。

```powershell
git clone https://github.com/Ichinose-works/ThoughtRail.git
Set-Location ThoughtRail
npm ci
pwsh -File scripts/build-dev.ps1
pwsh -File scripts/launch-dev.ps1
```

窗口标题应显示「ThoughtRail 开发版」。在「开发批次」中打开 M37 的「摘录剪切练习」，选一段文字摘录到侧稿，再回到正文撤销。没有改过侧稿时，两边应一起恢复。

启动脚本会在 `.local/` 中创建或更新可重建的样本库。**请勿在这里保存自己的文稿。** 如果这台电脑已安装正式版，请先阅读[开发环境与数据说明](docs/REUSABLE_TESTS.md#人工验收库)。仅运行 `npm run dev` 会启动网页前端，桌面文件和窗口功能需要 Tauri。

## 数据与反馈

文稿保存在本地想法库中。启用外部 AI 服务时，请先核对所选服务和发送范围。试用新版本前请备份自己的库，不要用旧版本打开已经升级的库。

[提交问题](https://github.com/Ichinose-works/ThoughtRail/issues)时，请写明系统版本、源码版本、复现步骤、预期与实际结果。可以用「记下刚才的问题」定位故障。先检查导出内容，避免上传私人文稿、库文件、密钥、完整日志或未遮盖的截图。

## 开发

前端使用 React、TypeScript 和 CodeMirror，桌面端使用 Tauri 2、Rust 和 SQLite。见[开发入口](AGENTS.md)、[测试与样本](docs/REUSABLE_TESTS.md)和[当前状态](docs/MAINTENANCE_PROGRESS.md)。

## 许可

ThoughtRail 自有代码采用 [MIT](LICENSE)。随源码分发的 [libsqlite3-sys](src-tauri/vendor/libsqlite3-sys/LICENSE) 与 [SQLCipher](src-tauri/vendor/libsqlite3-sys/sqlcipher/LICENSE) 保留各自许可。安装器模板和 CodeMirror 补丁见[第三方声明](THIRD_PARTY_NOTICES.md)。仓库包含一处 [SQLite 在 Windows 上的路径修正](src-tauri/vendor/README.md)。
