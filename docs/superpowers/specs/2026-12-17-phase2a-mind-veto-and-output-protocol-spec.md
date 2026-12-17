# Phase 2A 专项规格：L2 习惯否决权与多步/并行输出协议

2026-12-17 · 基于工作树 `feat/next-gen-mind-phase0`（HEAD `4dd5d110`，已完成 Phase 0 + Phase 1A–1D 底座）

> **依据与边界声明**：
> - 承接 [演进实施方案 §3.3–3.5、§5 Phase 2A](2026-12-16-perspectra-next-gen-mind-architecture-roadmap.md) 及 [Phase 0 主干基线报告](2026-12-17-phase0-main-baseline-report.md)。
> - 遵循 `AGENTS.md` 产品优先级：**角色主体性与自然表达 > 玩家自由互动 > 认知隔离 > 权威事实一致 > 代码简洁**。
> - **核心约束**：不提前扩张 `@perspectra/sdk` 公开导出集合（`tests/host/p0-public-exports.test.ts` 保持全绿）；不要求兼容升级前旧存档，但严禁放宽 `assertManifestEvents()` 与 `assertSettled()`；绝不让多工具协议复杂度阻塞 L2 自主否决权落地。

---

## 1. 交付切分：2A-1 与 2A-2 清晰解耦

为避免协议改写拖慢角色主体性验证，Phase 2A 拆为两个顺序交付、各自独立验收的切片（同一分支顺序提交）：

| 切片 | 核心交付 | 默认启用策略 |
| --- | --- | --- |
| **2A-1｜自主策略投影与 L2 否决权** | `character.mind-policy@1` 权威事件与投影、Phase 1B 撤权传递、角色私有 `mindPolicies` 上下文注入、`retire_habit` 否决权（支持静默停用不发言）及最小循环兼容字段 | 默认开启（仅在角色存在有效自主策略时向其上下文呈现，对无策略世界零行为变化） |
| **2A-2｜内部 `TurnProposal` 与双轨输出协议** | 内部有序意图批 `TurnProposal(ops[])`、批静态冲突校验与因果短路、双轨 Wire（`native_multi` / `batch_single` / `legacy_single`）、`pi-ai` 传输层临时 transcript 隔离、逐项 `presetOutput` 与增量格式自愈 | **默认保持 `legacy_single`**；`native_multi` 与 `batch_single` 经真实多厂商实测与自然度门禁通过后再决定切换默认 |

---

## 2. 2A-1：自主策略投影与 L2 自主否决权

### 2.1 权威事件与状态模型（与 7 类认知记录严格分离）

- **Manifest 注册**：在 `packages/core/src/kernel/world-spec.ts` 的 `characterInteractionManifestRegistries()` 注册核心事件 `character.mind-policy`（v1），由 Core 独占提交门禁校验（外部/插件不得直接绕过规则伪造，Genesis 不含策略事件）。
- **事件载荷（`MindPolicyChange`）**：首版聚焦角色私有习惯策略，并为 Phase 2B（L3 提案）与 2C（L0 执行）预留清晰版本与状态语义，但不提前实现 L0 自动执行或 L3 提案生成：
  ```ts
  type MindPolicyChange =
    | {
        readonly op: 'upsert_habit'
        readonly actorId: CharacterId
        readonly habitId: string
        readonly version: number // 从 1 起严格递增，每次变更 +1
        readonly summary: string // 角色自然语言可读描述（1–240 字符）
        readonly trigger: WorldJsonObject // 结构化触发条件摘要（首版只存储校验，不硬编码业务规则）
        readonly actionTemplate: WorldJsonObject // 声明式低风险行动模板（首版只存储校验）
        readonly sourceRefs: readonly ContextSourceRef[] // 必须属于该 actorId 且未撤权的授权观察/来源
      }
    | {
        readonly op: 'retire_habit'
        readonly actorId: CharacterId
        readonly habitId: string
        readonly expectedVersion?: number // 可选乐观版本检查
        readonly reason?: string // 角色自主停用原因（可选，1–240 字符）
        readonly retiredAtLogicalTime: number // 当前逻辑时间检查点
      }
  ```
- **状态机与不可逆停用不变量**：
  - 习惯有效状态为 `'active' | 'retired'`；
  - 一旦角色通过 L2 主动执行 `retire_habit` 进入 `'retired'`，**同一 `habitId` 不可被陈旧版本号或更低 `version` 的 `upsert_habit` 复活**（为 Phase 2B 后台 L3 迟到结果防复活打好底座）；
  - 同名新习惯若需重新建立必须拥有新的 `habitId` 或显式新授权周期。

### 2.2 全链路隔离与 Phase 1B 撤权联动

- **严格认知隔离**：
  - `MindPolicyProjection` 按 `actorId` 分区重建，仅在 `CharacterTurn` 构造该角色自身的 `context` 时注入只读 `mindPolicies: { activeHabits: [...] }`（含 `habitId / version / summary`）；
  - **严禁**出现在其他角色的 `CharacterView` / 观察记录、玩家默认 `transcript` / 舞台视图或公开事件中；
  - 仅在角色拥有 `>= 1` 条 `active` 习惯时才向该角色上下文提供 `mindPolicies` 与 `retire_habit` 选项（对当前所有存量无习惯世界包 100% 零上下文扰动、零行为回退）。
- **与 Phase 1B `extendSources()` 联动**：
  - `packages/core/src/store/projection.ts` 的 `extendSources()` 追踪 `character.mind-policy` 的 `sourceRefs`；
  - 当习惯引用的任一 `sourceRef.sourceSeq` 被 `observation.remove`（含同名覆盖替换）撤权时，投影层面立刻将该习惯静默过滤为不可见（不写入额外回调、不向模型暴露该习惯、绝不回滚此前已提交的客观世界事实）；
  - 若撤权发生在 L2 准备后、派发前或提交前，沿用 Phase 1B 的 `dispatchGuard` 与 `runtimeGuard` 拦截。
- **与 Phase 1A / 1D 联动**：
  - `retire_habit` 提交走 `CharacterTurn` 的同刻逻辑提交序（1A），不推进世界逻辑时间；
  - 在 `TailRoundRuntime` 末端重演锚定后受既有提交边界与候选隔离约束，随事件日志天然支持故事节点保存、恢复与逻辑分叉。

### 2.3 最小跨包契约：纯 `mind_op` 不破坏既有插件与循环

为解决“角色只想静默停用习惯（`retire_habit`）而不公开发言、不执行世界行动”时与现行单决策契约（`packages/sdk/src/character-loop.ts`、`packages/sdk/src/results.ts`）的兼容性问题，采用**零破坏的最小可选字段增量**：

- **不修改 `@perspectra/sdk` 导出名称或子入口**，`tests/host/p0-public-exports.test.ts` 保持原快照零变更；
- 在 `CharacterLoopSubmission`、`LastDecisionOutcome`（仅 `abstain` / 统一可选字段）与 `CharacterTurnResult` 上增加可选只读计数 `readonly mindOpsCommitted?: number`（不改变现有 `decision: 'publish' | 'perform' | 'abstain'` 联合类型）：
  - 当角色执行了 `retire_habit` 且未表达、未执行受控世界行动时：`CharacterLoopSubmission` 返回 `{ decision: 'abstain', status: 'accepted', controlledCommitted: false, publicationRejected: false, mindOpsCommitted: 1 }`；
  - 现有旧第三方 `CharacterLoopInstance` 与调度器仍按 `'abstain'` 正常结束本次激活（不会误判为 `failed` 或强行要求补一句对白），而 Core/Host/调试审计能精确区分“什么都没做（`mindOpsCommitted` 缺省或 `0`）”与“静默完成了私有策略调整（`mindOpsCommitted > 0`）”；
  - 当角色同批同时执行 `retire_habit` 与 `express` / `world_action` 时，除对应的 `publish` / `perform` 状态外同步携带 `mindOpsCommitted`。

---

## 3. 2A-2：内部有序意图批与多步/并行/异步输出协议

### 3.1 内部标准信封 `TurnProposal`（留在实现包内部，暂不公开至 SDK）

`CharacterTurn` 与 `providers/chat` 内部统一消费 `TurnProposal`：

```ts
type TurnProposal =
  | { readonly abstain: true; readonly ops: readonly [] }
  | { readonly abstain: false; readonly ops: readonly TurnOperation[] }

type TurnOperation =
  | {
      readonly kind: 'query'
      readonly callId?: string
      readonly tool: string
      readonly args: WorldJsonObject
    }
  | {
      readonly kind: 'express'
      readonly callId?: string
      readonly segments: readonly ExpressionSegment[]
      readonly scope?: 'scene_public' | 'direct' | 'private' | 'self'
      readonly addresseeIds?: readonly string[]
    }
  | {
      readonly kind: 'world_action'
      readonly callId?: string
      readonly actionType: 'move' | 'interact'
      readonly parameters: WorldJsonObject
    }
  | {
      readonly kind: 'mind_op'
      readonly callId?: string
      readonly op: 'retire_habit'
      readonly habitId: string
      readonly expectedVersion?: number
      readonly reason?: string
    }
```

> **后续阶段扩展点（2A 暂不开放给模型）**：`mind_op` 的 `schedule_wake` / `cancel_action` / `set_sentinel` 在对应上层消费能力就绪后再逐项开放；`query` 在 2A 仅落好无锁通道与类型骨架，不暴露裸 MCP 工具表（未来 MCP 继续经 SDK Capability 显式映射接入）。

### 3.2 旧单决策、活动、预设与开关 100% 兼容映射

| 既有输入 / 开关 | 归一化语义 | 必须保留的边界 |
| --- | --- | --- |
| `{ decision: 'abstain' }` | `{ abstain: true, ops: [] }` | 主动结束，不公开表达，不隐式执行操作 |
| `{ decision: 'publish', ... }` | `{ abstain: false, ops: [{ kind: 'express', ... }] }` | 有序 segments、统一受众、一次原子发布 |
| `{ decision: 'perform', actionType, parameters }` | `{ abstain: false, ops: [{ kind: 'world_action', ... }] }` | 受 `canPerform` 与 `expressionOnly`（含 `sceneConversation`）约束 |
| `{ decision: 'perform', before, ... }` | `{ abstain: false, ops: [express(before), world_action] }` | 保留 `beforeActionExpression` 开关语义及 `tail-runtime.ts` 指纹 |
| `{ decision: 'retire_habit', habitId, reason? }`（2A-1 单决策兼容） | `{ abstain: false, ops: [{ kind: 'mind_op', op: 'retire_habit', ... }] }` | 允许无并行工具的模型也能独立行使否决权 |
| `continueAfterPublish` | 底层复用多步续接，外部配置（`play-settings.ts`）与重演指纹完整保留 | 角色先发表后可重新观察环境并改变主意 |
| 正式活动 `activity` 与脚本 `simulate` | 首版继续走原单决策路径 | 保留 `expressionPolicy`、`fixedSpeech` 与脚本绕过输出正则规则 |

### 3.3 双轨 Wire 协议与厂商隔离

- **独立协议模式开关（不复用 `schemaMode: 'native' | 'gateway'`）**：
  - 既有 `LlmTransportInstance.schemaMode` 与 `scripted-model` 仅表达 Schema 扁平形态（`scripted-model` 声明 `native` 但只读末条 `user` JSON）；
  - 在官方 `providers/llm`（`role-providers.ts` / `llm/index.ts`）内部引入独立连接级能力选项 `toolProtocolMode: 'legacy_single' | 'batch_single' | 'native_multi'`（默认 `'legacy_single'`），逐连接按厂商与实测启用。
- **A 档｜`native_multi`（原生多工具）**：
  - 向模型注册**固定原语工具名、固定顺序与稳定参数外形**（`express`、`move`、`interact`，以及在存在有效习惯时提供 `retire_habit`），**不把动态 `affordances` 编译为动态工具名或巨型动态 `oneOf`**，确保 S0 前缀稳定以保护 97%–99.5% Prefix Cache；
  - 动态目的地、合法交互选项、剩余预算与活动限制放于授权上下文尾部（`turnInstructions`），进入 Core 后仍执行严格权威校验；
  - 厂商参数独立适配（位于 `packages/providers/src/chat/provider.ts`）：
    - **OpenAI / DeepSeek**：`tool_choice: 'auto'`；DeepSeek 思考模式按官方规范在同激活多步中回传 `reasoning_content`，保留现有未设 thinking 时的关闭适配；
    - **Anthropic**：移除 `disable_parallel_tool_use: true` 与“只用指定工具”的系统追加句，保留 thinking 下的采样参数剥离；同批多个 `tool_result` 合并放在同一 `user` 消息最前；
    - **Google**：按模型支持使用 `AUTO` 或受限工具白名单，连续多步保留 `thought_signature` 与原顺序；
  - 纯文本处理：在 `tool_choice: 'auto'` 下，**严禁把任意散文自动当作公开发言发布，也不把无效输出一律静默当作 `abstain`**；仅明确空响应或显式 `abstain` 视作主动沉默，其他非工具散文按格式错误处理触发受控修正。
- **B 档｜`batch_single`（稳定单工具数组降级）**：
  - 面向不支持并行工具调用的本地网关或自定义 `LlmTransportInstance`；
  - 复用 `gatewayTurnCall` 的稳定扁平工具形态与数字常量等值边界转换，单个稳定工具支持 `{ abstain: true }`、`{ ops: [...] }` 与旧 `{ decision }`，每次调用仅对应一个 `tool_result`（内部封装有序回执数组）。

### 3.4 `pi-ai` 完整 Transcript 隔离与格式自愈

- **三份数据严格分层**：
  1. **传输层临时 Transcript（仅存活于单次激活内存）**：基于 `@earendil-works/pi-ai@1.4.0` 原生 `AssistantMessage` / `ToolCall` / `ToolResultMessage`，完整保留厂商思考块、签名、调用 ID 与顺序；A 档每个 `toolCall` 必须有显式对应的 `ToolResultMessage`（`committed / rejected / skipped / format_error` 均须显式闭合，**严禁依赖 `pi-ai` 自动补 `No result provided`**）；
  2. **交给 Core 的纯 `TurnProposal`**：纯业务数据结构，不含厂商签名、原始思考文本或协议细节；
  3. **脱敏诊断与记忆视图**：`request-inspector.ts`、`creator-records.ts`、`core-memory.ts` 仅记录授权纯提案与脱敏摘要，防止厂商签名或私密思考落入存档；
  - 跨角色、跨候选、撤权发生或模型连接变化时立即作废临时 Transcript，严禁复用。
- **逐项定位、整批预检的格式自愈（`apps/host/src/runtime/decision-format.ts`）**：
  - 在任何世界写入前对整批 `TurnProposal` 做结构与字段校验；
  - 报错精准定位到 `callId` / `ops[i]` 与字段路径；
  - 限制单次激活内每次决策**最多 1 次格式修正重试**（消耗总 `maxModelCalls` 预算，绝不按错误项数无限加预算，绝不重放已提交操作或外部副作用）；
  - `presetOutput()` 升级为按序清理 `TurnProposal.ops` 中所有 `kind === 'express'` 项，保留 `fixedSpeech` 原文检查与 `display` 仅改展示副本约束。

### 3.5 多步、并行与异步执行语义

#### ① 并行批的静态校验与预算裁定（进写锁前）
在获取 `WriterLease` 与进入 1A 逻辑提交序前，先完成整批静态裁定：
1. `abstain: true` 且 `ops.length > 0` → 格式/协议非法；
2. 同批混发 `query` 与写操作（`express` / `world_action` / `mind_op`）→ 首版拒绝（防止模型在未拿到查询结果前盲目写入）；
3. 静态互斥冲突：同批多个 `move`、同批对同一 `habitId` 重复/冲突操作 → 拒绝冲突项并给出明确拒绝原因；
4. 预算裁定：统计本批 `world_action` 数量，超过剩余受控行动上限的尾部项标记 `budget_exceeded`；`mind_op`（如 `retire_habit`）受单次激活合理上限保护（如每次激活最多 4 次）且不挤占 `world_action` 预算。

#### ② 只读查询步（`query`，无锁并发）
- 完全在 SQLite 写事务与 `WriterLease` 之外执行，不推进 `tick` 与逻辑时间；
- 同批独立只读项使用有界并发（`Promise.allSettled`），按原调用顺序回填结果；
- 独立受 `maxReadSteps`（默认 2）+ 共享总 `maxModelCalls` + 激活总超时约束（绝不白送模型预算）；
- 每次查询绑定当前 `(branchId, asOfWorldSeq, runtimeEpoch)` 与 `ContextSourceRef`，返回后派发下一步前经 `dispatchGuard` 复核未撤权与实例仍有效。

#### ③ 写操作按序提交与因果短路
- 写操作批在进入 1A `decisionOrder().run(...)` 后，按模型输出顺序 `i = 0 .. k-1` 逐项基于**最新已提交前缀**重新裁定并维持既有单 Round 原子提交（每项写操作通过既有规则校验、动作观察、玩家投影与 `tick + 1`）；
- **为什么表达后也必须重验**：现行 `gameplay-runtime.ts` 的 `activity.onPublished` 与 `afterAction` 可在表达提交后直接推进活动 `revision` 或改变状态；
- **因果短路规则**：若第 `i` 项写操作满足以下任一条件：
  - 规则拒绝（`rejected`）或发布不可达（`SPEECH_RECIPIENT_UNREACHABLE`）；
  - 改变了角色所在场景（`move` 成功）；
  - 触发或变更了正式活动实例 / `revision`；
  则：
  1. **已提交的 `0..i` 绝不回滚**（守住权威事实不可撤销不变量）；
  2. 剩余依赖性写操作（首版保守停止整个剩余写序列）不执行、不写事件、不推 `tick`，统一标记 `status: 'skipped'` 及明确原因；
  3. 将完整逐项回执（`accepted / rejected / skipped`）交回循环；若本步仍有剩余模型预算且需要结果后继续决策，则在下一步将回执与最新授权场景增量送回模型。

#### ④ 多步游标与前缀漂移规则
- 严格区分三个游标，绝不混用：
  1. 模型已读最后授权前缀 `asOfWorldSeq`（调度消费用）；
  2. 分支权威最新 `headSeq`（提交校验用）；
  3. 记忆归档短期窗口 `shortTermAfterSeq`（记忆重叠裁剪用）；
- 步间前缀漂移分三类处理：
  - **无关提交**（授权视图与关联来源未变）：沿用既有 `allowUnrelatedCommits` 在租约内重验；
  - **新增可见观察、既有来源仍有效**：仅对**下一步尚未派发**的模型调用追加增量观察，**绝不为当步已过期的写操作放行**；
  - **来源撤权、受众变化、活动换版、角色失活或运行实例变更**：立即停止旧提案，作废临时 transcript 并按需重建上下文。

#### ⑤ 异步行动衔接（复用 Phase 1C + Schema v22 外部账本）
- **激活内短异步 I/O**：仅限无副作用且带授权来源的读取，位于事务外与租约外，带独立取消信号与超时，返回后重验实例与授权；
- **跨时刻逻辑异步行动与外部副作用行动**：继续复用 Phase 1C `ActionHandle`（正式活动派生自 `ActivityState`，非活动逻辑行动经 `world.deferred-work@1` 持久化）与 Schema v22 `external_action_intents` 账本；启动受理即结束当前工具调用并返回已受理回执，完成结果经四重守卫（含新实例合法重绑终态校验）落盘为新事件与授权观察进入后续独立激活，绝不阻塞写租约，外部结果未知时禁止自动重发。

---

## 4. 改动文件地图（预期范围）

| 切片 | 预期涉及文件 |
| --- | --- |
| **2A-1** | `packages/core/src/kernel/world-spec.ts`、`packages/core/src/store/projection.ts`、`packages/core/src/store/world-store.ts`、新增 `packages/core/src/application/mind-policy.ts`（策略投影与校验）、`packages/core/src/application/character-turn.ts`、`packages/core/src/application/index.ts`、`packages/sdk/src/character-loop.ts` & `results.ts`（仅可选只读计数 `mindOpsCommitted?`，不改导出列表）、`packages/providers/src/chat/character-turn-call.ts`、`packages/providers/src/llm/gateway-turn-call.ts`、`packages/providers/src/character-loop/index.ts`、`apps/host/src/runtime/decision-format.ts` |
| **2A-2** | 新增 `packages/providers/src/chat/turn-proposal.ts`（内部归一、双轨 Wire 编解码）、`packages/providers/src/chat/wire.ts`、`packages/providers/src/chat/provider.ts`、`packages/providers/src/chat/preset-runtime.ts`、`packages/providers/src/llm/{index,role-providers,gateway-turn-call}.ts`、`packages/core/src/application/character-turn.ts`、`apps/host/src/runtime/{character-decision,decision-format,world-runtime}.ts` |

---

## 5. 硬验收门禁（程序验证与真实试玩严格分离）

### 5.1 2A-1 自动化门禁
- `character.mind-policy@1` 严格注册 Manifest v10，未声明事件仍被 `assertManifestEvents()` 拒绝；
- 角色上下文正确注入自身有效 `activeHabits`，且**零泄露**至其他角色观察与玩家默认视图；
- L2 成功自主 `retire_habit`（覆盖“静默停用不发言”与“带理由停用”），停用后不可被旧版本复活，重开、分叉与末端重演一致；
- 触发习惯的观察被 `observation.remove` 撤权后，习惯静默失效、不入实际 HTTP 请求正文，且不回滚已提交客观历史；
- 存量无习惯世界包行为 100% 不变，`p0-public-exports.test.ts`、`check-host-boundaries.mjs`、`typecheck`、相关包回归全绿。

### 5.2 2A-2 自动化与真实厂商门禁
- **确定性自动化门禁**：
  - 旧单决策、活动（含 `fixedSpeech`）、脚本 `simulate`、`beforeActionExpression`、`continueAfterPublish`、`expressionOnly(sceneConversation)`、`presetOutput` 全部 100% 兼容；
  - 静态冲突（`abstain + ops`、双 `move`、同习惯冲突、`query + write` 混批、超预算截断）与因果短路（前序失败 / 切场 / `activity.onPublished` 换版后不回滚前序、后续标 `skipped` 且不产生额外 tick）全覆；
  - 模拟 SSE 覆盖 `native_multi` 与 `batch_single` 多工具返回、逐项格式修正重试、传输层 transcript 显式闭合与撤权后重建（签名/思考不落盘至 inspector/memory）；
  - 全仓 `corepack pnpm@11.7.0 check` 全绿。
- **真实厂商独立门禁（决定是否将默认协议切为 `native_multi` 前必过）**：
  - 至少覆盖直连缓存路线（如 DeepSeek）与代理/非缓存路线（如 Gemini / Anthropic / 本地网关），实测多工具成功率、格式重试率、Prefix Cache 命中与成本不劣于 Phase 0 基线；
  - 中文真实 RP 盲评确认 L2 自主 `retire_habit` 与多工具表达无机械工具腔，自然度不低于基线。
