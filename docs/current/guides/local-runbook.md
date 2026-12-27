# 源码本机运行与检查

便携测试包玩家看 [玩家指南](player-playtest.md)，不需要安装下面的开发依赖。本页命令在仓库根目录执行。

## 安装和启动

使用 Node.js 22.19+ 或 24+、pnpm 11.7.0：

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
node scripts/setup-memory-assets.mjs
corepack pnpm@11.7.0 launcher:desktop
```

当前桌面入口是 Tauri，开发还需 Rust/Cargo、Windows 构建工具和 [Node/E5 记忆准备](../../../packages/memory-core/README.md)。`launcher:dev` 是 Mock 界面，不能用于真实 Core 验收。旧 Electron 入口及其 `desktop` / `desktop:release` 命令已于 2026-10-21 删除；开发时加载 `apps/host/src/runtime/web-entry.ts`，打包后加载 `dist/backend/playtest.mjs`，它不是当前便携候选包主入口。依赖打包见 [Windows 构建说明](../../../scripts/release/BUILD.md)，源码变更不会自动更新已经冻结的 ZIP。

仅启动源码网页可用：

```powershell
$env:PERSPECTRA_MODEL_ENDPOINT = 'http://127.0.0.1:8046/v1/chat/completions'
$env:PERSPECTRA_MODEL = 'gemini-3.7-flash'
corepack pnpm@11.7.0 experience:web --pack examples/public-world --data-dir .tmp/my-playtest
```

先启动自己的模型服务。示例配置可按实际接口修改；源码网页没有内置默认地址，缺少 `PERSPECTRA_MODEL_ENDPOINT` 或 `PERSPECTRA_MODEL` 时直接报错。协议用 `PERSPECTRA_MODEL_PROTOCOL=openai|openai-responses|anthropic|google`（默认 `openai`，使用 `/v1/responses` 时选 `openai-responses`），认证用进程环境 `PERSPECTRA_MODEL_API_KEY`，思考强度用 `PERSPECTRA_THINKING_LEVEL`，都不写入仓库。DeepSeek、Ollama 只是普通地址，见[模型接口协议](../model-protocols.md)。打开终端打印的完整回环地址，不公开其 token。

启动器的「阅读、声音与记忆」可选择轻量模式，下次启动对所有实例生效，保留已有档案。源码网页默认 Core 记忆，启动前须准备 Node/E5，缺少时直接报错。离线开发可加 `--memory-none`，此时角色没有长期记忆。便携 Launcher 已打包 Core 运行依赖，仍需外部模型服务。[创作者试玩](creator-playtest.md) 说明两条路径的验收差异。

默认长期记忆会探测本机 Ollama 的 `embeddinggemma-2:latest`，不可用时使用 E5。源码网页独立启动时使用默认值。通过 Launcher 游玩可在[嵌入模型](player-playtest.md#嵌入模型)中独立选择记忆、注意力的模型和参数，或指定仅用 E5。排查召回时可用「测试嵌入」确认首选服务是否可用，再对照实际索引的模型和维度。

## 检查

```powershell
corepack pnpm@11.7.0 check
corepack pnpm@11.7.0 launcher:check
```

按改动风险运行相关检查，见 [基线](../baseline.md)。文档改动核对链接与命令即可，不要求完整测试。检查通过不证明真实角色自然度或发行环境可用性。

兼容包与相同目录可续玩；内容不匹配时新建实例/目录，保留原存档。不要写入 `D:/worlds` 历史数据。备份前停止游戏和 Launcher。
