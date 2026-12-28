# 可选的 Windows 沙盒

如需测试真实焦点、输入法或跨窗口剪贴板，且环境具备 Windows Sandbox 和新版 `wsb.exe`，可以让样本与日常使用的桌面隔离。常规构建和测试无需启用此功能。

1. 先运行 `pwsh -File scripts/sandbox-session.ps1 Status` 检查环境。遇到未知实例保留现场，不猜测归属。
2. 只有在希望启动隔离会话时才执行 `pwsh -File scripts/sandbox-session.ps1 Open`。仅带入测试构建与合成样本。不要映射个人资料、密钥或正式库。
3. 复验同一组动作，记录实际运行的构建和输入法。关掉沙盒前将需要的测试结果保存到本机受控目录。请勿公开桌面录像或含私人信息的截图。

另见[不需要沙盒的原生回归](REUSABLE_TESTS.md#宿主回归脚本)。

## 微软拼音取消替换

只在专用空白沙盒中运行。先确认沙盒内有 VC++ 运行库和 WebView2 Runtime，默认输入法明确设为微软拼音。在沙盒记事本试打 `ni`，看到候选后退格清空，关掉首次使用提示和记事本。保持沙盒桌面连接，测试期间不要操作它。宿主使用支持 `node:sqlite` 的 Node.js，在目标检出根目录运行以下命令。

```powershell
pwsh -File scripts/build-dev.ps1
# 构建成功后，核对所在提交与构建回执
$build = Get-Content -Raw src-tauri/target/dev-build.json | ConvertFrom-Json
pwsh -File scripts/test-sandbox-session-recovery.ps1 -ExpectedSha256 $build.sha256 -Ime
```

在单篇、快速记录和一图流中反选 M37「摘录剪切练习」里的「渡船」，核对行内 `ni → n → 清空`、候选窗退出、原文及反选保留，再查重输、上屏、撤销重做、普通退格和保存重开。结果在本批 `evidence/result.json`，对照同目录候选截图、程序摘要和实际提交。单篇的 `undoSteps` 单独记录取消后撤回上一笔所需次数。缺候选、焦点或隔离条件时记为未验。没有沙盒时，可在独占测试桌面用独立开发库手工复验，不在日常桌面运行来宾脚本。
