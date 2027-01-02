# 当前创作者运行时

本文说明世界包作者脚本、原生玩法接入、活动流转、创作工作台与离线推演的现行运行时机制。字段细节与写法见[World Pack v5 创作指南](../guides/world-pack-authoring.md)与[活动与状态](../guides/activity-and-variables.md)。

## 共享状态从声明到提交

2026-12-28 核对。[校庆样例](../guides/shared-state.md)里，开幕牌只在原有状态脚本定义一次，交互、活动和自主调度各自判断本次可读范围。

1. [SDK 契约](../../../packages/sdk/src/contracts/state.ts)统一定义标识和作用域。世界与角色状态由原状态提供方保存，活动局部值跟随实例，关系认知跟随观察者记录。[创作目录](../../../apps/host/src/editor/capability-content.ts)从已选声明和受管草稿派生摘要，移除原始 schema。引用分析和授权都不能向角色提供世界全量真值。
2. [交互编译器](../../../apps/host/src/editor/interaction-compiler.ts)用 `interactionStatePlan` 区分旧草稿自有变量和导入。[受管读写位置](../../../apps/host/src/managed/state-uses.ts)用于生成引用、预检和版本核对。[引用查询](../../../apps/host/src/editor/state-references.ts)返回结构化依赖、位置和人工核对清单。声明者持有类型、初值和提案授权。
3. [状态绑定](../../../apps/host/src/gameplay/state-bindings.ts)在创建世界前核对引用，装配时按实际提供方解析。`projectStateReferences` 限定当前行动者的已知值。`proposeImportedState` 将修改交给[所属 StatusState](../../../apps/host/src/gameplay/status-state.ts)。同一动作内与跨模块提案冲突的写入在提交前拒绝，保留原有状态事件、活动结算与 Core 原子提交。
4. [自主调度](../../../apps/host/src/runtime/autonomy-runtime.ts)按订阅键和事件前缀增量计算。单个事件内同一地址取最后值，不跨事件折叠。排除初始化和相同值。判断角色知道的新值，若触发配置指定旧值，还要验证变化前的知识。观察、状态栏显示、主动机会与实际行为分别处理。
5. [旧版来源核对](../../../apps/host/src/runtime/managed-state-recovery.ts)只对可严格还原的旧版受管脚本重建原装配身份。若旧版首次导出后没有状态资产，仅在完整匹配默认空初始化器、受管声明和原包摘要时才接受。旧包记录须通过原验证。日历锁也核对经验证的激活身份。当前执行仍走所选规则和同一提交路径。存档、事件、请求去重和故事节点保留原有身份。[跨版本试验](../../../tests/experiments/state-save-reopen.mjs)以两个独立检出核对原包、再次导出和同源重编，覆盖原有状态脚本、空白模板与独立日历。备份与归档导入仍需原版内容。

## 1. 原生玩法与包内规则接入

2026-12-28 核对。以[勘查簿](../guides/unified-operations.md)为例，普通搜查和活动搜查使用同一业务定义。

1. [AuthoringRegistry](../../../apps/host/src/authoring-registry.ts) 加载纯描述。工作台、CLI 和实例共用[定义规范化](../../../apps/host/src/gameplay/operation-descriptor.ts)，并在[导出预检](../../../apps/host/src/editor/operation-catalog.ts)核对授权与绑定。
2. [WorldAdapters](../../../apps/host/src/runtime/world-adapters.ts) 持有每个世界自己的 [OperationRegistry](../../../apps/host/src/gameplay/operation-registry.ts)。Host 将已有 Core、状态、旧活动和通信声明路由给既有规则，按所选服务装配 `ContentGameplay`。`GameplayRuntime.register` 接受所属世界的 Cordis 上下文并注册清理函数。`seal` 后不能随意增加、覆盖或热切换定义。释放实例时移除其处理器与索引。
3. [OfferResolver](../../../apps/host/src/gameplay/operation-offers.ts) 结合[角色授权](../../../apps/host/src/gameplay/operation-grants.ts)、当前可见状态、目标和活动策略计算候选。静态授权不能授予观察。玩家、角色循环、模型与外部表现采用本次候选，模型多一步[工具投影](../../../packages/providers/src/chat/tool-catalog.ts)。
4. [玩法运行时](../../../apps/host/src/gameplay/gameplay-runtime.ts)在当前提交前缀上重查资格、目标和固定参数，基础效果与[唯一活动追加结果](../../../apps/host/src/gameplay/activity-settlement.ts)进入同一 Core 候选。显式 `audience: 'self'` 只为本次操作者生成独立观察，不携带原始状态或基础操作返回值。未标记的旧稿只记录结算文字。拒绝或冲突不会留下局部成功。直接读[运行诊断](../../../apps/host/src/runtime/creator-operations.ts)只用已采集的快照，不能提交行动。

每个装配版本共用一次操作索引。没有活动时按角色复用普通提供者清单，进入活动时从当前参与活动和策略允许的操作取候选来源，合并后维持注册顺序。外部消息仍保留原有前置检查。索引不缓存会变化的目标、设备、状态或策略答案。同一轮投影内可以共用一个角色视角，提交时仍从最新事件前缀重查。撤销提供者会使当前索引和旧诊断快照失效。

局部按钮的短名可能与普通业务操作相同。判断具体候选时需带上其绑定，模型也必须按此区分工具路由。用户界面可以改文案，调用者不能改写绑定。自主行动按实际登记的业务 ID 或活动完整引用判断，未被同名业务占用的旧控件保留短名兼容。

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

角色获得行动机会后，可选的[角色行为树](../../../packages/providers/src/character-loop/actor-tree.ts)按顺序检查角色可见的条件。它只提议当前可用的一次移动或一项操作。操作需匹配到唯一候选，必填参数必须齐备。没有适用分支时按配置交回原决策流程或这次不行动。习惯由反思与日常执行机制处理，活动图描述前台流程。三者的验证分别查行为树分支记录、习惯执行回执及活动提交。2026-12-29 核对。

## 活动状态读取与连接复用

- **增量前缀与连接复用**：同一回合内准备、裁定与刷新复用当前活动目录的 SQLite 连接与已读取前缀，仅在世界头未变时免重读历史；无 `autoStart` 钩子时跳过无用的完整上下文准备；实例关闭时统一释放连接。

## 4. 创作工作台、活动编辑器与离线推演

- 工作台和 CLI 通过 [物品路径](../../../apps/host/src/editor/item-placement.ts) 和 [地点出口](../../../apps/host/src/editor/location-exits.ts) 预览源包变更，沿用记录保存、冲突检查和撤销。模板由[物品快照](../../../apps/host/src/editor/item-template.ts)创建。组件及服务声明来自[已装配模块](../../../apps/host/src/editor/capability-content.ts)。
- [创作者查询](../../../apps/host/src/runtime/creator-queries.ts)从当前分支的已提交记录读取生效的容器路径和未决外部行动。CLI 的 [save-inspect 与 upgrade-check](../../../apps/host/src/editor/upgrade-check.ts) 只在临时副本上读取关闭的故事线。编辑器 HTTP 请求不能通过这两个命令指定本机存档路径。

- **一体化编辑与写锁**：可视化工作台（`worldpack editor` / Launcher“包编辑”）与无头 CLI 共用 [world-records.ts](../../../apps/host/src/editor/world-records.ts) 与 [editor-fields.ts](../../../packages/world-pack/src/editor-fields.ts)，在源包写锁与临时副本预检下修改地点开局、角色人设、初始认知、通讯录、立绘拼合图、RPG 配置、世界事件与知识条目；游戏运行期间暂停源包编辑。
- **活动图与裁定生成**：[activity-graph.ts](../../../apps/host/src/editor/activity-graph.ts)、[activity-references.ts](../../../apps/host/src/editor/activity-references.ts) 与 [adjudication.ts](../../../apps/host/src/editor/adjudication.ts) 维护活动画布（布局导出至 `creator-layouts/`）、引用反向索引及选项 `ruling` 代码生成（见[活动编辑器](../guides/activity-editor.md)与[整包创作工作台](../guides/world-workbench.md)）。
- **离线推演**：作者可用 `worldpack simulate <源目录> <剧本.json>` 在临时副本中以脚本模型驱动正式运行时（[scenario.ts](../../../apps/host/src/simulation/scenario.ts) · [simulation.ts](../../../apps/host/src/simulation/simulation.ts)），检查动作裁定、状态变化与角色观察；断言失败时退出码为 2。
- **Node 记忆与离线模式**：源码网页与 Launcher 默认使用 `packages/memory-core` 的 Node Core 记忆（缺少本地 Node/E5 记忆资产时明确失败）；显式传入 `--memory-none` 仅用于无长期记忆的离线开发。

## 世界帧与用例录制

2026-12-29 核对。例如玩家查过一间屋子，把记录簿交给同伴。作者要分别证明同伴收到什么、能否搜查、谁消耗了精力，以及登记数增加了几次。可从三个入口核对。

1. **同一份文件**　[版本化用例](../../../packages/sdk/src/debug/scenario.schema.json)放在 `creator-tests`。用例固定起点、时间与随机种子、玩家输入、决策回复、分支、预算和期望。每次运行根据当时的候选绑定操作与目标。找不到或匹配不唯一时报告位置。动态调用号、临时绑定和访问凭据不属于长期引用。[文件读写](../../../apps/host/src/editor/test-files.ts)在源包锁内比较原件版本。内容没变就保留原字节，外部写入冲突时保留双方的内容供作者处理。
2. **同一个实例**　用 [命令行](../../../apps/host/src/cli/debug.ts) 的 `debug serve --editor` 启动共享服务，从它返回的工作台或 `debug request` 接入。[编辑服务](../../../apps/host/src/editor/server.ts)把请求交给同一个[测试服务](../../../apps/host/src/simulation/debug/service.ts)。选中相同的实例，写入时传最新句柄。另一端已经答复时，旧页面须刷新。新建实例或单独打开另一服务会得到不同的执行历史。角色只接收当时获准的信息，有权查阅完整试验的作者应妥善保管轨迹。
3. **同一条证据链**　[工作台](../../../apps/launcher/src/creator/FrameLab.vue)根据真实工具和候选生成表单。[试验会话](../../../apps/host/src/simulation/debug/session.ts)把桩提议送入正式决策与裁定流程。可按[世界帧、角色决策、回合](runtime.md#隔离推演的暂停点)推进。回合收束后可录成用例，也可在[静止点](../../../apps/host/src/simulation/debug/checkpoints.ts)保存快照、恢复或分叉。核对快照的包、引擎与历史，恢复会得到独立实例。一次执行的原始轨迹与判定报告单独返回。[重放比较](../../../apps/host/src/simulation/debug/normalize.ts)在副本上关联运行期标识，保留角色、业务字段与提交顺序。证据不完整时不能凭缺少记录断言某件事未发生。

[公开创作说明](../../../skills/perspectra-creator/references/frame-debugger.md)列有可执行命令、支持的桩协议、预期拒绝与诊断。[交簿重放回归](../../../tests/host/debug-activity-replay.test.ts)展示一次交接的真实活动引用及跨窗口核验。
