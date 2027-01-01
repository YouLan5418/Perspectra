# 当前代码技术文档

从启动器打开一个世界，见[运行进程与数据流（HTML 图）](figures/runtime-processes.html)。沿着“牵起同行者的手”跟一次玩法裁定，见[世界包、玩法与核心（HTML 图）](figures/gameplay-layers.html)。两图均可展开对应的源码入口。

Perspectra 是以角色为中心的 AI 原生游戏引擎，核心能力与可组合插件架构已基本完备，当前处于稳定与优化阶段；P0 / P1 / 实验性（`runtime-director`）边界见 [AGENTS.md](../../../AGENTS.md)。独立世界事件见[世界事件](world-events.md)，卡牌玩法见[卡牌指南](../guides/cards.md)；历史分批迁移与验收记录（M0–M7、B2–B11 等）保留在 `docs/superpowers/plans/` 与 `docs/archive/studies/`，仅作历史溯源。

这套文档解释当前目录的实际代码，面向有一点 Agent 基础的读者：模型决定角色怎么回应，程序维护授权信息、规则裁定与原子提交。部分旧代码与历史文档仍可见 Cordis World 名称。

2026-12-28 核对了[共享状态](../guides/shared-state.md)的定义与引用、活动和角色的读取范围、跨模块提案、调度和[旧档恢复](creator-runtime.md#共享状态从声明到提交)。

2026-12-28 核对了统一操作的装配、授权、候选生成、工具投影和活动结算。读实例与模型状态时，区分可注册定义、角色最近收到的候选和实际发送的协议工具。

## 推荐阅读顺序

| 顺序 | 你会理解什么 | 文档 |
| --- | --- | --- |
| 1 | 用角色互动例子认识上下文、行动、事件和记忆 | [入门：从一次互动理解代码](getting-started.md) |
| 2 | 每个目录与包负责什么，遇到问题去哪里找 | [目录与模块地图](modules.md) |
| 3 | 从玩家输入一路找到模型调用、规则、提交和显示 | [一次输入的代码路线](code-walkthrough.md) |
| 4 | 修改代码时怎样保持解释同步 | [文档维护规则](maintenance.md) |

读前三篇即可建立代码全貌，不必先读完 ADR。[Host 装配入口](../../../apps/host/src/official-bundle.ts)选择反思与习惯策略、玩家展示文档校验器。Host 通过[玩法工厂](../../../apps/host/src/gameplay/index.ts)将规则解析和角色上下文投影挂到所属分支。Core 按角色授权读取证据，复核撤权和动作副作用后原子提交。具体分工见[目录与模块地图](modules.md)。

## 按问题深入

| 阅读问题 | 入口 |
| --- | --- |
| 可组合引擎采用什么边界、插件规范怎么写 | [核心与插件规范](plugin-standard.md)、[完整架构说明](composable-engine.md)、[开发边界](../../../AGENTS.md) |
| 独立世界事件怎样声明、观察与恢复 | [世界事件](world-events.md) |
| 一次输入怎样运行、什么时候停止 | [运行时](runtime.md) |
| 场外角色何时能先行动，玩家插话会保留什么 | [场外行动与插话](runtime.md#场外行动与插话) |
| 分支组件和历史怎样复用，缓存何时失效、维护时注意什么 | [运行时缓存设计](runtime-caches.md) |
| 自由表达与重要状态如何共存 | [Interaction](interaction.md) |
| 角色怎样记住经历、长期记忆怎样替换 | [认知与记忆](cognition-memory.md) |
| 特定玩法怎样限制行为 | [受控交互](controlled-interaction.md) |
| 各协议与数据库当前是哪个版本、旧值怎么处理 | [协议与存储版本](versions.md) |
| 作者与外部 Agent 怎样接力验证同一次操作 | [世界帧与用例录制](creator-runtime.md#世界帧与用例录制)、[暂停点](runtime.md#隔离推演的暂停点)、[公开协议与操作示例](../../../skills/perspectra-creator/references/frame-debugger.md) |
| 外部策略怎样从同一快照分叉评测，哪些内容可交给角色 | [环境模式指南](../guides/environment-mode.md) · [设计与实测范围](../environment-mode-plan.md#measurements)（实验性源码入口，2027-01-01 核对） |
| 创作者怎样定义世界与活动 | [创作者运行时](creator-runtime.md) |
| 如何按权限交付设定、区分角色态度与客观变量 | [世界设定](../guides/world-knowledge.md) |
| 创作者怎样检查位置、物品、私有策略、注意力、上下文分段与记忆 | [创作者调试接口](../creator-debug-api.md)（浏览器里的只读创作者页面） |
| 怎样重新生成最近一回合 | [末端回合重新生成](../tail-round-regeneration.md) |
| 节点、分叉和分享怎样工作 | [故事线](../storylines.md) |
| 游戏页面怎样获授权 | [前端授权](../frontend-authorization.md) |
| 怎样切换聊天视图与 Galgame 舞台，阅读对白和参与活动 | [官方玩家前端](../frontend-stage.md) |
| 启动器怎样选择 Cordis 宿主插件、注册语音与 BGM 服务 | [宿主插件](../host-plugins.md)、[插件制作指南](../guides/host-plugin-authoring.md) |
| 如何核对内置声明、工程快照与已挂载的运行能力 | [定义来源](../../../apps/host/src/authoring-builtins.ts)、[检查与文档](../../../apps/host/src/authoring-report.ts)、[运行投影](../../../apps/host/src/runtime/creator-capabilities.ts) |
| 编辑器和创作工具如何发现同一工程的可用声明 | [创作能力注册中心](../../../apps/host/src/authoring-registry.ts)、[工程装配](../../../apps/host/src/editor/capability-content.ts)、[声明到创作界面](../guides/registry-authoring.md)、[查询说明](../guides/world-workbench.md#查询工程能力) |
| 一个操作怎样用于日常、活动、玩家与模型 | [按角色和场景复用操作](../guides/unified-operations.md)、[实例装配与裁定](creator-runtime.md)、[模型工具与候选](interaction.md) |
| 第三方插件能替换哪些模块，世界包怎样依赖插件 | [插件能替换什么](../guides/plugin-seams.md) |
| 创作者用前端插件能做到什么、还缺什么 | [前端表现插件的能力边界](../../archive/studies/frontend-plugin-capability-boundary.md) |
| 角色专属和角色组预设如何应用 | [预设说明](../model-presets.md) |
| 模型服务如何接入 | [模型接口协议](../model-protocols.md) |
| 怎样启动桌面与游戏 | [Launcher 接入](../launcher-core-integration.md)、[当前指南](../guides/README.md) |
| Launcher 的模型连接与按角色模型 | [模型接口协议](../model-protocols.md)、[运行时](runtime.md) |

## 怎样理解这些说明

源码网页和 Launcher 默认使用 Node 长期记忆（`packages/memory-core`）。向量编码优先使用本机 Ollama 的 EmbeddingGemma 2，内置 E5 提供分词和离线回退，启动仍须备齐 E5 资产。Launcher 可在[嵌入模型](../guides/player-playtest.md#嵌入模型)分别设置记忆与注意力，也可通过轻量模式禁用长期记忆。源码开发时可加 `--memory-none`。Launcher Core 是桌面管理后端，负责传递配置。

### 可选的角色能力（2026-12-18 核对）

[源码 Host](../../../apps/host/src/runtime/world-runtime.ts) 分别选择以下能力，v5 世界包没有对应的总开关。逻辑时间由 Core 按分支排序，存储 tick 统计已提交回合，二者可以不同。

- 官方 OpenAI 兼容 Chat 的普通原生多工具决策默认按角色复用已授权的上下文，通过已提交回执衔接多次唤醒。显式设置 `frozenContext` 可使用紧凑编号菜单。撤权或覆盖来源后重建失效前缀。分段和实际缓存用量见[创作者调试接口](../creator-debug-api.md)。
- `habitExecution` 允许在结算阶段执行有证据的低风险习惯。Providers 解释触发条件，Core 复核来源、当前许可和规则，动作效果与私有回执原子提交。角色仍可停用习惯。
- [因果投影](../../../packages/core/src/application/causal-lod.ts) 需要调用方显式创建并启用。普通 Host 开启习惯执行不会自动启用它。只有能证明不会影响其他角色和已观察地点的周期移动才可延后。查询某地无人也要先结算到查询时刻。

World Pack 可在认知文件里为 NPC 声明 `initialAttention`。Core 根据锁定的清单验证开局关注，读档沿用事件记录。带有初始关注的包默认由 Host 启用本地词法匹配。Host 内部可通过 `WorldHostOptions.attention` 显式选择独立复核模型，默认关闭。Core 对私有哨兵和逐角色观察游标执行授权检查，Providers 在调度前筛选并合并复核，当前请求只向调度器提名角色与观察序号。Memory Core 的 L1 编码子进程按需启动，与长期记忆开关和索引无关，缺少资产时仅做硬匹配与词法筛选。

专题页里的实测数字只代表当时的配置和日期。源码是否接通、自动测试覆盖什么、真实试玩是否通过，要分开看；文档中提到的提交号也不能代替实时 Git 状态。历史状态快照见 [PROJECT-STATE](../../archive/snapshots/PROJECT-STATE.md)。

代码变化时同步更新受影响章节，并运行：

~~~powershell
node scripts/docs/check-links.mjs
~~~

这个检查发现本地断链和模块地图遗漏，正文含义仍需读代码核对。历史设计见 [archive](../../archive/README.md)、[ADR](../../adr/README.md)和 [spec](../../spec/README.md)。
