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
