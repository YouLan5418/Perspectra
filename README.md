# Perspectra

**语言 / Languages：[简体中文](README.md) | [English](README.en.md)**

**面向虚拟世界的多智能体 Harness 与 AI 原生游戏引擎。**

*Multi-Agent Harness for Virtual Worlds.*

> 世界不依赖智能体的描述而存在，智能体却依赖对世界的认知而行动。

[为什么要做](#为什么要做-perspectra) · [核心设计理念](#核心设计理念) · [核心能力概览](#核心能力概览) · [快速开始](#快速开始) · [文档导航](#文档导航) · [功能源码导航](FEATURE_MAP.md)

---

Perspectra 尝试构建一种**以世界为中心**，而非以模型或任务为中心的多智能体运行架构。

在这里，世界拥有独立的状态、时间、规则与事件；智能体拥有各自的认知、记忆、目标与行动能力。它们不必围绕同一个任务展开协作，而是可以作为独立的个体，在同一个世界中生活、交流、合作、竞争，并共同影响世界的发展。

项目通过将**确定性的世界规则**与**非确定性的智能体决策**相结合，为 AI 原生游戏、虚拟角色交互、社会模拟及其他虚拟世界应用提供可扩展的运行基础。

---

## 为什么要做 Perspectra？

Perspectra 最初源于我对 AI RP 的一些思考。

在传统的对话式 AI RP 中，模型往往同时承担角色扮演、世界模拟、剧情推进、状态维护与规则裁定等职责。这使得世界高度依赖当前上下文与玩家的主动推动，也带来了角色被动、剧情停滞、认知混淆、规则不稳定以及创作者控制力有限等问题。

但随着项目的发展，我逐渐意识到，这些问题并不只存在于 AI RP 中。当我们试图让多个智能体共同存在于一个虚拟世界时，同样需要回答一系列根本问题：

- 世界如何独立于智能体而存在和演化？
- 智能体如何感知世界，并形成各自不同的认知？
- 智能体如何通过行动影响世界，而不直接决定世界事实？
- 多个智能体之间如何产生持续的交互与因果关系？
- 开发者如何在保留智能体自主性的同时，对世界规则和运行过程保持控制？

Perspectra 希望从架构层面回答这些问题。

---

## 核心设计理念

### 以世界为中心

世界拥有独立于模型上下文的客观状态。智能体的行动经过规则裁定后改变世界，并产生相应的权威世界事件（`World Event Log`）。世界事件作为不同模块之间沟通的基础，进一步影响智能体的认知、记忆与后续决策。

模型不再需要通过叙事维持整个世界的存在。

![同一个问题，两种处理方式：常见 AI 角色扮演把所有内容放进一段共享的聊天记录；Perspectra 由世界记录事实，每个角色只看到自己能看到的](docs/current/assets/readme/keys.zh.svg)

### 以智能体为主体

每个智能体都是相对独立的运行个体。它们拥有各自的上下文、认知范围、经历、记忆与决策方式，只能基于自身有权获得的信息理解世界，并通过被允许的行动影响世界。

智能体可以使用不同的模型，也可以采用不同的决策机制（例如大语言模型、行为树或外部策略）。**大语言模型是智能体的一种决策实现，而不是整个世界的运行核心。**

### 以规则约束行动

智能体负责决定自己想做什么，系统负责裁定实际发生了什么。

世界规则不需要完全依赖提示词维持。结构化状态、组件、权限、活动与玩法机制直接参与行动裁定并原子提交，使智能体的自主性与世界的一致性能够同时得到保留。

### 以事件连接世界与智能体

世界的变化成为智能体感知、记忆形成与自主行动的依据，而智能体的行动又进一步改变世界，由此形成持续运转的闭环：

**世界变化 → 个体感知 → 自主决策 → 规则裁定 → 世界变化**

世界的发展不再必须由玩家或某个统一的叙事智能体直接推动。

![一轮里发生了什么：玩家行动，规则裁定并记录，按位置分发，角色各自决定，角色的行动再经裁定，回合结束](docs/current/assets/readme/round.zh.svg)

### 以插件化支持不同的虚拟世界

Perspectra 采用 Cordis 插件化架构，将通用运行机制与具体玩法、世界内容和表现形式相分离。开发者可以扩展或替换规则、调度、记忆、决策机制与环境交互能力；创作者则可以组合已有机制，构建不同内容与玩法的世界。

Perspectra 不希望规定智能体应该生活在怎样的世界中，而是希望为这些世界提供共同的运行基础。

---

## 核心能力概览

Perspectra 已实现完整的引擎内核、创作工具链与开放接入层（详见 [引擎全景导览](docs/current/engine-map.md) 与 [功能源码导航](FEATURE_MAP.md)）：

| 维度 | 核心机制与能力 |
| --- | --- |
| **权威世界与分支存档** | SQLite 权威事件日志与短事务原子提交、分支写入租约、Outbox 跨库投递、角色授权视图与认知隔离、**故事线分叉与整树备份**、**末轮重生成与候选切换** |
| **智能体认知与多协议模型** | 单调角色循环、**多厂商原生多工具协议**（OpenAI Chat/Responses、Anthropic、Google Gemini）、按角色路由与推理强度、**不可变冻结上下文与 Prefix 缓存**、Node 长期记忆（Ollama / 离线 E5）、反思/关注/习惯与**角色行为树** |
| **世界包与统一玩法中台** | **World Pack v5**（支持动态实体、嵌套容器、组件存储、多层扩展包与不可变 Revision 冷升级）、**统一操作注册中心**、**共享状态绑定**、活动生命周期与私密进度、通讯、自主调度、剧情节奏与世界事件 |
| **可组合插件与官方玩法** | 基于 `@perspectra/sdk` 与 Cordis 的可替换服务槽位（调度、记忆、规则、模型传输等），内置可选装的 **RPG（探索/战斗）、TRPG（调查/骰子）、可扩展卡牌牌桌**插件 |
| **舞台、桌面端与创作工作台** | 自包含默认舞台（Galgame / 聊天双视图）、自定义 iframe 前端 SDK 与受信任授权、**Tauri 桌面 Launcher**、**Perspectra Studio 整包可视化工作台**（统一能力注册中心、活动画布、空间沙盘、**世界帧调试器**）与 `worldpack` CLI |
| **外部桥接与策略评测** | 外部能力 V2（持久动作账本、异步回执、资源冲突隔离）、**Carrier Bridge v1**（Unity / Godot / RPG Maker 示例）、本机 **MCP 客户端能力桥**、外部 Agent 控制接口及 **`worldpack env` 隔离策略评测环境** |

<details>
<summary>展开查看系统/架构级细粒度功能与核心子模块导航</summary>

1. **权威核心与事件存储（`packages/core` / `apps/host/src/runtime`）**
   - **输入接入与回合协调**：玩家动作组与幂等收件箱（`action-groups` / `round-inbox`）、持久 FIFO 玩家输入作业与意图解析（`player-input-jobs` / `player-intent-worker`）、回合协调器与分支操作协调（`round-coordinator` / `branch-operation-coordinator`）、即时动作草案与临时态保护（`immediate-action` / `player-provisional`）。
   - **统一执行与结算管线（V2 M1/M2）**：世界执行引擎与周期预算控制（`execution-engine` / `decision-budget`）、统一行动效果与观察结算管线（`action-settlement` / `action-observations` / `character-action-effects` / `move-effects` / `item-effects`）、行动足迹与逻辑时序投影（`action-footprint` / `logical-order`）、延后工作与到期唤醒投递（`deferred-work` / `deferred-state` / `periodic-window`）。
   - **事实索引、组件存储与授权视图**：世界事实索引与四向感知查询（`world-fact-index` / `world-read-queries`）、对象与地点组件索引存储（`component-index`）、角色授权视图构造器与可见状态重建（`character-view` / `visible-state` / `character-visible-items` / `projection`）、认知状态投影重建器（`cognition-projection`）、事件前缀读取作用域与内存缓存（`event-read-scope`）。
   - **权威存储、跨库投递与分支运维**：权威事件库与短事务原子提交（`world-store` / `world-schema` / `sqlite`）、分支写入租约服务（`writer-lease`）、Session 跨库 Outbox 投递器与死信/压缩（`outbox-worker` / `session-delivery` / `session-compaction`）、不可变清单修订与原子升级（`manifest-revisions` / `revision-store`）、分支管理/快照存储/世界归档与完整性隔离恢复（`branch-administration` / `snapshot-store` / `archive-service` / `quarantine` / `operational-audit`）。
   - **尾轮重生与故事线存档**：尾轮运行时与环境身份校验（`tail-runtime` / `tail-environment-identity` / `tail-storage`）、故事线节点保存/可达性校验与独立目录分叉（`story-nodes` / `story-position`）、单节点白名单分享导出（`story-share`）、内容寻址整树备份与恢复（`story-backup`）、剧情摘录与叙事导出（`story-excerpt` / `story-excerpt-export`）、首次打开恢复与已接收工作续跑（`world-recovery` / `save-preflight`）。
2. **玩法中台与统一注册中心（`apps/host/src/gameplay` / `packages/plugins`）**
   - **统一操作体系**：统一操作描述器（`operation-descriptor`）、**统一操作注册中心**（`operation-registry`）、操作角色授权与范围判定（`operation-grants`）、当次候选生成器与选项构造（`operation-offers` / `operation-options`）、操作准入校验与绑定策略（`operation-admission` / `operation-binding-policy` / `operation-binding-recovery`）、操作拒绝与公开结算提示（`refusal`）。
   - **统一共享状态与组件体系**：**共享状态绑定中心**（`state-bindings`，区分 `truth` / `known` 与跨模块写冲突拒收）、状态运行时/窗口与触发器（`status-runtime` / `status-state` / `status-operations` / `status-trigger` / `status-window`）、动态组件运行时与世界视图投影（`component-state` / `pack-components` / `world-view`）。
   - **活动与交互规则体系**：活动生命周期与私有进度运行时（`activities-runtime` / `activity-runtime` / `activity-lifecycle` / `activity-state`）、活动操作绑定/投影与结算（`activity-bindings` / `activity-projection` / `activity-settlement` / `activity-round`）、受控交互内核与分层规则链（`interactions` / `frozen-interactions` / `rulebook-registry` / `rule-layers`）、玩法预检/服务依赖校验与冷升级编排（`gameplay-preflight` / `required-services` / `pack-upgrade` / `plugin-set`）。
   - **世界驱动、通讯与官方玩法插件**：自主调度运行时与轮次结算（`autonomy-runtime` / `autonomy-state` / `autonomy-round` / `scheduler-round`）、剧情节奏状态索引与节拍选择器（`pacing-runtime` / `pacing-state` / `pacing-preference`）、独立世界事件注册表与条件见证消费者（`world-events` / `world-event-wake` / `world-event-registry`）、通讯媒介运行时与角色邮箱（`communication-runtime` / `communication-state`）、遭遇表解析与加权抽取（`encounter-tables` / `table-source`）、官方 RPG / TRPG / 卡牌 / 受控骰子 / 公告板委托（实验）。
3. **角色认知、多协议工具与记忆系统（`packages/providers` / `packages/memory-core`）**
   - **角色循环与工具协议**：单调角色循环与回合状态机（`character-turn` / `character-loop`）、角色行为树选择器（`actor-tree`）、**工具目录与编号序列器**（`tool-catalog`：`ToolCatalog` / `ChoiceSequence`）、多协议编解码与回合会话（`tool-encoding` / `turn-proposal` / `wire`：`native_multi` / `batch_single` / `legacy_single`）、四厂商传输适配与推理挡位映射（`provider` / `pi-model` / `protocol` / `thinking`）。
   - **上下文编排与 Prefix 缓存**：决策上下文管道与对话窗口（`contexts/index` / `contexts/dialogue` / `contexts/gameplay-text`）、不可变冻结上下文（`contexts/frozen`，S0–S4 分段）、多供应商 Prompt Prefix 缓存适配（`prompt-cache`）、请求检查器与工具证据核验（`request-inspector` / `tool-evidence` / `inspection-response`）、模型连接路由与角色预设引擎（`model-connections` / `model-presets` / `preset-runtime` / `preset-macros` / `preset-regex`）。
   - **回忆查询、长期记忆与心智机制**：角色显式回忆与世界只读查询工具（`character-recall-queries` / `character-world-queries`）、核心长期记忆适配器与授权来源存储（`core-memory` / `authorized-sources`）、嵌入路由（Ollama / OpenAI 兼容 / E5 离线回退）与独立注意力编码进程（`embedding` / `attention-embedding`）、开局关注/私有哨兵与心智策略（`attention` / `initial-attention` / `mind-policy`）、角色反思/目标与习惯执行（`character-reflection` / `habit-execution`）、场外推理引擎（`offscene-inference`）与 Jev 叙事影子审计（`packages/jev-audit`）。
4. **外部能力、账本与跨引擎桥接（External Capabilities & Bridges）**
   - **外部能力 V2 与账本对账**：原生能力会话与包内模块绑定（`host-capabilities` / `pack-modules`）、**外部动作账本**（`external-action-ledger`）、外部动作异步回执与协同检查点（`external-action-receipts` / `external-action-reference`）、外部私有观察注入与角色唤醒（`submitExternalObservation` / `world-event-wake`）。
   - **Carrier 外部引擎桥与 MCP**：Carrier 玩家网关桥（`carrier-gateway`）、Carrier 外部设备能力桥（`carrier-capabilities`）、Carrier 活动内短期实时技能菜单（`carrier-context`）、只读 RPG 战斗舞台镜像（`stage-mirror`）、本机外部 Agent 角色控制与只读运维诊断（`external-interface` / `external-character-control` / `external-diagnostics`）、本机 MCP stdio 客户端能力桥（`examples/host-plugins/mcp-bridge`）。
5. **创作者工作台（Studio）、能力注册中心与调试推演（`apps/host/src/editor` / `simulation`）**
   - **统一能力注册与编译校验**：**统一能力注册中心**（`authoring-registry` / `authoring-builtins` / `authoring-catalog` / `authoring-report`）、工程能力装配与查询服务（`editor/capability-content` / `editor/capabilities`）、创作助手能力发现与受控改动应用（`editor/assistant` / `editor/assistant-capabilities`）、World Pack v5 确定性编译器与多层扩展组合器（`world-pack/compiler` / `layer-composition` / `composition` / `asset-hash`）。
   - **Studio 编辑器核心模块**：世界记录/开局设置与写冲突保护（`editor/world-records` / `editor/world-setup` / `editor/edit-conflict`）、交互脚本编译器与状态影响引用预检（`editor/interaction-compiler` / `editor/state-references`）、物品模板/归属预览与单向出口编辑（`editor/item-template` / `editor/item-placement` / `editor/location-exits`）、活动流程图编译与有效包流程扫描（`editor/activity-graph` / `editor/pack-flow` / `editor/flow-definitions`）、活动专属页面绑定与预览（`editor/activity-pages` / `editor/activity-page-preview` / `activity-page-catalog`）、裁定/规则脚本/世界知识/插件配置与只读存档升级预检（`editor/adjudication` / `editor/rules` / `editor/knowledge` / `editor/plugin-config` / `editor/upgrade-check`）。
   - **调试、推演与环境模式**：创作者只读调试 API 与运行目录（`creator-inspection` / `creator-capabilities` / `creator-records` / `creator-history`）、**世界帧调试器**（`simulation/debug/service` / `session` + `FrameLab` / `FrameHistory` / `FrameTimeline`）、**环境模式 / 外部策略接口**（`simulation/environment/*` / `worldpack env`）、无头剧本推演与回归验收（`simulation/scenario` / `simulation` / `acceptance`）。
6. **前端舞台与桌面宿主（`packages/frontend` / `apps/launcher`）**
   - **前端舞台与安全桥接**：浏览器端 `window.Perspectra` SDK（`packages/frontend/src/client.ts`，iframe + MessagePort 握手与幂等对账）、玩家可见视图投影与增量读出器（`frontend-adapter` / `player-readout` / `player-transcript`）、默认自包含舞台与 Galgame/聊天双视图（`default-template` / `chat-view` / `reading-playback`）、舞台组件布局/玩法通用控件与专属活动舞台（`stage-components` / `gameplay-widgets` / `activity-stage` / `activity-page-runtime`）、自定义前端沙箱与内容摘要绑定受信任授权（`pack-frontend` / `frontend-server` / `frontend-authorization`）、TTS 语音/BGM 服务与 Player Feed 订阅（`bgm` / `player-feed`）。
   - **桌面 Launcher（Tauri 2 + Vue 3 + Node）**：LauncherCore 进程编排与本地 IPC 桥（`apps/launcher/backend/core.ts` / `src-tauri`）、托管世界包导入/ZIP 流式解包与修订管理（`managed-import` / `zip-pack` / `pack-config`）、Cordis 宿主插件装载器与清单权限校验（`host-plugins` / `host-plugin-manifest` / `official-bundle`）、Windows Credential Manager 凭证托管与离线便携包构建校验（`build-portable` / `verify-portable`）。

</details>

---

## 从 AI RP 到 AI 原生游戏

AI RP 是 Perspectra 的起点，也是项目目前的重要应用方向。

通过独立的世界状态、角色认知、长期记忆、自主行动与活动系统，创作者可以在**自由角色交互、确定性游戏机制与固定剧情演出**之间动态切换。

**作者的控制力与角色的自主性并不矛盾。**

作者定义世界中的可能性，角色决定自己如何面对这些可能性，引擎则负责让这些可能性按照世界规则成为事实。

这样的架构并不局限于传统 AI RP，也可以用于 Galgame、RPG、SLG、模拟经营、社会模拟以及其他尚未被探索的 AI 原生交互形式。

---

## 快速开始

目前处于**公开测试与收口阶段**，请直接从源码运行（需要 Node.js `22.19+` 或 `24+` 与 `pnpm@11.7.0`；桌面端另需 Rust / Cargo）。

### 方式一：启动桌面 Launcher 与 Perspectra Studio（推荐）

桌面端统一管理世界包导入、多游玩档案、多模型连接、故事线分叉以及内置的 **Perspectra Studio** 工作台：

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
node scripts/setup-memory-assets.mjs   # 准备离线 E5 记忆资产（可选）
corepack pnpm@11.7.0 launcher:desktop
```

导入仓库自带示例 `examples/public-world`，配置模型连接后即可开始试玩或点击右上角进入 **Perspectra Studio**。

### 方式二：仅运行本机网页舞台（无需 Rust）

```powershell
$env:PERSPECTRA_MODEL_ENDPOINT = "http://127.0.0.1:8046/v1/chat/completions"
$env:PERSPECTRA_MODEL = "your-model-name"
# 如需密钥请通过 $env:PERSPECTRA_MODEL_API_KEY 传入
corepack pnpm@11.7.0 experience:web --pack examples/public-world --data-dir .tmp/my-playtest
```

更多用法见：[玩家试玩指南](docs/current/guides/player-playtest.md) · [模型接口协议](docs/current/model-protocols.md) · [整包创作工作台](docs/current/guides/world-workbench.md) · [Perspectra 创作 Skill](skills/perspectra-creator/SKILL.md)

> **当前状态与已知代价**
>
> **本项目目前仍不够成熟，处于公开测试与持续打磨阶段**，暂不建议直接用于长期商业运维。虽然核心机制、创作工作台与插件架构已基本接通，适合试玩、世界包创作、插件扩展与外部程序联调，但**创作者编辑器（Perspectra Studio）的性能优化与使用体验仍有待进一步打磨**。此外，由于每个角色需独立调用模型，一轮互动会发起多次请求，延迟与 token 消耗显著高于单次对话生成；外部引擎桥接、MCP 与 `worldpack env` 目前以本机联调与自动化验证为主。

---

## 项目愿景

我希望 Perspectra 最终能够成为智能体与虚拟世界之间的一层通用运行基础设施。

无论世界以文本、二维场景、三维空间还是外部模拟环境呈现，无论智能体由大语言模型、传统游戏 AI 还是外部智能体驱动，它们都能够通过统一的运行机制感知世界、参与世界，并在规则允许的范围内共同创造世界的发展。

**让 AI 不再只是描述一个世界，而是真正成为这个世界的参与者。**

---

## 文档导航

<details>
<summary>查看代码分层示意与开发检查命令</summary>

![代码分层：世界包、可替换的机制、宿主、核心；另有启动器与 Studio、舞台、模型服务和 Node 长期记忆在不同进程里运行](docs/current/assets/readme/layers.zh.svg)

```powershell
corepack pnpm@11.7.0 check
corepack pnpm@11.7.0 launcher:check
node scripts/docs/check-links.mjs
```

</details>

| 想了解什么 | 入口 |
| --- | --- |
| 玩家、创作者、开发者全景导览 | [引擎全景导览](docs/current/engine-map.md) |
| 架构文档与模块地图 | [技术架构文档](docs/current/architecture/README.md) · [模块地图](docs/current/architecture/modules.md) |
| 功能入口与源码定位 | [功能源码导航](FEATURE_MAP.md) |
| 试玩、创作、插件与外部接入指南 | [当前指南索引](docs/current/guides/README.md) · [文档总索引](docs/README.md) |
| 便携构建与开发约束 | [构建说明](scripts/release/BUILD.md) · [AGENTS.md](AGENTS.md) |

欢迎通过 [GitHub Issues](https://github.com/YouLan5418/Perspectra/issues) 反馈问题与试玩体验（请勿公开 API Key、原始模型请求或完整存档数据库）。

## 许可证

除另有标注外，本项目原创源代码采用 [GNU Affero General Public License v3.0（AGPL-3.0-only）](LICENSE) 许可证（仅第 3 版）。第三方代码、依赖和美术素材遵循其各自的许可证或权利说明。
