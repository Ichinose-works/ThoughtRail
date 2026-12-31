# 在 Windows 上验证 ThoughtRail

## 自动检查

从仓库根目录运行。前端测试可直接运行 `npm test`，下面与 CI 一样限制为 4 个并行进程。

```powershell
npm ci
npm run build
npm test -- --maxWorkers=4
node scripts/check-m35-selection.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml --features manual-acceptance
```

新环境若未安装 Rust 的 MSVC 工具链，请先按 [Windows 依赖说明](https://v2.tauri.app/start/prerequisites/#windows)准备。Rust 测试中有明确标为忽略的实验和夹具生成器。不要批量运行所有被忽略的用例。

## 界面文字与英文

界面文字直接在源码里写中文。`scripts/i18n/transform.mjs` 在构建时把它们接到 `src/i18n/en.json` 的英文上，后端返回的中文对应 `src/i18n/en.native.json`。新增、修改或删除中文后跑 `npx vitest run scripts/i18n`，它会列出缺少的和多余的词条。

- 一个 JSX 元素里的整句是一条，里面的变量和子元素依次写成 `{0}`、`{1}`，英文里可以换顺序。`{0|document|documents}` 按数量选单复数。
- 存进库、用来比较的中文用 `untranslated("…")` 标出，不会翻译。不要拿中文当对象的键再显示出来，那种写法接不上英文。
- 后端自己写进库、文件名或系统窗口的名字用 `language::pick("中文", "English")`。
- 测试和开发构建固定从中文开始。要看英文，在「设置 › 外观 › 语言」切换后重新打开窗口。

## 按改动选择验证

`npm ci` 会安装锁定版本的 Playwright。浏览器脚本使用本机 Edge。下面只有选区脚本和 Rust 资源测试会随 PR 自动运行。

| 改动 | 从仓库根目录运行 | 看什么 |
| --- | --- | --- |
| 选区、输入法 | `node scripts/check-m35-selection.mjs` | 三种编辑视图中的多选、退格、模拟组字取消和重输。涉及系统输入法时还要跑下一项。 |
| Windows 中文输入 | [微软拼音实测](WINDOWS_SANDBOX.md#微软拼音取消替换) | 真实候选窗、取消后原文和选区、重输上屏与保存重开。用独立桌面。 |
| 行内格式、斜体、换行 | `node scripts/check-m23-syntax.mjs` | 格式记号、字形倾斜、滚动和撤销。 |
| 中文粗体 | `node scripts/check-m12-fonts.mjs --simhei` | 需已安装黑体。核对实际字体和合成前后的中文字形像素。去掉参数只检查基础样例。 |
| 侧稿 | `node scripts/check-m29-side-drafts.mjs` | 创建、切换、关闭重开、删除和窄窗布局，段落收进侧稿、改写、撤销和放回。约需两分钟。 |
| 收进侧稿的段落 | `pwsh -File scripts/test-reusable-native.ps1 -Passages` | 用真实库和单独标识核对隐藏、写回、清空正文、关闭重开和放回。 |
| 资源快照 | `cargo test --locked --manifest-path src-tauri/Cargo.toml --features manual-acceptance resource_maintenance::tests` | 批量释放后核对原件、工作库和备份的文件与记录、正文和修订，并做恢复演练。 |
| 窗口还原 | [沙盒会话恢复](WINDOWS_SANDBOX.md#会话恢复) | 三窗叠放、进程重开、显示区域变化和备份。仅核对宿主窗口顺序可用下方脚本。 |

浏览器模拟组字只覆盖编辑器事件。核对输入法问题时，先看系统候选窗有没有出现，再核对取消后选区和保存结果。准备环境失败要记录缺了哪一步。

## 人工验收库

运行 `pwsh -File scripts/build-dev.ps1`，成功后执行 `pwsh -File scripts/launch-dev.ps1`。脚本核对开发程序和样本工具的哈希，开发应用标识为 `com.thoughtrail.development`。如果期间执行了其他 Cargo 构建，请重新运行开发构建。

- 先关闭其他工作树启动的开发窗口，避免单实例转交。不要把正式库或私人备份放到项目目录。
- 启动器使用 `.local/manual-acceptance/` 下可重建的合成库。旧样本库可能升级。只有明确附加 `-ImportPreferences` 才会尝试从已安装版本的本地存储复制部分偏好到验收目录。已有偏好快照可能继续生效。不要分享该目录或使用私人账号测试。
- 从「开发批次」进入 [M37](../scripts/manual-acceptance/m37.md)，可以试窗口叠放、同库粘图和收进侧稿。测试多窗口时留意最前窗口与键盘焦点。剪贴板和输入法验证应在专用环境用虚构内容完成。
- 需要复现开发版与正式版差异时，分开确认应用标识、库路径和构建。构建成功只说明产生了可执行文件。

M31 里用于比较工作区布局的两张图片来自独立 Windows 沙盒中的旧版样本库。该场景包含五篇虚构稿件和一张示意图。构建验收工具时需要 [单篇](assets/m31-workspace/before-quiet.png) 和 [三篇展开](assets/m31-workspace/before-dense.png) 两个对照样本。

## 宿主回归脚本

`pwsh -File scripts/test-reusable-native.ps1` 用独立标识、构建目录和合成库跑桌面回归。带 `-Manual` 可保留窗口。脚本生成的截图及日志应留在本机。

核对整体退出后的窗口顺序时，先运行 `pwsh -File scripts/build-dev.ps1`。确认所有 ThoughtRail 进程都已退出，再运行 `pwsh -File scripts/check-window-order-native.ps1`。脚本临时替换开发版恢复记录，结束时放回。不要与其他开发版共用桌面并发运行。

## 后台还是沙盒

不依赖前台焦点时优先用合成库和自动检查。需要真实输入法、剪贴板或前台窗口切换时，在可独占的 Windows 测试环境中操作。可参考[可选的 Windows 沙盒说明](WINDOWS_SANDBOX.md)。
