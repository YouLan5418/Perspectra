# 外部能力 V2：账本、对账与回执结算

MCP 工具映射和独立操作者只读诊断见[第三梯队首批](mcp-capability-bridge.md)。

这条链针对已经由包绑定的 `ctx.capabilities` 外部工具。它不是外部 Agent 请求一次角色回应的本机 API，也不是公开 HTTP 或 MCP。

## 1. 发送与对账

- Core 在原动作的写租约下，将动作 ID、能力和版本、方法、发起者、分支、参数摘要、世界前缀和可选活动实例／版本写入同一 SQLite 的操作账本。**这个写入提交后，才调用提供方**；它不推进游戏时间。原世界轮确认排队时，才把该动作标记为 `queued`。预约型设备仍须以 `isActionQueued` 核对原世界动作，再动外部机关。
- RPG Maker MZ 示例只负责把公共事件预留到队列。此类原生方法显式声明 `reservationOnly: true`，确认入队仅代表预约完成，不会调包的完成裁定或等待事件执行回执。此字段不能与 `asyncReceipts` 组合。Carrier 的设备预约仍须等待原动作提交及独立终态。
- 明确拒绝记为未执行；同步完成确认执行，原裁定成功才标本地结算完成。没收到答复、Host 崩溃或超出任务期限时，不会再次发动作。只限制该分支中同一能力的新外部写入；同能力只读、其他能力、普通游戏和连入观察不跟着锁。待核对的写入会从当前候选中移除，网页提示能力名（不显示执行人、动作 ID 或回执内容）。超出期限无需等待新世界事件，下一次读取状态即按账本更新；对账后恢复。
- `CapabilityMethod.timeoutMs` 是等待方法应答的期限：100–20,000 ms，默认 10,000 ms。作者可在该方法的 `asyncReceipts` 写 `deadlineMs`（1 秒–1 小时，默认 120 秒）；任务逾期是待核对，不是取消或失败。硬停 Host 后，一次旧数据库写租约可能仍有效，相关外部原动作最长需等约 30 秒再写；不会为了恢复强行夺租约。已确认的游戏结果随已提交事件；Core 逻辑分叉不复制未完成的操作账本，也不会向设备重发。故事节点和尾轮候选会复制整份数据库，未决或已执行的外部动作会阻止这类保存和恢复，移除可选提供方也不能消除限制。
- 合法终态由原绑定提供方按原 ID 提交，或由可信 Host 操作者核实后提交。同 ID、同内容读回现有状态；同 ID 的合法冲突不覆盖原终态，记冲突计数。观察及能力应答不应包含凭证。

## 2. 作者回执

在包的 `plugins.json` 的能力方法下配置：

```json
{
  "method": "seal",
  "deadlineMs": 45000,
  "wakeCharacter": true,
  "idleWake": true,
  "onReceipt": true,
  "activityPoint": "beacon-restored",
  "dataSchema": {
    "type": "object",
    "required": ["activityId"],
    "properties": { "activityId": { "type": "string", "minLength": 1 } },
    "additionalProperties": false
  }
}
```

`onReceipt(truth, actorId, operation, receipt, world)` 写在原 `packPlugin` 脚本中，必须同步返回，复用 100 ms VM 时限和有界 JSON。发起者、操作和活动从原账本读取，不接受传入者指定。`dataSchema` 校验结构化终态；设置后，`applied` 必须含 `data`，明确未执行可不带 `data`。`text` 只作通知。未配置钩子的包保留原个人回执语义。

钩子可返回 `null`（不附加游戏变更），或返回包含以下可选字段的对象：

- `status: {changes, reveals, description, audience: 'self'}`：变更和告知都只允许使用本模块实际声明的状态键，同前缀的其他模块仍独立。宿主继续校验类型、可见范围和状态裁定；不能附加任意事件或物品。
- `activity: {point, data?}`：只能走绑定方法的 `activityPoint`，原活动实例须仍在前台、发起者仍参与，活动必须声明该点。同一实例的版本变化不会自动拒绝：钩子和活动规则的 `world` 同时收到 `activityRevision`（当前）、`originalActivityRevision` 和 `revisionChanged`，由作者判断应否交棒。其原有 `resolve` 处理 `operation = 'receipt:' + point`，显式输出相同的 `points`，正常转阶段、结算、发奖再由既有裁定校验。它不会被当成玩家或 NPC 可额外调用的操作。不接受外部或状态钩子直接递交 `activity.updated`。

一经核实，外部终态永久保留。只有同一事务中的排队凭证与已接受的原动作一致，钩子才能产生游戏效果。同步完成也必须匹配本次操作的完成凭证，其他同编号的本地操作不能代为结算；原活动退出或被替换后，钩子拿不到 `world.activityId`；返回 `null` 仅记外部终态及发起者的私有观察，不结算奖励、不唤醒，账本收口为 `settled`。若此时返回非空草案则拒绝全部游戏副作用。若钩子超时或草案不合法，只保留 `failed` 与原因，不留半笔活动、奖励、观察或唤醒。同一终态重复送达只查询。可信 Host 的 `retryExternalSettlement(actionId)` 可对断点留下的 `pending` 或失败的结算再裁定，失败后的新尝试使用新序号，最终只提交一次；它不调用外部设备。同步 inline 完成但原游戏裁定失败不是异步钩子；核实后可另行标记「未在游戏内结算，操作者已确认」，不会补发奖励。

## 3. 默认不自动唤醒

作者可在回执方法上配置 `wakeCharacter: true, idleWake: true`，或在外部观察策略指定 `wakeCharacters` 与 `idleWake: true`。仍需提供方显式请求刺激、角色有权收见且是 NPC。默认为仅记录，旧 `wakeCharacter/wakeCharacters` 不会自动启动模型。普通决策先看到已经提交的个人观察，额外刺激的旧消费语义不变。

空闲周期：

- 合并 250 ms 内的启动请求，不吞掉单独获准的刺激；世界实例至少 2 秒、同角色至少 10 秒冷却。不同角色分别算可执行时间，空闲角色不用等队首角色冷却完。
- 一个周期只处理一名角色，整个机会最多两次实际模型调用（含格式重试）。只允许表达或放弃，连正常同场交谈可用的 `sceneConversation` 操作也不可发起，不推进日历或活动。
- 活动在前台、玩家输入或暂停时不抢回合。玩家新操作可抢占已起步的空闲周期；已经送到模型但状态不明，不自动再次唤醒。它不执行日历、节奏、常规自主、反思或正常场景反应，也不伪造「等待」。内部观察／唤醒写入保留技术序号，不增加包日历或玩家回合。

## Windows 最小演示

在源码根目录执行 `node --import tsx examples/unity-activity-lab/run-demo.ts --v2`。需要示例 Windows Unity Player，默认在 `%TEMP%\PerspectraUnityActivityLab\UnityActivityLab.exe`，也可在 `--v2` 后传 exe 路径；按 [天文台的构建说明](../../../examples/unity-activity-lab/README.md) 构建。它创建临时存档、使用本地桩模型，网页只作为玩家入口。

网页开始「修复雾港航标」并校准铜镜，真实 Unity 里完成校准；网页对暮宁说「请扣稳中继」，再在 Unity 勾选 **Request optional NPC wake for next seal receipt** 后锁定中继。无需点「核对」或「等一会」，网页应收到恰好一枚纪念章并结束活动，随后暮宁在空闲时回应。

演示终端是操作者入口：`ledger` 看当前分支的状态（非普通玩家 HTTP），`retry <actionId>` 只重试本地结算；`reconcile <actionId> <JSON>` 需要先核对外部证据，JSON 传该方法要求的 `outcome`、可选 `text` 或 `data`；`ack-inline <actionId>` 只确认已知的同步效果未在游戏内结算并解除该能力拦截；`q` 退出。没有新增 Launcher GUI 或公网入口。Unity 示例的设备机关状态仍是内存里的；只重启 Host 可对账，Unity 同时丢失证据不等于未执行。

回归入口（PowerShell，从源码根目录）：

```powershell
$env:PERSPECTRA_UNITY_ACTIVITY_PLAYER = "$env:TEMP\PerspectraUnityActivityLab\UnityActivityLab.exe"
node node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache tests/scenarios/external-capability-crash.test.ts tests/scenarios/dual-plugins.test.ts tests/scenarios/unity-activity-v2.test.ts tests/scenarios/unity-activity.test.ts
```
