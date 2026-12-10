# Carrier Bridge v1：天文台设备接入（2B）

2B 在[原生玩家入口](carrier-bridge-v1.md)的同一条 WebSocket 上提供受控的外部能力。Unity 可以继续渲染、发言和选择行动，也可以按另一项独立权限收到设备调用。Host 仍用原有 V2 SQLite 预约、回执、认知和活动裁定；Carrier 不保存第二份动作账本，不接受载体直接写世界。

## 试玩

从仓库根目录构建或复用 Carrier 的 Windows Player：

```
./examples/unity-carrier-bridge/build.ps1 -Editor 'C:\Path\To\Unity.exe'
node --import tsx examples/unity-carrier-bridge/observatory-demo.ts
```

可在后一条命令追加 exe 路径。默认使用 `$env:TEMP\PerspectraUnityCarrierBridge\UnityCarrierBridge.exe`。这个入口复制公开天文台 V2 示例到临时目录，并使用本机模型桩与新存档。它未装 TCP 天文台插件，玩家也不需要浏览器。

在 Unity 开始「修复雾港航标」，校准黄铜反光镜，等设备确认后说「请扣稳中继」。模型桩让暮宁请求封印，Host 确认本场两步终态后结束活动并发一枚铜制纪念章。勾选 Unity 界面的唤醒选项，且包作者已授权时，暮宁可因这张回执额外回应一次。外部回执里的细节仍只给原发起角色；公开的是作者规定的发章结果和暮宁公开说出的话。原 TCP 试玩和独立舞台镜像仍保留。

## 操作者授权与设备配对

在受信任的 Host 环境设置 `PERSPECTRA_CARRIER_TOKEN` 和 `PERSPECTRA_CARRIER_SCOPE`。后者给设备单独的 `capabilities` 权限，另提供固化的 `capabilities` 列表：每项有 `id`、`version` 与具体方法的 `effect`、参数 schema、结果 schema、可选 `timeoutMs`。参见 `examples/unity-carrier-bridge/observatory-demo.ts` 中的完整声明。Host 在检测 Required 能力前把声明装入现有 Cordis 注册表；它**不等于**安装了同名原生插件，也不表示设备已连接。2A 的只读／玩家权限和默认关闭行为不变。`capability-context` 另见 [活动内实时技能菜单（2C）](carrier-context-v1.md)。

连接后，`session.hello.capabilities` 仅列出准备使用的 `id@version`，例如 `["unity-observatory@0.1.0"]`。它只能缩小操作者给出的范围，不能提交 schema 或增加权限。`session.ready.capabilities` 对获准项分别给 `registered` 和 `online`；只有当前游戏确实绑定该能力，才给不透明的 `deviceScope`。它绑定已挂载的存档身份、分支与能力版本，独立于连接世代。换存档必须重新授权；即使两个档来自同一包、worldId/branchId 相同，也不能沿用旧设备范围。

设备消息含本次相关 `id`、`capabilityId`、`version`、`deviceScope`。Host 始终按当前的独立连接和世界绑定验证：

| 帧 | 说明 |
| --- | --- |
| `capability.invoke` → `capability.result` | Host 发送正式 `actionId`（如有）、方法、授权发起者和 schema 合法参数。设备返回 `completion` 与 `data`。角色可能是 NPC，但这个设备权限不提供其记忆或完整上下文。 |
| `capability.queued_check` → `capability.queued_result` | 使用原 `actionId`、`method`、`activityId` 查已提交的预约。只有肯定的 `queued:true` 才允许预约型设备执行。检查证明的是正式入队，不是跨进程原子租约。 |
| `capability.receipt` → `capability.receipt_ack` | `receipt` 只传原 `actionId`、终态 `outcome`、可选 `text`/`data`/`wakeCharacter`，不指定世界、演员、奖励或最终唤醒权限；重复同终态交给原 V2 状态处理。`accepted` 是终态被接收，不代表 `pending` 或 `failed` 的本地结算成功。 |
| `world.observe` → `world.observe_ack` | `observation` 走能力绑定和作者声明的受众与可选唤醒；载体文本不直接成为世界事实。 |

## 断线与核对

- **明确未发送**：没有当前已绑定设备，或写入前已明确不能发，保持已拒绝和不执行，不冻结其他玩法，也不把它标成未知。
- **已经发送、原动作未正式入队**：保留预约为待核对。旧连接接管后的应答无效；无肯定队列证明不能操作机关。即使有可信终态，也不能替原动作补写提交或奖励。
- **原动作已正式入队、实际已执行、回执未送达**：存储执行证据的设备可在同存档重新授权并按原 ID 补投完全一样的终态。Host 照常裁定；示例同一场只发一枚章。不重发原调用，不重复操作机关。
- 目前示例的设备证据保留在运行中的 Unity 进程。短时断线会有界重试同一终态，也可手工重送；如果 Unity 进程本身丢失执行证据，仍是未知，不自动重做。示例仅在当前收到的视图确认原活动还活跃时执行新机关，已经记录的终态可在活动结束后正常补投，由 V2 决定是否仅记录。
- 2B 没有增加远程联机、上下文快照、通用设备存储、原始账本查询或绕开包的奖励入口。
