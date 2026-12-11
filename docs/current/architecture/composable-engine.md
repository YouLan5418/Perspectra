# Perspectra 可组合游戏引擎架构

本文说明当前已落地的可组合引擎架构与分层边界。公开接口与强类型契约以 [packages/sdk](../../../packages/sdk/src/index.ts) 与 [核心与插件规范](plugin-standard.md) 为准；旧版未合包时期的历史实施清单与批记录见 `docs/superpowers/plans/`。

## 1. 核心原则与四层职责

Perspectra 将**核心世界事实、可替换能力机制、可组合玩法插件与世界包内容**分离：

| 层次 | 对应目录 | 核心职责 |
| --- | --- | --- |
| **Core（不可替换核心）** | [packages/core](../../../packages/core/src/application/world-application.ts) | 维护 `World Event Log`、认知隔离、权限校验、规则裁定与原子提交、分支与故事线、执行资源与请求硬预算 |
| **Capability Provider（能力服务）** | [packages/providers](../../../packages/providers/src) · [packages/memory-core](../../../packages/memory-core/src) | 通过 Cordis 服务提供可替换的调度、单角色循环、上下文组装、长期记忆、知识选择、状态/活动/通信解释与 LLM 传输 |
| **Gameplay Plugin（玩法插件）** | [packages/plugins](../../../packages/plugins/src) · 第三方包 | 通过 [defineGameplay](../../../packages/sdk/src/gameplay.ts) 自描述注册状态、操作、方法、限制、`afterAction` 与 `onCycleEnd` |
| **World Pack（世界包）** | [packages/world-pack](../../../packages/world-pack/src) · 作者内容 | 声明角色、地点、物品、开局认知、作者脚本与启用插件/服务列表；脚本钩子不得碰 `@perspectra/sdk` 与 Cordis |

**Cordis 生命周期隔离**：每个运行中的世界或分支派生独立实例作用域（[instance-scope.ts](../../../packages/core/src/runtime/instance-scope.ts)）。实例关闭、切线或取消时由所属 Fiber 统一释放服务与等待，迟到异步结果不能向已关闭世界提交或调用宿主能力。

## 2. 核心稳定边界与信任模型

- **权威事实与叙事分离**：`World Event Log` 是唯一权威事实来源；模型输出只提出行动（`perform`）或表达（`publish`），不得凭叙事台词改变物品归属、位置或机制状态。不把全部对白/神态硬编码为闭合枚举，也不默认增加语义分类器。
- **权限与认知隔离**：每个角色只接收自己有权感知的观察、已知状态与记忆来源；活动内 `private` / `internal` 视图与主舞台严格按角色隔离。
- **行动合法性分工**：`offer` / `policy` 基于授权已知视图生成合法候选与目标；提交前 `Rulebook` / 唯一处理器读取权威状态重校验并原子提交。
- **第三方信任边界**：主干与官方插件守住安全与事实不变量；第三方原生插件属于可信代码（不做进程沙箱），但官方 SDK 默认路径必须避免无意绕过不变量。

## 3. 能力接缝与玩法定义入口

能力提供者、核心消费端与玩法插件通过 [packages/sdk](../../../packages/sdk/src/index.ts) 与 [packages/sdk/contracts](../../../packages/sdk/src/contracts/index.ts) 解耦：

- **可替换能力接缝**：`ctx.scheduler`、`ctx.characterLoop`、`ctx.decisions`、`ctx.contexts`、`ctx.memory`、`ctx.knowledge`、`ctx.llm`、`ctx.status`、`ctx.activities`、`ctx.communication`、`ctx.rules`、`ctx.worldEvents`。具体必需/可选契约与故障归因见[核心与插件规范](plugin-standard.md)与[机制契约](mechanism-contracts.md)。
- **强类型玩法定义**：玩法插件通过 `defineGameplay` / `defineOperation` 声明状态键、参数 Schema、方法、`restrictions`、单层 `afterAction` 与 `onCycleEnd`；包内脚本通过 [bindNativeGameplay](../../../packages/sdk/src/native-gameplay.ts) 适配为同一套 `GameplayDefinition`。

## 4. 受控执行边界、调度与决策链路

- **请求硬预算**：[execution-engine.ts](../../../packages/core/src/application/execution-engine.ts) 在激活入口原子检查实际激活次数、并发数与期限（公共默认 27 激活 / 2 并发 / 270 秒，Host 按入口配置授予；单角色请求仅授予 1 次激活）。
- **调度与唤醒（Scheduler & Wakeup）**：`ctx.scheduler` 只分配处理机会并管理有界循环，不得规定角色情绪、策略或对白。多种 `WakeupSource` 经 `ctx.scheduler.registerWakeup` 叠加提名并在核心合并后进入 [CharacterTurn](../../../packages/core/src/application/character-turn.ts)。
- **Decision / Memory / LLM 分工**：`CharacterTurn` 构建授权视图与近期经历并检查新鲜度；`ctx.memory`（默认 Node Core 或插件）补充长期回忆；`ctx.contexts` 按顺序扩展授权材料；`ctx.llm` 经统一传输协议调用模型，发送与用量计数由 [execution-observation.ts](../../../packages/core/src/application/execution-observation.ts) 独立记录。

## 8. StateService 与原生状态注册

> 保留本节编号以兼容既有架构索引引用；状态运行时与脚本细节见[创作者运行时](creator-runtime.md)。

- **双入口统一校验**：世界包既可声明轻脚本（`scripts/status.js`、`scripts/gameplay.cjs`），也可启用原生玩法插件（`GameplayRuntime`）；两套定义不得占用同一个状态键。
- **已知视图与真值分离**：`projectState` / `policy` 只收到按角色授权裁剪的 `knownStatus`；裁定阶段（`resolve` / 唯一处理器）才读取模块所属真值并输出待校验的状态变更。
- **持久化与分支恢复**：状态变更加以事件形态原子写入 `World Event Log`；分叉、重开与末端回合重新生成均沿事件前缀重放或校验模块数据版本，不保留绕过核心的外部状态表。

## 9. ActivityService 与多角色活动

- **原生活动与包内活动**：[official-activities](../../../packages/providers/src/activities/index.ts) 与原生玩法 `GameplayActivityDefinition` 共用核心 `ActivityState` 生命周期（`startActivity` / `pause` / `resume` / `abandon` / `escape`）及 `private` / `internal` 隔离。
- **调度与局内信息**：活动期间的轮次选择与自动步骤由活动策略/宿主适配协同核心执行器驱动，旁观者仅按普通场景观察权限收到公开表达，不接触局内私有状态。

## 10. CommunicationService 与观察投递

- **投递边界**：`ctx.communication` 负责联系人候选与消息正文计算；核心仍独立校验发送者、当前联系人授权关系、行动范围与 `observation.upsert` 投递受众。
- **错误降级**：若消息本身已成功提交而插件格式化说明失败，宿主降级为基本结果提示并记录诊断，不撤销已提交事实。

## 11. 规则组合与执行周期结算

- **限制合取与唯一处理器**：同一操作适用的所有 `restrictions` 在候选与执行前取合取（任一拒绝即不可执行）；每个操作仅允许一个主处理器负责裁定计算，避免多插件暗中改写同一效果。
- **单步操作与单层 `afterAction`**：主操作生成候选效果后，所有受影响的模块读取同一主结果快照执行一层 `afterAction`（不再触发第二层递归衍生）；冲突由所属模块 `combineChanges` 显式归并，否则整步回滚丢弃。
- **统一 `onCycleEnd` 与有限恢复**：正常执行周期结束且具备结算资格时（非取消、非预算截断、非澄清重放），核心按依赖次序与稳定 ID 执行结算钩子并分别原子提交。已提交事实必须一致；未提交的反应计划、机会提名与临时计算允许直接丢弃。

## 12. 原生插件与包内轻量脚本

- **作者层 vs 插件层**：世界包作者面向清单与纯脚本钩子（`worldpack validate/test` 静态校验），不得直接导入 `@perspectra/sdk` 或 Cordis；原生插件面向强类型 SDK，在受控生命周期内运行。边界由 [check-host-boundaries.mjs](../../../scripts/check-host-boundaries.mjs) 机械强制。

## 14. 软件包参考布局、应用端与默认展示

> 保留本节编号以兼容既有架构索引引用；完整包清单与入口文件见[目录与模块地图](modules.md)。

| 目录 / 包 | 职责边界 |
| --- | --- |
| [packages/sdk](../../../packages/sdk) | 冻结的 P0 公开契约（`.` 与 `/contracts`），不依赖实现 |
| [packages/core](../../../packages/core) | 核心执行器、SQLite 事件存储、权限投影、原生玩法运行时（不直接导入具体玩法或 Provider） |
| [packages/providers](../../../packages/providers) | 官方可替换能力实现（调度、循环、上下文、知识、通信、活动、状态、LLM、脚本模型等） |
| [packages/plugins](../../../packages/plugins) | 官方原生玩法插件（`/rpg`、`/trpg`、`/cards`、`/dice`、`/pacing`） |
| [packages/memory-core](../../../packages/memory-core) | 基于 Node worker + `onnxruntime-node` + 本地 E5 资产的长期记忆运行时 |
| [packages/world-pack](../../../packages/world-pack) | 冻结的 P0 世界包格式编译、校验、编辑器字段与 CLI |
| [packages/frontend](../../../packages/frontend) | 浏览器安全公共舞台组件、动作表单、只读面板与默认模板（不依赖 Node Host） |
| [apps/host](../../../apps/host) | Node Host 组合根、HTTP/Web 服务、编辑器后端与无头推演驱动 |
| [apps/launcher](../../../apps/launcher) | Tauri + Vue 桌面管理端与创作者工作台（不藏业务规则，不绕过 Core 提交） |

**默认展示与动作表单**：公共 `PlayerView` 按授权投影 `actions`（分组与参数 Schema）、`controls`、`statusBar` 与只读 `panels`；社区自定义页面与活动专属舞台运行在沙箱/授权接口之后，不直接接触特权管理 API。

## 15. 生命周期、失败语义与存储完整性

- **业务拒绝 vs 插件故障**：规则或 `restrictions` 拒绝属于正常业务拒绝（保留稳定错误码与原因文案，不锁死世界）；插件抛异常、返回非法数据结构、同步钩子返回 `Promise` 或超时则视为插件故障，丢弃该步未提交效果并保留安全诊断，不污染已提交事实。
- **存储与并发**：SQLite 保持短事务原子提交与 WAL 模式；写租约与模型调用解耦（等待 LLM 时不占写锁），仅在最终裁定提交瞬间持有写租约并复核最新世界头。

## 16. 旧清单与当前实现的对应

> 保留本节编号以兼容既有架构索引引用。

- `@perspectra/*` 包合并（B10）、Cordis 实例作用域（B2）、核心执行硬预算与 `onCycleEnd`（B3）、原生玩法定义（B4）、服务组合与唤醒（B5）、RPG/TRPG/卡牌接入（B6–B11）及 Node 记忆运行时均已合入主干实现。
- 旧 `@harness-world/*` 命名、基础交互包（牵手/松手等已下沉至世界包 `scripts/gameplay.cjs`）及 `--memory-native` 均已退役删除，不设兼容壳；P0 公开契约稳定边界由 [tests/host/p0-public-exports.test.ts](../../../tests/host/p0-public-exports.test.ts) 与 [check-host-boundaries.mjs](../../../scripts/check-host-boundaries.mjs) 共同守护。
