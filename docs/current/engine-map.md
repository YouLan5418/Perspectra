# 玩家、创作者和开发者眼中的 Perspectra

在[《门廊便笺》](../../examples/public-world/README.md)里，你和阿林站在门廊。空手读信，可以请阿林帮忙，也可以先不拆。先拿起地上的开信刀，再读信，就多了「展开便笺」。同一个选项，三类人关心的问题各不相同。

| 视角 | 要做的事 | 对应入口 | 怎样判断做成了 |
| --- | --- | --- | --- |
| [玩家](#player) | 和谁商量、要不要自己拆信、能否换条路试试 | Launcher、游戏舞台、故事线 | 看到此刻可选的行动，选择后能确认结果，续玩时经历仍然成立 |
| [创作者](#creator) | 放好开信刀，写出拆信条件，决定谁能看见结果 | 创作工作台、World Pack v5、试玩与调试工具 | 两条路线都能在导出的作品里复现，消息只到该去的人那里 |
| [开发者](#developer) | 提供可复用的持有条件、活动机制和前端接口 | SDK、Cordis、Host、Core | 不同作品能复用机制，过期操作会被拒绝，提交和恢复保持一致 |

**读图范围**　2026-12-29 按源码 `88cad1a0` 核对。下文按任务组织，菜单名保留实际叫法。源码入口、作品选装、当局生效和已发行版本要分别确认。[项目优先级](../../AGENTS.md)说明维护范围，[功能源码导航](../../FEATURE_MAP.md)可继续查实现与回归。

## 三个视角共同依赖什么

创作者交付**世界包**，里面有角色、场景、规则、素材和插件选择。开发者提供**可复用的机制与玩法**。玩家选择作品和本机配置，由 Host 装配成可运行的世界。游玩产生的经历属于**实例和故事线**，不会写回作者的开局。

~~~mermaid
flowchart TD
    author[创作者的作品] -->|World Pack v5| host[Host 装配并运行世界]
    developer[开发者的扩展] -->|SDK 和 Cordis| host
    player[玩家的选择] -->|Launcher| host
    host --> view[按权限生成玩家与角色各自的视图]
    view -->|玩家输入或角色提案| rule[规则裁定与 Core 校验]
    rule -->|通过| log[Core 原子提交世界事件]
    rule -->|拒绝| receipt[返回拒绝原因]
    log -->|更新经历和可选行动| view
~~~

这张图表示职责。一次输入可能产生多笔提交，也可能只收到拒绝。按进程查细节见[运行进程与数据流](architecture/figures/runtime-processes.html)，按裁定查细节见[世界包、玩法与核心](architecture/figures/gameplay-layers.html)。

| 对象 | 玩家接触到的内容 | 创作者定义的内容 | 引擎要守住的边界 |
| --- | --- | --- | --- |
| 角色 | 对方听到了什么、是否接话、还记得什么 | 人设、开局认知、知识、关注、通讯与自主机会 | 按角色组织观察、记忆和候选。获得回应机会后，角色可以沉默 |
| 世界 | 在哪里、谁在场、东西在谁手里 | 地点、场景、物品、开局事实、状态和事件 | 世界事实、某人知道的事实、某人对此的看法分别处理 |
| 行动 | 说话、描写、移动、递物、搜查 | 受众、操作、目标、授权、条件和效果 | 允许自由表达。涉及位置、持有等受控变化时须经规则裁定 |
| 活动 | 进入牌局、轮到自己、暂停或退出 | 参与者、阶段、轮次、私有信息、结算 | 前台活动限制当下行动，私有手牌等信息只给相应参与者 |
| 舞台 | 对话、立绘、背包、操作菜单、回执 | 素材、布局、专属页面或自定义前端 | 前端接收获准的玩家视图，操作结果以提交为准 |
| 经历 | 续玩、重选最近一轮、另开故事线 | 初始条件、试玩路线、预期断言 | 源包定义开局，实例保存经历，测试副本独立运行 |

这样就能把三类游戏体验放到同一场戏里。**人物互动**让你问阿林愿不愿意帮忙，**探索与规则**决定手里的东西能做什么，**生活模拟**让有机会、有自己经历的角色决定接下来怎么做。作品可以选择其中一部分。

<a id="player"></a>

## 玩家 · 从第一句话到下一次续玩

详见[从打开启动器到下一次续玩](player-journey.md)，按玩家的操作顺序查看功能、实走结果和体验优化建议。

| 任务 | 可以怎么做 | 需要留意 |
| --- | --- | --- |
| 开一局 | 在 [Launcher](../../apps/launcher/src/components/HomeStage.vue) 导入 v5 目录或 ZIP，配置连接、选择游玩模型，开始或继续游戏 | 工作台的「启动」也通过启动器选择模型和档案。轻量模式仅暂停长期记忆 |
| 和人相处 | 在[默认舞台](frontend-stage.md)说话、补动作神态，选择公开、定向、私密或仅自己，查看自己的历史 | 点名能影响接话顺序。定向只投给对象，私密让旁人知道有交流。文字写「悄悄说」不会改变投递范围 |
| 探索和行动 | 看在场人物、附近物品和背包，按当前选项移动、拿取、交给或使用，查看[逐步回执](guides/player-action-receipts.md) | 说「我把刀给你了」不会转移物品。条件改变时原选项可能失效。角色回复失败时，先看玩家行动是否已提交 |
| 参与世界 | 平时自由互动，按作品进入[活动](guides/activity-and-variables.md)，按条件暂停、继续或放弃。作品可提供跨场景通信、事件、战斗、跑团或牌局 | 同时只前台运行一场活动。暂停保留进度，退出不会撤销已发生的事。未选装的玩法不会凭空出现 |
| 观察角色变化 | 角色按各自经历、关注和机会行动。可在本局给不同角色选模型和预设，记忆整理模型可单独设置 | [长期记忆和注意力](guides/player-playtest.md)可分别配嵌入服务。记得一件事与相信当初的判断是两回事 |
| 调整阅读体验 | 在聊天视图和 Galgame 舞台之间切换，调整阅读偏好。作品可提供自己的网页、立绘和活动页 | 语音、音乐等取决于素材和服务。自定义前端的[授权](frontend-authorization.md)与本机插件的执行许可分开管理 |

**想走另一条路线时**，按想保留的内容选择入口。

- 只想换最近一次回应，用[末轮重新生成](tail-round-regeneration.md)。从相同起点重跑，同步切换回复、状态和认知。继续下一轮后，前一组候选停止切换。
- 想保留两条后续路线，保存完整节点，再从该节点开[新故事线](storylines.md)。继续原线会接上它最后已提交的进度。想从开局重玩则新建实例。
- 想迁移所有线路，用[整局备份](guides/save-tree-backup.md)。分享单个完整节点会携带角色私密状态和历史。只想展示一段故事时，优先审阅并导出摘录。

<a id="creator"></a>

## 创作者 · 从一个场景到可交付的作品

先做出一个玩家能改变结果的小场景，再增加角色、事件和玩法。下列入口按创作顺序排列，可对照[工作台导航](../../apps/launcher/src/creator/WorldWorkbench.vue)和[完整操作指南](guides/world-workbench.md)。

| 要回答的问题 | 工作台入口 | 产物与检查点 |
| --- | --- | --- |
| 玩家是谁，开场能碰见谁？ | 作品总览、世界地图、角色与认知 | 设玩家槽位、角色、地点、场景、物品与开局事实。检查在场关系和真实可达路径 |
| 谁知道秘密，谁可能主动来找我？ | 角色与认知 | 分开写人设、[初始知识与投放条件](guides/world-knowledge.md)、关注、通讯录、自主机会、反思与习惯。检查每人的输入，给角色保留选择 |
| 哪些事随时能做，哪些只在特定场合成立？ | 日常交互、角色的操作授权、活动画布 | 用[统一操作](guides/unified-operations.md)复用规则。活动另设参与者、阶段、回合、结果受众与局部结算 |
| 什么会改变世界，又会影响哪些人？ | 规则与玩法、流程地图 | 区分世界状态、个人状态、关系认知和活动局部状态。用[共享状态](guides/shared-state.md)连接事件、操作与自主条件。改名前预检引用，手写脚本另查 |
| 如何控制节奏或加入完整玩法？ | 规则与玩法 → 工程能力、插件配置、变量与世界事件 | 查来源、依赖和版本，再选[节奏](guides/story-pacing.md)、遭遇、[RPG](guides/rpg.md)、[跑团](guides/trpg.md)或[纸牌](guides/cards.md)。给出环境变化与机会，保留角色对情境的反应空间 |
| 玩家怎样看到结果？ | 舞台与美术、活动专属页面、文风与模型预设 | 从立绘、布局和表达风格开始。需要特殊操作区时用[活动页](guides/activity-stages.md)，整套界面可用[网页前端](guides/web-ui.md) |
| 怎样证明交出去的版本还能玩？ | 测试、世界帧调试器、试玩、导出 | 先看条件与回执，再查不同角色收到的内容。分别导出玩家包和验收套件，对导出包运行验收，最后做真实模型试玩 |

**编辑能力有边界。** [字段覆盖表](guides/creator-editor-coverage.md)区分表单、原始配置、只读和运行时信息。单角色授权可在表单编辑，默认与组授权需要清单或 CLI。可选的角色行为树依赖官方角色循环，支持限定条件下的移动或已绑定操作，未命中时可交给模型或沉默。作者也可用[创作助手](../../skills/perspectra-creator/SKILL.md)和 CLI 处理源包。

**三个容易混淆的设置。** Launcher 的「插件」决定本机信任并加载哪些宿主插件。工程的「插件配置」决定这个作品怎样使用已选玩法。角色的「操作授权」决定谁有资格尝试某项操作，地点、目标和活动阶段仍会限制当下的选择。

### 排查时先选对现场

| 工具 | 能回答什么 | 证据边界 |
| --- | --- | --- |
| [创作工作台](guides/world-workbench.md) | 草稿声明了什么，引用、配置和依赖是否齐全 | 修改作品源码。已经发生的角色经历留在存档里 |
| [创作者检查器](creator-debug-api.md) | 这局装了什么，物品去了哪里，某角色实际收到什么请求 | 对运行中的游戏只读。作者可见的信息不代表玩家或角色可见 |
| [世界帧调试器](../../skills/perspectra-creator/references/frame-debugger.md) | 哪笔提交改变了结果，决策前后有哪些请求与回执，能否录制和重放 | 真实 Host、隔离副本、离线桩。一次世界帧对应一笔完整提交，一次输入可产生零到多帧。轨迹可能含私密材料 |
| [试玩与交付](guides/creator-playtest.md) | 离线步骤和断言是否通过，真实角色说话是否自然、数轮后是否仍符合经历 | `validate` 检查包，`simulate` 跑场景，`accept` 跑交付套件。单看 `worldpack test` 的计划不能证明执行了断言。真实模型试玩另计调用 |

<a id="developer"></a>

## 开发者 · 先决定要扩展哪一层

| 需求 | 入口 | 职责 |
| --- | --- | --- |
| 只给一个作品加规则 | [World Pack v5](guides/world-pack-authoring.md)、[包内脚本与宿主插件](guides/dual-plugin-entrypoints.md) | 通过包的声明和钩子写条件、活动与结果。包内脚本不导入 Cordis 或宿主 SDK |
| 改玩家界面或接入另一个客户端 | [浏览器客户端](../../packages/frontend/src/client.ts)、[Carrier](guides/carrier-engine-integration.md) | 网页通过 `window.Perspectra` 读取玩家视图、提交动作和订阅更新。外部载体按桥接协议接入 |
| 给多个作品提供玩法 | [原生玩法](../../packages/sdk/src/native-gameplay.ts)、[创作声明](guides/registry-authoring.md) | 注册内容生成器、状态、操作和活动，描述字段、引用与测试参数。作品选用后才进入相应装配 |
| 替换机制或增加服务 | [宿主插件](guides/host-plugin-authoring.md)、[SDK 出口](../../packages/sdk/package.json) | 使用 `@perspectra/sdk` 与 `@perspectra/sdk/contracts`，按 Cordis Fiber 生命周期注册和释放。调试工具另有 `@perspectra/sdk/debug` |
| 维护引擎本身 | [模块地图](architecture/modules.md)、[调用路线](architecture/code-walkthrough.md)、[边界检查](../../scripts/check-host-boundaries.mjs) | Host 组织实例与插件，Core 维护授权、裁定和提交。具体玩法留在世界包或插件中 |

### 宿主能扩展什么

[HostServices](../../packages/sdk/src/host.ts) 有 18 个服务名。按开发任务分组如下，具体接口支持的替换、追加或包装方式见[插件接口](guides/plugin-seams.md)。

| 要改变的行为 | 服务 |
| --- | --- |
| 谁获得机会、如何决策、怎样调用模型 | `scheduler`、`autonomy`、`characterLoop`、`decisions`、`llm` |
| 如何组织知识、记忆与通信 | `knowledge`、`memory`、`communication` |
| 怎样解释规则、状态、活动与随机结果 | `rules`、`status`、`activities`、`dice` |
| 怎样生成玩法、安排节奏、消费世界事件 | `content`、`pacing`、`worldEvents` |
| 如何连接外部能力、语音音乐和玩家信息流 | `capabilities`、`frontendServices`、`playerFeed` |

[本机插件设置](../../apps/launcher/src/components/PluginSettingsPage.vue)分开管理执行许可和启动时启用。原生插件拥有本机进程权限，只加载可信代码。包内声明不能替玩家授予本机执行许可。接入 [MCP](guides/mcp-capability-bridge.md) 或其他外部服务时，分别核对外部回执、世界结算和角色观察。

### 一次输入怎样成为下一次经历

1. **装配世界。** [世界包编译器](../../packages/world-pack/src/compiler.ts)解析作品，[Host](../../apps/host/src/runtime/world-runtime.ts)按依赖、授权和[官方组合](../../apps/host/src/official-bundle.ts)打开实例。Launcher 管理进程与设置。
2. **接收选择。** [舞台适配器](../../apps/host/src/runtime/frontend-adapter.ts)接收输入。Host 解释操作入口，[Core](../../packages/core/src/application/world-application.ts)按身份和请求处理排队、去重与执行。过期候选须重新判断。
3. **裁定、提交、投递。** 规则产生效果提案，Core 校验后由 [WorldStore](../../packages/core/src/store/world-store.ts)用 SQLite 短事务提交。World Event Log 是权威事实唯一来源。按受众形成[角色视图](../../packages/core/src/store/character-view.ts)和[玩家视图](../../apps/host/src/runtime/player-readout.ts)。
4. **角色作出选择。** [调度](../../packages/providers/src/scheduler)提供机会，[上下文](../../packages/providers/src/contexts/index.ts)组织记忆、近期结果、已知状态、知识与表达。[角色循环](../../packages/providers/src/character-loop)可提出发言、行动或沉默。后续行动仍要经过裁定与提交，一轮可能重复多次。
5. **留下经历。** [记忆机制](architecture/cognition-memory.md)按角色处理有权使用的经历。恢复与分叉按各自历史继续。已经提交的行动不会因为下一次模型请求失败而自动撤销。

## 用同一个问题检查三端是否对得上

**为什么我看不到「展开便笺」？** 按以下顺序缩小范围。前一步成立，仍要检查下一步。

| 查什么 | 在哪里查 | 《门廊便笺》中的证据 |
| --- | --- | --- |
| 引擎能描述什么 | `worldpack catalog definitions` | 内置目录有 216 条声明，包含 28 个创作入口、18 个宿主服务及其他定义。这里查机制 |
| 这个作品写了什么 | `worldpack editor capabilities examples/public-world` | 工程目录有 167 条记录，含 1 个活动、6 个操作和 1 个活动页。可查到 `activity:open-note` |
| 本局装了什么 | [运行能力](../../apps/host/src/runtime/creator-capabilities.ts) | 核对运行的包、活动和最新玩家候选。目录数字统计口径不同，不能相减得到「少了几项玩法」 |
| 当前角色能选什么 | [物品规则](../../examples/public-world/scripts/status.js)、[读信活动](../../examples/public-world/scripts/activities/read-note.js) | `policy` 查看当前持有物。刀在地上时没有拆信选项，先拿到手才有。请阿林帮忙还要求他在场 |
| 执行后发生了什么 | [空手用例](../../examples/public-world/empty.scenario.json)、[持刀用例](../../examples/public-world/opener.scenario.json) | `resolve` 会再查持有关系。两份用例分别检查选项缺失与出现，以及操作回执、活动结束 |

再看一个容易混淆的例子。[《灯下勘查》](../../examples/gameplay/build-field-study.mjs)给玩家和澄都授予搜查权限。[搜查规则](../../examples/gameplay/investigation.cjs)成功时扣搜查者一点精力，线索归搜查者。[勘查簿](../../examples/gameplay/field-study.js)只公开登记次数。**能搜查、搜查成功、知道别人搜到了什么，是三个独立问题。** 核对最后一项，要检查另一名角色实际收到的观察和请求，只有世界状态断言还不够。

## 后续整理时怎样划分优先级

- **P0** 优先把三条路径走通。玩家能理解一次选择的后果并续玩，创作者能复现并交付，插件开发者能按公开契约接入和退出。遇到缺口先定位发生在声明、装配、候选、裁定、投递还是展示。
- **P1** 维持酒馆迁移、外部引擎桥接、无头推演和审计的现有入口。Unity、Godot、RPG Maker 等按各自示例和对接条件核对。
- **实验性** 的 `runtime-director` 保持独立。角色主体性、玩家自由互动、认知隔离和事实一致性仍是共同约束。
