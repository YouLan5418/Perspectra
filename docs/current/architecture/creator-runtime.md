# 当前创作者运行时

本文说明世界包作者脚本、原生玩法接入、活动流转、创作工作台与离线推演的现行运行时机制。字段细节与写法见[World Pack v5 创作指南](../guides/world-pack-authoring.md)与[活动与状态](../guides/activity-and-variables.md)。

## 1. 原生玩法与包内规则接入

- **统一裁定入口**：世界包作者可通过轻脚本（`scripts/status.js`、`scripts/gameplay.cjs`）或官方/第三方原生玩法插件定义操作；[nativeGameplay](../../../packages/sdk/src/native-gameplay.ts) 将动态配置展开为共同 `GameplayDefinition`、参数 Schema 与操作，由 [GameplayRuntime](../../../apps/host/src/gameplay/gameplay-runtime.ts) 在所属实例分支中执行。
- **物品与状态链路**：[StatusRuntime](../../../apps/host/src/runtime/status-runtime.ts) 在候选阶段用授权 `knownStatus`（`{ public, self, characters }`）和 `policy(known, actorId, place)` 过滤目标；提交前重查许可、可达性与目标身份，再由 `resolve` 返回效果；宿主校验后生成 `entity.upsert` / `entity.transferred` / `status.updated` 等事件原子提交。状态操作组合上限（128 项）由 [pack-validation.ts](../../../apps/host/src/pack-validation.ts) 在 `worldpack validate/compile/test` 与编辑器保存时统一校验。
- **日常交互与回应范围**：作者可在 `scripts.gameplay.responders` 按操作配置场景回应、仅给回执或指定可回应 NPC；共同玩法脚本按观察者投影结果，同回合发言仍与受控动作按顺序分别提交。
- **单层 `afterAction` 与 `onCycleEnd`**：主操作产生候选后触发一次单层 `afterAction`（例如 RPG 队伍跟随移动、私密约定同场判定），读取同一主结果快照并统一校验；派生失败则整步不留半成品。组合包内两套独立定义不得占用同一状态键。
- **操作短信与外部回执**：玩法操作可声明 `messageOutcomeField` 指向结果中的短信正文，使联系人选择、短信投递与包内效果原子提交；异步外部能力操作可获取当前活动实例 ID 与权威行动 ID，按席位返回个人结果并在拒绝时保留可选退路（见[外部能力 V2](../guides/external-capability-v2.md)与[能力结果契约](../guides/dual-plugin-entrypoints.md)）。

## 2. 包内活动、挂载点与自动步骤

- **隔离与并发**：包可声明多个活动，同一时间只运行一个；暂停保留进度但不施加许可或调度。活动内 `activity.private` 与 `internal` 严格按角色隔离，`PlayerView` 只投影玩家自己的私密记录（已知限制：公共 `responders` 与 `revision` 仍可能暴露场内处理者或操作次数）。
- **活动步骤与挂载点**：活动支持在阶段中声明挂载点与可选的确定性自动步骤 `advance`（如校园日程 `lesson-started` 挂载点、课后写入课程记录、道别日自动检查同场并写日记、异步回执自动换手），按当前活动实例与已提交版本通过世界提交推进子活动或结算（详见[活动挂载点与自动步骤](../guides/activity-and-variables.md#活动挂载点与自动步骤)）。
- **等待玩家时的自由交谈**：活动等待玩家选择且允许自由对白时，宿主从玩家已提交发言中提取真实听众并给予有界表达机会，只允许表达，不打断当前活动等待（见[等待选择时与角色交谈](../guides/activity-and-variables.md#等待选择时与角色交谈)）。
- **预设条件访问**：声明 `readsStatus` 或 `readsScene: true` 的活动，会在 `policy` 中收到经授权裁剪的已知公共状态、可见角色 ID 与本人持有物品 ID；Host 展示选项与核心提交前复核共用这套投影。
- **官方玩法活动**：`rpg.json`（探索、技能、队伍跟随、遭遇）、`trpg.json`（AI 主持剧本、可信暗骰与秘密笔记）与 `official-cards`（四色接龙、身份战、密封竞价与私有手牌）均以活动和原生玩法定义接入公共执行链，详见[RPG](../guides/rpg.md)、[TRPG](../guides/trpg.md)与[卡牌](../guides/cards.md)。

## 3. 世界事件、遭遇表与调试透视

- **遭遇与委托表**：[encounter-tables.ts](../../../apps/host/src/runtime/encounter-tables.ts) 基于世界变量、地点、玩家个人见证事件与剩余次数计算候选与概率；编辑器预览、CLI 校验与正式宿主使用同一判定和结算入口。
- **世界事件与节拍监控**：[world-events.ts](../../../apps/host/src/runtime/world-events.ts) 与 [pacing-runtime.ts](../../../apps/host/src/runtime/pacing-runtime.ts) 以同一事务发生 ID 对齐各角色观察、唤醒进度与最近 16 次节拍候选理由；移动历史（[creator-history.ts](../../../apps/host/src/runtime/creator-history.ts)）区分主动移动与队伍跟随来源，供创作者只读调试页查看（[创作者调试接口](../creator-debug-api.md)）。
- **按需知识投放**：`ctx.knowledge` 在记忆交付之后、预设组装之前，依次按角色受众、已知上下文条件（`editor-knowledge.ts`）、关键词与预算筛选设定条目，不调度角色、不触发自动事件链。

## 关键角色自主行动

- **声明与触发**：世界包可在角色自主配置中声明触发计数的玩家提交类型、间隔回合、可用交互/地点以及是否允许等待决定（`waitForDecision: true` 时在到期自主机会处理期间关闭玩家输入打断，直到有界调度结束）。
- **权限与预算边界**：自主机会在玩家提交后由 [autonomy-runtime.ts](../../../apps/host/src/runtime/autonomy-runtime.ts) 提取交易摘要并交由 `ctx.scheduler` 评估，和普通反应共用并发与提交队列，但单独核算激活/调用预算与期限。自主机会只给予角色一次处理机会，不附加越权信息，也不预先规定情绪、策略或对白。
- **玩家插话**　若玩家在另一地点继续说话，未完成的自主请求可在下一轮重新获得一次机会。同一角色的新提名会与它合并。地点、认知、可用操作或模型输入发生变化时，旧答案不能直接执行。具体条件见[场外行动与插话](runtime.md#场外行动与插话)。

## 活动状态读取与连接复用

- **增量前缀与连接复用**：同一回合内准备、裁定与刷新复用当前活动目录的 SQLite 连接与已读取前缀，仅在世界头未变时免重读历史；无 `autoStart` 钩子时跳过无用的完整上下文准备；实例关闭时统一释放连接。

## 4. 创作工作台、活动编辑器与离线推演

- **一体化编辑与写锁**：可视化工作台（`worldpack editor` / Launcher“包编辑”）与无头 CLI 共用 [world-records.ts](../../../apps/host/src/editor/world-records.ts) 与 [editor-fields.ts](../../../packages/world-pack/src/editor-fields.ts)，在源包写锁与临时副本预检下修改地点开局、角色人设、初始认知、通讯录、立绘拼合图、RPG 配置、世界事件与知识条目；游戏运行期间暂停源包编辑。
- **活动图与裁定生成**：[activity-graph.ts](../../../apps/host/src/editor/activity-graph.ts)、[activity-references.ts](../../../apps/host/src/editor/activity-references.ts) 与 [adjudication.ts](../../../apps/host/src/editor/adjudication.ts) 维护活动画布（布局导出至 `creator-layouts/`）、引用反向索引及选项 `ruling` 代码生成（见[活动编辑器](../guides/activity-editor.md)与[整包创作工作台](../guides/world-workbench.md)）。
- **离线推演**：作者可用 `worldpack simulate <源目录> <剧本.json>` 在临时副本中以脚本模型驱动正式运行时（[scenario.ts](../../../apps/host/src/simulation/scenario.ts) · [simulation.ts](../../../apps/host/src/simulation/simulation.ts)），检查动作裁定、状态变化与角色观察；断言失败时退出码为 2。
- **Node 记忆与离线模式**：源码网页与 Launcher 默认使用 `packages/memory-core` 的 Node Core 记忆（缺少本地 Node/E5 记忆资产时明确失败）；显式传入 `--memory-none` 仅用于无长期记忆的离线开发。
