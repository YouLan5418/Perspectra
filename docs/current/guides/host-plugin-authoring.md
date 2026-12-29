# 编写并加载自己的 Cordis 宿主插件

B8 共同 GameplayDefinition 可提供通用操作、面板与绑定正式操作的控件；声明配置结构后可在启动器或[创作工作台](world-workbench.md#编辑已选插件的配置)编辑。参见[展示与配置指南](gameplay-presentation.md)，无需编写默认舞台组件。

宿主 API 为 `2.13`，共用的 Cordis 版本为 `4.3.0`。升级插件前请先看[迁移说明](#已有插件迁移到-cordis-430)。按[共同契约](../architecture/mechanism-contracts.md)区分核心、内部机制、包内脚本与交付适配。请从 SDK 公开入口导入。显式组合、透视与分享选择见[装配说明](../architecture/mechanism-contracts.md#5-默认组合与显式停用)。

## 让工作台识别角色、地点和物品

已选插件的纯描述 `packPlugin` 同时提供配置文件与配置结构时，工作台会尝试生成表单。优先在字段结构里写 `title` 和 `description`。引用对象类型、枚举显示名等额外提示写在描述对象的可选属性 `editorFields` 中，与 `configSchema` 平级。它是工作台的展示提示，独立于 SDK 的运行接口、严格结构校验和世界包里的配置值。可先定义完整描述对象，再交给内容注册函数。

假设 `people` 是不重复的字符串列表，`venue` 是地点，`mode` 的合法取值为 `fixed` 和 `random`，提示可写为下面的数组。

```js
editorFields: [
  { path: ['people'], title: '同行者' },
  { path: ['people', '*'], reference: 'npc', title: '同行角色' },
  { path: ['venue'], reference: 'location', title: '集合地点' },
  { path: ['signal'], reference: 'state', title: '开场标记' },
  { path: ['rounds', '*', 'action'], reference: 'operation', title: '业务操作' },
  { path: ['mode'], title: '排序方式', choices: { fixed: '固定', random: '随机' } },
]
```

路径里的 `*` 匹配一层列表下标或字典键。引用可选 `character`（角色）、`npc`（非玩家角色）、`location`（地点）、`item`（物品）、`state`（世界或角色状态的键）和 `operation`（业务操作的 ID）。列表在配置结构中声明 `uniqueItems: true` 后，会排除其他位置已选的引用。提示只影响展示，请用结构和 `validateConfig` 校验实际输入。编辑器不会因提示而授予安装或行动权限。

完整的配置片段、能力查询、授权和正反向测试步骤见[从声明到可试玩的玩法](registry-authoring.md)。

把需要选择的值声明成 `configSchema` 中的字符串。选状态会显示作用域、键、值类型和归属，配置里保存的是原始键，例如 `open`。在 `generate` 返回的 gameplay 中使用已有的 `stateReferences`，例如 `[{key: config.signal, scope: 'world', type: 'boolean', access: 'read', version: 1}]`。读到的内容仍取决于行动者的认知。写入还需要定义方授权。一个提示不会自动创建引用、镜像或授权。完整示例见[共享状态](shared-state.md)和[统一操作](unified-operations.md)。

`operation` 提示会显示候选的业务版本和作用域。可保存版本的活动绑定请使用工作台的「绑定操作」，角色权限在「操作授权」设置。同一个操作可以用于日常和活动，真正执行时仍由 Host 检查当前资格。用 `worldpack editor plugin-configs <pack> --plugins <settings.json>` 读取与工作台同源的配置结构、显示提示、依赖及候选。若插件缺少配置结构、指向专页，或引用暂时无法读取，请先看返回的原因。工作台不会读取未选用的安装配置。

开发时运行 `corepack pnpm@11.7.0 test:creator-coverage`。检查会对照官方描述与已选工程，检查可创作插件的入口，再用纸牌、调查脚本和临时插件验证保存、导出、推演和观察等环节。新增可创作的官方插件时，在[覆盖测试](../../../tests/host/creator-coverage.test.ts)加入选用了它的样例。常规回归也会执行这些检查。

## 消费已提交世界事件（2.12）

世界包声明触发条件和授权，独立演出或剧情插件通过 `ctx.worldEvents.subscribe` 接收结构化发生记录。配置样例、空效果回执与重开语义见[独立世界事件](../architecture/world-events.md)。

## 替换骰子（2.11）

例如想让活动里的 `rollDice('d20')` 改成优势骰（掷两次取高），只换骰子机制，不改活动脚本。插件通过 `ctx.effect(() => ctx.dice.register(provider))` 注册单例，清单 services 写 `dice`，模块声明 `hostApi = '2.11'`；没有插件注册时用官方 `official-dice`。

`open(world, signal)` 每世界返回 `DiceInstance`，只有 `roll(expression, random)`：返回 `{ expression, dice, modifier, total }`。`random` 取自活动这一轮的随机记录，只在这次 `resolve` 期间有效；每颗骰子都要从它取数，不要用自己的随机源，否则回看和重新生成会掷出不同点数。表达式非法时抛 TypeError，整次活动结果不提交。取舍见[记录](../../superpowers/specs/2026-11-08-trpg-decisions.md)。

## 从包的配置文件生成玩法内容（2.10）

例如作者在包里写一份 `cards.json`，说明牌桌用几副牌；你的插件读到它，就为这个包生成一场牌桌活动和一个记牌堆的状态模块。官方 RPG 就是这样读 `rpg.json` 的。插件通过 `ctx.effect(() => ctx.content.register(generator))` 注册，清单 services 写 `content`，模块声明 `hostApi = '2.10'`：

```js
export const hostApi = '2.10'

export default function (ctx) {
  ctx.effect(() =>
    ctx.content.register({
      id: 'my-cards',
      version: '1',
      configFile: 'cards.json',
      generate(config, pack) {
        if (typeof config.deck !== 'number') throw new TypeError('deck：需要是数字')
        return {
          activities: [{ key: 'cards-table', source: tableScript(config.deck, pack.names) }],
          statusModules: [
            {
              declaration: { id: 'cards', entry: 'plugins/cards.js', characters: [pack.playerId], capabilities: [] },
              source: deckScript(config.deck),
            },
          ],
          // 可选：rules 是一层规则，和 ctx.rules 注册的一样，排在玩家选的规则插件里面。
        }
      },
    }),
  )
}
```

- 包要在 `assetFiles` 登记 `cards.json`，并在顶层写 `"plugin": { "id": "my-cards", "version": "1" }`；缺字段、版本不对、或写了 `plugin` 却没有插件读它，世界都不打开，错误会说明缺哪个插件。
- 生成的活动和包内 `scripts/activities/<key>.js` 用法一样，状态模块和 `plugins.json` 里的模块一样；与包内或其他插件生成的重名时，世界不打开。生成内容不写回包目录。
- `generate` 抛出的错误前面会加上 `cards.json 的 `，所以消息以 JSON 路径开头（如 `deck：需要是数字`）。用 `worldpack validate <源包目录> --plugins <本机安装设置.json>` 检查已授权插件的结构和自定义校验。生成结果还需在使用该内容的编辑页或推演中核对。
- `generate` 要是确定的：存档按插件 id 记下配置和全部生成内容的摘要，之后变了就拒绝打开这个存档（“my-cards 插件生成的规则与存档不一致”）。
- 每个配置文件只能有一个插件读。玩家插件注册了读 `rpg.json` 的生成器时，官方 RPG 不再注册。

## 替换通信与自主策略（2.8）

例如后室角色收到短信后主动整理工作：`ctx.communication` 计算消息选项和文本，`ctx.autonomy` 解释自主配置、频率和许可，既有 `ctx.scheduler`／`ctx.characterLoop` 消费机会。两个新槽位分别用 `ctx.effect(() => ctx.communication.register(provider))` 和 `ctx.effect(() => ctx.autonomy.register(provider))` 注册；清单 services 写相应名称，模块 `hostApi = '2.8'`。2.0～2.7 插件仍可加载。

普通玩法仍写 communication.json／autonomy.json。官方通信位于 official-communication，自主策略位于已有 official-scheduler 包（Provider ID 为 official-autonomy），不增加另一个调度循环、队列或通用持久状态接口。原生机制是可信代码；以下是默认调用边界，不是恶意插件沙箱。

通信 `open(world, signal)` 返回 CommunicationInstance，只有选中 Provider 获得可选 communicationSource.config（锁定 JSON）。definition 必须与资产存在性一致，仍为 medium／contacts；核心检查角色身份、联系人、自发消息限制和有限文本。

| 通信接口 | 输入、输出与检查 |
| --- | --- |
| definition／instruction | 联系人和媒介声明，以及角色指引；声明经核心检查，指引最多 4000 字符 |
| parameters(recipientId, text) | 返回既有消息信封；手动入口要求收件人、正文与原请求完全绑定，不能转给另一个联系人 |
| options({actorId, recipientIds, publicationCharacters}) | 只得到当前有效、已授权联系人的 ID，返回既有选项；核心拒绝越权联系人和无效参数 |
| prepare({actorId, recipientId, text, publicationCharacters}) | 核心先验证信封、发送者、联系人和当前生命周期；返回 `{text, description}` 或 `{rejectReason}`。正文仍受实际发送长度限制，不接受 sender、recipient、events 等额外字段 |
| describeDelivery(status) | accepted／rejected 的结果说明，最多 2000 字符；说明本身不改变事实 |

准备输入不含世界真值、远端场景、角色私有上下文或事务。发送者与收件人由核心绑定；speech 和收件观察由核心构造，一起提交。远程消息只证明发送者作出陈述，不授予物理在场、移动、物品或远端交互资格。普通 publish 仍是本地表达。活动期间的通信仍受既有活动许可和玩家管理入口限制。

自主 `open` 返回 AutonomyInstance，只有所选 Provider 获得可选 autonomySource：锁定 config 与公开 characterIds／locationIds／targetIds／definitionIds。roles 为规范化 AutonomousRole，必须是已声明 NPC，频率与机会仍为 1～100，地点／目标和触发形状经核心复核；没有资产必须为空 roles。

| 自主接口 | 输入、输出与检查 |
| --- | --- |
| roles／instruction | 配置声明与角色自主指引；核心固定身份及声明范围上限，指引最多 4000 字符 |
| due({actions, afterSeq}) | 收到已提交玩家交易摘要：transactionId／seq、pause、actionType 和可选 definitionId／activityKey／operation；不包含消息正文、状态真值或其他角色私有上下文。返回所选角色 ID，不能重复或超出声明角色 |
| permits({characterId, locationId, actionType, parameters}) | 同步返回布尔值，进一步收窄选项和行动；true 不能突破已声明地点／目标／交互范围，基础世界规则与结果范围仍重查 |

官方频率按匹配的玩家交易去重计数，静观计入，失败行动、NPC ticks 和活动管理操作不计入；节点与重生从当前分支事件重算。宿主过滤未 active／不在允许地点的角色与活动参与者，并按声明顺序交付选中的机会。没有完整原始日志交给 due，也不让计算自己打开提交事务。

两种机制方法均同步，输入和结果复制；close 可异步，每世界／候选独立实例。ID、version、公开 identity 参与候选环境比较。打开失败不回退，计算失败提示 Provider ID；非法消息提案不提交，自主计算失败保留此前已提交玩家行动。关闭和取消继续使用现有宿主与执行器生命周期。官方机会预算、串行／并发与续写仍属于 scheduler／characterLoop；可信第三方调度器的预算语义保持。

验证记录与限制见[M5 记录](../../archive/studies/2026-11-core-migration-m5.md)。电话仍是实验路径；本批没有加入生产电话协议，也没有实施剧情导演或通用外部插件状态。

## 替换活动机制（2.7）

例如猜数字与 RPG 战斗可继续使用各自包内脚本，同时换用同一个活动解释器或候选选择策略。可信原生机制通过 `ctx.effect(() => ctx.activities.register(provider))` 注册单例，清单 services 写 `activities`，模块声明 `hostApi = '2.7'`；2.0～2.6 插件仍可加载。普通玩法作者继续使用 scripts/activity.js 或 scripts/activities/<key>.js，不使用 Cordis。

`open(world, signal)` 每世界／候选返回 ActivitiesInstance。只有所选 Provider 获得可选 `world.activitySource.entries`：锁定资产的 key、entry 路径和 source 文本；没有活动资产时 entries 必须为空，有资产时必须精确匹配声明的 key。打开错误拒绝世界，不回退解释器。没有新增脚本、事件或存档格式。

| 接口 | 输入与结果 |
| --- | --- |
| entries | 每活动的 key、definition、hasAutoStart 与计算方法；声明仍由核心规范化、检查 |
| initialize(input, random) | 接收宿主确认的玩家、NPC 等初始化数据，返回既有 game；核心检查参与者、turn、public／private／internal 形状 |
| policy(scoped, actorId) | 仅收到公开状态与当前参与者自己的 private，不含 internal 或其他角色 private；返回既有许可 |
| resolve(state, actorId, operation, parameters, world, truth, roll) | 可信规则计算得到完整活动状态、真实 actor、授权场景与状态真值，返回候选结果；不能直接提交。2.11 起第七个参数 `roll(expression)` 经 `ctx.dice` 按本轮随机记录掷骰，调用返回后失效；官方解释器把它作为脚本全局 `rollDice` |
| published／resume／autoStart／simulate | 对应原 onPublished／resume／autoStart／simulate 钩子；resume 使用玩家作用域和授权 world，simulate 只得到当前角色授权请求；autoStart 为可信条件规则，可读 truth 与玩家授权 world |
| schedule(state)／outcome(result, state) | 可信调度规则得到完整活动状态，可返回 wait 或参与者 activate；核心拒绝玩家与未参与角色的激活 |
| hasResume() | 对应脚本是否具备 resume 钩子的检查 |
| select(progress, latestKey) | 只接收 key／active 摘要和最近活动 key；须保留已提交的前台活动，否则只能返回已安装 key 或 undefined |
| chooseAutoStart(candidates, random) | 只接收全部条件满足、可开始的 key／条件数；非空时必须选其中一个，宿主每轮至多执行一次开始 |
| close() | 可选，释放本世界或候选资源 |

所有计算方法同步返回数据。宿主复制输入和返回值，计算不拿到活动宿主对象、缓存、事务、原生会话或数据库写入句柄。初始化与候选选择所用 random 属于现有回合记录，调用返回后失效；不要用自己的随机源取代它，否则重生无法保持一致。官方默认仍采用最多条件优先、平局随机，并保留当前前台／最近／首项的选择顺序。

宿主检查活动启动、暂停、继续、放弃、逃生、操作 Schema 和真实参与者。Core 复核事件前缀并原子提交。活动提出的状态变化复用 StatusRuntime 与 StatusState，共享同一份状态真值。非法提案不提交；开始已提交后调度失败，保留合法开始。TypeError／RangeError 在自动开场逐项检查中作为原有可报告错误，其他机制故障沿异常路径中止；诊断带 Provider ID 和活动 key。每世界与候选独立 open／close，ID、version、公开 identity 参与环境比较。

这不提供通用外部插件持久状态，也不引入剧情导演。实现与自动验证范围见[M4 记录](../../archive/studies/2026-11-core-migration-m4.md)。

## 替换状态脚本机制（2.6）

例如想使用另一种解释器执行已有玩法脚本，可通过 `ctx.effect(() => ctx.status.register(provider))` 注册单例，清单 services 写 `status`，模块声明 `hostApi = '2.6'`。这面向可信原生机制开发者；普通玩法仍使用包内 scripts/status.js、plugins.json 和 plugins/*.js。

`open(world, signal)` 每世界返回 StatusInstance，只在这里获得可选 `world.statusSource`：资产校验后的基础脚本文本、模块文本／角色范围，以及宿主裁定的不可用能力 ID。它不包含数据库、模型凭证或原生能力会话；其他机制的 open 不自动获得这些文本。open 可能早于世界激活，不应依赖世界读取已经可用。

| 接口 | 输入与结果 |
| --- | --- |
| definition／hasRoundHook／moduleDefinitions | 既有脚本声明与元数据，交核心检查；没有状态资产时 definition 必须为 undefined |
| initialize(characterIds) | 返回既有 public／characters／reveals 初始值，核心检查声明完整性与归属，初始化只提交一次 |
| policy(known, actorId, place) | 只收到当前角色已知状态与可见位置／物品，返回操作许可和可选的物品收窄 |
| resolve(input) | 可信裁定获得当前 truth、真实 actorId、操作／参数、授权 world、目标与已确认外部结果；返回候选 changes／reveals／description／audience／items，或 rejectReason |
| endRound(truth, round) | 返回既有轮末状态结果或 null；轮次计数由宿主确定，告知权限仍由核心检查 |
| prepareModule(moduleId, known, actorId, operation, parameters, world) | 用授权数据生成原生能力参数；不执行原生能力，不获得全量 truth |
| close() | 可选，关闭世界或候选时释放机制资源 |

所有计算接口同步返回数据，不返回 WorldEvent 或提交回调。原生能力的异步等待、queued／completed、取消和结果未知仍由能力桥处理。核心复制返回的数据，再核验类型、Schema、活动范围、告知对象与真实值、物品去向和真实执行者，沿既有事务提交。脚本返回的 reveal 不携带自行伪造的值。

打开失败不回退；机制执行异常提示实际 Provider ID。policy 失败沿原路径隐藏该角色状态选项并显示诊断；轮末错误保留已提交玩家行动，故障钩子不补跑。替代实现返回非法候选时仍拒绝，不能用解释器替换绕开核心检查。每世界和候选独立 open／close，ID／version／公开 identity 参与重生环境比较。

这不是通用插件状态注册：仍绑定世界包已声明的状态资产和既有 status.updated，不开放任意 Cordis 插件自行挂载持久状态。没有新增事件、存档或脚本格式。源码、测试和发布限制见[M3 记录](../../archive/studies/2026-11-core-migration-m3.md)。

## 替换设定知识机制（2.5）

例如开发者想改作者设定的排序而保留状态、记忆和模型预设，可通过 `ctx.effect(() => ctx.knowledge.register(provider))` 注册单例 Provider，清单 services 写 `knowledge`，模块声明 `hostApi = '2.5'`。

`open(world, signal)` 返回 `{ select(context), close?() }`。只有所选知识 Provider 的 open 会获得可选的 `world.knowledgeSource`（配置与 documents／markdown 数据描述）；这是受信任机制的作者材料，不是角色模型请求，不包含整个编译包或数据库。select 是同步的纯材料选择，输入为当前角色授权 Context，返回 knowledge 对象或 undefined（本次不扩充）。它不执行行动、不提交事实，也不自动增加模型调用。

官方实现按公开／角色私有受众、when 条件、关键词、priority 和整条字符预算筛选，标记 author_setting。替代实现仍应保持认知隔离；普通外部玩法脚本不会因此获得全量作者私有文档。原知识 context 步骤及替代决策步骤可通过同一 contextSources.knowledge 能力调用所选服务，不需要接管整个上下文组合。

每个世界与候选独立 open/close；公开 identity 纳入重生与候选比较。打开失败不回退，选择失败提示真实机制 ID，玩家输入与先前提交内容保留。当前仍是可信原生插件，不提供恶意代码沙箱。

依赖就绪：插件可用 Cordis 的 `inject` 声明所需服务，提供者可以排在后面。宿主完成全部装载后核对状态；B2 开始，核心实现缺服务或互相等待时停止启动，只有明确的外围可选插件可报告后跳过。异步初始化仍保留设置列表中的注册优先级。该声明不替代世界包的 requiresPlugins，也不决定决策步骤顺序。历史实现见[默认组合与依赖诊断](../../archive/studies/2026-11-plugin-first-phase-11.md)。

## 替换角色执行循环（2.4）

例如角色先申请拿钥匙，再看裁定结果说话。启用 [single-action-loop.mjs](../../../examples/host-plugins/single-action-loop.mjs)和旁边的清单，可将每次角色处理限制为一次操作、一次结果续写。它通过 `ctx.effect(() => ctx.characterLoop.register(provider))` 注册，不调用旧的 CharacterTurn.run。

Provider 的 `id`、`version`、公开 `identity` 与其他接缝含义相同；`open(world, signal)` 返回 `{ run(activation), close?() }`。每个世界、重生候选和节点重开都有独立实例。一次 run 的临时状态放在函数内，因为不同角色可能并发使用同一实例。打开失败会拒绝开世界，运行失败保留玩家输入与已提交行动。

~~~js
export const hostApi = '2.13'
export default function(ctx) {
  ctx.effect(() => ctx.characterLoop.register({
    id: 'reply-once', version: '1.0.0',
    open: async () => ({
      async run(activation) {
        let continuation = activation.continuation
        while (activation.calls < activation.maxModelCalls) {
          activation.signal.throwIfAborted()
          activation.prepare({ canPerform: false, continuation })
          const result = await activation.submit(await activation.decide(() => false))
          if (result.exhausted) return 'budget_exhausted'
          if (result.readStep) {
            continuation = true
            continue
          }
          if (result.needsDecision || result.status !== 'accepted') return 'failed'
          return result.decision === 'abstain' ? 'abstained' : 'published'
        }
        return 'budget_exhausted'
      },
    }),
  }))
}
~~~

`prepare` 读取最新的授权请求，返回副本；`decide` 使用内部准备的请求，继续走现有 context／decide／模型通道。传给 decide 的回调决定是否允许一次格式修正，`calls` 包含该修正。`submit` 申请 publish／perform／abstain，主干检查参数、最新前缀、合法动作与真实受众，再原子提交。不能传 actor、World Event 或观察接收者。每次 prepare 最多 submit 一次，异步能力要逐个 await；结束后保存下来的能力失效。

`maxCalls`、`maxModelCalls` 和 `continueAfterPublish` 是现有策略输入。第三方自己决定次数，官方实现遵守上限；声明 canPerform 只影响本次请求提供的选项，不能绕过活动和规则检查。`continuation` 表示宿主正在续写已提交行动，此时主干强制禁用新的 perform，并从已验证的日志结果继续，不重做原行动。`performResult` 是最近真实操作结果的副本。返回 published 没有成功发布支撑时会失败，返回值本身不写事件。

宿主 API 2.4 为增量能力，2.0～2.3 插件仍可加载。源码和自动验证范围见[阶段 10 记录](../../archive/studies/2026-11-plugin-first-phase-10.md)，设计边界见[接口设计](../../superpowers/specs/2026-11-04-character-loop.md)。第三方是可信代码，预算、额外读权限与自然度仍由作者负责。

2026-11-04：本次核对宿主 API 2.0 与完整调度接缝；下方声音等历史验收范围保留。想先知道插件能替换什么、不能替换什么，看[总入口](plugin-seams.md)。世界包依赖插件的写法也在那里。

2026-10-26：例如同伴操作外部设备，包内模块负责玩法规则，Cordis 插件通过 `ctx.capabilities.register` 提供异步原生能力。按世界创建会话、角色请求、完成后裁定及失败限制见[双入口指南](dual-plugin-entrypoints.md)。原生完整例子是 [demo-device.mjs](../../../examples/host-plugins/demo-device.mjs)，外部程序方向见 [RPG Maker](../../../examples/rpg-maker/README.md)。下方声音指南仍沿用原验收范围。

2026-10-26 玩法补充：宿主插件不负责生成包的玩法规则。可复用的规则以作者工具形式分发，例如 [RPG Core 生成器](../../../examples/rpg-core/generate.mjs) 在创作时输出普通活动脚本，随包发布；同日删除的 `ctx.gameplay.registerActivity` 不再可用。说明见[RPG 指南](rpg.md)与[实验记录](../../archive/studies/2026-10-26_cordis-rpg-core-prototype.md)。

例如同行者读到“门外的争执让气氛变得紧张”，创作者希望日常曲淡出、紧张曲响起。创作者编写曲库和选曲规则；默认舞台提供播放器，玩家读到那一段才触发选择。音乐不会写入世界事件、存档或角色记忆。

核对日期：2026-10-24。适用于当前源码；本轮未重建便携发行包。插件是可信本地 Node 代码，与宿主拥有相同权限，须由玩家在启动器明确启用。Cordis 管理装载与退出，不提供安全沙箱或自动 npm 安装。

## 先运行一个不需要音频文件的示例

1. 将 [demo-bgm.mjs](../../../examples/host-plugins/demo-bgm.mjs) 和 [demo-bgm.plugin.json](../../../examples/host-plugins/demo-bgm.plugin.json) 放到同一目录。在启动器“全局设置 → 插件”点“添加本地插件”，填写入口的绝对路径，确认页面显示清单 ID `demo-bgm`。
2. 勾选“允许在本机执行此插件”，再勾选“启动游戏时加载此插件”，保存设置，下次启动游戏生效。换路径会撤销旧许可和加载选择。
3. 在默认舞台内点击一次，解锁浏览器声音。“设置 → 声音”中可关闭背景音乐、调整音量或静音。

示例在内存生成两段很轻的测试和弦，不是正式配乐。当前段落含“争执”“危险”或“紧张”时选紧张曲，含“停止音乐”时返回静音，其他段落选日常曲。这只是可替换的示例规则，运行时没有新增文本分类器或模型调用。

插件文件可以独立分发给玩家，不要求放进世界包；选择保存在本机 Launcher 设置，不随故事分享。示例本身只依赖 Node 和宿主给出的 `ctx`，不需要创作者安装 Cordis。若自己的插件依赖第三方 npm 包，需要自行备好依赖，宿主不会安装。

## 换成自己的音乐和规则

创建一个目录，放入 `my-bgm.mjs`、`calm.ogg` 和 `tense.ogg`。在 `my-bgm.mjs` 写：

```js
import { readFile } from 'node:fs/promises'

// 必须声明：本插件需要的最低宿主 API 版本。
export const hostApi = '2.0'

export default async function myBgm(ctx) {
  const tracks = await Promise.all([
    ['calm', '午后', './calm.ogg'],
    ['tense', '不安', './tense.ogg'],
  ].map(async ([id, title, file]) => ({
    id, title, contentType: 'audio/ogg',
    bytes: new Uint8Array(await readFile(new URL(file, import.meta.url))),
  })))

  ctx.effect(() => ctx.frontendServices.registerBgm({
    tracks,
    selectTrack(input, signal) {
      signal.throwIfAborted()
      if (input.text.includes('停止音乐')) return null
      return input.text.includes('争执') ? 'tense' : 'calm'
    },
  }))
}
```

再放一份同名清单 `my-bgm.plugin.json`，启动器会显示插件名、作者和用途，并为 `config` 里的字段生成输入框：

```json
{
  "id": "my-bgm",
  "name": "我的配乐",
  "version": "1.0.0",
  "author": "你的名字",
  "description": "日常与争执两段配乐。",
  "services": ["frontendServices"],
  "config": {
    "tenseWord": { "type": "string", "title": "触发紧张曲的词", "default": "争执" }
  }
}
```

正式开局要求清单提供稳定的 `id`，使用小写字母、数字和连字符。世界包声明依赖时按清单 ID 匹配。插件函数的第二个参数是宿主合并玩家输入与默认值后的配置。把上例的 `input.text.includes('争执')` 换成 `input.text.includes(config.tenseWord)`，函数签名写成 `myBgm(ctx, config)`。API Key 等带 `"secret": true` 的字段存入 Windows 凭据管理器。字段格式和保存位置见[宿主插件](../host-plugins.md)。

将整个目录交给玩家，在 Launcher 添加 `my-bgm.mjs`，即可使用官方播放器。不要同时启用这个插件和示例 BGM；当前只允许一个插件决定配乐，但可以同时加载 TTS。

音频格式用正确的 `contentType`：MP3 为 `audio/mpeg`，OGG 为 `audio/ogg`，WAV 为 `audio/wav`。宿主检查字节与大小，不检测实际编码，文件能否解码还取决于浏览器；加载损坏音频时舞台提示失败，阅读照常继续。

## 宿主提供哪些接口

当前宿主 API 为 `2.13`。插件在入口导出所需的最低版本，例如 `export const hostApi = '2.13'`。宿主在调用插件前要求主版本相同、宿主次版本不低于声明值。未声明或不兼容时，宿主按[装载规则](../host-plugins.md#装载授权与退出)处理。

| 插件需要的能力 | 最低声明 | 运行时检查 |
| --- | --- | --- |
| 独立世界事件消费 | `2.12` | 按注册的消费接口处理已提交事件 |
| 多步角色循环 | `2.13` | 先检查 `exhausted`，遇到 `readStep` 则继续准备。按 `needsDecision`、`controlledAttempts`、`endTurn` 处理批次和续写 |
| 自主机会调度 | `2.13` | 读取 `round.wakeups?.() ?? []` 和 `round.opportunityLimits`。活动阶段使用 `round.activity` |
| 异步动作回执 | `2.13` | 在 `open` 中确认 `world.submitActionReceipt` 可用。需要核对排队动作时还要检查 `world.isActionQueued`。世界包仍须显式授权 |

所有接口类型集中在 [@perspectra/sdk](../../../packages/sdk/src/index.ts)：`HostServices` 列出服务，`SchedulerRound` 等定义参数与事件形状。宿主直接引用这些类型。该包尚未发布到 npm，也不随便携包附带；仓库外开发时可参照源码或复制类型。

宿主提供 `@deepseek-ai/cordis@4.3.0`。插件入口为 `.mjs` 或 Node 可按 ESM 解析的 `.js`，默认导出函数、类或 `{ apply(ctx) {} }` 对象。用 `ctx.effect(() => register(...))` 持有注册返回的注销函数，所属 Fiber 在退出时调用它。

| 接口 | 用途 |
| --- | --- |
| `ctx.capabilities.register(provider)` / `list()` | 注册按世界打开的异步能力 / 读取方法目录，详见[双入口指南](dual-plugin-entrypoints.md) |
| `ctx.playerFeed.subscribe(listener)` | 只读订阅玩家可见的对话记录，收到 `{ kind: 'append' \| 'reset', lines }`，返回退订函数；详见[宿主插件](../host-plugins.md)，例子是 [transcript-file.mjs](../../../examples/host-plugins/transcript-file.mjs) |
| `ctx.frontendServices.registerBgm({ tracks, selectTrack })` | 注册一个曲库和选曲回调，返回注销函数 |
| `ctx.frontendServices.registerSpeech(synthesize)` | 注册一个 TTS 回调，详见[语音示例](../../../examples/host-plugins/http-speech.mjs) |
| `ctx.effect(() => disposer)` | 把自己打开的连接、定时器或注册项交给 Cordis 在退出时释放 |

`tracks` 是 1–16 项数组，每项包含 `id`、`title`、`contentType`、`bytes`。ID 是最多 64 字符的小写字母、数字、下划线或连字符，首字符必须是字母或数字；标题 1–120 字符；音频字节非空、单首不超过 32 MiB。曲库注册时复制，在游戏进程内存中保留，当前没有流式播放或持久缓存。

`selectTrack(input, signal)` 接收 `{ seq, segmentIndex, text, type, speakerId? }`。这是宿主从玩家有权阅读的已提交段落重新解析的内容，不接受前端伪造的正文或发言者，也没有角色心理、私有记忆、完整角色名单或宿主令牌。

返回已注册曲目 ID，或 `null` 表示静音；可以返回 Promise。建议只依据本段输入和自己的静态配置选择，以便跳过、重载、候选替换时行为一致；不要靠“被调用几次”推进音乐。回调没有逐段历史场景或玩家当前地点，不能用后台最新场景代替阅读时点。需要异步请求时传递 `signal`；插件注销会取消请求并拒绝晚到结果。

这些接口是 Perspectra 提供的服务，不是所有 Cordis 宿主共有的业务 API。插件可以自行使用 Node 能力，但世界玩法应通过现有作者规则和 Action / Rulebook / Event 路径扩展；不要直接改数据库或把配乐选择写成世界事实。当前没有任意前端脚本注入、通用插件设置面板、热更新或自动安装依赖。

## 已有插件迁移到 Cordis 4.3.0

`hostApi` 校验的是 Perspectra 接口版本。已有插件直接使用下面的 Cordis 接口时，在目标宿主启用前核对对应行为。

- **根 Context** 从 `@deepseek-ai/cordis` 导入 `Context`，把 `ctx.root` 改为 `ctx[Context.root]`。
- **监听顺序** `ctx.on()` 和 `ctx.once()` 的第三个参数使用选项对象。把 `true` 改为 `{ prepend: true }`。旧 JavaScript 插件传 `true` 会按普通顺序注册。
- **关联服务键** 在 `inject`、`ctx.get()`、`ctx.provide()` 等服务键位置写 `foo:bar`。旧键 `foo.bar` 会解析到同一个服务。曾用两种写法注册不同服务的插件需要给其中一个改名。访问嵌套属性时写 `ctx.foo.bar`。
- **自定义服务拦截** 把 `Service.config` 改为 `Service.metadata`，把 `this[Service.resolveConfig]()` 改为 `this[Service.resolveIntercept]()`。原来通过 `Config.merge` 定制合并的服务改为实现 `[Service.mergeIntercept]` 方法，按优先级从低到高接收 `...values`。原先传给 `resolveConfig(base, head)` 的附加默认值和覆写值由调用侧显式合入。
- **内部配置事件** 若插件直接监听 Cordis 内部事件，`internal/config` 现在接收 `(fiber, next)`，通过 `next()` 获取候选配置。普通函数形式的 `internal/update` 监听器以 Fiber 为 `this`，接收 `(resolvedConfig, next)`，调用 `next()` 会重启该 Fiber。
- **事件错误** `ctx.emit()` 跳过在分发中被移除的监听器，继续调用其余监听器，最后以 `AggregateError` 抛出同步异常。监听器返回的 Promise 若拒绝，由该监听器所在 Context 的 logger 记录。需要等待异步监听器时用 `await ctx.parallel(...)`。

## 管理插件后台任务

通过 `inject` 声明需要的服务。卸载时，Cordis 会等使用方完成清理再释放提供方的服务。宿主仍有清理期限，插件需要让自己的异步工作及时退出。

如果可选外围插件启动失败，宿主在跳过它时会撤销该插件及其子插件注册的语音、背景音乐、玩家消息订阅和能力提供者。即使还有任务在收尾，也不能再用此前保存的注册函数添加服务。插件自己的文件、定时器等资源仍由插件通过 `ctx.effect` 清理。

`ctx.fiber.signal` 在插件开始卸载时中止。`ctx.fiber.task()` 登记插件自己的异步任务，Fiber 等待这些任务结束后才释放 effect。只登记收到取消信号后能及时结束的有界任务。外部请求应传递调用方提供的 `signal` 并设置期限。关键初始化在插件的异步 `apply` 中显式等待，例如 `await ctx.effect(async () => …)`，让加载器收到初始化错误。

世界事件订阅的 `open({ signal })` 会收到该订阅专用的信号。注销订阅、关闭世界或所属 Fiber 开始卸载都会取消它。处理器可以用它停止等待，单独注销订阅不会终止插件的其他任务。

把下面的示例保存为 `delayed-notice.mjs` 并通过 Launcher 加载。定时器到期时输出完成消息。若先退出游戏，定时器收到取消信号后会提前结束。

```js
import { setTimeout as delay } from 'node:timers/promises'

export const hostApi = '2.13'

export default function delayedNotice(ctx) {
  const { fiber } = ctx
  const signal = fiber.signal
  const task = fiber.task(async () => {
    await delay(1000, undefined, { signal })
    console.info('插件定时任务完成')
  })
  void task.catch(error => {
    if (signal.aborted && error?.name === 'AbortError') return
    console.error('插件定时任务失败', error)
  })
}
```

## 替换角色调度器

例如你想让性格急躁的角色总是抢先回应。[impulsive-scheduler.mjs](../../../examples/host-plugins/impulsive-scheduler.mjs) 就是这样一个示例：在“抢先回应的角色”里填 `character:witness`，这个角色听见动静后最先获得机会。它说什么、要不要回应，仍由模型决定。

插件向 `ctx.scheduler` 注册一个 Provider：

```js
export const hostApi = '2.13'

export default function (ctx) {
  ctx.effect(() =>
    ctx.scheduler.register({
      id: 'my-scheduler',
      version: '1.0.0',
      open: async world => ({ run: round => myRun(round) }),
    }),
  )
}
```

- `open` 在每个世界实例打开时调用一次，包括重新生成的候选，所以不要把每局状态放在模块顶层。
- `round.phase` 区分 `scene`、`opportunity` 与 `activity`。普通场景与独立机会阶段都可通过 `round.wakeups?.() ?? []` 取得已合并的提名。按 `round.opportunityLimits` 分配机会预算。示例先运行普通回应，同一角色已回应时扣除一次提名机会。
- `round.observationsSince(afterSeq, throughSeq)` 告诉你谁有新观察。`round.turn(id, { signal, stimulusSeqs, maxCalls })` 让角色处理一次。你只按序号指定观察，内容由宿主取出，序号不属于该角色时会被拒绝。
- `round.observationSeqs(id, afterSeq, throughSeq)` 返回该角色授权视图中的全部观察序号，顺序沿用视图，不保证数值递增。官方活动将它们排序后取最近 8 条。自主机会可将同一角色获提名的 `stimulusSeqs` 合并去重后交给 `round.turn`。合法行动继续由宿主裁定。
- `round.activity.next()` 给出当前合法参与者；你可以不给机会、只处理一次或继续处理。每次 `turn` 前宿主重查参与者，完成后用真实结果推进活动。不能跳过法定次序、伪造 outcome，或同时执行两个活动参与者。`resultUnknown()` 为真时应停止。
- 返回 `{ calls, wave, terminalReason, activations }`。`failed`、`interrupted`、`call_limit`、`wave_limit`、`character_limit` 有各自的玩家提示，其他值都显示为本轮已结束。
- 只需要补充角色唤醒来源而不替换整个调度器时，在清单中同时声明 `services: ['scheduler']` 和 `schedulerMode: 'wakeup'`，导出与清单同 ID 及版本的 `packPlugin`，并由游戏包在 `plugins` 中选用。随后调用 `ctx.effect(() => ctx.scheduler.registerWakeup({ id: 'my-wakeup', version: '1.0.0', open: async world => ({ nominate: input => [...] }) }))`。提名只表达角色机会与已属于该角色的观察序号；可选唤醒源抛错或返回越权刺激时会被跳过并告警，其他唤醒源与正常反应继续运行。
- 进阶接口 `onCommitted` 和 `continuationOf` 用于动态并发和过期重算，可参考[官方实现](../../../packages/providers/src/scheduler/index.ts)。

需要定义自己的服务时，可以 `import { Service } from '@deepseek-ai/cordis'`，宿主会把它指向自己运行的那一份，插件不用也不要自带。

**由作者负责的部分。** `round.limits` 是玩家设置的上限，只作为建议传给你，宿主不做总量拦截，超出就要玩家多付模型费用。`world` 和 `round.world` 能读所有事件和任意角色的视图，把一个角色的私有内容交给另一个角色，隔离就破了。玩家启用插件即视为信任作者，宿主不做沙箱。活动中的合法参与者属于玩法；调度器决定是否提供机会，不改变玩法规定的合法顺序。`beforeModelCall` 是可选的本轮预算回调，在真实发送与格式重试前调用；官方分段自主调度用它计数，第三方不传时宿主不施加官方总量限制。`calls` 仍是角色决策计数，不等于任意决策插件实际发送的总次数。

调度器抛错或返回非法结果时，这一轮反应结束，已提交的内容保留，玩家看到提示后可以继续。打开失败时停止打开世界。请求取消或实例关闭会主动结束异步等待并撤销后续调用资格；可信原生同步代码不能被抢占。调度的核心硬预算在 B3 接通，当前不能据此声称所有插件都遵守官方调度预算。

玩家移除插件后，同一个存档回到官方调度，已提交的世界事实不变。自动测试覆盖替换、异常、候选与存档重开。阶段 7 的真实模型验收单独记录在[实施记录](../../archive/studies/2026-11-plugin-first-phase-7.md)，不能从单测推导。示例采用自主处理后不追加反应波的简化策略；官方实现保留原有后续反应。

## 替换长期记忆

例如你想用自己的向量库让角色记住玩家说过的话。插件向 `ctx.memory` 注册一个 Provider，官方 Core 就不再启动：

```js
export const hostApi = '2.0'

export default function (ctx) {
  ctx.effect(() =>
    ctx.memory.register({
      id: 'my-memory',
      version: '1.0.0',
      open: async world => ({
        project: async (request, signal) => {
          const characterId = request.context.character.characterId
          const { headSeq } = world.world.head()
          const sources = world.world.authorizedSources(characterId, headSeq)
          return { ...request, context: { ...request.context, memories: await myRecall(sources, signal) } }
        },
      }),
    }),
  )
}
```

- `open` 在每个世界实例打开时调用一次，包括重新生成的候选。每局数据放在 `world.dataDirectory` 下，那是这个插件在这个世界实例里的专属目录，目录要自己创建。新世界在 `open` 时可能还没激活，不要在 `open` 里读世界，等 `project` 时再读。
- 同一实例里，不同服务的 Provider 默认应有不同 ID。需要共用目录的插件必须用完全相同的 ID，并在每个 Provider 上都声明 `sharedDataDirectory: true`。作者负责协调文件名、版本和写入时机。未声明时请保留原数据所有者的 ID，给新服务选择其他 ID。
- 可以重建的临时文件可写到 `world.cacheDirectory`。这个目录也由插件创建，候选和节点恢复后可能为空。旧版宿主没有此字段时可以禁用缓存。请将影响裁定、重放或恢复的内容留在 `world.dataDirectory`，宿主不会根据文件名自动排除任何持久数据。
- `project` 是唯一必需的方法，每次角色决策前调用，返回的 `context` 交给模型。放进 `memories` 的内容排在场景信息之前，也参与[按需知识](world-knowledge.md)的条件匹配；其他字段名也能送达，排在已知字段之后。角色提示不会解释这些内容，要让它们自己说得清楚。
- `world.authorizedSources` 只返回这个角色有权知道的内容，每个世界实例的进度由宿主保存。
- 记忆 Provider 的 `shortTermAfterSeq` 现在由实际执行交付的决策步骤转接。默认官方记忆步骤自动转接；自定义步骤须按下方 2.2 接口明确配对。没有步骤提供截断回调时，使用最近 16 条观察和 8 条自身表达；不会仅因 Core 还开着就裁掉归档前缀。
- 其他方法都可选：`startRefresh` 手动整理，`backgroundState` 显示进度，`snapshotArchives` / `restoreArchives` 随节点保存。类型见 [plugin-sdk](../../../packages/sdk/src/index.ts) 的 `MemoryInstance`。

**由作者负责的部分。** `world.world` 还能读所有事件和任意角色的视图，只用 `authorizedSources` 才不会把一个角色的私有内容交给另一个角色。插件拿不到玩家的模型设置和 Key，要调用模型需要自己配置，费用和凭据由作者说明。

| 情况 | 结果 |
| --- | --- |
| `open` 失败 | 世界不打开，错误里有插件 ID。不会悄悄换成别的记忆，否则玩家会以为角色失忆 |
| `project` 抛错 | 这一轮角色处理失败并提示，已提交内容保留，下一轮可以继续 |
| 重新生成 | 宿主在每轮开始时按文件复制 `world.dataDirectory`，候选能看到这些文件。保持文件一致是作者的事，比如 SQLite 要先把日志写回主文件；数据很大时每轮都会变慢 |
| 保存节点 | 节点不包含这个目录。要让节点带上记忆，实现 `snapshotArchives` / `restoreArchives` |
| 没有实现 `restoreArchives` | 节点照常保存和恢复，新故事线的角色只有近期经历 |
| 打开别的记忆实现保存的节点（包括别人分享的） | 档案只交还给写入它的同一插件 ID。其他实现收到空档案，角色只有近期经历，Core 档案也不例外 |
| 换插件或升级插件版本 | 上一轮不能再重新生成，提示环境已改变 |
| 同时使用 `--memory-none` 和记忆插件 | 插件优先 |

玩家移除插件后，同一个存档回到 Core，已提交的世界事实不变，插件自己的数据不会迁移给 Core。自动测试覆盖替换、异常、重新生成、节点恢复和分享导入，用的都是测试里的假实现；还没有真实的第三方记忆插件在真实模型下试玩过。

## 只替换角色模型发送（2.3）

例如玩家已经配置了角色预设、输入与历史处理、输出和展示规则，只想把角色请求发往另一个地址，可使用 [simple-transport.mjs](../../../examples/host-plugins/simple-transport.mjs)。原来的 simple-llm 是完整通道替换，继续保留，不会自动加上预设。

插件导出 `hostApi = '2.3'`，通过 `ctx.llm.registerTransport(provider)` 注册。它与 `ctx.llm.register(provider)` 共用一个槽位、互斥；不要同时启用两个提供模型通道的插件。清单声明 `services: ['llm']` 与 `llmMode: 'transport'`，模块页据此显示“官方预设 + 插件名”。清单仍是预计组合，实际以装载结果为准。

每世界 `open(world, signal)` 返回：

- `model`：用于检查和调用记录的真实模型名。
- `schemaMode`：`native` 保留原始分支 Schema，`gateway` 使用既有网关展开 Schema。由适配器声明，不取决于未使用的官方模型协议。
- `send(characterId, call, signal)`：收到标准 `messages`、`schema`、`generation`。generation 包含玩家明确设置的 temperature、topP、frequencyPenalty、presencePenalty、maxOutputTokens、stop；未设置时由适配器或服务决定默认值。
- 返回 `{ value, httpStatus? }`：value 为解析后的角色回答，解析不了的模型文字可原样返回，让现有流程做一次格式修正。网络失败应抛错；HTTP 拒绝可给 Error 附加数值 `httpStatus`，401 会显示认证提示。
- 可选 `close()`：退出当前世界实例时清理，候选与重开使用独立实例。

官方层负责预设节点、附加提示、输入/历史变换、输出和展示规则，以及取消、超时、一次格式修正和请求记录。脚本模拟不调用发送适配器，也不经过模型输出规则。检查器保存的是实际交给适配器的标准消息、Schema、生成参数及返回值，`body.transport` 标识此格式；不是适配器最终编码的 HTTP 报文。编码、附加协议字段和底层 usage 属于适配器，本阶段不捕获原始网络包或适配器的思考字段。

适配器不会收到玩家原模型连接或 Key；自己的凭证使用清单 secret 字段，由凭据管理器传入。endpoint 与 identity 只填写可公开信息，不把凭证放进 URL 或 identity。模块记录保留官方包装与发送适配器两项；适配器 ID/版本/identity 变化会阻止旧候选重新生成或切换。

该模式只替换角色决策发送。Core 继续走原来的记忆模型配置，不能靠启用适配器就宣称已替换 Core。当前玩家输入由确定性的命令/发言解析处理；`player-intent/v1` 是旧名称，不表示本次需要模型 dispatch。发送适配器不提供模型 dispatch，现有入口若请求它会明确报不支持，不会转发到原模型。原模型连接设置仍保留供 Core 等现有路径使用，不会被自动改写。

源码、测试、短程真实试玩与发行限制见[阶段 9 记录](../../archive/studies/2026-11-plugin-first-phase-9.md)。

## 替换模型通道

例如你想让角色走自己的本地模型，或者加一层缓存。[simple-llm.mjs](../../../examples/host-plugins/simple-llm.mjs) 是完整示例，把决策发给任意 OpenAI 兼容地址。插件向 `ctx.llm` 注册一个 Provider，只需要写 `send`：

```js
export const hostApi = '2.0'

export default function (ctx) {
  ctx.effect(() =>
    ctx.llm.register({
      id: 'my-llm',
      version: '1.0.0',
      open: async world => ({
        send: async (characterId, call, request, signal) => myModel(call.messages, call.schema, signal),
      }),
    }),
  )
}
```

- `send` 收到准备好的消息和回答格式，返回解析后的 JSON。宿主校验回答，格式不对时重试一次，再不对就不执行任何操作。所以解析不了就把文本原样返回，只有调用本身失败才抛错。
- 把 `signal` 传给实际请求。信号触发后宿主不再等待，这一轮提示超时；请求还在跑的话，停下它是作者的事。
- `prepare` 可选，用来换掉默认提示词。`display` 可选，用来调整玩家读到的文字。
- 插件拿不到玩家的模型 Key，地址和凭据写在插件自己的配置里，见[插件清单](../host-plugins.md)。

| 情况 | 结果 |
| --- | --- |
| `open` 失败 | 世界不打开，错误里有插件 ID。不会悄悄改用官方模型，否则玩家的故事会发到没想到的地方 |
| 插件被跳过（配置不全、版本不兼容等） | 清单 `services` 声明了 `llm` 时，世界不打开，同样不会改用官方模型。没有清单的插件宿主无从判断，会直接用官方模型 |
| `send` 抛错或超时 | 这一轮失败，提示里有插件 ID，详细错误写到游戏进程的标准错误。已提交内容保留，下一轮可以继续 |
| 换插件或升级插件版本 | 上一轮不能再重新生成，提示环境已改变 |

**换掉之后少了什么。** 玩家的预设（提示词、输出和显示规则）属于官方实现，第三方收到的是不带预设的默认消息。创作者页也看不到这条通道的请求详情。官方 Core 记忆的整理由 Node worker 调用模型，不走这个接缝。启动器的连接检查不变，仍要配一个模型连接。

## 组合官方上下文扩充（2.1）

例如只想减少设定材料，可启用 [focused-knowledge](../../../examples/host-plugins/focused-knowledge.mjs)，它以 `official-context-knowledge` 为 ID 注册 decisions，替代该项默认实现。其余官方步骤仍执行，基础授权与活动约束仍在主干。

默认顺序是 `official-context-memory`、`official-context-recent-execution`、`official-context-status`、`official-context-knowledge`、`official-context-expressions`；未指定位置的第三方步骤按加载顺序追加。同 ID 注册即明确替换；返回空实例可停用该项。配置影响行为时在 Provider 的公开 identity 中声明，勿写入凭证。

每世界 `open(world)` 可读 `world.contextSources` 的 `memory`、`recentExecution`、`status`、`knowledge`、`expressions`。它们接收当前 request 与 signal，返回扩充后的 request。status 和 knowledge 复用当前角色授权选择，不返回完整真值；知识条件读取前面投影的已知状态。memory 只调用所选记忆 Provider 的 project，停用此步骤不卸载该记忆 Provider 或取消其后台整理。

源码装配可通过 `HostSeams.decisionOrder` 明确有序 ID 列表；省略的官方项不再补回，未定位的第三方项追加。重复或未知 ID 拒绝打开。该设置尚无 Launcher 专用排序界面。顺序与第三方 ID/版本/identity 一起进入候选环境比较。请区分“只停用扩充”和“停用记忆服务”；不要让两个步骤重复调用 memory 投影。

### 替换记忆步骤时配对交付与窗口（2.2）

例如你只想在 Core 的交付结果后补一句提醒，替换步骤应同时保留交付和窗口；否则 Core 即使仍在后台整理，也不能证明本轮角色收到了档案。新增接口要求插件声明 `hostApi = '2.2'`：

```js
export const hostApi = '2.2'
export default function (ctx) {
  ctx.effect(() => ctx.decisions.register({
    id: 'official-context-memory', version: '1.0.0',
    open: async world => ({
      context: (request, signal) => world.contextSources.memory(request, signal),
      shortTermAfterSeq: id => world.contextSources.memoryAfterSeq?.(id),
    }),
  }))
}
```

`DecisionInstance.shortTermAfterSeq` 表示这个实例负责交付被裁去前缀的归档。最多一个步骤声明该回调，且它须有 context 或 decide 实现。也可用自己的交付与边界；第三方代码仍由玩家信任。没有提供回调时回到近期观察窗口，宿主不会暗中恢复默认记忆步骤；若记忆 Provider 仍提供归档边界，打开实例时会提示长期记忆交付由所选扩充负责。近期窗口不等于完整长期记忆，自定义步骤仍需明确选择是否交付档案。

此规则也适用于旧 2.1 的自定义记忆步骤：它们可以加载，但要保留 Core 的归档后窗口，需要按 2.2 明确转接。其他 2.1 步骤无需改动。

## 加入角色决策

例如你想在角色开口前加一段“今天的天气”，或者检查回答后让角色重新说一次。`ctx.decisions` 可以注册多个实现，按加载顺序生效：

```js
export const hostApi = '2.0'

export default function (ctx) {
  ctx.effect(() =>
    ctx.decisions.register({
      id: 'my-weather',
      version: '1.0.0',
      open: async world => ({
        context: async request => ({ ...request, context: { ...request.context, weather: '下雨' } }),
        decide: async (request, next, signal) => {
          const answer = await next(request)
          return isFine(answer) ? answer : next({ ...request, context: { ...request.context, retry: true } })
        },
      }),
    }),
  )
}
```

- `context` 给这个角色加内容，在记忆、状态和知识之后运行。你加的内容就是这个角色知道的，把别人的私有内容放进去，隔离就破了。
- `decide` 包住整个决策，可以多次调用 `next`，也可以不调用，自己返回答案。答案同样要经过 `CharacterTurn` 校验，不能直接写入世界事实。
- `serial: true` 让角色逐个处理，并关闭发布后继续行动。`committed(headSeq)` 在世界就绪时报告一次，之后每次刷新时报告当前的 head，可能跳过几次提交，也可能重复。`debug()` 的内容并入状态的 debug。
- `world.candidate` 为真时是作为重新生成候选打开的，会往外发请求、写日志的实现应该跳过。玩家选中候选后这个实例继续运行，下次打开世界时才变成假。

`open` 失败时世界不打开。`context` 或 `decide` 抛错时这一轮失败，提示里有插件 ID，已提交内容保留。[JEV 审计](../../../packages/jev-audit/src/index.ts) 是一个完整的官方例子。

自动测试覆盖以上行为。`simple-llm` 经真实加载器在真实模型下跑过一次短局；`ctx.decisions` 还没有在真实模型下用第三方插件试过。

## 增加世界规则

例如你想让某个房间谁都进不去。[locked-room.mjs](../../../examples/host-plugins/locked-room.mjs) 是完整示例。插件向 `ctx.rules` 注册一层规则，可以注册多层，先注册的在最外面：

```js
export const hostApi = '2.0'

export default function (ctx) {
  ctx.effect(() =>
    ctx.rules.register({
      id: 'my-rules',
      version: '1.0.0',
      open: async world => ({
        resolve: (context, next) =>
          isForbidden(context.action)
            ? { status: 'rejected', events: [], reason: 'plugin:门锁着，进不去。' }
            : next(context),
        affordances: (context, next) => next(context),
      }),
    }),
  )
}
```

- `resolve` 裁定一次行动。调用 `next` 交给里面的规则，或者自己拒绝。玩家和角色的发言、移动和核心互动都经过它，活动进行时也一样。
- **状态操作（`/status`，包括一些包里的拿取和转交）、活动操作和短信不经过它**，它们有自己的规则，可选项也加在规则层外面。所以“禁止发短信”这样的规则现在写不出来。
- `affordances` 决定可选项，比如把上锁的房间从目的地里去掉。角色的回答格式也按它生成，所以角色通常根本选不到。
- `reason` 以 `plugin:` 开头时，后面的文字会原样读给玩家和角色听，否则只说“没有执行”。同场的人也可能读到，所以写中性的句子，不要写“你”。
- **拒绝角色的发言会被当作这一轮失败**，玩家看到错误提示，其余角色也可能失去机会。目前只建议拒绝移动和互动。
- 规则是同步的，不能在里面调用模型或网络，需要异步的用 `ctx.capabilities`。
- 规则要是确定的，同样的输入给出同样的答案，重新生成依赖这一点，宿主不检查。
- 通过时只能产出主干认识的事件，提交由宿主完成。一般直接返回 `next` 的结果就够了。

| 情况 | 结果 |
| --- | --- |
| `open` 失败 | 世界不打开，错误里有插件 ID |
| `resolve` 抛错 | 这次行动被拒绝，错误写到游戏进程的标准错误，世界不会卡住 |
| `affordances` 抛错 | 可选项不变，错误同样写到标准错误 |
| 换插件或升级插件版本 | 上一轮不能再重新生成，提示环境已改变 |

世界包的活动和状态规则仍在包脚本里，不能用插件整个替换，想做新玩法请写包内脚本。

## 自定义前端怎样使用

自定义模板在 `manifest.json` 的 `capabilities` 中添加 `bgm`。只有宿主确实安装 BGM 服务时，初始化结果才包含这个能力；未声明能力的模板不能经桥调用音乐接口。

在自己的播放器中，以当前阅读单元 `unit` 调用：

```js
const info = await Perspectra.ready
if (info.capabilities.includes('bgm')) {
  const { track } = await Perspectra.selectBgm(unit.seq, unit.segmentIndex, unit.text)
  if (track) {
    const { contentType, bytes } = await Perspectra.getBgmAudio(track.id)
    // bytes 是 ArrayBuffer。用已在玩家手势中解锁的 AudioContext 解码。
    // 自己处理循环、音量、同曲不重启、过期结果丢弃和退出停止。
  }
}
```

该片段假定模板已有阅读游标及播放器。默认舞台已经完成这部分，直接使用上面的插件即可。SDK 通过宿主 MessagePort 取回音频，不需要放宽沙箱网络、媒体或存储权限，也不接受任意本地文件路径。

宿主路由为 `POST /frontend-api/v1/bgm`（选曲）和 `POST /frontend-api/v1/bgm/audio`（按 `{ id }` 取音频），只有持有宿主令牌的同源桥可访问。不要从模板直接请求这些路由。注册曲库是插件明确发布的表现素材，获得 `bgm` 能力后可以读取其中任意曲目；曲名与音频不应夹带剧情秘密或凭证。

| 情况 | 结果 |
| --- | --- |
| 没装服务或曲目不存在 | 404 |
| 伪造段落、附加私有字段或传入文件路径参数 | 400；未注册 ID 返回 404 |
| 选曲期间候选替换导致段落失效 | 409，舞台丢弃旧结果 |
| 回调抛错、选到未注册曲目或服务已退出 | 502，只向前端提供公开错误 |

## 验证范围

源码已接通插件注册、授权选曲、音频传递和默认舞台播放。默认播放器循环播放、同曲不重启、0.6 秒淡入淡出、实时音量／静音，开关只在当前页面有效；初次用户手势前不会自行播放，也不在没有阅读内容时调用选曲。

自动化覆盖真实 Cordis 示例装载及 HTTP 音频返回、权限拒绝、候选失效、服务注销、阅读游标与新内容的分离、过期选择／解码丢弃、静音期间解码完成、循环与停止。测试见 [frontend-bgm](../../../tests/host/frontend-bgm.test.ts)、[bgm-playback](../../../tests/host/bgm-playback.test.ts)和[桥权限](../../../tests/host/stage-controls.test.ts)。复现命令：

```powershell
node node_modules/vitest/vitest.mjs run --config vitest.config.ts tests/host/frontend-bgm.test.ts tests/host/bgm-playback.test.ts tests/host/stage-controls.test.ts
node --import tsx tests/experiments/bgm-plugin-preview.ts
```

第二条命令启动固定测试对白，终端显示本地地址；不打开已有世界、存档或真实模型。`--no-bgm` 另起无插件预览，可检查开关置灰。Chromium 校验使用这个真实 HTTP 宿主和沙箱舞台，示例 WAV 成功完成解码和开始播放；验证日常曲切到紧张曲、规则返回静音、关闭／重新开启，以及 1280×820 浅色和 375×812 深色布局。截图保存在本地 `output/playwright/bgm-*.png`，不属于发行资产。这是合成测试素材，不代表正式配乐听感或真实模型体验。

本轮相关自动回归 10 个文件、71 项通过，包含真实游戏子进程装载 BGM 服务并读取注册音频。全量文档链接检查仍报告两份既有研究文档的 97 条旧源码断链（`misleading-code-audit-20261021.md` 88 条、`tavern-card-experience-migration-20261019.md` 9 条）；本轮修改页面没有断链，未为此改动历史研究正文。

未运行真实模型试玩、长时间内存测试或 Tauri WebView 验收，未重建便携发行包。Live2D、音效叠加、多插件混音、曲库流式加载和跨页面恢复播放位置暂不提供。
