# Perspectra

**语言 / Languages：[简体中文](README.md) | [English](README.en.md)**

**以角色为中心的 AI 原生游戏引擎。**

你和几个 AI 角色共处同一个世界：每个角色由模型单独扮演，只知道自己看到和听到的事，自己决定说什么、做什么；钥匙在谁手里、谁进了哪个房间、状态发生了什么变化，由程序按规则裁定并记录，不靠模型“记住”。创作者只需编写 **World Pack v5**（或在内置的 **Perspectra Studio** 工作台中可视化制作），即可定义人物、地点、认知边界、规则、活动与舞台，将 Galgame 的人物互动、RPG 的规则与探索、生活模拟 SLG 的日常与经营放进同一个持续运转的半开放世界。

> **让模型负责扮演角色，让系统负责维护世界，让玩家真正参与游戏，让创作者定义游戏的可能性。**

[产品愿景](docs/current/vision.md) · [引擎全景导览](docs/current/engine-map.md) · [快速开始](#快速开始) · [创作自己的世界](#创作自己的世界) · [文档导航](docs/README.md) · [功能源码导航](FEATURE_MAP.md)

项目核心功能、整包创作工作台与可组合插件架构已基本完备，当前处于**稳定、收口与优化阶段（公开测试中）**，适合试玩、世界包创作、插件扩展与外部程序联调；暂不建议直接用于需要长期商业运维的大型正式项目。原项目名为 Cordis World，部分代码与历史文档仍保留旧名。

---

## 它和普通 AI 角色扮演有什么不同？

假设玩家在客厅问了一句“谁看见我的钥匙了？”。客厅里的 A 和 B 听见了，厨房里的 C 没听见——而 C 刚才悄悄把钥匙放进了口袋。

![同一个问题，两种处理方式：常见 AI 角色扮演把所有内容放进一段共享的聊天记录；Perspectra 由世界记录事实，每个角色只看到自己能看到的](docs/current/assets/readme/keys.zh.svg)

在 Perspectra 里，A 可能会凭印象答“在桌上”，C 可以装作不知道，但钥匙到底在谁手里，不会因为谁说错了话或撒了谎而改变。核心差异有三点：

- **认知隔离**：每个角色只能感知自己有权知道的经历、消息与设定，会误解、隐瞒，也会被骗。
- **事实与叙事分离**：`World Event Log` 是权威事实唯一来源。物品归属、位置、变量、活动进度等受控状态经规则裁定并由 SQLite 短事务原子提交；对白、语气、神态与日常描写仍由模型自由演绎。
- **角色主体性**：同场交谈时，直接点名的角色优先获得回应机会，并自行决定发言、行动还是沉默；调度器、剧情节奏与注意力只提供机会或刺激，不预先规定台词与策略。私有习惯默认仅作参考，显式开启[自动执行](docs/current/guides/story-pacing.md)后仅执行已授权版本，且会在角色刚主动改道或被当面叫住时让路。

一轮互动大致按“提出行动 → 规则裁定 → 按视野分发 → 角色各自决定并再次裁定”推进：

![一轮里发生了什么：玩家行动，规则裁定并记录，按位置分发，角色各自决定，角色的行动再经裁定，回合结束](docs/current/assets/readme/round.zh.svg)

---

## 核心能力一览

### 面向玩家：自由互动、独立记忆与长会话体验

- **自由表达与受控行动并存**：主输入框支持自然语言发言与外显描写，并可切换公开、定向、私密或仅自己受众；移动、拿取、交付物品与自定义交互通过规则选项发起并给出逐步回执。官方界面支持 **Galgame 舞台**与**聊天视图**双视图切换、深浅主题、立绘与表情差分，以及可扩展的语音与 BGM 服务。[交互与裁定](docs/current/architecture/interaction.md) · [默认舞台](docs/current/frontend-stage.md)
- **独立认知、Node 长期记忆与初始关注**：默认采用 Node.js 长期记忆（`packages/memory-core`，不再依赖 Python），优先使用本机 Ollama 的 `embeddinggemma-2:latest`，不可用时离线回退内置 E5，也支持配置 OpenAI 兼容嵌入接口或开启轻量模式。后台整理保留来源与得知时间，支持角色反思、目标与开局[初始关注](docs/current/guides/creator-fields-world.md)（默认本地词法匹配，可选独立复核模型）。[认知与记忆](docs/current/architecture/cognition-memory.md) · [嵌入模型设置](docs/current/guides/player-playtest.md#嵌入模型)
- **可组合的活动、自主行动与剧情节奏**：把晚餐、约会、调查、狼人杀、卡牌牌桌、跑团或回合战斗组织成带阶段、私密视图与结算的「活动」，结束后回到日常。支持跨场景私信通讯、非冲突并发行动（资源争抢按派发顺序裁定）、历法世界事件、遭遇表以及玩家可随时关闭的「剧情节奏」刺激。[活动与状态](docs/current/guides/activity-and-variables.md) · [创作者运行时](docs/current/architecture/creator-runtime.md) · [剧情节奏](docs/current/guides/story-pacing.md)
- **故事线分叉、末轮重生成与多模型路由**：桌面启动器支持导入 v5 源目录或 ZIP、多游玩档案、可视化保存点时间线分叉、单节点分享与整树备份恢复、最近一回合重新生成（压缩[回合起点](docs/current/tail-round-regeneration.md)并回收失效副本）以及故事摘录导出。支持 **OpenAI 兼容 Chat Completions、OpenAI Responses、Anthropic Messages 与 Google Gemini**，可按角色分别指定模型、四档思考强度、模型预设与记忆整理模型。[故事线](docs/current/storylines.md) · [模型预设](docs/current/model-presets.md) · [模型接口协议](docs/current/model-protocols.md)
- **原生多工具与前缀缓存适配**：普通角色决策默认优先使用原生多工具调用。接口明确拒绝工具格式且额度允许时，自动尝试单工具。可在启动器「模型接口 → 编辑连接 → 高级设置」固定工具格式。使用官方模型通道的四种协议和原生多工具模式时，同一角色再次唤醒默认尝试沿用原消息前缀并追加已确认行动与新观察（授权、许可或预设变化时自动重建，可在连接的「缓存适配」中选择「不主动优化」退出）。[冻结上下文](docs/current/creator-debug-api.md#角色心智)按角色追加已授权的经历。默认使用地点 ID 移动、用本步编号选择交互，显式启用编号菜单时移动也用编号。进出活动时复用公共工具定义，宿主逐步核对权限和候选。活动每步只接受一次表达、一个行动或沉默。[缓存适配与观测](docs/current/model-protocols.md#角色缓存适配与观测)

### 面向创作者：Perspectra Studio 整包工作台与验证闭环

- **一站式可视化创作工作台**：直接集成在桌面启动器右上角的「Perspectra Studio」（亦支持命令行 `worldpack editor serve`），按**开局 / 空间 / 角色 / 规则 / 舞台 / 调试 / 设置**组织，内置 `Ctrl+K` 全局检索、空间沙盘、**认知隔离总览**、**统一状态中心**、跨页对象钉住对照、全包流程地图、活动画布与活动专属页面编辑。[整包创作工作台](docs/current/guides/world-workbench.md)
- **统一操作、共享状态与声明驱动配置**：日常交互定义一次并按角色授权后，即可在活动内复用。显式声明的 `native` 工具按授权出现，冻结上下文中的 `auto` 操作通过 `interact` 选择本步候选。共享状态支持跨规则读写追查与改名影响预检；在「设置 → 工程能力 / 插件配置」中按来源、版本和依赖检索内置与第三方能力，通过专用面板、字段表单或完整 JSON 统一配置，并生成覆盖度与升级兼容性核对报告。[共享状态](docs/current/guides/shared-state.md) · [统一操作](docs/current/guides/unified-operations.md) · [声明驱动创作](docs/current/guides/registry-authoring.md)
- **世界帧调试器、角色行为树与自动化验收**：在隔离 Host 中按回合与世界帧核对真实提交、决策前后的角色请求和玩家菜单（支持 `#` 编号检索历史），工作台与外部 Agent 可接力录制并重放同一份标准用例，玩家包与验收套件分别导出；另支持可选的角色行为树、离线推演 CLI 及 `skills/perspectra-creator` 创作 Skill（含酒馆 PNG/JSON 角色卡静态提取迁移）。[世界帧调试与协作](docs/current/guides/creator-playtest.md#世界帧调试与外部协作) · [编辑器能力与边界](docs/current/guides/creator-editor-coverage.md)

### 面向开发者与生态：可组合插件、外部引擎与评测环境

以下扩展能力均已合入 `main`；核心继续严格守住世界事实、认知隔离与原子提交，各外部接入与评测入口保持显式启用与独立边界：

- **Cordis 可替换机制（18 个宿主服务）与可选玩法包**：通过 `@perspectra/sdk` 与 Cordis 4.3.0，调度、记忆、知识、角色循环、规则、状态、活动、节奏、模型传输等均可按插件替换并随实例 Fiber 生命周期清理；内置可选装的 **RPG 探索战斗、TRPG 跑团、可扩展卡牌牌桌（四色接龙 / 身份战 / 密封竞价）与受控骰子**玩法，并支持整包自定义网页与单活动专属沙箱舞台。[插件接口](docs/current/guides/plugin-seams.md) · [核心与插件规范](docs/current/architecture/plugin-standard.md) · [RPG](docs/current/guides/rpg.md) · [TRPG](docs/current/guides/trpg.md) · [卡牌](docs/current/guides/cards.md) · [活动专属舞台](docs/current/guides/activity-stages.md)
- **外部能力 V2 与外部游戏引擎接入（Carrier Bridge v1）**：通过宿主原生插件（`.mjs`）配合世界包模块接入独立进程与设备，支持持久动作账本、异步终态回执、熔断对账、`onReceipt`、有界空闲唤醒及操作者独立只读诊断；**Carrier Bridge v1** 通过单条本机 WebSocket 让 **Unity / Godot**（含 `Carrier Client Kit` 薄客户端模板）充当玩家前端、外部设备执行器与活动内实时菜单源，仓库另含 RPG Maker 桥接与独立 TCP 回执联调示例。[外部能力 V2](docs/current/guides/external-capability-v2.md) · [外部游戏引擎接入](docs/current/guides/carrier-engine-integration.md) · [Unity / Godot 客户端模板](docs/current/guides/carrier-client-kit.md) · [双入口插件指南](docs/current/guides/dual-plugin-entrypoints.md)
- **本机 MCP 能力桥与外部 Agent 接口**：提供受策略治理的本地 stdio **MCP 客户端能力桥**（默认关闭，仅把操作者白名单映射的 MCP 工具投影为世界包受控游戏动作），以及本机外部 Agent 角色查询与唤醒接口 V1。[MCP 能力桥](docs/current/guides/mcp-capability-bridge.md) · [本机外部 Agent 接入](docs/current/guides/local-external-interface.md)
- **环境模式 / 外部策略评测（`worldpack env`，实验性）**：从冻结的源包发布副本并行运行多个隔离本机实例，支持静止点分叉、跨进程快照恢复、确定性随机与封闭回合增量记录流，用于外部策略接入与同起点基线对比。[环境模式指南](docs/current/guides/environment-mode.md)

> **试玩现状与代价**
>
> 小样本真实模型试玩已验证过同居日常、晚宴、谁是卧底、狼人杀、约会邀请及多角色物品博弈，但超长会话的真模型稳定性尚未完整验收；外部载体、MCP 桥接与环境模式目前以本机回环联调、桩模型自动化与有限真模型复验为主，并非通用商业 SDK。由于每个角色需单独调用模型，一轮互动会发起多次请求，等待时间（以往试玩中常见每轮 5～47 秒）与 token 消耗显著高于单次对话生成；同时，真实模型仍可能出现偶发格式错误、叙事越权或声明了动作却未执行的情况。早期小样本验收记录见[历史状态快照（2026-10）](docs/archive/snapshots/PROJECT-STATE.md)。

---

## 快速开始

目前没有最新预编译安装包，请直接从源码运行。

- **环境要求**：Node.js 22.19+ 或 24+、仓库锁定的 `pnpm@11.7.0`。
- **桌面端与离线记忆要求**：原生桌面端另需 Rust / Cargo 与 Windows 构建工具；使用默认长期记忆前请运行 `node scripts/setup-memory-assets.mjs` 准备固定 E5 资产（默认不再依赖 Python，见[本地记忆环境](packages/memory-core/README.md)）。

### 方式一：启动桌面 Launcher（推荐）

桌面 Launcher 统一管理游戏库、独立游玩档案、多模型连接、按角色模型路由、故事线分叉与 **Perspectra Studio** 工作台。

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
node scripts/setup-memory-assets.mjs
corepack pnpm@11.7.0 launcher:desktop
```

- **首次游玩**：导入 v5 源目录或 ZIP（可直接导入仓库自带的 `examples/public-world`），保存模型连接并点击「用于当前档案」，再点击「开始游戏」。缺少本地 E5 资产时，可在「全局设置 → 阅读、声音与记忆」开启轻量模式（下次启动生效）。
- **管理进度与模型**：首页「继续上次进度」延续当前时间线；「进度与存档」支持从保存点分叉创建新时间线并保留原进度；「作品菜单 → 游玩档案 → 新建档案」可从头游玩。左下角支持搜索作品或切换简洁视图。
- **嵌入模型与运行调试**：在「全局设置 → [嵌入模型](docs/current/guides/player-playtest.md#嵌入模型)」分别配置长期记忆与注意力服务（云端嵌入会发送对应文本，请确认范围）。游戏运行时点击「Perspectra Studio → 运行调试」，可在对话旁核对角色观察、源事件、私有策略、注意力计数与最近决策的模型用量。

### 方式二：仅运行本机网页版（无需 Rust）

先启动模型服务，配置接口地址与模型名称后直接运行仓库自带的示例世界：

```powershell
$env:PERSPECTRA_MODEL_ENDPOINT = "http://127.0.0.1:8046/v1/chat/completions"
$env:PERSPECTRA_MODEL = "gemini-3.7-flash"
corepack pnpm@11.7.0 experience:web `
  --pack examples/public-world `
  --data-dir .tmp/my-playtest
```

默认走 OpenAI 兼容 Chat Completions；使用 Responses API 时将 `PERSPECTRA_MODEL_PROTOCOL` 设为 `openai-responses` 并将接口指向 `/v1/responses`，另支持 Anthropic Messages 与 Google Gemini，详见[模型接口协议](docs/current/model-protocols.md)。如需密钥，请通过 `PERSPECTRA_MODEL_API_KEY` 环境变量传入，切勿写入世界包、脚本或公开终端输出中带访问令牌的本机 URL。无本地 E5 记忆资产时可加 `--memory-none` 进行离线调试。

参考：[玩家试玩指南](docs/current/guides/player-playtest.md) · [模型接口协议](docs/current/model-protocols.md) · [Launcher 说明](apps/launcher/README.md) · [创作者与真实模型试玩指南](docs/current/guides/creator-playtest.md)

---

## 创作自己的世界

### 1. 使用 Perspectra Studio 整包创作

创作者用 **World Pack v5** 定义角色、地点、初始认知、规则、活动与舞台。在 Launcher 右上角点击「Perspectra Studio」，选择「新建或打开作品」或「编辑当前作品」（命令行入口为 `corepack pnpm@11.7.0 worldpack editor serve`）：

- **七区导航与全局检视**：按「开局 / 空间 / 角色 / 规则 / 舞台 / 调试 / 设置」组织，按 `Ctrl+K` 快速定位对象，在「空间沙盘」安排角色，在「角色 → 认知隔离总览」核对知情边界，在「规则 → 统一状态中心」追查读写与改名影响，并可在右侧钉住对象跨页对照。
- **空间与物品**。在「空间」配置地点的单向出口、开局保管人、嵌套容器与透明度，创建和套用物品模板。外部 Agent 可用 [`worldpack editor` 命令](docs/current/guides/world-workbench.md#用-cli-编辑物品与检查玩法)中的 `location-exits`、`item-placement` 预览，再用 `record-save` 保存。
- **玩法与存档检查**。用 `operation-tool-guidance` 检查工具名冲突，用 `capabilities <pack> --include-gameplay` 查组件、物理权限和时间钩子。用 `state-references` 查组件适用的对象与地点，`upgrade-check` 在临时副本上预检旧存档。
- **活动、操作与声明驱动配置**：在活动画布配置参与者、阶段、结果受众与[活动专属页面](docs/current/guides/activity-stages.md)；在「日常交互」与角色页配置[统一操作](docs/current/guides/unified-operations.md)与角色授权；在「设置 → [工程能力](docs/current/guides/world-workbench.md#查询工程能力)」与「设置 → [插件配置](docs/current/guides/world-workbench.md#编辑已选插件的配置)」按来源/版本检索能力、用专用面板或字段表单编辑已选插件，并查看[核对报告](docs/current/guides/world-workbench.md#核对覆盖和升级兼容性)。
- **一键交付试玩**：点击顶部「启动」会保存当前编辑并交给启动器，使用正式档案和已选模型游玩（尚未配置模型时会先打开配置页）。

### 2. 世界帧调试、外部助手与策略评测

- **世界帧调试器**：在「调试 → 世界帧调试器」或 `worldpack debug` 中按回合回看真实提交、角色决策、断言与活动「玩家菜单」，输入 `#` 加记录号定位历史；工作台与外部 Agent 可接力操作同一隔离实例并重放标准用例，玩家包与验收套件分别导出。[世界帧调试与外部协作](docs/current/guides/creator-playtest.md#世界帧调试与外部协作)
- **无模型助手查询与升级核对**：外部创作助手可调用 `worldpack editor assistant-capabilities <源包目录> --query <关键词>`（支持 `--activity <活动键>`）或 `worldpack editor capabilities <源包目录>` 获取精简目录；引擎升级前后可用 `worldpack catalog coverage` / `check` 与 `corepack pnpm@11.7.0 test:creator-coverage` 核对覆盖度与历史作品兼容性。[外部助手查询](docs/current/guides/world-workbench.md#让外部助手从命令行查询) · [编辑器能力与边界](docs/current/guides/creator-editor-coverage.md)
- **环境模式对比（实验性）**：需要从同一起点比较多套外部策略时，可用 `worldpack env` 在本机创建隔离实例、分叉或从快照恢复，按角色读取授权视角并核对实际提交。[环境模式指南](docs/current/guides/environment-mode.md)

### 3. 内置示例与可扩展样例

- **随仓自带、开箱可跑**：[《门廊便笺》](examples/public-world/README.md)（`examples/public-world`）可直接载入 Launcher 或离线执行两条推演路线；另有[共享状态与校庆样例](docs/current/guides/shared-state.md)、[统一操作与灯下勘查样例](docs/current/guides/unified-operations.md)以及外部引擎与 MCP 示例目录（`examples/`）。在《灯下勘查》中，若澄没有完成搜查，点「收回勘查簿」可保留进度并继续操作。
- **另行分发的本地示例包**：如已在本地目录准备好官方附加示例，可按需对照：`model-girls-official`（序章与日常）、`model-girls-sweet-days`（《屋檐下的心动日程》含《谁是卧底》）、`model-girls-dinner`（《赔罪晚宴》）、`model-girls-werewolf`（7 人局狼人杀）、`card-table`（《纸灯牌桌》四色接龙/身份战/密封竞价）及 `prototype-g1`（两房间最小示例）。

### 4. AI 创作 Skill 与 CLI 校验

仓库内提供了 [skills/perspectra-creator](skills/perspectra-creator/SKILL.md)（整合原创世界包制作、酒馆 PNG/JSON 角色卡静态提取迁移与原生模型预设创作），将其复制到你的 AI 编码工具 Skill 目录即可辅助生成与修改世界包。完成后在仓库根目录校验：

```powershell
corepack pnpm@11.7.0 worldpack validate 'D:\我的游戏'
corepack pnpm@11.7.0 worldpack test 'D:\我的游戏'
corepack pnpm@11.7.0 worldpack preset validate 'D:\我的游戏\model-preset.json' --pack
```

> `worldpack test` 仅验证编译与静态适配（`assertionsExecuted: 0`）；完整玩法路径请用 `worldpack simulate` / `accept` 验证，并在 Launcher 中新建实例用真实模型试玩验收。

参考：[整包创作工作台](docs/current/guides/world-workbench.md) · [活动编辑器](docs/current/guides/activity-editor.md) · [World Pack v5 创作指南](docs/current/guides/world-pack-authoring.md) · [活动与状态](docs/current/guides/activity-and-variables.md) · [剧情节奏](docs/current/guides/story-pacing.md) · [自定义前端](docs/current/guides/web-ui.md) · [插件接口](docs/current/guides/plugin-seams.md)

---

## 开发、文档与反馈

运行自动检查与 Launcher 测试（仅验证机制、边界与类型，不能替代真实模型试玩）：

```powershell
corepack pnpm@11.7.0 check
corepack pnpm@11.7.0 launcher:check
node scripts/docs/check-links.mjs
```

<details>
<summary>查看代码分层示意</summary>

![代码分层：世界包、可替换的机制、宿主、核心；另有启动器与 Studio、舞台、模型服务和 Node 长期记忆在不同进程里运行](docs/current/assets/readme/layers.zh.svg)

阅读源码建议从上往下：世界包声明与脚本由 `packages/world-pack`、`packages/providers`、`packages/plugins` 解析和计算，`apps/host/src/runtime` 按授权与 Cordis 组合绑定到具体角色，最终由 `packages/core/src/application` 与 `packages/core/src/store` 原子提交。各模块详细职责见[模块地图](docs/current/architecture/modules.md)。

</details>

| 想了解什么 | 入口 |
| --- | --- |
| 玩家、创作者、开发者三视角全景 | [引擎全景导览](docs/current/engine-map.md) |
| 产品愿景与设计取舍 | [产品愿景与核心设计理念](docs/current/vision.md) |
| 文档总索引与历史快照 | [文档导航](docs/README.md) · [历史状态快照（2026-10）](docs/archive/snapshots/PROJECT-STATE.md) |
| 代码架构、核心机制与源码定位 | [代码技术文档](docs/current/architecture/README.md) · [功能源码导航](FEATURE_MAP.md) |
| 试玩、创作、插件与外部接入指南 | [当前指南索引](docs/current/guides/README.md) |
| 便携构建与发布流程 | [构建说明](scripts/release/BUILD.md) |
| 调试 API 与开发约束 | [创作者调试接口](docs/current/creator-debug-api.md) · [AGENTS.md](AGENTS.md) |

欢迎通过 [GitHub Issues](https://github.com/YouLan5418/Perspectra/issues) 反馈 Bug 与试玩体验（可参考[反馈模板](scripts/release/feedback-template.zh-CN.md)）。**请勿公开 API Key、原始模型请求、完整数据库或角色私密日志。**

## 许可证

除另有标注外，本项目原创源代码采用 [GNU Affero General Public License v3.0（AGPL-3.0-only）](LICENSE) 许可证（仅第 3 版）。第三方代码、依赖和美术素材遵循其各自的许可证或权利说明。
