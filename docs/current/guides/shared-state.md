# 让世界事件、日常操作和活动共用状态

核对日期为 2026-12-28。运行发行程序前，请在该版本的 `worldpack editor --help` 里核对 `state-references`。

在《银杏印记》中，礼堂长廊的钟声响过，志愿者翻过开幕牌。青禾和小满在摊位外都能盖章。玩家小满也可以进入摊位，在值班时盖同一枚章。校史室的文澜没看到开幕牌。她不会因这次变化收到盖章机会。

## 在一个新目录运行校庆样例

安装仓库依赖后从仓库根目录执行。将查询文件保存在包外。

~~~bash
node --import tsx examples/gameplay/build-campus-fair.mjs ./campus-demo
node --import tsx apps/host/src/cli/worldpack.ts validate ./campus-demo
printf '%s\n' '{"kind":"world","id":"campus-open","action":"rename","newId":"fair-open"}' > ./campus-query.json
node --import tsx apps/host/src/cli/worldpack.ts editor state-references ./campus-demo ./campus-query.json
~~~

预检会找到 5 处结构化引用，包括一次事件写入、日常与活动各一次读取和两个角色的触发条件。`scripts/status.js` 由作者编写，另列为需人工核对的来源。

1. 载入新包，等待一回合。世界事件 `opening` 把 `world.campus-open` 从 `false` 改为 `true`。规则把观察送到礼堂长廊。键 `campus-open` 定义在原有状态脚本里，交互、活动和角色自主配置各自引用它。
2. 日常选择「给纸卡盖章」。操作 `campus:stamp` 提议把规则拥有的 `world.stamped` 设为 `true`，行动者收到纸卡印记。允许使用原生工具时，模型的工具名是 `stamp_card`。
3. 在另一开局等到开幕，进入「银杏摊位」后盖章。活动按 ID 和版本绑定同一个操作，只把本人本场的 `activity.booth.private.stamps` 由 0 设为 1。离开后结束本次活动。私有值不能作为世界变量给别人读。
4. 检查开幕前后对应角色能看到的候选和自主机会。机会受地点、行动范围、预算和既有调度影响。触发机会不保证角色一定选择盖章。

[样例构建脚本](../../../examples/gameplay/build-campus-fair.mjs)通过编辑器命令保存并导出。[样例回归](../../../tests/host/campus-fair-sample.test.ts)和[原生回合回归](../../../tests/integration/campus-fair-native.test.ts)展示断言。可将同一方案换成 `world.day`，在世界规则里定义天数一次，再写日历条件。时间推进仍归原来的日历规则。

## 先找定义，再写条件和效果

从空白交互草稿开始时，可照[日常交互与通行锁的最小请求](../../../skills/perspectra-creator/references/editor-handoff.md#日常交互与通行锁的最小请求)保存一个开关和一扇门。示例经正式编辑器 CLI、导出和真实 Host 复验。

工作台「规则与玩法」的工程能力列出当前选中的声明。世界变量的「被哪些地方引用」和活动变量的「查看引用」显示来源和访问用途。知识条件只给出局部路径却没指定活动时，按可访问区和变量名提示人工核对。日常交互中把出现条件设为世界变量等于指定值，比较值只参与判断。读已有变量无须创建副本。给角色授权也不会把隐藏状态交给该角色。

| 用途 | 在作者数据中怎么写 | 何时判断 |
| --- | --- | --- |
| 活动选择、自动进入、日常交互或通行锁 | `{"kind":"world","ref":"campus-open","value":true}` | 依所在入口，按其可见状态和候选上下文检查 |
| 世界事件赋值 | `"set":{"key":"campus-open","value":true}` | 原事件条件和节奏满足时，由规则提交 |
| 日常操作赋值 | `{"kind":"set-world-var","ref":"stamped","value":true}` | 通过已授权的状态提供方校验，随操作一起提交 |
| 日常交互、通行锁检查操作者 | `{"kind":"character","ref":"pass","value":1}` | 使用本次操作者的个人值 |
| 日常交互给操作者赋值 | `{"kind":"set-character-var","ref":"pass","value":0}` | 由 Core 在本次操作中裁定 |
| 活动绑定追加赋值 | `{"kind":"local","ref":"stamps","value":1}` | 当前前台活动的基础操作成功后，在同一候选中结算 |
| 角色自主触发 | `{"statusKey":"campus-open","from":false,"to":true}` | 已提交变化对该角色可知，指定旧值时也须有旧值证据 |

活动、自动进入、普通交互与通行锁共用 `readCondition` 和组合叶子检查。`local` 只适用于有实例的活动，`party` 只适用于活动和自动进入。表单值按声明类型、选项、数值和文本限制校验，世界状态另按原提供方 schema 校验。初始化、比较、触发与赋值均需通过适用的检查。事件、动作、活动结算、调度各自保留执行时机。

在「日常交互」创建[操作者个人状态](../../../skills/perspectra-creator/references/editor-handoff.md#为每位操作者保留自己的通行证)时，在交互草稿的 `variables` 中设置 `owner: "character"`。交互玩法定义一次，每位角色各自初始化、持有并跨回合保留。个人条件适用于日常交互和地点通行锁。赋值只能改变操作者自己的值，不能把目标角色指定为持有人。条件知识用 `self` 读取本人值。活动内通过绑定同一个操作复用，世界事件和独立活动条件不会获得对任意角色状态的读写权限。

日常交互引用外部世界状态时，只能选用可读的世界标量。写入还要求可编辑、可写且没有活动专属限制。导出按实际写入给 `pack-interactions` 配置最小提案权限，最后一个写入移除时撤回该权限。手写状态可供有权者比较，表单不会替它授权写入。旧版日常交互显式声明的 `variables` 继续归交互所有。旧包若只有交互持有的状态，仍沿用原有模块投影。将同一份世界变量草稿重新编译后，角色可能在 `knownStatus` 中看到原本只由交互模块判断的可见值。与世界规则重名会报冲突，保留一处定义。

已允许角色使用且 ID 无歧义的日常操作草稿可在首次导出前配置自主机会。若新操作碰巧和某个活动的快捷名相同，导出前的自主配置仍保留原有活动名称。导出后，业务 ID 对应普通操作，活动操作可按含活动名的完整标识选择。

按[统一操作指南](unified-operations.md)安排结算。`allow` 只放行。`bind` 或 `grant` 可追加本场进度。画布生成的个人说明只投递给操作者，手写 `settle` 需显式标明 `audience: 'self'`。活动结果节点中的 `items`、`moves`、`reveals`、`privateNotes` 只供独立活动步骤使用。若从绑定出口到下一阶段或结束之间出现这些结果，工作台保存和导出会报告冲突字段路径。需要的基础效果放在支持该效果的普通操作或原有独立活动步骤中，分别验收。暂停活动和等待子活动的父活动不能重复结算。外部写入继续使用原有回执和账本。

## 改名和删除前检查哪些地方

`editor state-references` 接收文件，直接调用 `editorCommand` 时另加 `operation: 'state-references'`。`id` 写原始键名。

| 要查的内容 | 请求 |
| --- | --- |
| 世界变量 | `{"kind":"world","id":"campus-open"}` |
| 角色状态 | `{"kind":"character","id":"ticket"}` |
| 活动内部、共享或个人变量 | `{"kind":"local","activity":"booth","id":"stamps","action":"delete"}` |

工作台点「查看引用」时会带上当前未保存的活动草稿。CLI 和工作台都可在 `kind: "local"` 的请求里传入完整 `graph`，其中 `key` 必须与 `activity` 相同。草稿须通过图结构校验，查询不会保存文件。继续编辑后，请重新查看引用。

返回的 `stateId` 是定义标识，`defined` 表示是否找到声明。每条 `references` 附带 `section`、`source`、`path`、`access`，区分 `read`、`propose`、`trigger`。生成脚本中的路径指向内嵌数据。按返回位置检查事件、图、交互、授权、手写模块已声明的导入、知识、测试等。动态脚本或无法识别的高级条件列入 `unresolved`，需人工检查。

指定 `action: 'rename'` 和 `newId`，或 `action: 'delete'`，只做预检。当 `impact.blocked` 为真时，按 `impact.reasons` 处理硬阻塞。`impact.requiresReview` 表示还有需要人工核对的内容。即使没有结构化引用，也可能仍需复核脚本。该命令不修改文件。先在副本里迁移消费者，再处理旧定义。用新开局、旧档副本和剧本断言分别验证。

## 给插件开发者的契约

从 `@perspectra/sdk/contracts` 使用 [stateId、describeState 和 readState](../../../packages/sdk/src/contracts/state.ts)。普通包内作者脚本只写声明和钩子，不导入 SDK。`StateDefinition` 从已有声明派生，包含版本、归属、类型、可选 schema、生命周期、初值来源、读写范围和通知方式。只为列目录不会调用初始化器。`literal`、`initializer`、`absent` 分别表示字面初值、由原初始化器产生和没有初值。导出的能力目录不附当前值，也会省略可能含私有枚举或常量的原始 schema。

| 地址 | 值来自哪里 | 读取边界 |
| --- | --- | --- |
| `world.day` | 当前世界的状态事件 | 当前观察者已知且仍有效的记录，持有者为空 |
| `character.ticket` | 持有者各自的状态事件 | 与 `holderId` 对应的已知值，跨模块导入限行动者本人 |
| `activity.booth.private.stamps` | 该次活动的游戏数据 | 实例 ID、版本、参与者和活跃状态须匹配。共享区可见，私人区只给本人，内部区不返回 |
| `relationship.attitude` | 角色自己的认知投影 | 按记录 ID、角色、对象、维度和有效序号匹配，仍由反思流程写入 |

`readState` 读取调用方提供的已授权快照，缺失、过时、越出适用范围返回 `undefined`。`false`、`0`、空文本与 `null` 保留原值。活动局部和关系读取沿用各自的视图，不能经以下跨模块接口写入。

在玩法模块声明 `stateReferences`，例如下列只读导入。状态所有者继续保留原 `statuses` 或 `states` 定义。

~~~json
{
  "stateReferences": [
    { "version": 1, "scope": "world", "key": "campus-open", "type": "boolean", "access": "read" }
  ]
}
~~~

可用范围为 `world`、`character`。`propose` 或 `read-write` 还要求所有者将消费模块的 ID 列入 `proposers`。作用域和类型必须匹配，禁止导入自身或重复键。版本 1 延续同一世界内状态键唯一的限制。装配会验证实际选中的模块并绑定提供方，生效后保持稳定。插件变化在重新装配并通过验证后生效。

消费方从已知投影判断候选，写入沿用操作的 `status` 效果提案。所有者校验后，基础效果与活动结果一起交给 Core。跨模块写入与同一动作中其他写入争用同一持有者和键时，整笔拒绝并指出来源。观察交付、状态栏、玩家真值和自主触发由各自原有配置控制。更改真值不会自动广播或唤醒全部角色。模型请求里的 `statusChanges` 对比上次行动时和现在的已知公开值，首次行动前以初始状态为准。重新获知后也可能出现差异，无法仅凭差异推断变化的时间。

继续阅读[装配、裁定和恢复](../architecture/creator-runtime.md)及[跨模块绑定回归](../../../tests/host/gameplay/state-bindings.test.ts)。保留原始包和存档。只有能证明旧版生成源码和完整装配记录一致时，才支持相同草稿重编后的旧档续玩。旧版空白模板如果没有生成状态脚本，只能在新增脚本恰好是默认初始化器和对应声明，且能还原完整旧包时继续。手写改动、日历门槛变化或无法证明归属的改动需按原有版本流程处理。历史与备份仍须保留原始内容。
