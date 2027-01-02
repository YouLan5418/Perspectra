# Perspectra Launcher

Tauri 2 + Vue 3 本机启动器与内置 **Perspectra Studio** 创作工作台。当前已接通 v5 世界包目录与 ZIP 导入、独立游玩档案、OpenAI 兼容 Chat Completions / OpenAI Responses / Anthropic / Google 模型接口、按角色模型与记忆整理路由、Node 长期记忆（优先本机 Ollama，离线回退内置 E5，支持自定义嵌入服务与轻量模式）、系统浏览器游戏页、停止与继续、前端授权、角色预设、完整节点保存与可视化故事线分叉、单节点/整树备份恢复、末端回合重新生成及四档思考强度。

运行实例后点「Perspectra Studio → 运行调试」，在系统浏览器中边玩边查。点击左侧角色名查看其授权观察，点旁边的漏斗筛选记录。需要检查模型输入时，先在「模型请求」中启用采集。详见[创作者试玩指南](../../docs/current/guides/creator-playtest.md#2-用-launcher-测试)。

## 源码开发

在仓库根目录运行：

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
node scripts/setup-memory-assets.mjs
corepack pnpm@11.7.0 launcher:desktop
corepack pnpm@11.7.0 launcher:check
corepack pnpm@11.7.0 --filter @perspectra/launcher tauri build --no-bundle
```

开发机需要 Node、仓库依赖、Rust/Cargo、Windows 构建工具，以及由 Node setup 脚本准备的六个固定 E5 资产。默认 Core 不依赖 Python。`launcher:dev` 仅运行浏览器 Mock 展示，不能启动真实 Core。

### 启动器图标

2026-10-24：启动器使用用户提供的人物图作为应用图标，保留原构图和背景；原始 PNG 保存在 `src-tauri/icons/icon.png`。用 Tauri icon 工具生成配置引用的 32／128／256 PNG、Windows ICO 和 macOS ICNS；`public/icon.png` 是同图的浏览器 favicon。替换后需重新构建 EXE，不能只替换便携目录中的 PNG；此前已生成的 ZIP 也不会自动更新。

```powershell
corepack pnpm@11.7.0 --filter @perspectra/launcher tauri icon "D:/DeepSeek Harness/Perspectra V1/apps/launcher/src-tauri/icons/icon.png" --output "D:/DeepSeek Harness/Perspectra V1/.tmp/launcher-icons-20261024"
```

命令中的路径按实际仓库调整。只把当前 tauri.conf.json 引用的图标复制回 `src-tauri/icons`，保留原始 icon.png；浏览器 favicon 使用生成的 128x128.png。build.rs 显式监听图标目录，避免只换图时增量构建继续嵌入旧 ICO。原生 EXE、Vite favicon 与完整界面体验的验证分别记录。

本次已重新完成 Vite／创作者页面与正式 Tauri 构建；从新 EXE 提取的 32×32 图标和生成 PNG 逐像素一致，生产 favicon 与 public 源文件摘要一致。未据此重新验收原生界面完整操作或真实模型试玩。

## Windows x64 便携候选版

便携包在 EXE 同级 `runtime` 中自带 Node、Node Core/E5 worker、ONNX CPU 原生依赖、固定 E5 资产、固定 WebView2 和 C++ 运行库；玩家无需安装 Node、Python 或开发工具。正式构建缺少运行依赖时明确报错；源码回退仅用于 debug。

2026-10-24 原生启动复核：工作区内的 candidate4 EXE 带 Low Mandatory Level 标签，创建 WebView2 时报 0x800700AA 并退出；将原 ZIP 完整重新解压到普通用户目录后，同一摘要的 EXE 已打开完整界面。开发工作区的限制不写入 ZIP；请在普通目录验收便携包，不通过修改系统权限或删除现有配置解决。完整过程见[本轮验收记录](../../docs/archive/studies/program-package-creator-skill-20261024.md)。

当前 test3 候选 ZIP 已上传到 [GitHub 预发布版](https://github.com/YouLan5418/Perspectra/releases/tag/v0.1.0-test3)。构建素材与命令见 [构建说明](../../scripts/release/BUILD.md)，实际验证与剩余门禁见 [验收记录](../../docs/archive/studies/launcher-portable-test3-20261009.md)。本机隔离 PATH 的验证不等于干净 Windows 系统验收。

## 使用

在「全局设置 → 模型接口」配置连接，再从左栏导入游戏包。选好实例和游玩模型后即可开始。

本机验证使用过 `http://127.0.0.1:8046/v1/chat/completions` 与 `gemini-3.7-flash`，请按自己的服务修改。连接测试不保证模型稳定遵循角色输出协议。使用 Responses 时选择「OpenAI Responses」并填写 `/v1` 基址或完整的 `/v1/responses` 地址。API Key 按连接保存在 Windows 凭据管理器中。数据目录在设置中显示。游戏正在启动或运行时，关闭 Launcher 会先询问。选「最小化」继续游玩，选「结束并退出」停止 Core 并退出。

保存完整节点后，停止游戏即可从历史节点分叉；新线路恢复节点当时的长期档案与授权原文，校验时间和来源边界，不触发模型重建；无档案的旧节点保留授权原文。前端默认沙箱，受信任模式需要明确授权。更多操作见 [试玩说明](../../scripts/release/README.zh-CN.md)。

- [真实接入与历史验收](../../docs/current/launcher-core-integration.md)
- [故事线](../../docs/current/storylines.md)
- [角色预设](../../docs/current/model-presets.md)
- [前端授权](../../docs/current/frontend-authorization.md)
- [第一阶段 Mock 交付说明](../../docs/archive/snapshots/launcher-v1.md)

## 当前界面

点击启动器右上角的「Perspectra Studio」，选择「新建或打开作品」「编辑当前作品」或「玩法配置」。工作台按「开局 / 空间 / 角色 / 规则 / 舞台 / 调试 / 设置」七区组织，支持空间沙盘、认知隔离总览、统一状态中心、全包流程地图、工程能力目录、插件配置表单与世界帧调试器。进入作品编辑页后可点「启动」；工作台保存后只请求启动当前作品，启动器读取源目录、选中对应档案，再按主页的流程检查模型并打开游戏。缺少模型时先配置，游戏运行中暂停源包编辑。命令行独立开的工作台请在启动器中导入源目录后启动。

启动器内容区默认 1280 × 760 逻辑像素，固定 32∶19。工作区不足时按比例缩小。四角半径为 20 逻辑像素，四周各留 16 逻辑像素绘制柔和的外阴影。Windows 下关闭系统窗框和原生阴影，避免出现系统强调色描边。

左下角「游戏库」支持按名称搜索以及按最近游玩或作品名称排序。选中卡片预览，点击「进入作品主页」切换。点击眼睛图标可切换或退出简洁视图，启动按钮旁的「作品菜单」在两种视图下均可用。

首次导入世界包后，可直接保存连接并查看模型，点击「用于当前档案」或手动输入模型标识。主页「开始游戏」或「继续上次进度」启动当前时间线。浏览器打开失败时，「重新打开游戏页面」仅重新打开已运行的游戏。右上角齿轮打开「全局设置」，「作品菜单」可直达「当前作品」中的具体设置。设置窗口默认使用深色，可在「外观」切换为浅色或跟随系统，启动时优先使用已保存的选择。数据目录在重启后切换，旧目录保留，数据需自行迁移。

「游玩档案 → 新建档案」可从头游玩，此页也支持导入存档与恢复备份。主页「进度与存档」按时间线分行展示保存点，共用历史只绘制一次。悬停可查看摘要，点选后点击「从此处分叉并游玩」，即可从该保存点创建新时间线并启动游戏。在「保存点」页也可切换已有时间线、命名并创建分支或导出单个保存点。

浏览器示例使用模拟状态。桌面版的存档恢复与启动由 LauncherCore 执行，原生窗口和系统文件选择需单独验收。

### 模型思考强度

「档案设置 → 模型」提供关闭、低、中、高，下次启动生效，仅用于角色决策与结果续写。部分 Gemini 不支持完全关闭；网关可能改写参数，未将全部供应商档位视为真实验收完成。详见[当前运行时](../../docs/current/architecture/runtime.md#角色思考强度)。

### 游玩参数

「作品菜单 → 运行参数」按包保存输入/发布字符上限、反应周期预算与超时（默认 120 秒），Activity 和 Core 记忆设置置于高级区。运行中修改也在该包各实例下次启动时生效；模型生成 Token 等参数继续使用角色预设。全局设置另提供默认游戏前端字号、行距和自动跟随偏好。[默认值、范围与验证](../../docs/archive/snapshots/launcher-play-settings-audit.md#8-本轮实现)。
