# 当前运行时

本文说明从玩家输入、核心执行周期、动态调度、Node Core 记忆到模型路由与思考强度的现行运行时机制。

## 1. 公共执行周期与请求硬预算

- **协调器与硬预算**：[WorldApplication.createExecutionEngine](../../../packages/core/src/application/world-application.ts) 绑定实例 scope 与分支，[execution-engine.ts](../../../packages/core/src/application/execution-engine.ts) 提供 `beginRequest` / `openCycle` / `runScheduledCycle` / `activate`。公共默认硬预算为 **27 次激活、2 并发、270 秒**，Host 按实际启用的普通、自主、活动与节奏来源授予额度（单角色请求仅 1 次激活）；周期换界不刷新额度，关闭实例或取消请求后旧能力失效。
- **原子调度与结算**：实际调度读取、回调来源与激活准入位于 [scheduler-execution.ts](../../../packages/core/src/application/scheduler-execution.ts)；系统刺激可通过 `processStimulus(afterSeq)` 触发。正常周期结束且具备结算资格（非取消、非预算/期限截断、非澄清重放）时，核心按依赖次序与稳定 ID 执行 `CoreCycleEndHook` 与作者 `onCycleEnd` 并分别原子提交。
- **发送与用量计量**：[execution-observation.ts](../../../packages/core/src/application/execution-observation.ts) 在真实传输边界记录发送次数（含格式重试与 HTTP 重试）和模型用量；后台记忆调用不计入前台请求预算。

## 2. 实例隔离、插件接缝与外部能力

- **实例作用域与故障隔离**：[instance-scope.ts](../../../packages/core/src/runtime/instance-scope.ts) 将每世界/分支的资源绑定所属 Cordis Fiber；[plugin-runtime.ts](../../../apps/host/src/runtime/plugin-runtime.ts) 统一处理调用超时与取消。取消与核心错误同拍时保留原核心错误；插件异常不向玩家展开底层堆栈。
- **可替换接缝与默认组合**：[official-bundle.ts](../../../apps/host/src/official-bundle.ts) 集中装配 `ctx.scheduler`、`ctx.characterLoop`、`ctx.decisions`、`ctx.contexts`、`ctx.memory`、`ctx.knowledge`、`ctx.llm`、`ctx.status`、`ctx.activities`、`ctx.communication` 与 `ctx.rules`（[rule-layers.ts](../../../apps/host/src/runtime/rule-layers.ts)）。
- **外部写能力约束**：含外部异步写能力的世界会禁用故事节点、末端候选切换与重新生成，防止外部设备副作用在分叉/重演时出现状态分歧；语音与 BGM 插件（[宿主插件](../host-plugins.md)）只经宿主校验并交付授权文本段落，不开放前端任意网络或世界写权限。

## 3. 一次输入到回合结束

1. **接收与分类**：[world-runtime.ts](../../../apps/host/src/runtime/world-runtime.ts) 接收玩家输入；自由对白与显式 `/act`（或 `/status`）分开处理，活动期间先过当前活动策略。
2. **玩家提交与投影**：玩家行动经核心裁定并原子提交后，按当前前缀整理各角色获授权的新观察，并立即更新玩家活动视图与已提交对话，无需等整轮 NPC 结束。
3. **动态调度派发**：普通反应优先使用普通预算，在无 `--serial-scheduling` 或活动排程限制时动态派发：**最多 2 个在途激活（场外最多 1 个），同地点与同一角色不并行，当前场景候选优先**。自主机会与预算边界见[关键角色自主行动](creator-runtime.md#关键角色自主行动)。
4. **角色回合准备与校验**：[CharacterTurn](../../../packages/core/src/application/character-turn.ts) 用同一已提交前缀构建授权视图、场景、认知与近期经历（[CharacterViewBuilder](../../../packages/core/src/store/character-view.ts) · [projection.ts](../../../packages/core/src/store/projection.ts)），经 `ctx.memory` 与 `ctx.contexts` 组装上下文；模型等待期间**不持有写租约**。
5. **裁定顺序与提交**　[分支队列](../../../packages/core/src/application/logical-order.ts)在调用模型前预留顺序。只有同一动态调度中能确认相互独立的单次本地发言或物品操作可以先行，详见[场外行动与插话](#场外行动与插话)。每次提交都要独占写入位置并取得写租约，用最新事实核对授权视图和实际听众。过期结果触发至多一次重算，仍受预算限制。
6. **活动与打断**　活动每步结算后，宿主检查确定性自动步骤与子活动入口。普通阶段允许打断时，新输入撤销旧回合的提交权，保留已提交事实。活动和要求等待角色决定的窗口沿用原有的输入限制。
7. **末端回合重演**：[末端回合重新生成](../tail-round-regeneration.md)（[tail-runtime.ts](../../../apps/host/src/runtime/tail-runtime.ts)）从本轮起点隔离重演，冻结长期档案但不阻断新观察传播。

### 隔离推演的暂停点

2026-12-29 核对。玩家移动后可能立刻触发事件。若移动和事件各自提交，作者可以停在这两笔提交之间。一笔事务内的移动、消耗和通知只能整体观察。工具查询、等待回复或拒绝不一定产生世界帧。

[Host 的推进控制](../../../apps/host/src/simulation/debug/live-step.ts)只在隔离试验内安装 [Core 测试边界](../../../packages/core/src/application/experiment-boundaries.ts)。正式调度仍决定下一位写入者。写入前可在申请租约之前等待，写入后要等租约释放。处理已入队输入时还要等当前工作单元完成确认。并行查询按提议顺序回填，世界帧按实际提交顺序记录。回合结束要等必要任务收束。冻结请求发出时可能仍有任务运行，以返回的停点和世界头为准。

可核对[并发、丢失确认与资格变化](../../../tests/host/debug-adversarial.test.ts)和[现场冻结](../../../tests/host/debug-live.test.ts)。正式游戏保留原有的[只读观察接口](../creator-debug-api.md)。

### 场外行动与插话

前室角色还在考虑怎样答话，后室角色已经决定拿钥匙。[Core](../../../packages/core/src/application/scene-access.ts) 按实际地点、在场者、可见物品和获准操作核对两人的影响范围。如果前室角色本次只能留在前室，两边又没有共用资源，后室角色可以先拿钥匙并读到自己的行动回执。如果前室角色有权进入后室，他就有可能目击这次行动。此时即便模型还没答复，后室也要等他作出决定。正在提交的写入、其他调度、到期结算和待追平的世界投影都不能被越过。

同一物品、共同目击者、跨场景通信、批量工具、外部调用或无法确定范围的规则仍按派发顺序裁定。作者脚本若有共享状态或周期钩子，宿主保守地保留顺序。即使申报的是拿钥匙，实际裁定若附带更大范围的效果，整次操作也会回到原顺序复核，提前阶段不写入任何部分。

[宿主](../../../apps/host/src/runtime/offscene-inference.ts)在同一个运行实例内最多保留一个尚未产生写入的场外模型请求或其原始答复。旧回合的提交权、工具和待执行动作随中断结束。仅适用于允许插话、没有新刺激的自主角色首次普通请求。下一次输入仍须通过当前地点、角色资格、调度预算、授权视图和实际模型输入检查。新机会和续接机会合并。使用已有结果仍占当前决定预算，实际发送只在发起时统计。换人、超时、暂停、保存节点、切线或关闭都会丢弃不再适用的请求。重新生成不继承在途请求。工具会话、格式修复、冻结上下文、自定义模型或发送通道沿用原中断规则。

世界逻辑时间只随显式推进变化。玩家插话、等待模型和无关事件均不推进该时钟。世界包按玩家回合更新的日历仍由作者规则决定。

### 单步读取与存储优化

[sqlite.ts](../../../packages/core/src/store/sqlite.ts) 采用 WAL 模式与短事务原子提交，审计库连接仅在实际审计操作时按需打开。单步操作内通过 `WorldStore.withEventReadCache` 共享只读事件前缀（用 `AsyncLocalStorage` 按库路径与分支隔离，结束即清理），跨步组件复用细节见[运行时缓存设计](runtime-caches.md)。

## 4. 后台 Node Core 记忆与运行边界

- **Node 记忆运行时**：源码网页与 Launcher 默认使用 `packages/memory-core`（Node worker + `onnxruntime-node` + 本地 E5 资产，不再启动 Python；路径选择见 [node-paths.ts](../../../packages/memory-core/src/node-paths.ts)，资产准备见 [Core 说明](../../../packages/memory-core/README.md)）。缺资产时启动前明确报错；仅开发调试可通过 `--memory-none` 关闭长期记忆。
- **后台整理边界**：Core 长期档案整理在排队前冻结授权 Source 前缀，前台可继续游戏；玩家回合期间延后安装，且提交前核对世界版本，切线或关闭时取消旧任务。历史节点保存当时的已安装档案快照，分叉时仅校验恢复而不重跑整理。
- **配置生效与调试只读页**：游戏运行中修改模型连接、角色覆盖、预设或游玩参数均在**下次启动生效**（撤销前端信任除外）；节点保存统一走 `/api/story-save`，只读调试页面走 `/creator`（[creator-assets.ts](../../../apps/host/src/runtime/creator-assets.ts)），严格限制本地端口与 token 鉴权。

## 5. 玩家等待提示与并发只读视图

- **确认锁与场外静默**：玩家操作提交后按 `actionId` 与 `inputProgress` 解除前端提交锁；`responders` 仅用于内部判断场内是否有处理中角色，默认舞台不向玩家点名处理者（避免狼人杀等隐藏身份泄露）。当只剩场外处理且允许插话时，`projectPlayerView` 返回 `ready`（`background`），玩家可继续输入。保存节点会终止尚未提交的计算。
- **并发只读查询**：对已挂载分支的玩法快照、玩家候选、授权视图与 `read` 查询不再抢占写租约，避免并发刷新时引发 `WORLDSTORE_BUSY`；原生玩法的 `projectState(known, actorId)` 会按授权过滤后注入 `context.gameplay[].state`。

## 角色思考强度

- **按角色路由与凭据边界**：[model-connections.ts](../../../apps/host/src/model-connections.ts) 通过 `PERSPECTRA_ROLE_MODELS` 传递无 Key 解析目标、通过 `PERSPECTRA_MODEL_KEYS` 传递引用 Key（[web-entry.ts](../../../apps/host/src/runtime/web-entry.ts) 合并后立即清除环境变量）；核心决策与记忆整理可按角色分别指定连接、模型与思考强度（未覆盖角色回退到默认层）。
- **统一传输与档位映射**：角色决策统一经 [provider-chat](../../../packages/providers/src/chat/provider.ts) 走 `pi-ai` 流式调用，支持关闭 / 低 / 中 / 高四档思考强度（仅影响角色决策与行动结果续写，记忆整理沿用各自配置）：
  - **OpenAI 兼容**：使用 `reasoning_effort`；DeepSeek 单独发送 `thinking` 开关（低/中/高映射 `low` / `high` / `max`）。
  - **Google Gemini**：Gemini 3 使用 `thinkingLevel`（不支持完全关闭时在界面禁用关闭选项），支持预算的旧型号使用 `0 / 1024 / 4096 / 16384`。
  - **Anthropic**：使用 `disabled` 或 `enabled` + 预算（开启时不发送冲突的 `temperature` / `top_p`）。
- **输出预算与隔离**：开启思考时模型输出上限至少提升至低 8192 / 中 16384 / 高 32768（保留原更大上限），内部思考不写入世界事实或长期记忆，且思考档位纳入末端重演环境比较键。
