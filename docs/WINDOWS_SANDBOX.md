# 可选的 Windows 沙盒

真实输入法、焦点和跨窗口操作需要独占测试桌面。构建、常规 CI 和[宿主回归](REUSABLE_TESTS.md#宿主回归脚本)不依赖沙盒。以下命令使用 Windows x64、装有 `wsb.exe` 的 Windows Sandbox、PowerShell 7、Node.js 26 和项目的开发构建依赖。只带入测试构建和合成样本。

## 从干净工作树开始

在目标检出根目录逐条运行。前一步失败就先处理失败，不要沿用旧构建回执。

```powershell
git status --short --branch
git rev-parse HEAD
npm ci
pwsh -File scripts/build-dev.ps1
pwsh -File scripts/sandbox-session.ps1 Status
```

- `closed` 时运行 `pwsh -File scripts/prepare-sandbox.ps1`。它只新建沙盒，把两份签名通过的安装包只读共享给来宾，在来宾内准备运行库并设定微软拼音。安装可能需要几分钟。
- 首次准备需把微软的 [VC++ x64](https://aka.ms/vs/17/release/vc_redist.x64.exe) 和 [WebView2 Evergreen x64 离线包](https://go.microsoft.com/fwlink/p/?LinkId=2124701) 放到 `$env:LOCALAPPDATA\ThoughtRailQA\runtimes`，或用 `-RuntimeDir` 指定目录。文件名为 `vc_redist.x64.exe` 和 `MicrosoftEdgeWebView2RuntimeInstallerX64.exe`。只需准备一次，可跨工作树复用。
- `owned-running` 表示当前检出登记的沙盒仍在。确认无人占用且已准备好时可用 `pwsh -File scripts/sandbox-session.ps1 Open` 重连。仅运行 Open 不会安装依赖。准备失败时退出码 10、11 分别表示缺少 VC++、WebView2，12、13 表示来宾用户或输入法不符。
- `unrelated-or-unknown` 时保留现场，不共享、接管或停止。不同工作树的所有权记录相互独立。

## 微软拼音取消替换

保持来宾桌面连接，运行期间不要操作它。确认当前提交和开发版构建回执后执行。

```powershell
$build = Get-Content -Raw src-tauri/target/dev-build.json | ConvertFrom-Json
pwsh -File scripts/test-sandbox-session-recovery.ps1 -ExpectedSha256 $build.sha256 -Ime
```

在单篇、专注和一图流中反选 M37「摘录剪切练习」里的「渡船」。输入 `n → ni → n → 清空` 时，原文和选区应一直保留，拼音与候选窗显示在选区旁，确认候选后才替换。再查重输、上屏、撤销重做和普通退格。专注直接重输，另两种视图检查选区方向。单篇还会在组字停顿 1.5 秒后核对库内原文，取消后应能一次撤回上一笔（`undoSteps` 为 1）。

最后把第二段收进侧稿，光标停在隐藏处旁边组字，先取消再上屏，核对隐藏的段落没有变。再到侧稿那一段的末尾组字上屏，核对原文跟着改。

每个视图最后再做一次取消，直接关窗，中间不再编辑。脚本先核对关闭后的库正文，再重开核对库与界面。选区检查发生在取消组字时。若要验证重开后的选区，需在点击编辑器前另行检查。组字过程中断或崩溃后的恢复也需另测。

查看终端提示的本批 `evidence/result.json` 和候选截图。新沙盒用微软拼音默认词频，`ni` 的首选应是「你」。对照 `*-again.png` 和 `*-commit.png`，区分候选排序与上屏错误。缺候选、焦点或隔离条件时记为未验。来宾任务栏显示「简体」时可能仍是美式键盘，在布局菜单里选「微软拼音」。遇到首次使用提示只在来宾内处理，确认可用微软拼音打出候选后重跑。没有沙盒时可在独占测试桌面用独立开发库手工复验，不能在日常桌面运行来宾脚本。

## 会话恢复

准备好沙盒和同一开发构建后，省略 `-Ime`。独立场景依次执行。核对三扇窗口的坐标、正常重开和模拟显示器已移除后的恢复情况。

```powershell
$build = Get-Content -Raw src-tauri/target/dev-build.json | ConvertFrom-Json
pwsh -File scripts/test-sandbox-session-recovery.ps1 -ExpectedSha256 $build.sha256
```

## 收尾

核对本批 `status`、程序 SHA256、实际检出的提交和测试条件。截图与日志留在本机。只在确认本次新建、无人共用、证据已取回的情况下，核对 `Status` 为 `owned-running` 且 ID 与启动时一致后执行 `wsb.exe stop --id <本次ID> --raw`。关闭会丢弃来宾桌面，宿主的测试回执保留在 `.local/sandbox/batches/`。
