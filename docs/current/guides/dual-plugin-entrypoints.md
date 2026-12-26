# 包内插件与 Cordis 宿主能力

需要处理不确定外部结果、用终态结算活动或为空闲 NPC 自动开一轮时，见[外部能力 V2](external-capability-v2.md)。不选择这些选项的包仍使用下面的默认个人观察模式。

2026-11-05 M3：packPlugin 的源码组合与 prepare 解释现由所选 `ctx.status` 机制完成；PackModules 保留依赖与原生能力桥，核心仍校验并提交效果。现有文件、参数与 queued／completed 含义不变，见[M3 记录](../../archive/studies/2026-11-core-migration-m3.md)。

2026-11-04 分层规范：内部机制统一使用 Cordis；外部玩法可以使用包内声明和脚本组合这些机制，原生 `.mjs` 扩展是另一类适配入口。下文描述已有双入口的实际接口，不表示活动等机制已全部迁移，见[统一规范](../architecture/plugin-standard.md)。

例如你让澄向一个外部设备打招呼：澄自己决定是否行动；设备确认后，包内规则才增加她自己的确认次数。旁观者看不到她的私有数值。设备只说“已排队”时，宿主只记录排队说明，不提交完成效果。[最小示例包](../../../examples/world-packs/plugin-capabilities-demo/README.md)可以复现这条链路。

双入口最初在 2026-10-26 实验分支接通，后续已补充异步最终回执和外部观察。两种入口复用现有状态、交互、角色回合与事件提交；各项实测范围见下文“验证到哪一步”。

| 入口 | 谁分发、谁选择 | 可以做什么 |
| --- | --- | --- |
| 世界包 `plugins.json` + `plugins/*.js` | 作者随包分发 | 声明状态和操作、筛选候选、准备能力参数、裁定返回结果 |
| 本地 Cordis `.mjs` | 玩家在 Launcher 启用 | 注册异步能力、连接外部进程或服务、请求绑定 NPC 处理一次机会 |

包不能自动安装或启用原生代码。两端都是可信扩展：包脚本与原有作者规则具有相同信任范围；Node VM 和 Cordis 都不构成恶意代码的安全沙箱。原生插件具有宿主进程权限，凭证只能在本地原生插件中处理，不写入包或返回结果。

Unity 作为玩家前端是另一个入口，沿用正式网页投影和操作，不注册设备能力；见 [Carrier Bridge 2A](carrier-bridge-v1.md)。

## 包作者入口

在 `worldpack.source.json` 的 `assetFiles` 中登记 `plugins.json` 和每个 `plugins/*.js` 文件。源包编译仍只登记文件；模块声明与脚本在宿主加载时验证。CLI 编译成功不代表运行时依赖满足。

```json
{
  "modules": [{
    "id": "greetings", "entry": "plugins/greetings.js",
    "characters": ["character:player", "character:companion"],
    "capabilities": [{
      "id": "demo-device", "version": "0.1.0", "required": true, "config": {}
    }]
  }]
}
```

模块 ID 与操作 ID 使用小写字母、数字、连字符，首位为字母；组合后的 `<模块>-<操作>` 最长 41 字符。模块状态键必须以 `<模块>-` 开头。最多 16 个模块，脚本与声明各最多 64 KiB；模块与 `scripts/status.js` 拼合成的状态脚本合计不超过 256 KiB；文件必须在包的资产锁中且内容一致。`characters` 必须引用本包角色。

依赖按 ID 和版本字符串精确匹配。必需依赖缺失时在创建世界前失败，启动器会写明缺少的能力 ID 与版本；提供它的插件若加载失败，会被跳过并一并列出，而不是让所有世界都打不开；可选依赖缺失时隐藏其操作，包内纯规则仍可用。同一能力供多个模块使用时，版本、必需标记和配置须一致；声明及嵌套配置的对象键顺序不影响比较，数组顺序和值仍须一致。绑定角色取这些模块角色的并集。当前没有热装载或依赖自动安装。

脚本设置 `globalThis.packPlugin`，完整例子见 [greetings.js](../../../examples/world-packs/plugin-capabilities-demo/plugins/greetings.js)：

| 成员 | 输入与职责 |
| --- | --- |
| `definition.statuses` | 沿用状态定义，包含 `key / label / type / owner` 等字段 |
| `definition.actions` | 沿用状态操作的 `id / label / schema / actors?`；异步操作再声明 `capability / method` |
| `initialize(characterIds)` | 返回 `{public, characters, reveals?}`，每个角色必须有对象 |
| `policy(known, actorId, world)` | 返回 `{operations: [本模块操作ID]}`；只接收该角色已知状态与授权世界视图 |
| `prepare(known, actorId, operation, arguments, world)` | 仅异步操作需要，返回原生方法参数对象 |
| `resolve(truth, actorId, operation, arguments, world, targetId, result)` | 返回原有 `{changes,reveals,description,audience,items?}` 或 `{rejectReason}`；纯操作的 result 为 null |

hook 必须同步，单次执行限制 100ms，只传入可序列化数据。模块合并到既有状态脚本后，操作成为 `status:greetings-confirm` 这样的普通交互。原来的 `scripts/status.js` 和活动继续使用，不要求迁移。本版不提供模块自己的每轮钩子，原状态脚本的钩子保留。

`policy` 在候选生成和执行时分别检查。`prepare` 不读取真值；`resolve` 与现有可信作者裁定一样读取真值并明确选择告知范围。包模块没有 Node 导入、数据库、模型调用或原始角色 Context 的专用接口。

## 原生能力入口

[demo-device.mjs](../../../examples/host-plugins/demo-device.mjs)是完整示例。注册方式：

```js
export const hostApi = '2.0'

export default function myPlugin(ctx) {
  ctx.effect(() => ctx.capabilities.register({
    id: 'my-device', version: '0.1.0',
    methods: {
      inspect: {
        arguments: { type: 'object', additionalProperties: false, properties: {} },
        result: { type: 'object' }, effect: 'read',
      },
    },
    async open(world, config) {
      // world: {address, worldVersion, requestCharacter(characterId, signal?)}
      return {
        async invoke(method, args, actorId, signal) {
          signal.throwIfAborted()
          return { completion: 'completed', data: { message: 'ready' } }
        },
        async close() {},
      }
    },
  }))
}
```

`ctx.capabilities.list()` 返回 ID、版本和方法 Schema 的副本，不含 provider 闭包。`open` 为每个世界运行时创建会话，收到包声明的配置副本。`invoke` 的 `actorId` 由宿主确定且必须属于绑定角色；模型参数不能代替调用者身份。输入和输出校验 Schema，输出最多 64 KiB；能力方法默认 10 秒，声明的 `timeoutMs` 范围为 100–20,000 ms。

`effect: 'read'` 表示不会改变外部状态；能排队、写入或改变外部世界的方法必须声明 `external`。这是可信插件契约，不是宿主对外部程序的自动检测。

`completion: 'completed'` 才把 data 交给包的完成裁定。`queued` 不执行作者完成裁定，只提交固定的自见排队说明，无数值变化。外部程序明确确认未执行时返回 `{ completion: "rejected", data: null }`，宿主反馈拒绝并允许下一次独立操作。取消、断线和响应无效仍走结果未知路径。

如果原生方法只负责预留位置，且已核对原请求确实入队，可在该 `external` 方法声明 `reservationOnly: true`。返回 `queued` 时账本只结清预约这项写入。角色仍只收到排队说明，包的完成裁定不会执行。这个模式不能同时声明 `asyncReceipts`，也不接受 `completed`。需要等到设备执行后结算的普通异步方法应省略该字段。

宿主先按原有操作 Schema、角色权限、可达性及活动 policy 做预检，再等待原生执行，最后经原有状态／物品校验提交。外部写先在现有写租约下持久记录动作意图；等待期间不持有 SQLite 写事务；状态变化、行动结果和授权观察仍原子提交。不能把远端返回对象直接当作全部世界事实。

声明了 `activities` 的能力操作在 `prepare` 的 `world.activityId` 取得当前已获准活动的实例 ID，可用于绑定外部棋桌。宿主调用 provider 的 `invoke` 时可在第五个参数提供当前行动 ID，用于核对调用与已提交的个人观察。

## 外部请求角色处理

以下是 Cordis provider 会话接口。若调用者是无需开发 Cordis 插件的本机应用或 Agent，可按[本机外部接口 V1](local-external-interface.md)单独授权；观察与异步回执仍由适配器提交。

会话可调用 `world.requestCharacter(characterId, signal?)`。角色必须在依赖该能力的模块声明中、确实是本包 NPC，且实例已就绪、未忙碌或暂停。宿主复用原有 `CharacterTurn`、Context、Memory、规则裁定和结果续写；角色可表达、提出行动或沉默，每次最多两步，模型调用仍受宿主预算限制。

调用不接收外部系统伪造的 Context、角色知识或任意刺激文本。返回 `{status,calls,expressions}`；expressions 仅含本次新提交且玩家有权阅读的该角色表达，不返回心理、私有上下文或凭证。目前没有“提交一组外部合法技能供角色选择”的通用接口，RPG Maker 战斗接入仍需实际工程验证。

### 出站动作的关联 ID

在包内动作调用能力时，Host 会把已分配的 `actionId` 作为 `invoke(method, args, actorId, signal, actionId?)` 的第 5 个参数传给适配器。它与正式的 `action.resolved` ID 相同。只声明原先 4 个参数的适配器仍可使用。这个 ID 用于关联日志和异步回执，不能靠它自动重做结果不明的动作。

## 外部动作的异步最终回执

作者在 `plugins.json` 的现有能力声明里，按方法开启异步回执。只有注册为 `effect: 'external'` 的方法可以加入：

```json
{
  "id": "demo-device",
  "version": "0.1.0",
  "required": true,
  "config": {},
  "asyncReceipts": [{ "method": "queue", "wakeCharacter": true }]
}
```

能力仍通过 `invoke` 返回 `{completion: 'queued', data: ...}` 表示**只已排队**。Host 把排队标记和原行动一起提交，变更为空，不按最终成功结算。外部程序另行确认终态后，拿原始 `actionId` 提交，不要在 `invoke` 内等待最终回执被接收：

```ts
const received = await world.submitActionReceipt?.({
  actionId,
  outcome: 'applied', // 或确定未执行时：'not-executed'
  text: '设备确认任务处理完成。',
  wakeCharacter: true, // 省略等于 false
})
```

- `accepted / recorded` 只表示最终回执已提交。`duplicate / recorded` 表示该动作先前已接收过相同终态、内容和唤醒意图；不会再投递或唤醒。重复提交不同终态、文本或唤醒意图会拒绝。
- `busy` 时不写入，等 Host 空闲后用**相同动作 ID 和终态**重试，不要重发原外部命令。`unavailable` 表示当前会话无法接收该 ID，例如排队事务尚未提交、已经关闭、动作不属于此能力/分支或未启用该方法。响应不包含发起者、其他角色身份或正文。
- 默认最终回执是只对原发起者可见的外部观察，不是任何角色说的话，不直接写背包、门锁、状态变量或活动结果。作者可显式使用[受控结算钩子](external-capability-v2.md#2-作者回执)，其结果仍由引擎裁定。只有原发起者是 NPC、作者允许、并且回执显式要求唤醒，才登记一次额外机会。接收请求不等模型，也不触发节拍/包日历；额外机会在下一次合资格交互周期消费，角色参与活动时先能正常读到回执，额外机会则延期。
- `not-executed` 仅用于外部权威明确确认没有执行。断线、超时、丢应答不能用它替代。已正式提交排队后，可在同一分支重开再接收并去重。本入口不能补认尚未正式提交过的队列动作，也无法修补「外部已执行但整进程在排队标记提交前崩溃」的窗口；对此保持人工核对，不自动重发。原有同步完成、明确拒绝和未知防线不变。

[Node 外部回执联调台](../../../examples/host-plugins/receipt-lab/README.md)专门验证这条链路：让独立设备进程保持运行，重开 Host 后补投同一个动作的终态，不重发原动作。[Unity 双向联调](../../../examples/unity-bridge-lab/README.md)另外让真实 Unity Player 闪灯，再回传终态。

异步回执方法可用 `world.isActionQueued(actionId, method, activityId)` 查本能力在**同一活动实例**的已提交排队证据。不暴露原发起者或世界状态，也不执行原操作；旧的无活动标记排队项仍能正常收回执，但不会通过这项活动核验。

[黄铜天文台](../../../examples/unity-activity-lab/README.md)把外部程序接进一整场协作活动。提供方先预约，检查本活动的 Host 已提交排队证据后才执行；终态仍作为私人观察，作者另外通过受控活动核对并结算。

## 外部程序提交一次观察

如果外部程序只是报告一条消息，而不是请求角色直接回应或修改游戏状态，请用能力作用域内的 `world.submitObservation`。它只对作者在 `plugins.json` 中为这个能力声明过观察类型的绑定开放，不添加 HTTP 端点，也不扩大 `ctx.worldEvents` 的订阅权限。

作者在现有能力声明（`modules[].capabilities[]`）里加一项：

```json
{
  "id": "demo-device",
  "version": "0.1.0",
  "required": true,
  "config": {},
  "observations": [{
    "type": "device.signal@1",
    "location": "location:hall",
    "audience": "scene",
    "wakeCharacters": ["character:companion"]
  }]
}
```

- `type` 是版本化事件名，`location` 必须是本包地点。可见性沿用世界事件：`scene`（默认）、`global`、`{"holds":"entity:receiver"}` 或 `{"anyOf":[...]}`。外部程序不能自己选地点、受众或冒充发言者。
- `wakeCharacters` 可省略。实际刺激对象 = 提交时有权观察 ∩ 作者允许此来源唤醒 ∩ 提交时点名；玩家角色永远不获模型机会。点名不改变可见性，也不会强迫角色做动作。
- 同一能力重复声明时，该段配置也必须相同。未授予时插件应视 `submitObservation` 为不可用。

```ts
const receipt = await world.submitObservation?.({
  id: 'device-725',
  type: 'device.signal@1',
  text: '接收器亮了一次。',
  stimulateCharacterIds: ['character:companion'],
})
```

`accepted / recorded` 只表示观察已落库，未承诺有角色可见或已回应；`duplicate / recorded` 表示同一世界、分支及能力绑定已收过同样的请求。重试请保持相同 ID 和内容；换内容须换新 ID。`busy` 或 `unavailable` 不表示交付，适配器可在安全空档重新尝试；结果不返回收件者、正文或模型输出。

省略 `stimulateCharacterIds` 时只记观察，不自动调用模型。即使点名，接收调用本身也不启动模型；额外机会等下一次可处理世界事件的正常交互周期，活动中的参与者仍要等活动释放额外机会。角色在活动的正常模型轮次就能从获授权的上下文读到观察，不必等活动结束。一次性刺激消费后不改写已记入的历史。接收可能新增引擎逻辑 tick，但不计玩家回合，也不触发节拍或推进包日历。启用入站观察的能力和其它有外部状态的能力一样，不支持路线回退或尾轮重跑；正常关闭后重开同一个存档仍去重。

## 生命周期、失败与存档

关闭世界、卸载 provider 或暂停未完成工作时取消调用；忽略取消的晚到结果也不提交。provider 由 `ctx.effect` 清理，会话有 `close()`，不因插件常驻而混用不同世界的角色绑定。

外部写可能已发生后，超时、断线、取消或非法结果会将原动作保留为待核对，只冻结该能力的新外部写入；读取、正常游戏和其他能力不受影响。意图可跨进程恢复，重启不会自动重发或证明外部没执行。先按原 ID 补投可信终态或由宿主操作者核对；外部已执行而本地失败时，不会部分提交。

绑定外部写提供方时，宿主禁用故事节点、重新生成和候选切换，启动时也不创建自动节点。卸载提供方后，未决、已执行或本地结算未完成的外部动作仍会阻止保存和恢复历史。只有所有外部动作都已确认未执行且本地结算完毕，才可解除这项限制。普通游玩和对账仍可继续。普通事件持久化保留，但没有外部游戏配对保存或恢复。只读能力和纯包模块继续沿用既有保存机制，原生只读服务自己的临时缓存不被保存。

## 验证到哪一步

自动化使用真实 Cordis、包模块、角色回合及 SQLite；角色模型服务为本机替身。另验证源码入口和 esbuild 后端通过 HTTP 暴露并执行模块操作。RPG Maker 测试运行真实双端桥接脚本和 TCP，MZ 对象是接口替身。

```powershell
corepack pnpm@11.7.0 test:related tests/desktop/host-capabilities.test.ts tests/scenarios/dual-plugins.test.ts tests/desktop/rpg-maker-bridge.test.ts tests/host/capability-plugin-entry.test.ts
```

| 示例 | 实测与边界 |
| --- | --- |
| [Node 外部回执联调台](../../../examples/host-plugins/receipt-lab/README.md) | 独立 Node 设备经回环 TCP 收到排队请求，确认完成或明确未执行后发最终回执。保持同一设备进程、只重开 Host 后重投终态：设备不会再次执行，Host 不重复记录或唤醒。此例不提交独立的外部观察。 |
| [Unity 双向联调](../../../examples/unity-bridge-lab/README.md) | 真实 Unity 6.6 Windows x64 Player、正式 Host HTTP 接口、临时 SQLite 与本机桩模型。Perspectra 请求闪灯，Unity 实际闪灯后凭原行动 ID 回传发起者私有回执；Unity 也能另发一条观察，由作者规则决定受众。自动化覆盖未授权角色隔离、默认不唤醒、下一次合资格交互中的一次可选唤醒，以及同一 Player 上 Host 重开后的去重。另以隔离编辑器的批处理 Play Mode 检查进入时监听、退出后释放端口。 |

Unity 验证的是本机示例，不表示适配了任意 Unity 工程或其他平台，也未开放公网接口或 MCP。Host 重开时仍需原设备或 Unity 进程保有终态；Unity 退出会丢掉示例队列和执行计数。没有真实模型试玩、实际 RPG Maker 工程或 Perspectra 发行包验收。早期接线和失败路径见[原实验记录](../../archive/studies/2026-10-26_dual-plugin-entrypoints.md)。
