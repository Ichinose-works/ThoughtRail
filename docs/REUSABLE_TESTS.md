# 在 Windows 上验证 ThoughtRail

## 自动检查

从仓库根目录运行。PowerShell 7 示例中的 Node 参数只作用于测试，避免 Node 26 的存储接口覆盖 jsdom 的窗口存储。

```powershell
npm ci
npm run build
pwsh -NoProfile -Command { $env:NODE_OPTIONS='--no-experimental-webstorage'; npm.cmd test -- --maxWorkers=4; exit $LASTEXITCODE }
cargo test --locked --manifest-path src-tauri/Cargo.toml --features manual-acceptance
```

新环境若未安装 Rust 的 MSVC 工具链，请先按 [Windows 依赖说明](https://v2.tauri.app/start/prerequisites/#windows)准备。Rust 测试中有明确标为忽略的实验和夹具生成器。不要批量运行所有被忽略的用例。

## 人工验收库

运行 `pwsh -File scripts/build-dev.ps1`，成功后执行 `pwsh -File scripts/launch-dev.ps1`。脚本核对开发程序和样本工具的哈希，开发应用标识为 `com.thoughtrail.development`。如果期间执行了其他 Cargo 构建，请重新运行开发构建。

- 先关闭其他工作树启动的开发窗口，避免单实例转交。不要把正式库或私人备份放到项目目录。
- 启动器使用 `.local/manual-acceptance/` 下可重建的合成库。旧样本库可能升级。只有明确附加 `-ImportPreferences` 才会尝试从已安装版本的本地存储复制部分偏好到验收目录。已有偏好快照可能继续生效。不要分享该目录或使用私人账号测试。
- 从「开发批次」进入 [M37](../scripts/manual-acceptance/m37.md)，可以试窗口叠放、同库粘图和剪切撤销。测试多窗口时留意最前窗口与键盘焦点。剪贴板和输入法验证应在专用环境用虚构内容完成。
- 需要复现开发版与正式版差异时，分开确认应用标识、库路径和构建。构建成功只说明产生了可执行文件。

M31 里用于比较工作区布局的两张图片来自独立 Windows 沙盒中的旧版样本库。该场景包含五篇虚构稿件和一张示意图。构建验收工具时需要 [单篇](assets/m31-workspace/before-quiet.png) 和 [三篇展开](assets/m31-workspace/before-dense.png) 两个对照样本。

## 宿主回归脚本

`pwsh -File scripts/test-reusable-native.ps1` 用独立标识、构建目录和合成库跑桌面回归。浏览器自动化另需 Edge 与 Playwright，后者未列入产品的 npm 依赖。可以通过 `THOUGHTRAIL_PLAYWRIGHT_MODULE` 指向可信的本地 Playwright 包。带 `-Manual` 可保留窗口。脚本生成的截图及日志应留在本机。

## 后台还是沙盒

不依赖前台焦点时优先用合成库和自动检查。需要真实输入法、剪贴板或前台窗口切换时，在可独占的 Windows 测试环境中操作。可参考[可选的 Windows 沙盒说明](WINDOWS_SANDBOX.md)。
