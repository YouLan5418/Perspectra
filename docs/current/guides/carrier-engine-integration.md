# 外部游戏引擎接入指南（Carrier Bridge v1）

核对日期：2026-12-10。适用于 `feat/carrier-bridge-v1`（`6b0f8977`）及包含它的后续分支；不要假定主干或当前便携包已经包含这些接口。跨引擎原生客户端模板见 [Carrier Client Kit](carrier-client-kit.md)。

在 Unity 里开始「修复雾港航标」，校准反光镜，再对暮宁说「请扣稳中继」。Perspectra 先保存外部动作的意向记录，再发送设备请求；Unity 接单并确认原动作正式入队后，才操作机关。若执行后回执没送达，保有执行证据的载体可以在同一存档重连后补投终态。满足包的活动规则时只发一枚铜章；若请求了唤醒、包作者允许且调度条件满足，暮宁还有一次回应机会。

这就是 **Carrier Bridge v1** 要做的事：**Perspectra 继续当角色大脑、记忆、认知隔离和权威事实内核，外部游戏引擎通过一条本机 WebSocket，同时充当玩家画面、玩家输入口、外部设备执行器和实时菜单上报源。**

> [!NOTE]
> **验证范围**：2A、2B、2C 已在正式 Host 与 Windows x64 Unity 6.6 Player 上用模型桩联调；2C 另有一次 [DeepSeek 4.1 Flash 短试](carrier-context-v1.md#有限真实模型复验可选)，不代表手工 GUI 验收。Godot 的独立原生自动化验收见 [Carrier Client Kit](carrier-client-kit.md)。Unreal、RPG Maker 尚未用 Carrier v1 实机验证。Carrier v1 仅限本机 IPv4 回环，不支持公网、多人联机、浏览器或 WebGL 载体。

---

## 一、先跑示例，再选接入方式

在已安装项目依赖的仓库根目录执行。已有同版本的 Windows Unity Player 可跳过构建。

```powershell
./examples/unity-carrier-bridge/build.ps1 -Editor 'C:\Path\To\Unity.exe'
node --import tsx examples/unity-carrier-bridge/menu-demo.ts
```

脚本默认查找 `$env:TEMP\PerspectraUnityCarrierBridge\UnityCarrierBridge.exe`，也可把 exe 路径作为第二条命令的参数。它自动启动并配对 Host，使用公开示例包、临时存档和本机模型桩，不需要打开网页或配置真实模型。

在 Unity 里开始「修复雾港航标」，点 **Publish character:player menu**，再选 `align`。等反光镜确认校准后，点 **Publish character:companion menu**，再对暮宁发「请扣稳中继」。玩家菜单只影响玩家候选，不能替暮宁开放 `seal`。如要验证可选的回执唤醒，在封印前打开界面上的唤醒选项。

| 你想做什么 | 第一入口 | 权限与边界 |
| --- | --- | --- |
| 让外部引擎渲染画面并接收玩家操作（2A） | `run-demo.ts`；本文第 1～3 步 | 只读该玩家获授权的 `PlayerView`，通过正式 `FrontendActions` 输入 |
| 在同一连接里驱动物理机关或外部玩法，并提交结果（2B） | `observatory-demo.ts`；本文第 4 步 | 复用 V2 账本，设备上报结果，由包规则裁定是否结算或唤醒 |
| 把实时技能或场景选项提供给角色选招（2C） | `menu-demo.ts`；本文第 5 步 | 仅当前活动实例的易失数据，由包按模块与角色筛选 |
| 只需要外部小脚本偶尔请求某位 NPC 回应 | [本机外部角色接口](local-external-interface.md) | 独立 HTTP 接口，不提供玩家视图或操控 |
| 不带游戏画面，只写原生 Node/Cordis 设备插件 | [包内插件与 Cordis 宿主能力](dual-plugin-entrypoints.md) | 本机 `.mjs` 插件，沿用 [V2 回执与结算](external-capability-v2.md) |

三条专题：[2A 原生载体](carrier-bridge-v1.md)、[2B 天文台设备](carrier-devices-v1.md)、[2C 实时技能菜单](carrier-context-v1.md)。

---

## 二、第 1 步：操作者启动 Host 并授予最小权限

Carrier Bridge **默认关闭监听**，世界包或普通插件不能自行打开端口或扩大权限。由启动 Host 的可信操作者（如你的游戏启动器或调测脚本）在启动前注入两个环境变量：

- `PERSPECTRA_CARRIER_TOKEN`：独立的 32 字节随机令牌，编码为 **64 位小写十六进制**。不要复用玩家网页令牌、模型 Key 或 `external-interface` 令牌，也不要放进 URL、命令行参数或日志。
- `PERSPECTRA_CARRIER_SCOPE`：严格 JSON，源码按字符串长度限制为 49,152 个 UTF-16 代码单元；启动环境也可能有更低的长度限制。两项变量会在 Host 加载插件前读取并移除。

### 权限声明示例

**2A：只有玩家视图和输入。** 不传 `capabilities`。

```json
{
  "permissions": ["view", "player-input"]
}
```

**2B：加设备调用、回执与观察。** 增加 `capabilities` 权限和预注册列表。以下是天文台 2B 的 Host 配置；配套包由 [observatory-demo.ts](../../../examples/unity-carrier-bridge/observatory-demo.ts) 生成。方法的 `result` 描述同步结果或接单数据，异步终态另用包内 `asyncReceipts[].dataSchema`。

```json
{
  "permissions": ["view", "player-input", "capabilities"],
  "capabilities": [
    {
      "id": "unity-observatory",
      "version": "0.1.0",
      "methods": {
        "align": {
          "effect": "external",
          "arguments": {
            "type": "object",
            "additionalProperties": false,
            "required": ["activityId"],
            "properties": {
              "activityId": { "type": "string", "minLength": 1, "maxLength": 256 }
            }
          },
          "result": {
            "type": "object",
            "additionalProperties": false,
            "required": ["queued"],
            "properties": {
              "queued": { "const": true }
            }
          }
        },
        "seal": {
          "effect": "external",
          "timeoutMs": 3000,
          "arguments": {
            "type": "object",
            "additionalProperties": false,
            "required": ["activityId"],
            "properties": {
              "activityId": { "type": "string", "minLength": 1, "maxLength": 256 }
            }
          },
          "result": {
            "type": "object",
            "additionalProperties": false,
            "required": ["queued"],
            "properties": {
              "queued": { "const": true }
            }
          }
        },
        "progress": {
          "effect": "read",
          "arguments": {
            "type": "object",
            "additionalProperties": false,
            "required": ["activityId"],
            "properties": {
              "activityId": { "type": "string", "minLength": 1, "maxLength": 256 }
            }
          },
          "result": {
            "type": "object",
            "additionalProperties": false,
            "required": ["activityId", "aligned", "sealed", "alignActionId", "sealActionId"],
            "properties": {
              "activityId": { "type": "string", "minLength": 1, "maxLength": 256 },
              "aligned": { "type": "boolean" },
              "sealed": { "type": "boolean" },
              "alignActionId": { "type": "string", "maxLength": 256 },
              "sealActionId": { "type": "string", "maxLength": 256 }
            }
          }
        }
      }
    }
  ]
}
```

**2C：在 2B 上加实时菜单。** 授予 `capability-context`，保留上面的能力和方法，把 `align`、`seal` 的 `arguments` 都替换为下面的 schema。`progress` 不变。`reflect` 是 `align` 的一个 `skill` 值，不是独立设备方法。包里还要有第 5 步的菜单声明和候选筛选；使用 `menu-demo.ts` 时，这些由 `startCarrierObservatory({ menu: true })` 一起配置。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["activityId", "skill"],
  "properties": {
    "activityId": { "type": "string", "minLength": 1, "maxLength": 256 },
    "skill": {
      "type": "string",
      "enum": ["align", "reflect", "seal"]
    }
  }
}
```

`capability-context` 和 `capabilities` 是独立权限；任一项开启时都要登记能力列表。方法级 `timeoutMs` 可取 100–20000 ms，只限制等待同步结果或接单的时间，不是等待最终回执的期限。

> [!IMPORTANT]
> 操作者预注册能力只是把结构声明装进 `ctx.capabilities` 以便世界包开局校验 `required` 依赖，**不代表外部引擎已经连上**。若真正调用时设备不在线，会走确定拒绝路径而不锁死世界。

### 取得临时连接信息与撤销授权

父进程可从 IPC 消息的 `ready.carrierBridge` 字段，或标准输出中以 `Carrier Bridge v1: ` 开头的一行取连接信息（该字段和该行不含 Carrier 令牌）。参考 [示例启动器](../../../examples/unity-carrier-bridge/run-demo.ts) 拉起正式 Host。不要把完整 IPC 消息或全部启动日志透传给载体，其中另有网页凭证。

```json
{
  "port": 54321,
  "instanceId": "550e8400-e29b-41d4-a716-446655440000",
  "worldId": "world:observatory",
  "branchId": "branch:main",
  "playerId": "character:player"
}
```

用 `port` 拼出 `PERSPECTRA_CARRIER_URL=ws://127.0.0.1:<port>/carrier/v1`。如沿用 Unity 示例，再通过子进程环境传 `PERSPECTRA_CARRIER_TOKEN`，以及 `PERSPECTRA_CARRIER_INSTANCE`、`PERSPECTRA_CARRIER_WORLD`、`PERSPECTRA_CARRIER_BRANCH`、`PERSPECTRA_CARRIER_PLAYER`。父进程发 `{"type":"carrier-revoke"}` 或关闭 Host 可撤销授权。

---

## 三、第 2 步：WebSocket 建连与握手

### 传输与安全约束

- **地址与头**：`ws://127.0.0.1:<port>/carrier/v1`，请求头必须带 `Authorization: Bearer <64位hex>` 与 `X-Perspectra-Instance: <instanceId>`。
- **拒绝条件**：非 IPv4 回环、`Host` 与绑定端口不符、路径不对、或**携带任意 `Origin` 请求头**（浏览器和 WebGL 构建）都会被升级阶段直接 `403` 拒绝。
- **帧限制**：仅文本 JSON 帧，**关闭压缩**（`perMessageDeflate: false`），完整单条消息上限 **256 KiB**，发送积压上限 512 KiB，握手超时 **5 秒**，Host 每 **15 秒**发一次 WebSocket Ping 心跳。

### 握手：`session.hello` → `session.ready`

建连后第一条消息必须在 5 秒内发出，且字段集必须精确匹配以下 8 个键：

```json
{
  "type": "session.hello",
  "protocolVersion": 1,
  "instanceId": "<instanceId>",
  "worldId": "<worldId>",
  "branchId": "<branchId>",
  "playerId": "<playerId>",
  "capabilities": ["unity-observatory@0.1.0"],
  "client": { "name": "my-engine-carrier", "version": "0.1.0" }
}
```

- 既没有 `capabilities` 也没有 `capability-context` 时，`capabilities` 必须传 `[]`；否则可从操作者登记的 `id@version` 中选子集，不能扩权或改写 schema。
- 校验通过后 Host 返回 `session.ready`：

```json
{
  "type": "session.ready",
  "protocolVersion": 1,
  "instanceId": "...",
  "worldId": "...",
  "branchId": "...",
  "playerId": "...",
  "connectionEpoch": "<连接世代UUID>",
  "viewEpoch": "<视图世代UUID>",
  "permissions": ["view", "player-input", "capabilities", "capability-context"],
  "capabilities": [
    { "id": "unity-observatory", "version": "0.1.0", "registered": true, "online": true, "deviceScope": "<sha256>" }
  ]
}
```

- 纯 2A 的 `session.ready` 不含 `capabilities` 字段。**新连接接管**：同一授权至多一条活动连接。新连接通过 `session.hello` 后，Host 作废旧连接及其易失菜单；已进入玩家处理的输入可以继续完成，但旧连接不再回传。

---

## 四、第 3 步：实现玩家前端（2A）

### 1. 视图快照与增量归约

若授予 `view`，`session.ready` 之后 Host 会立即推送 `view.snapshot`（以后状态变化时每 200ms 轮询推送 `view.patch`）：

```json
{
  "type": "view.snapshot",
  "viewEpoch": "<UUID>",
  "version": 1,
  "view": { "game": {}, "player": {}, "scene": {}, "status": "ready", "actions": [], "history": [] }
}
```

客户端只需维护 4 条简单归约规则：

1. **只认同世代连续补丁**：`view.patch` 带 `viewEpoch`、`fromVersion`、`toVersion`、`patch`。只有 `patch.viewEpoch === localViewEpoch && patch.fromVersion === localVersion` 时才应用并把 `localVersion` 更新为 `toVersion`。
2. **字段合并规则**：`patch` 中的顶层字段值为 `null` 时删掉本地对应键；出现 `historyAppend` 数组时追加到本地 `view.history` 末尾；若出现 `history` 字段则整体替换；其余字段直接替换赋值。
3. **缺包自愈**：发现版本号断档或刚恢复渲染，直接发送 `{"type":"view.resync"}`，丢弃旧视图等待下一帧 `view.snapshot`。
4. **重连／换档**：同一授权重连给的是当前视图，最多最近 256 条该玩家能看到的历史，并按消息字节上限进一步裁剪，不把缺失历史重播成演出。仍在同一授权范围内且 `tailRound.worldVersion` 变化时，Host 换 `viewEpoch` 发快照；如果授权绑定已失效（如切分支、开启设备时世界版本改变），要重新授权。

> [!NOTE]
> `view` 中的 `actions` 已预先过滤掉 `kind === 'manage'` 的项，也不包含 NPC 私有观察、心理、记忆库或非 `playerTruth` 真值。

### 2. 提交玩家操控与断线对账

若授予 `player-input`，可通过 `player.input` 提交故事内操控：

- **两个关键 ID**：
  - `id`：本次帧的关联号，用来匹配 `player.ack` / `player.result`。两个 ID 都使用 1–60 位 ASCII 字母、数字、冒号或短线。
  - `inputId`：同一笔玩家输入的幂等键。重连查询原请求用原值；不要为了绕过未知状态换新值。
**定向发言**：`scope` 省略时是 `scene_public`。`direct` / `private` 必须带至少一个接收者；`scene_public` / `self` 不带接收者。`narration` 可省略。正文即使以 `/` 开头，也按字面发言处理。

```json
{
  "type": "player.input",
  "id": "req-speak-1",
  "inputId": "input-speak-1",
  "kind": "speak",
  "payload": {
    "text": "请扣稳中继",
    "scope": "direct",
    "addresseeIds": ["character:companion"]
  }
}
```

**不附带发言的操作**：从最新的 `view.actions[]` 读取真实 `id`，按操作需要再传 `arguments` 或 `npcIds`。要同时发言时，`say` 用同一种发言对象（如 `{"text":"我来试试"}`），`order` 只可随 `say` 使用，可取 `before` 或 `after`。服务端复核当前候选；不开放 `kind: "manage"`、暂停、逃生、尾轮重写或玩法设置操作。

```json
{
  "type": "player.input",
  "id": "req-perform-1",
  "inputId": "input-perform-1",
  "kind": "perform",
  "payload": { "optionId": "<用当前 view.actions 中的实际 ID 替换>" }
}
```

完整状态流转：

1. 发 `player.input` → 先收到同步 `player.ack`（`status` 为 `received`、`busy` 或 `rejected`）。**注意：`received` 只表示进入处理，不等于已写入世界。**
2. 本连接不断开时，处理完成后会自动收到 `player.result`：
   - `state: "complete"` + `committed: true`（已正式落盘）或 `committed: false`（例如仅尝试未写入）
   - `state: "failed"` + `committed` + `failure.retryable`
3. **丢 ACK 或半途断线怎么办？** 重连同一个运行中的 Host 后，**不要换新 `inputId` 重发**，先发查询帧：
   ```json
   { "type": "player.query", "id": "q-1", "inputId": "<原inputId>" }
   ```
   Host 返回 `player.status`（`pending`、`complete`、`failed` 或 `missing`）。同一授权、同一运行中的 Host 内，同键同内容不会双跑，内容不同会拒绝。`missing` 只说明查询时本授权的内存表还没有这笔记录；若处理仍在准入阶段，也可能暂时查不到。换档、重新授予或 Host 重启后，不能用 `missing` 证明旧动作未执行；旧结果查不清就保留未知，不自动重发。

---

## 五、第 4 步：同连接接入外部设备与 V2 回执（2B）

只要配置了 `capabilities` 权限，同一根 WebSocket 即可直接收发外部能力调用与终态回执，不需要单独起第二个 TCP 端口，也不需要写额外的 `.mjs` 插件。

### 1. 绑定作用域：`deviceScope`

`session.ready.capabilities` 中，当且仅当该能力在当前挂载世界包中确实被声明并打开时，Host 会下发一个不透明的 `deviceScope`（由 `tenantId + worldId + branchId + worldVersion + capability@version` 摘要生成）。

- 设备发送和接收的所有能力帧，必须精确携带当前 `capabilityId`、`version` 与 `deviceScope`；
- 换存档、切分支或导致世界版本变化的回退会使旧授权失效。即使两个档的 `worldId` / `branchId` 同名，也不能沿用旧 `deviceScope`。设备队列和终态记录按 `deviceScope` 加 `actionId` 隔离。

### 2. 出站调用与“先预约、后执行”状态机

以下流程适用于 `effect: "external"` 且包内启用了 `asyncReceipts` 的预约型方法。参考 [CarrierObservatory.cs](../../../examples/unity-carrier-bridge/UnityProject/Assets/CarrierObservatory.cs)。

1. **接单，不执行。** Host 在发 `capability.invoke` 前把 `actionId` 的意向落到 V2 SQLite。帧带 `id`、`method`、`actorId`、`arguments` 和作用域字段。预约型动作带 `actionId`，有实时菜单依赖时带 `expectedContext`。设备以作用域和 `actionId` 记录预约，并用调用帧的 `id` 原样答复：

   ```json
   {
     "type": "capability.result",
     "id": "<原 capability.invoke 的 id>",
     "capabilityId": "unity-observatory",
     "version": "0.1.0",
     "deviceScope": "<当前 deviceScope>",
     "completion": "queued",
     "data": { "queued": true }
   }
   ```

   只在确认未接单、无外部副作用时返回 `"completion": "rejected", "data": null`。`progress` 等只读调用的 `actionId` 可以缺省，成功时返回 `completed` 和符合方法 `result` schema 的数据。

2. **确认正式入队。** 设备发 `capability.queued_check`，带原 `actionId`、`method`、`activityId`，等 `capability.queued_result`。`queued: false` 只表示本次未查到队列证明，可能是原回合尚未提交，也可能最终不提交。可有界退避再查，不能执行或把暂时查不到当作最终回滚。`queued: true` 证明正式入队，不是跨进程执行租约。
3. **执行前最后核对。** 确认当前视图仍是原活动、当前设备绑定有效；依赖 2C 时还要核对 `expectedContext`、连接与活动世代及有效期。按原 `actionId` 只执行一次。要消耗技能时，先执行，再更新菜单。若接单后、执行前失效，只有确知未发生副作用才报 `not-executed`，不要再用 `capability.result/rejected` 回答旧调用。
4. **保存、提交终态。** 保存真实结果后发 `capability.receipt`，例如天文台封印成功：

   ```json
   {
     "type": "capability.receipt",
     "id": "rcpt-1",
     "capabilityId": "unity-observatory",
     "version": "0.1.0",
     "deviceScope": "<当前 deviceScope>",
     "receipt": {
       "actionId": "<本次 actionId>",
       "outcome": "applied",
       "text": "中继已经锁稳。",
       "wakeCharacter": true,
       "data": {
         "activityId": "<本场活动实例 ID>",
         "aligned": true,
         "sealed": true,
         "alignActionId": "<本场调镜 actionId>",
         "sealActionId": "<本次 actionId>"
       }
     }
   }
   ```

   `wakeCharacter` 只是请求；唤醒由包规则和运行时决定。发奖、状态更新或活动交棒也须由包配置的 `onReceipt` / 活动结果点通过原子裁定。

5. **分开判断送达与结算。** `capability.receipt_ack.admission` 为 `accepted` 或 `duplicate` 表示外部终态已记录，可以停止补投。V2 的 `settlement: "settled"` 表示本地结算已收口，不保证发奖或唤醒；也可能是 `pending`、`failed` 或未返回结算字段。`busy` 可有界重试同一回执，`unavailable` 则核对作用域、包策略和数据。结算失败时用[宿主对账／本地结算重试](external-capability-v2.md)，不重新驱动设备。同一动作补投保留原内容，不事后修改结果或唤醒字段。

独立环境事件走 `world.observe` → `world.observe_ack`。`observation: { id, type, text, stimulateCharacterIds? }` 仍受包的 `observations` 策略与受众规则约束；重试同一观察须保留原 `observation.id` 与内容。文本不直接写成权威世界事实。

### 3. 断线与接管

- **确定尚未发送**：明确离线或未满足派发条件时，Host 拒绝，不把能力标成待核对；设备也不动机关。
- **已发送但未确认结果**：Host 保留待核对动作，不能盲目重发；没有肯定的队列证明就不能执行。可信终态也不能替未提交的原回合补发奖励。
- **已正式入队且实际执行，只有回执遗失**：保有执行证据时，在同一存档和有效绑定下用原 `actionId`、原内容补投。示例只在运行中的 Unity 进程内保存证据；若 Unity 重启且证据丢失，保留未知并对账，不重做。

---

## 六、第 5 步：接入活动内实时技能菜单（2C）

如果你的游戏在活动（如战斗、交互台）期间，可用技能或可交互目标会实时增减，可以通过 `capability-context` 通道把易失菜单喂给 Perspectra 的同步 `policy` 与 `prepare`。

### 1. 包作者声明（`plugins.json` + `packPlugin`）

- 在 `plugins.json` 的 `modules[].capabilities[]` 对应能力声明下设置 `contexts`（最多 8 个槽位，`maxAgeMs` 为 100–60000）。以下只列出该声明的菜单字段；还要配置方法、适用角色和回执权限。
  ```json
  {
    "contexts": [{
      "key": "battle-menu",
      "scope": "character",
      "characters": ["character:player", "character:companion"],
      "maxAgeMs": 30000,
      "schema": {
        "type": "object",
        "required": ["skills"],
        "additionalProperties": false,
        "properties": { "skills": { "type": "array", "items": { "type": "string" }, "maxItems": 16 } }
      }
    }]
  }
  ```
- 在 `packPlugin.policy(known, actor, place)` 中，从 `place.externalContext[能力ID][槽名]` 读取本模块、本角色的菜单，返回 `argumentChoices: { 操作短ID: { 参数名: [当前允许值] } }`。只能缩小静态操作 schema 已声明为必填的有限字符串枚举，每字段最多 16 项；空列表隐藏操作。先按包的规则筛选，例如玩家只能选 `align` / `reflect`，暮宁才能选 `seal`。
- 在 `packPlugin.prepare(known, actor, operation, params, world)` 中从 `world.externalContext` 读同一份授权快照校验参数。完整示例见 [observatory-demo.ts](../../../examples/unity-carrier-bridge/observatory-demo.ts)。

### 2. 载体推送菜单：`capability.context` → `capability.context_ack`

载体只有在**当前存在前台活动**时才能推送菜单（且每次发送后等待 `capability.context_ack`，`admission` 为 `accepted`、`stale` 或 `unavailable`）：

```json
{
  "type": "capability.context",
  "id": "menu-7",
  "capabilityId": "unity-observatory",
  "version": "0.1.0",
  "deviceScope": "<deviceScope>",
  "key": "battle-menu",
  "characterId": "character:player",
  "revision": 7,
  "value": { "skills": ["align", "reflect"] }
}
```

- `scope: "character"` 要求 `characterId` 同时属于槽位白名单和活动参与者。`scope: "public"` 不带 `characterId`，读取仍受模块声明与参与者范围限制。
- `value` 是符合 schema 的 JSON 对象，UTF-8 序列化后最多 16 KiB。`revision` 为非负安全整数，在同一连接、同一活动实例、同一槽位和角色内严格递增；TTL 到期不会清空修订高水位。
- Host 更新内存快照，再由玩家视图刷新投影候选，不推进 tick、不写 SQLite、不把原始菜单传进模型。断线、接管、活动退出／切换／暂停后恢复、换档或 TTL 到期都会使旧菜单失效；重连应发布当前菜单，不重放旧帧。首版不提供活动外全局菜单，也不支持一个操作合并多个设备的菜单授权。

### 3. 执行侧校验 `expectedContext`（防错单与防倒扣）

`capability.invoke.expectedContext` 的每项含 `key`、`activityId`、`revision`、可选 `characterId` 和剩余有效期 `validForMs`。Host 派发前重查候选；设备在**接单时**和**真正执行前**仍须分别核对槽位、角色、活动实例、修订号和有效期。把接单时的连接与活动世代绑定到本地任务，避免数值相同的旧菜单在重连或换场后生效。

收到 `queued: true` 且最终核对通过后才执行。**执行成功后**可以消费技能、发布新修订，再发原动作回执。Host 用派发时固定的授权完成原动作裁定，不会因菜单更新否定已执行的结果。只回了 `queued`、尚未执行时，不要提前消费。参考 [CarrierMenu.cs](../../../examples/unity-carrier-bridge/UnityProject/Assets/CarrierMenu.cs)。

---

## 七、完整协议帧速查表

| 方向 | `type` | 核心字段 | 对应应答 / 结果 |
| --- | --- | --- | --- |
| 载体 → Host | `session.hello` | `protocolVersion`, `instanceId`, `worldId`, `branchId`, `playerId`, `capabilities`, `client` | `session.ready` |
| Host → 载体 | `view.snapshot` | `viewEpoch`, `version`, `view` | — |
| Host → 载体 | `view.patch` | `viewEpoch`, `fromVersion`, `toVersion`, `patch` | — |
| 载体 → Host | `view.resync` | （无额外字段） | 下一帧 `view.snapshot` |
| 载体 → Host | `player.input` | `id`, `inputId`, `kind` (`speak` \| `perform`), `payload` | `player.ack` → `player.result` |
| 载体 → Host | `player.query` | `id`, `inputId` | `player.status` |
| Host → 载体 | `capability.invoke` | `id`, `capabilityId`, `version`, `deviceScope`, `method`, `actorId`, `actionId?`, `arguments`, `expectedContext?` | `capability.result` |
| 载体 → Host | `capability.result` | 原 `id`, `capabilityId`, `version`, `deviceScope`, `completion`（`completed`、`queued` 或 `rejected`）, `data` | Host 继续原调用 |
| 载体 → Host | `capability.queued_check` | `id`, `capabilityId`, `version`, `deviceScope`, `actionId`, `method`, `activityId` | `capability.queued_result` |
| 载体 → Host | `capability.receipt` | `id`, `capabilityId`, `version`, `deviceScope`, `receipt` | `capability.receipt_ack` |
| 载体 → Host | `world.observe` | `id`, `capabilityId`, `version`, `deviceScope`, `observation` | `world.observe_ack` |
| 载体 → Host | `capability.context` | `id`, `capabilityId`, `version`, `deviceScope`, `key`, `characterId?`, `revision`, `value` | `capability.context_ack` |
| Host → 载体 | `protocol.error` | `id?`, `code` (`permission` \| `invalid-input` \| `device-not-bound` \| `view-unavailable` \| `unsupported-message`) | — |

---

## 八、最小客户端检查清单与常见问题

### 最小客户端检查清单

- [ ] 升级请求使用 `ws://127.0.0.1:<port>/carrier/v1`，带 `Authorization: Bearer <token>` 和 `X-Perspectra-Instance`，**不带 `Origin`**。
- [ ] 建连 5 秒内发送精确 8 字段的 `session.hello`，按文本帧收发（无压缩、单消息 ≤ 256 KiB）。
- [ ] 只在 `viewEpoch` 与 `fromVersion` 匹配时应用 `view.patch`，`historyAppend` 追加、`null` 删除字段；异常时发 `view.resync`。
- [ ] 提交 `player.input` 使用稳定 `inputId`；若 `player.ack` 超时或断线，重连后先发 `player.query` 检查，不盲目重发。
- [ ] （2B）预约不执行；确认 `queued: true` 后再核对并操作。按原 `actionId` 记录并补投终态，区分回执送达和本地结算。
- [ ] （2C）每个角色发布自己的菜单；接单及执行前校验 `expectedContext`、连接／活动世代和有效期，执行后再消费技能。

### 常见问题排障

| 现象 | 常见原因 | 处理方式 |
| --- | --- | --- |
| WebSocket 握手返回 `403` | 非本机回环、地址和 `Host` 不同、带 `Origin`、凭证不匹配或授权失效 | 在原生客户端用本轮 `127.0.0.1` 地址和凭证。浏览器和 WebGL 不能用这条通道。 |
| 握手后关闭（`1008` 或超时断开） | `session.hello` 与本轮授权不符、字段不对或超过 5 秒未发送 | 核对精确 8 键及声明的能力子集；纯 2A 的 `capabilities` 为 `[]`。 |
| 升级后切档或重开 Host 连不上 | 旧 `instanceId` / `branchId` / `worldVersion` 已失效 | 重新读取新启动 Host 的连接元数据并更新 `deviceScope` |
| `capability.context_ack` 返回 `unavailable` | 当前没有活跃的前台活动、`characterId` 不在参与者或白名单中、`scope: "public"` 却传了 `characterId`、或未通过 schema / 16 KiB 校验 | 确认 `view.activity.active === true` 且字段严格符合 `plugins.json` 声明 |
| `capability.context_ack` 返回 `stale` | 发送了小于或等于当前活动高水位的 `revision` | 保证同一连接、同一活动内每次推送严格 `revision + 1` |
| `player.ack` 返回 `busy` | 同一连接正在准入／请求积压，或 Host 暂停／忙且不可打断 | 等当前请求收口，再根据最新 `view.status` 和 `canInterrupt` 决定是否提交。 |

---

## 九、参考源码与示例入口

仓库内的 Windows Unity 示例可作为协议参考。新引擎建议先跑通 2A，再加各自需要的权限与方法。

- **Host 网关与协议核心**：[carrier-gateway.ts](../../../apps/host/src/runtime/carrier-gateway.ts)、[carrier-capabilities.ts](../../../apps/host/src/runtime/carrier-capabilities.ts)、[carrier-context.ts](../../../apps/host/src/runtime/carrier-context.ts)
- **Unity 端参考脚本**：[CarrierPlayer.cs](../../../examples/unity-carrier-bridge/UnityProject/Assets/CarrierPlayer.cs)（建连、视图归约、输入与查询）、[CarrierObservatory.cs](../../../examples/unity-carrier-bridge/UnityProject/Assets/CarrierObservatory.cs)（2B 预约对账与回执重放）、[CarrierMenu.cs](../../../examples/unity-carrier-bridge/UnityProject/Assets/CarrierMenu.cs)（2C 菜单发布与 `expectedContext` 核对）
- **可运行编排示例**：[run-demo.ts](../../../examples/unity-carrier-bridge/run-demo.ts)（2A）、[observatory-demo.ts](../../../examples/unity-carrier-bridge/observatory-demo.ts)（2B）、[menu-demo.ts](../../../examples/unity-carrier-bridge/menu-demo.ts)（2C）、[Unity 示例说明](../../../examples/unity-carrier-bridge/README.md)
