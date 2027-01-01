# 目录与模块地图

2026-11-15 B10：按真实 imports 与消费者将旧 `@harness-world/*` 收敛为以下 `@perspectra/*` 包。B9 搜证作为迁移前后对照；依赖图、迁移顺序与验收范围见 [B10 记录](../../superpowers/plans/2026-11-15-composable-engine-b10-packages.md)。没有新增玩法或改变存档／事件协议，源码迁移不代表 Windows 原生发行验收。

例如玩家搜查房间，Host 选择游戏包声明的搜证实现；核心合取限制、检查授权并提交事实；同房角色得到外显结果，私密线索只进入玩家面板。沿下面的入口可以跟踪这个过程，不能把“包导出了函数”当成入口已调用它的证据。

2026-12-18 核对了角色执行路径。[分支排序](../../../packages/core/src/application/logical-order.ts)协调提案、时钟与观察，[回合提交](../../../packages/core/src/application/world-round-execution.ts)管理写租约和原子提交。[Host 运行时](../../../apps/host/src/runtime/world-runtime.ts)分别装配冻结上下文、注意力与习惯执行。[因果投影](../../../packages/core/src/application/causal-lod.ts)仍由 Core 调用方单独启用，未作为世界包配置或默认调度器发布。

## 应用与工具入口

| 目录 | 当前职责 | 阅读起点 |
| --- | --- | --- |
| [apps/host](../../../apps/host) | Node／CLI 装配、HTTP、角色执行适配、玩法裁定与活动、状态、节奏、通信、自主行为编排、端侧资源和授权接入、隔离推演与外部策略评测 | [正式 CLI](../../../apps/host/src/cli/worldpack.ts)、[Web 入口](../../../apps/host/src/runtime/web-entry.ts)、[WorldHostRuntime](../../../apps/host/src/runtime/world-runtime.ts)、[启动与恢复路径](code-walkthrough.md#2-世界包如何成为可运行世界)、[场外请求](../../../apps/host/src/runtime/offscene-inference.ts)、[玩法挂载](../../../apps/host/src/gameplay/index.ts)、[玩法裁定](../../../apps/host/src/gameplay/gameplay-runtime.ts)、[默认组合](../../../apps/host/src/official-bundle.ts) |
| [apps/launcher](../../../apps/launcher) | Vue 管理界面、Tauri 桥、本地管理进程、创作者控制台和包编辑器 | [Node 入口](../../../apps/launcher/backend/entry.ts)、[LauncherCore](../../../apps/launcher/backend/core.ts)、[界面状态](../../../apps/launcher/src/stores/launcher.ts)、[创作者](../../../apps/launcher/src/creator/main.ts) |
| [声明与覆盖检查](../../../apps/host/src/authoring-report.ts) | 从原生契约、流程表单、测试解析器、舞台、宿主与角色工具分别收集预期标识，核对登记结果，输出文档和快照差异。新增接口时同步更新所属声明，并用 `test:creator-coverage` 验证。 |
| [运行能力](../../../apps/host/src/runtime/creator-capabilities.ts) | 复用工程标识格式，读取实例已有装配和最近一次玩家候选。查询不会执行玩法回调、模型或设备探测。 |
| [状态契约](../../../packages/sdk/src/contracts/state.ts) | 从原声明派生身份与读写范围，按已授权快照读取。Host 在装配时绑定当前提供方。2026-12-28 核对。 | [模块绑定](../../../apps/host/src/gameplay/state-bindings.ts) · [引用分析](../../../apps/host/src/editor/state-references.ts) · [受管脚本](../../../apps/host/src/managed) |
| [世界操作注册](../../../apps/host/src/gameplay/operation-registry.ts) | 世界实例内按操作和版本保留声明、执行器或已选规则委托，装配后封闭。2026-12-28 核对。 | [世界装配](../../../apps/host/src/runtime/world-gameplay.ts) · [静态授权](../../../apps/host/src/gameplay/operation-grants.ts) |
| [操作候选](../../../apps/host/src/gameplay/operation-offers.ts) | 按角色和本次状态枚举选项，提交前重查目标和固定字段，活动只追加一次结算。 | [候选匹配](../../../apps/host/src/gameplay/operation-admission.ts) · [活动结算](../../../apps/host/src/gameplay/activity-settlement.ts) |
| [单步工具目录](../../../packages/providers/src/chat/tool-catalog.ts) | 按当次许可生成工具声明、作者约束和私有编号绑定，保留调用回执关联。 | [模型入口](../../../packages/providers/src/chat/tool-encoding.ts) · [诊断](../../../apps/host/src/runtime/creator-operations.ts) |
| [编辑与调试视图](../../../apps/host/src/plugin-views.ts) | 插件按字段分组声明专用面板。宿主校验控件、配置结构和状态归属，工作台负责渲染。 |
| [创作能力注册中心](../../../apps/host/src/authoring-registry.ts) | 宿主按查询建立索引，替代编辑器各页重复收集插件、状态和操作的逻辑。离线定义只读内置声明，工程查询按本机授权和工程选择装配。工作台和 CLI 从同一请求内的索引取得引用候选、绑定模式和测试参数。原始参数结构只提供给专用编辑查询。索引不持有运行实例，不能授权或执行操作。 | [内置声明](../../../apps/host/src/official-pack-metadata.ts)、[工程装配](../../../apps/host/src/editor/capability-content.ts)、[只读查询](../../../apps/host/src/editor/capabilities.ts)、[字段与诊断](../../../apps/host/src/editor/plugin-config.ts)、[测试参数](../../../apps/launcher/src/creator/ScenarioArguments.vue)、[工作台](../../../apps/launcher/src/creator/CapabilityDirectory.vue) |
| [Host 推演](../../../apps/host/src/simulation) | 临时 SQLite、正式引擎装配、剧本执行与断言 | [simulation](../../../apps/host/src/simulation/simulation.ts)、[scenario](../../../apps/host/src/simulation/scenario.ts) |
| [隔离测试实例](../../../apps/host/src/simulation/debug/service.ts) | 一份工程可有多个独立试验。工作台与外部 Agent 经同一服务读取用例、提交桩回复、推进或核对轨迹。实际能力由服务的 `describe` 给出。2026-12-29 核对。 | [公开协议](../../../packages/sdk/src/debug)、[工程适配](../../../apps/host/src/editor/debug-project.ts)、[实例](../../../apps/host/src/simulation/debug/session.ts)、[命令行](../../../apps/host/src/cli/debug.ts)、[工作台](../../../apps/launcher/src/creator/FrameLab.vue) |
| [环境模式](../../../apps/host/src/simulation/environment/) | 实验性评测入口。服务冻结一份工程发布副本，为外部控制程序管理隔离实例和共享快照。会话按角色交付授权请求，按封闭回合释放采样记录。事实仍由 Core 提交。2027-01-01 核对。 | [命令行](../../../apps/host/src/cli/environment.ts) → [回环服务](../../../apps/host/src/simulation/environment/server.ts) → [实例管理](../../../apps/host/src/simulation/environment/service.ts) → [会话](../../../apps/host/src/simulation/environment/session.ts) · [接入指南](../guides/environment-mode.md) |
| [tests/support](../../../tests/support) | 回归测试共享装配与夹具 | [说明](../../../tests/support/README.md) |
| [tests/experiments](../../../tests/experiments) | 非默认运行的研究与真实模型探针 | 默认回归与生产代码不可反向依赖 |
| [experiments](../../../experiments) | 冻结研究与历史证据 | [索引](../../../experiments/README.md) |
| [scripts/build](../../../scripts/build) | Node 产物、CLI 与独立资源复制 | [backend](../../../scripts/build/build-backend.mjs)、[CLI](../../../scripts/build/build-worldpack-cli.mjs)、[Node 记忆资源](../../../scripts/build/copy-memory-runtime.mjs) |
| [scripts/release](../../../scripts/release) | Windows 便携包组装与检查 | [构建说明](../../../scripts/release/BUILD.md)，B10 不运行 B11 发行验收 |
| [世界包示例](../../../examples/public-world/README.md) | 显式选择玩法的作者内容 | [拿刀拆信场景](../../../examples/public-world/opener.scenario.json) |
| [作者 Skill](../../../skills/perspectra-creator) | 随程序提供的创作指导与工具 | [入口](../../../skills/perspectra-creator/SKILL.md) |

## 软件包与公开出口

子入口用于限制加载依赖；providers／plugins 不提供汇总所有能力的根入口。

| 包 | 职责与入口 | 边界 |
| --- | --- | --- |
| [sdk](../../../packages/sdk) | `@perspectra/sdk` 的强类型作者与能力契约；`/contracts` 的 ID、事件、规则、JSON 和展示数据 | 不依赖实现；[玩法定义](../../../packages/sdk/src/gameplay.ts)、[基础契约](../../../packages/sdk/src/contracts/index.ts) |
| [core](../../../packages/core) | 根入口 WorldApplication；`/kernel`、`/store`、`/runtime`、`/memory`、`/interactions`、`/agents` | 权威事实、授权投影、原子提交、分支、资源、受控执行；不导入具体能力或玩法。[执行](../../../packages/core/src/application/execution-engine.ts)、[活动进度折算](../../../packages/core/src/application/activity-progress.ts)、[分支顺序](../../../packages/core/src/application/logical-order.ts)、[场景范围](../../../packages/core/src/application/scene-access.ts)、[提交协调](../../../packages/core/src/application/round-coordinator.ts)。[因果投影](../../../packages/core/src/application/causal-lod.ts) 由 Core 显式启用，仅对已证明封闭的周期移动合并空检查点。规则读取与负占位查询先按逻辑序追平，共用[习惯裁定](../../../packages/core/src/application/habit-execution.ts)和预算准入。挂起记录随事件前缀重放，未具化的计划不进入存档。 |
| [providers](../../../packages/providers) | `/attention`、`/activities`、`/status`、`/knowledge`、`/communication`、`/contexts`、`/character-loop`、`/scheduler`、`/llm`、`/memory-none`、`/scripted-model`、`/chat`、`/mind`、`/presentation` | 默认可替换实现，含可选的授权观察筛选与合并复核。Host 装配 [mind](../../../packages/providers/src/mind/index.ts) 的反思配置、提名、提示词与习惯计划，[presentation](../../../packages/providers/src/presentation/index.ts) 渲染已授权观察并校验玩家展示文档，chat 提供执行反馈话术。Core 保留授权、预算、低风险裁决、撤权复核与原子提交。启用冻结上下文时，contexts 组织分段，chat 在适配供应商请求后按整包预算轮换。脚本模型只替代调用传输，保留正式 DecisionService 授权组装。浏览器使用 `/chat/preset` 等纯子入口，不加载模型适配 |
| [plugins](../../../packages/plugins) | `/rpg`、`/trpg`、`/cards`、`/dice`、`/pacing` | 原生玩法；牵手／松手已迁入世界包脚本，不再提供基础交互包导出。自主机会策略与调度共享实现，实际保留在 providers/scheduler |
| [memory-core](../../../packages/memory-core) | Node 长期记忆、本机 Ollama 与 OpenAI 兼容嵌入、E5 离线回退和独立注意力编码进程。`/paths` 只含路径和持久 ID | Host 在 [memory-composition](../../../apps/host/src/memory-composition.ts) 装配两项独立选择，[embedding](../../../packages/memory-core/src/node/embedding.ts) 处理批量编码与回退。静态校验不加载记忆 worker |
| [world-pack](../../../packages/world-pack) | 格式、编译、校验、工作台和 CLI 共用的[字段与引用选择](../../../packages/world-pack/src/editor-fields.ts)、[配置范围](../../../packages/world-pack/src/editor-config.ts)与[知识条件](../../../packages/world-pack/src/editor-knowledge.ts) | 动态推演与断言由 Host 执行 |
| [frontend](../../../packages/frontend) | 公共客户端、默认舞台、参数表单、控件与授权只读面板 | 不依赖 Node Host；[默认模板](../../../packages/frontend/src/default-template.ts)、[通用展示](../../../packages/frontend/src/gameplay-widgets.ts) |
| [jev-audit](../../../packages/jev-audit) | 独立实验审计与可选插件 | 仅显式实验启动参数触发动态导入，不进入默认 RP 组合 |
| [testkit](../../../packages/testkit) | 跨包测试构造 | 内部测试工具，不是玩家入口 |

旧 npm 名称不设置兼容壳，维护中的消费者共同迁移；持久插件 ID 仍为 `official-*`。`desktop:build`、`worldpack`、`experience:web`、`launcher:*` 命令名与便携产物文件名保留，以免改变用户操作入口。历史分批职责与判断保存在原实施记录中。

## 从行为回到代码

NPC 初始关注由 [World Pack 编译器](../../../packages/world-pack/src/compiler.ts)写入清单。[Core](../../../packages/core/src/store/initial-attention.ts) 从清单派生开局私有策略，存储层校验策略内容。[观察扫描](../../../packages/core/src/application/attention.ts)限定角色可见范围，[Providers](../../../packages/providers/src/attention/index.ts) 负责本地匹配或调用显式配置的复核模型。

搜证：CLI → Host 推演 `runScenario`／`LensSimulation` → WorldApplication 公共执行周期 → `gameplay-runtime`／`round-coordinator` → SQLite → 推演核对正式裁定、角色观察和玩家面板断言。详见[代码路线](code-walkthrough.md)。

Launcher 与 Host 同为应用代码：Launcher 管理实例与连接，Host 提供装配及运行。它们不把玩法规则复制进管理端。Host 的 `/play-settings` 与 `/plugin-settings` 是共享纯配置公共出口，Launcher 可在浏览器导入；真实 browser 打包闭包各只有一个文件，其他 Node Host 运行时导入仍被禁止。源码导入检查、SDK／RPG 实际加载探针、静态校验和隔离目录入口测试分别验证不同边界，不能互相替代。

2026-11-16：`plugins/cards` 包含无 Host 依赖的纯牌局、三个规则、原生活动适配和可信舞台；复用公共保存树与操作，不依赖 RPG，详见[卡牌指南](../guides/cards.md)。
