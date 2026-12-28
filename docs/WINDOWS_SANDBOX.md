# 可选的 Windows 沙盒

如需测试真实焦点、输入法或跨窗口剪贴板，且环境具备 Windows Sandbox 和新版 `wsb.exe`，可以让样本与日常使用的桌面隔离。常规构建和测试无需启用此功能。

1. 先运行 `pwsh -File scripts/sandbox-session.ps1 Status` 检查环境。遇到未知实例保留现场，不猜测归属。
2. 只有在希望启动隔离会话时才执行 `pwsh -File scripts/sandbox-session.ps1 Open`。仅带入测试构建与合成样本。不要映射个人资料、密钥或正式库。
3. 复验同一组动作，记录实际运行的构建和输入法。关掉沙盒前将需要的测试结果保存到本机受控目录。请勿公开桌面录像或含私人信息的截图。

另见[不需要沙盒的原生回归](REUSABLE_TESTS.md#宿主回归脚本)。
