# 向 Perspectra 下一代主架构演进的实施方案（源码核校定稿版）

2026-12-17 · 架构合议定稿版（Antigravity + GPT-6.3 Astra 结合现行生产源码联合核校）

> **依据与边界声明**：
> - 本方案承接 [v0.3.1 冻结规格](2026-12-16-character-mind-autonomous-policy-v0.3.1-frozen.md)、[P0–P2B 实测复盘](2026-12-16-character-mind-experiment-retrospective-p0-to-p2b.md) 及 [闭环 1 + 2 证据包](2026-12-16-character-mind-closure1-2-final-evidence.md)（含终审后定向收口，实验目录 `experiments/mind-runtime-p0/` 共 104/104 确定性回归通过），并已逐项核对 Perspectra 现行 `@perspectra/*` 与 `apps/host` 生产源码。
> - **实验证据校准（不做扩大承诺）**：
>   - 104 项测试属于实验沙盒确定性回归，不等于生产集成回归；
>   - P2-LOD 实测的 `6.66×–10.72×` 为内存全员投影耗时加速比（100 人场景步进由 `201,623 → 6,618`），尚无真实 SQLite 写入次数与锁竞争基线；
>   - 无缓存代理链路“约 19.8% 节省”是基于相邻两次 L2 实测费用的估算值，尚非生产链路 A/B 实测；
>   - P1-A（24 条 3 哨兵盲测观察级 Recall `90.9%` / F1 `0.8333`，目标哨兵召回率尚待补测）保留为实验候选方案；P1-B 真实模型严格分化与第 5 天自主和解均未完整通过，继续作为 Phase 2 独立验收项。
> - **公开契约原则**：本方案确立演进路线与边界规则，**不在此刻提前冻结下一代 `@perspectra/sdk` 或 `@perspectra/world-pack` 公开契约**；任何跨越现有公开契约的最小接口变更，均在进入对应实施子阶段前单独确认，未确认结构留在实现包内部。

---

## 1. 总体结论与演进路线决策

### 1.1 保留的四项核心方向
实验证据已足够支持架构方向判断（继续扩大实验沙盒规模的边际收益有限），以下四项能力作为下一代主架构主线保留：
1. **四层弹性意识（L0 低风险日常习惯 / L1 授权注意力 / L2 主决策与否决权 / L3 后台增量反思）**；
2. **封闭行动生命周期与受控外部回调**（与既有正式活动状态机解耦不冲突）；
3. **授权来源驱动的渐进注意力与可插拔编码能力**；
4. **结构化前缀缓存友好上下文 + 同源按需投影（LOD）**。

### 1.2 演进路线：现行 `@perspectra/core` 内平滑演进，缩小首批范围
**决策**：**在现行 `WorldApplication` / `WorldStore` / `WriterLeaseService` / Cordis 可组合边界内分阶段演进，不另起炉灶重写第二引擎，也不直接照搬实验沙盒内存模型。**

关键修正（基于生产源码实情）：
- 现行主干并不存在“整个执行周期单事务回滚”——真实语义是**单次权威 Round 原子提交，执行周期内多个钩子分别经 `executeWorldRound()` 按序提交**（见 `execution-engine.ts`、`world-application.ts`、`round-coordinator.ts`、`character-turn.ts`）。后续演进继续维持单 Round 原子提交与唯一权威提交入口。
- 优先打通**生产时间语义、全链路来源撤权、运行实例/重演代次隔离、L2 自主否决权**四项底座，再让 L0 / L1 / L3 / LOD 各自带着清晰产品收益分批进入主干。
- **存档兼容策略（已确认）**：本轮下一代主架构演进**不要求兼容升级前旧存档**；允许在演进分支/新工作树中直接推进新 Schema、Manifest 事件注册表与激活结构，但**仍严格保留 `assertManifestEvents()` 与新世界内部的一致性/幂等校验**，防止静默数据损坏。

### 1.3 不可退让的产品与架构优先级
严格遵循 [AGENTS.md](../../../AGENTS.md)：**角色主体性与自然表达 > 玩家自由互动 > 认知隔离 > 权威事实一致 > 代码简洁**。
- 调度、节奏、注意力漏斗与反思机制只能提供刺激、机会、预算或低风险习惯编译，**不得预先规定角色台词、情绪或行为策略**；
- 真实 RP 验收不得把“必须达成某种和解/特定剧情走向”设为唯一通过条件，必须尊重角色自主拒绝、沉默或推翻习惯的权利。

---

## 2. 包职责边界与核心概念归属

依赖方向严格以 `scripts/check-host-boundaries.mjs` 与 `tests/host/p0-public-exports.test.ts` 为准：
- Core 禁止直接依赖 Providers、Memory Core、Plugins、WorldPack；
- Providers 与 Memory Core 禁止直接导入 Core（Plugins 仅保留 `@perspectra/core/interactions` 既有例外）；
- 世界包**作者脚本**严禁导入 `@perspectra/sdk` 与 Cordis；
- 新增向量/能力装配点受 Host composition 白名单约束（如 `apps/host/src/official-bundle.ts`、`apps/host/src/memory-composition.ts`）；
- Launcher 浏览器代码仅允许使用 `browserExports` 白名单入口。

### 2.1 八个包的演进职责边界

| 目录 / 包 | 演进职责 | 边界硬约束 |
| --- | --- | --- |
| **`@perspectra/sdk`** | 承载已确认的公开数据契约、插件注册接口与纯能力类型 | 不依赖实现；不提前增设 `/mind`、`/attention` 等新子入口；跨包最小契约在对应阶段开工前单独确认 |
| **`@perspectra/core`** | 权威事件日志、规则裁定、全链路来源授权、逻辑时钟与同刻提交序、行动/唤醒生命周期、运行实例代次、单 Round 原子提交 | 不导入具体玩法、LLM 或向量实现；不把具体游戏规则或世界日程硬编码回 Core |
| **`@perspectra/providers`** | 默认调度策略（`providers/scheduler`）、L1 注意力算法、L2 决策/多工具协议与 `chat/provider.ts`、S0–S4 上下文分段组织、LLM 序列化预算校验、供应商缓存参数（`prompt-cache.ts`）与 L3 提示词生成 | 不绕过 Core 写入状态；不直接反向耦合 `memory-core` 内部实现 |
| **`@perspectra/memory-core`** | 本地 Node E5 推理与资产管理、长期记忆检索索引、Worker 生命周期；分两步演进（先仅为 L1 提供受控独立编码，再按需评估长期记忆后端替换） | 不引入 Python 依赖；L1 超时不得杀掉正在承担长期记忆的 Worker；明确本地 E5 依赖装配与资产准备（未配置时默认回退 `officialMemoryNoneProvider`） |
| **`@perspectra/plugins`** | 原生玩法通过 `defineGameplay` / `OperationDefinition` 声明受控操作、`physicalEffects`、低风险习惯资格与可选 `ActionFootprint` | 缺失声明的旧插件默认保持完整执行语义 |
| **`@perspectra/world-pack`** | 静态世界内容、作者格式校验、Manifest/Genesis 编译、Pack Hash 与编辑器支持 | 新增地点营业时间或 L0 白名单属于**公开格式变更**，须先确认真实世界包需求并走显式兼容与迁移方案，作者脚本禁碰 SDK/Cordis |
| **`apps/host`** | Cordis 装配根、会话与周期编排（`world-runtime.ts`）、故事节点与末端重演（`story-nodes.ts`、`tail-runtime.ts`、`tail-storage.ts`）、独立世界事件（`world-events.ts`）、授权读取与 `/creator` 调试快照（`creator-queries.ts`） | 不绕过 Core 提交；保持既有周期顺序与外部执行未知结果语义 |
| **`apps/launcher`** | 桌面管理、玩家舞台、创作者工作台与 `/creator` 调试展示（`DetailPanel.vue` 等） | 仅使用浏览器安全公开入口；玩家默认视图继续严格隔离角色私有策略 |

### 2.2 五个核心新概念的归属与公开策略

> 下表公开入口均为**经逐阶段确认后的目标位置**；未确认前保留在实现包内部，不提前扩张 `p0-public-exports.test.ts` 快照。

| 核心概念 | 首版内部归属 | 确认后的公开入口 | 与既有契约的关系 |
| --- | --- | --- | --- |
| **`ActionHandle`** | `@perspectra/core`（Application + Store） | `@perspectra/sdk/contracts`（仅只读数据描述） | **正式活动继续以 `ActivityState`（`activityKey + instanceId + revision`）为唯一权威**，其句柄视图由活动状态派生；独立持久化 `ActionHandle` 仅用于新增的非活动类跨时刻行动，状态流转仅经 Core 规则提交 |
| **`WakeEnvelope`** | `@perspectra/core` 内部 | **首版不公开** | 保留并复用 SDK 根入口 `WakeupSource / WakeupNomination / SchedulerRound`；插件继续只负责提名，认领/过期/重试/代次控制留在 Core 内部 |
| **`MindPatch`** | `@perspectra/core` 提案校验与提交（提案生成逐步下沉至 Providers） | 跨包前确认纯提案结构于 `@perspectra/sdk/contracts` | 复用既有 `ContextSourceRef` 与授权证据哈希；**认知操作与自主策略操作分开校验、分开投影**，必要时同一 Round 原子提交，不强行塞入现有七类认知记录 |
| **`EmbeddingProvider`** | `@perspectra/memory-core` 实现 + `apps/host` 装配注入 | 确认后作为 `@perspectra/sdk` 根入口独立能力契约 | 与 `MemoryInstance` 分离，允许 L1 在长期记忆关闭或独立配置时运行，避免 Providers 与 Memory Core 互相依赖 |
| **`ActionFootprint`** | `@perspectra/core` 效果分析 + 原生玩法可选声明 | 确认后扩展 `@perspectra/sdk` 的 `OperationDefinition` | 补充既有 `physicalEffects`；存在未知派生效果、远程回调或场景交互时默认完整执行，绝不扩大原有权限 |

---

## 3. 六大关键机制的源码级落地设计与跨层约束

### 3.1 生产时间语义、同刻提交序与活动权威统一
- **区分三种时间，严禁混用**：
  - 存储 `tick`（`WorldStore.commitRound()` 每次权威提交严格 +1）保持不变；
  - 玩家回合（`playerRoundNumber`）与世界包日历（`firstPackTimeCrossing`，当前为 `TURN_DRIVEN`）保持既有语义；
  - **新增世界逻辑时间 / 检查点**：仅由明确的玩家时间投入、规则效果或世界包日历推进；**NPC 反应、反思、唤醒认领、审计与记忆整理默认不消耗世界时间**。没有分钟制日历的旧世界包继续沿用回合或时段语义。
  - **提前至 Phase 1**：观察时刻 `T` 前必须先结算 `<= T` 的相关外部效果，确保行动句柄与预约唤醒一致。
- **保守同刻权威提交序**：
  - 覆盖全部三类权威提交路径（`RoundCoordinator`、`CharacterTurn`、`executeWorldRound`），不依赖 `WeakMap<WorldStore, Promise<void>>` 的单实例串行假设；
  - **删除“仅凭对白受众未扩大即可零等待提交”的假设**：因 `gameplay-runtime.ts` 允许 `activity.onPublished` 在发言后变更活动状态或触发 `afterAction`，首版允许模型并行计算，但进入权威裁定按启动决策时确定的逻辑序号保守串行提交（后续仅在实测证明独立且存在延迟瓶颈时再局部放宽）；
  - 明确区分**“等待模型期间不持有 SQLite 写事务”**与**逻辑写租约持有范围**（须单独审查 `executeWorldRound` 异步准备期的 fencing 租约边界）。
- **`ActivityState` 唯一权威**：不把已有 `ActivityRuntime` 整体重写为第二套句柄状态机，避免嵌套子活动恢复、玩家逃离、暂停存档时出现双状态分歧。

### 3.2 按恢复必要性分层的唤醒体系与 L1 故障隔离
- **不做“全量持久化反应表”回退**（`world-schema.ts` v20 已刻意收敛删除旧反应波次/任务表）：
  - **请求内即时调度（不持久化）**：当场对白引发的即时回应、本轮自主机会继续留在请求内调度与预算边界内；
  - **跨请求持久化（最小集合）**：未来的 `schedule_wake`、长期行动的外部回调、已有持久化回执的独立世界事件（保留 `WorldEventRuntime` 对事件见证与 `pending / claimed / completed` 及“已派发结果未知停止自动重试”的所有权，含 `pack-modules.ts` 外部执行未知结果语义）、以及必要的 L1 观察游标与重试状态。
- **唤醒生命周期修正**：
  - 保持 `WakeupSource.nominate()` 同步契约，不把异步 L1 编码塞进 `registerWakeup()`；
  - 合并唤醒前保留“来源观察 ↔ 命中规则”对应关系，局部撤回一条观察时不误删其余有效来源（解决 P1-1）；
  - 失败跳过粒度按单条唤醒 ID（而非整名角色），过期清理时同事务终结未完成任务（内化 P1-2）。
- **L1 注意力与本地 E5 故障硬隔离（内化 P0-4）**：
  - 向量编码与 L1b 复核各自持有独立可取消超时；
  - L1 接入本地 E5 前，使用真实 Tokenizer 校验完整输入（含 query/passage 前缀及特殊 Token），保留超长拒收并记 `input_rejected` 审计推进游标（不依赖 `e5.ts` 默认静默截断，不吞错）；
  - 暂时性超时/故障记录待重试序号并跳过，**绝不阻塞其余观察、其他角色与时钟**，且 L1 超时不得关闭承担长期记忆的 E5 Worker。

### 3.3 全链路来源撤权与运行实例/重演代次隔离
- **补齐现行生产模块撤权读取缺口（实测已复现）**：
  - 现行生产源码中 `observation.remove` 会从 `CharacterViewBuilder` 投影移除记录，但 `SchedulerRound.observationsSince()` / `wakeups()` 与 `AuthorizedSourceStore.sources()` 仍按历史 `observation.upsert` 返回已删序号。
  - **统一来源引用**：复用 `ContextSourceRef`（`sourceKind / sourceId / sourceSeq / sourceHash`），覆盖普通观察、`known_status`、`self_observation`、认知证据、记忆摘要/索引、调度刺激、L0 习惯、L2 已知唤醒派生策略、冻结上下文，以及**激活内临时工具 transcript 与派发前缓存**。
  - **区分三类撤权后果（不篡改客观历史）**：
    1. 未提交或派生策略/行动：静默取消，封存私有回执，不发普通 `callback` L2 唤醒，不向同名新习惯写入冷却；
    2. 未派发模型请求与失效派生上下文：立即失效重建，零残留外发；
    3. **已提交的客观世界行动、位置与状态**：继续作为权威历史事实保留，严禁直接回滚客观历史，仅允许经规则产生合法补偿事件。
- **运行实例代次与故事节点/末端重演兼容（提前至 Phase 1）**：
  - 普通只读开关 Store（如 `world-reader.ts`）**绝不递增 `runtimeEpoch`**，仅在可写运行时接管世界控制权、维护退出或隔离恢复时建立新有效代次；
  - 派发前（L1a→L1b 间、L2 派发前、L3 派发前）、迟到结果安装前与提交前统一校验 `(instanceScope, worldAddress, branchId, worldVersion, runtimeEpoch, authorized)`，区分正常父子分支共存、同世界接管、历史只读副本与 `tail-runtime.ts` 候选重演副本；
  - 后台 L3 允许事务外计算，但**结果安装须对齐既有受控结算边界与 `tail-storage.ts` `assertSettled()` 条件**，防止玩家回合结束后的后台 `character.reflect` 静默推进 `headSeq/tick` 破坏末端回合重演资格；
  - 句柄 ID 在有效世界历史内唯一即可，不要求跨所有数据库副本全局单调。

### 3.4 四层心智接入顺序与多工具协议边界
- **必须先赋予 L2 否决能力，再开启 L0 自动执行**：
  - 顺序为 `2A L2 查看/拒绝/retire_habit → 2B L3 提案与增量提交 → 2C L0 低风险执行 → 2D L1 注意力 → 2E S0–S4 上下文`。
- **原位升级 `character-reflection.ts`**：
  - 保留 `reflection-triggers.ts` 与带哈希来源收据，分离提案生成（逐步迁至 Providers）与 Core 权威提交；
  - 修复 `character-reflection.ts:485` 的固定 `committed.afterSeq + 2` 假设，改为读取实际提交后序号；
  - 认知操作（既有 5 类开放投影 / 7 类底层投影）与自主策略操作（`habit / proposedIntent / sentinel`）分开校验与投影，按需同一 Round 原子提交。
- **多步 / 并行 / 异步输出协议与独立验收（Phase 2A 开工前另出专项规格）**：
  - **内部有序提案与角色自主权**：官方实现逐步统一为有序意图提案（`TurnProposal`），区分只读查询（`query`）、自由表达（`express`）、受控世界行动（`world_action`）与私有策略操作（`mind_op`），保留旧单决策兼容及明确的主动结束语义。首版优先实现 L2 查看与 `retire_habit`，允许角色停用习惯而不公开发言；保留 `expressionOnly`（含 `sceneConversation`）、`beforeActionExpression` 与 `continueAfterPublish` 的既有外部语义兼容。
  - **线上双轨与契约隔离**：支持原生多工具及稳定单工具承载两种 Wire，稳定原语工具名与外形以保护 S0 前缀缓存，动态操作和权限由授权上下文及 Core 规则决定；保留既有活动、脚本、预设和插件路径，原生工具能力逐连接实测启用（不复用现有 `schemaMode: 'native' | 'gateway'` 作为并行工具开关），`pi-ai` 完整 transcript（含思考块/签名/调用关联）留在传输层，与纯提案和脱敏诊断视图分离；未确认结构保留在实现包内部。
  - **分步执行与授权续接**：只读查询不持有世界写租约、不推进存储 `tick`，受独立读取上限、模型总预算和激活期限共同约束（首版与写操作分批，避免依据未返回查询预先写入）；后续请求可追加完整工具回执与最新授权增量，来源撤权、受众变化、活动换版或实例失效时重建上下文，严禁放行当步已过期的写操作；区分模型已读前缀 `asOfWorldSeq`、最新提交 `headSeq` 与记忆窗口 `shortTermAfterSeq`。
  - **并行生成与有序提交**：同批独立只读查询可有界并发；写操作先在写锁外做整批静态冲突与预算检查，再按同刻逻辑提交序逐项重新裁定，维持单 Round 原子提交。前序失败或场景/活动条件变化后停止依赖项，保留已提交事实并返回真实结果和跳过原因。
  - **异步行动与恢复**：短只读 I/O 在事务与租约外执行；跨时刻长行动复用 Phase 1 的句柄、检查点、实例代次与回执机制，外部写行动先短事务提交最小受理事实与稳定 `actionId` 再释放租约派发，启动受理后结束当前工具调用，完成结果经有效历史核验（允许新实例重绑后接收既有排队行动合法终态）以新事件和授权观察进入后续激活；外部结果未知时禁止盲目重试，正式活动仍以 `ActivityState` 为唯一权威，未来 MCP 经显式映射 Capability 接入而不暴露裸 MCP 工具表。
  - **独立验收**：原生多工具、增量 transcript 与长行动分别验证调用关联、格式恢复（按调用/索引定位、不无限扩预算）、撤权、预算、受众、已提交前序保留、崩溃恢复及候选隔离；真实厂商成本和中文 RP 自然度通过后再决定默认启用范围。

### 3.5 S0–S4 上下文分段与 Prefix Caching 四段分工
打破“仅改 `providers/contexts` 即可完成”的误判，按真实请求链路明确四段职责：
1. **Core（`world-runtime.ts` / `CharacterViewBuilder`）**：提供带授权来源（`ContextSourceRef`）与截止序号的角色视图，并为候选意图/习惯/哨兵过期写入增量投影事件（解决 P1-3）；
2. **Providers（`providers/contexts`）**：组织 S0–S4 冻结分段与轮换策略，设立 S1 关键原文分级配额上限；
3. **LLM 适配层（`character-decision.ts` / `providers/llm` / `character-context-text.ts`）**：在预设、工具定义与格式重试完成后按**完整请求级真实 Token 预算**校验并触发轮换，并明确剔除仅用于诊断的 `decisionId` 等动态元数据避免污染模型上下文；
4. **Chat 传输与计量层（`chat/provider.ts` / `prompt-cache.ts` / `execution-observation.ts`）**：保留 `prompt-cache.ts` 对供应商参数的独立适配（含 DeepSeek 自动 `passive` 避免破坏前缀复用）；在 `execution-observation.ts` **分别计量逻辑决策次数、实际模型发送次数、HTTP 尝试次数、缓存命中与成本字段**，并校验 `0 <= cached <= prompt` 合法区间（内化 P1-7）。

### 3.6 同源因果保真 LOD（Phase 3）
- **唯一规则入口**：绝不维护两套独立规则裁定逻辑；Core 统一处理营业时间（含跨午夜语义）、观察与同刻外部效果结算序、主观决策预算准入以及“确认无人”负占位一致性校验（解决 P1-4 & P1-5）。
- **渐进安全延迟**：`ActionFootprint` 补充 `physicalEffects`；任何存在未知派生效果、远程回调或场景交互的操作默认完整执行，仅对证明安全的操作启用远场按需投影。

---

## 4. 原模块保留、升级与收敛清单

依据生产源码逐项核校，拒绝“一刀切合并”导致权限、预算、重演与插件生命周期退化：

| 现行模块 | 实际源码职责 | 演进动作 | 说明 |
| --- | --- | --- | --- |
| `apps/host/src/runtime/autonomy-runtime.ts` + `providers/scheduler/autonomy-policy.ts` | `dueForStatus()` 认知可见性、`rulebooks()` 权限校验与 `permits` 策略 | **保留权限与触发判断，仅统一机会派发** | L0 自动行动同样必须过现有 Rulebook 权限链 |
| `apps/host/src/runtime/pacing-runtime.ts` | 节奏选拔、活动/世界事件受控效果、重演随机记录 | **保留节奏机制，仅统一角色机会输出** | 节奏继续只提供外部刺激与受控效果，不得规定角色策略/台词 |
| `packages/core/src/application/scheduler-execution.ts` | 插件受控读取、结果规范化、异步回合追踪、`control.activate()` 预算与生命周期边界 | **保留并扩展执行保障** | 真正的默认调度循环位于 `providers/scheduler/index.ts` 与 `activity.ts` |
| `apps/host/src/runtime/world-events.ts` + `world-runtime.ts`（`#deliverWorldEventWakes` / 周期顺序 `-25..-10`）+ `pack-modules.ts` | 独立事件见证回执、`pending/claimed/completed`、已派发未知结果停重试、固定周期阶段顺序 | **保留事件回执所有权与未知结果语义，统一角色激活与预算** | Phase 1 保留现有周期顺序，经场景回归后才允许调整跨阶段优先级 |
| `apps/host/src/runtime/activity-runtime.ts` / `activities-runtime.ts` + `packages/core/src/application/activity-state.ts` | 正式活动唯一前台、嵌套暂停/恢复、玩家逃离 | **保留为正式活动唯一权威** | 句柄按 `activityKey + instanceId + revision` 派生映射，不建双状态 |
| `packages/core/src/application/character-reflection.ts` + `reflection-triggers.ts` | 受控证据、触发选角、预算与认知提交 | **原位升级合流** | 分离提案生成与 Core 提交，消除固定 `afterSeq + 2`，分轨校验认知与策略 |
| `providers/contexts` + `character-decision.ts` + `providers/llm` + `character-context-text.ts` + `chat/provider.ts` + `prompt-cache.ts` | 跨层授权组装、序列化、传输与缓存参数 | **按四段职责联合演进** | `prompt-cache.ts` 保持独立厂商参数适配；`execution-observation.ts` 补齐缓存计量 |
| `packages/memory-core`（`e5.ts` / `e5-client.ts` / `e5-worker.ts` / `retrieval.ts` / `core-memory.ts`） | E5 截断/单 pending Worker/384 维固定索引 | **分两步演进** | 第一步仅为 L1 复用资产并隔离 Worker 与超长校验；第二步按需再开放长期记忆后端替换（模型身份/版本/分词/维度均入索引键） |
| `worldpack` CLI、Launcher 入口、`tests/host/p0-public-exports.test.ts`、`runtime-director` | P0 外部接口与实验分支隔离 | **冻结稳定、同步功能回归** | 按变更同步校验、编辑器、`/creator` 调试页与 Launcher 回归；`runtime-director` 保持隔离 |

---

## 5. 分阶段实施路线图与硬验收门禁

保留 **Phase 0 → Phase 3** 四阶段主线，在阶段内拆分为可独立交付、无门禁倒置的里程碑：

### Phase 0：基线采集、可观测性补齐与契约前置确认
- **核心交付**：
  1. **新存档 Schema / Manifest 演进基线（已确认不兼容旧存档）**：明确本轮演进不负担升级前旧存档兼容与副本迁移，直接按新 Schema（基于现行 `world-schema.ts` v22 演进，已含 Tier 3 `external-action-ledger.ts`）与 Manifest 事件注册表推进；但**严格保留 `assertManifestEvents()` 与新世界内部的一致性校验**，确保全新世界及演进后新存档的激活、重开、分叉与重演 100% 确定性一致；
  2. **可观测性补齐与清理**：在 `execution-observation.ts` 补齐逻辑决策、实际模型发送、HTTP 尝试、缓存命中与成本分项计量字段（含 `0 <= cached <= prompt` 合法性守卫）；清理 `character-context-text.ts` 将诊断字段 `decisionId` 展开进模型上下文的现行缺陷；
  3. **真实基线采集**：在现行主干采集并区分**模型首 Token、完整决策返回、玩家首个可见反馈**（现 `chat/provider.ts` 为 `.streamSimple(...).result()`）、单回合耗时、无效重试率、缓存命中、SQLite 单步写入耗时及 50+ 回合上下文增长曲线；
  4. 确认 Phase 1 涉及的最小跨包契约变更（如有）。
- **硬验收门禁**：
  - 新世界创建、重开、分支与代表世界包基线推演 100% 正常激活且 `assertManifestEvents()` 保持严格生效；
  - `decisionId` 不再进入发往模型的请求正文；`execution-observation.ts` 分项计量与合法区间校验通过单测；
  - `p0-public-exports.test.ts`、`check-host-boundaries.mjs` 与代表世界包基线推演全绿。

### Phase 1：底座统一与跨连接/重演安全（拆分为 1A–1D）
- **1A｜逻辑时钟与同刻裁定**：建立独立于存储 `tick` 与玩家回合的逻辑时间检查点；确立“观察 `T` 前结算 `<= T` 外部效果”；覆盖全部三类提交入口的保守同刻逻辑序裁定，并审查 `executeWorldRound` 逻辑租约边界。
- **1B｜全链路来源撤权与运行实例代次**：统一 `ContextSourceRef` 来源追踪，补齐 `SchedulerRound`、`AuthorizedSourceStore`、反思与当前生产上下文的撤权闭环（不回滚已提交客观历史）；确立可写接管代次（普通读取不改代次）并前移至派发/安装/提交前校验。
- **1C｜持久化预约、独立行动句柄与活动关联**：落地最小持久化集合（未来 `schedule_wake`、独立行动 `ActionHandle` 回调、复用 `WorldEventRuntime` 回执、按唤醒 ID 跳过与过期任务终结）；实现正式活动 `ActivityState` 的派生句柄视图与嵌套/逃离/暂停联调。
- **1D｜Host 存档、故事节点与末端重演闭环**：适配 `story-nodes.ts`、`tail-runtime.ts` 与 `tail-storage.ts`（`assertSettled()`），确保后台计算结果仅在受控边界安装，不破坏末端重演与候选切换。
- **Phase 1 硬验收门禁**：
  - 同刻多排列确定性、崩溃恢复与回调幂等；
  - **现有生产请求链路**（非 Phase 2 冻结段）下对观察/状态/记忆/调度的撤权零残留；
  - 逻辑分叉、双连接接管、历史副本与 `tail-round.test.ts`（候选切换零模型调用、重启仅续选中未来）全绿；
  - 现有活动、独立世界事件与存量世界包零行为回退。

### Phase 2：四层心智（2A–2E）与上下文缓存落地
- **2A｜L2 习惯查看与否决权**：暴露 `retire_habit` 与有限策略提案（兼容单决策路径；原生多工具并行调用按 3.4 规则独立验收）。
- **2B｜L3 授权证据窗口与增量提交**：原位升级 `character-reflection.ts`，分离认知与策略校验/投影，消除 `afterSeq + 2`，再开启事务外计算与受控边界安装。
- **2C｜L0 低风险习惯执行**：接入白名单与 Rulebook 权限重验、同日取消冷却与 `avoid_place_fallback` 完整计数。
- **2D｜L1 授权注意力漏斗**：先仅为 L1 复用本地 E5 资产（真实 Tokenizer 超长拒收、独立 Worker/超时隔离），落地多哨兵合并复核与目标哨兵召回观测。
- **2E｜S0–S4 冻结上下文与轮换**：按 3.5 四段分工落地完整 Token 预算轮换、S1 关键原文配额与策略过期增量投影，并在 `/creator`（`creator-queries.ts` / `DetailPanel.vue`）增加只读调试可见性。
- **Phase 2 硬验收门禁（程序验证与真实试玩严格分离）**：
  - **程序与隔离门禁**：冻结段、轮换后与实际 HTTP 传输请求体的撤权零残留；真实本地 E5 超长私信与 L1b 超时不阻塞时钟与其他角色、不杀长期记忆 Worker；陈旧 L3 结果不复活已停用习惯；
  - **真实模型与成本门禁**：至少两类厂商（直连缓存路线如 DeepSeek、代理/非缓存路线如 Gemini）对比 Phase 0 基线的真实成本、缓存命中与延迟实测；验证 L2 具备自主 `retire_habit` 能力与双分支自然分化（允许角色自主选择拒绝/沉默/修订，不以单一预设结局为通过条件）；
  - **体验门禁（不可省略）**：中文真实 RP 盲评确认角色自然度、活人感与无机械工具腔优于 Phase 0 基线。

### Phase 3：同源因果 LOD、规模压测与生态收口（3A–3B）
- **3A｜`ActionFootprint`、空间占位与按需投影**：在 Core 统一规则入口补齐跨午夜营业时间、负占位约束与主观决策预算准入；对未知派生效果默认完整执行。
- **3B｜真实 SQLite 百人压测与生态收口**：在真实 SQLite 引擎下跑百人世界并发计算、受控单写者提交等待、玩家交互延迟、长会话内存与投影耗时压测；完成存量示例世界包迁移与回退验证；同步 `worldpack` CLI、作者格式（若确认扩展）、编辑器、`/creator`、Launcher 回归与 `docs/current/`、`skills/perspectra-creator/` 活文档；汇总经验证的稳定接口评估正式公开范围。
- **Phase 3 硬验收门禁**：
  - **等价性（分两类）**：① 固定世界输入、随机序列与决策回放的确定性对照测试，规范化权威状态、位置/在场名单、世界事件回执、待决行动/唤醒/预算、跨午夜与负约束 100% 等价；② 真实随机模型试玩独立评估自然度、误唤醒、成本与延迟；
  - **容量与体验**：百人世界下玩家交互延迟达标且无 `WORLDSTORE_BUSY` 抖动；Launcher 真实舞台端到端试玩、故事分叉、末端重演与迁移回退全通；全仓 `corepack pnpm@11.7.0 check` 全绿。

---

## 6. 主要风险、缓释策略与明确不做（Non-Goals）

### 6.1 Top 5 风险与缓释
1. **结构化策略反噬角色自然表达**：L2 否决权（2A）先于 L0（2C）落地；L0 严格限于低风险日常背景，绝不预设对白与情绪；Phase 2 强制经中文真实 RP 盲评把关。
2. **新存档一致性与历史故事线破坏**：虽已明确不兼容升级前旧存档，但绝不放宽 `assertManifestEvents()` 或新世界激活身份一致性校验，确保新世界重开、分叉与重演可靠。
3. **后台异步计算破坏末端重演与分支一致性**：Phase 1D 提前锁定 `tail-runtime.ts`、`tail-storage.ts` 与 `story-nodes.ts` 协同规则，后台反思结果仅在受控结算边界安装。
4. **不同厂商缓存与工具协议分化**：保留 `prompt-cache.ts` 与单决策兼容路径；直连缓存（前缀复用）与非缓存链路（L0 减 L2 + 廉价 L1b/L3）双轨并进，不押注未经生产基线证实的普遍省钱承诺。
5. **百人场景下 SQLite 单写者竞争与内存膨胀**：明确 `WorldStore.withEventReadCache` 是请求作用域前缀缓存而非无锁快照库；压测分别量化并发计算、单写者等待、玩家响应、内存与投影耗时，以实测数据调优而非提前假设数量级削减。

### 6.2 明确不做（Non-Goals）
- 不在 Core 中硬编码具体世界观、营业时间业务玩法、好感度数值或导演脚本；
- 不恢复已在 `world-schema.ts` v20 退役的全量持久化即时反应波次/任务表；
- 不重写已有 `ActivityRuntime` 为第二套活动状态机；
- 不默认引入额外的语义 Grounding 分类器或闭合对白/神态枚举；
- 不将实验性 `runtime-director` 升级为本轮 P0 稳定契约，不对第三方原生插件建设进程沙箱；
- 正式封存 `experiments/mind-runtime-p0/` 的实验原型使命，后续所有演进工作按 Phase 0–3 在主干有序推进。
