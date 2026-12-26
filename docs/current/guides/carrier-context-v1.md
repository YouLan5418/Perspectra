# Carrier Bridge：活动内实时技能菜单（2C）

2C 让载体报送会变化的菜单，包作者据此缩小当前候选。菜单不是持久世界事实：更新它不推动时间、不触发角色回合，不把原始 JSON 放进模型、玩家视图或世界事件。玩家和角色仍通过各自原有的规则和活动入口行动。

## 试玩

先按 [原生载体指南](carrier-bridge-v1.md) 构建 Unity Player。Windows 终端在仓库根目录执行：

```powershell
node --import tsx examples/unity-carrier-bridge/menu-demo.ts
```

进入公开示例的「修复雾港航标」，点击 **Publish character:player menu**，选择刷新出现的镜面操作与技能。示例使用临时存档、本机模型桩和原生 Unity Player，不需要网页、真实模型密钥或旧 TCP 插件。2A 默认和 2B 天文台入口保持可用。

## 授权与作者声明

- 操作者在 `PERSPECTRA_CARRIER_SCOPE.permissions` 显式加入 `capability-context`；这不授予设备执行、回执、世界观察、玩家输入或玩家视图。仍需登记可信能力并完成已挂载存档及连接配对。
- 包作者在每个模块的能力声明下写 `contexts`。槽位有 `key`、`scope`（`character` 或 `public`）、`characters`、`maxAgeMs`（100 至 60000）和对象 `schema`。角色必须是该模块作者声明的角色、也是当前活动参与者。`public` 只表示可供共同声明此槽的模块与角色使用。
- 状态模块的 `policy` 从 `place.externalContext[能力 ID][槽名]` 读取本模块本角色当时的内容。`prepare` 在 `world.externalContext` 读同一份授权快照。基础状态脚本、其他模块、模型和玩家不会收到整份菜单。允许作者返回 `argumentChoices: {操作短 ID: {参数名: [当前合法值]}}`。首版只能缩小已声明必填字段中的有限字符串枚举，每字段最多 16 项，不能增补原schema、权限或目标范围；空列表隐藏操作。
- 2C V1 菜单是当前活动实例的易失能力，不支持活动外全局上下文或依赖多个设备共同授权同一操作。活动退出、切换或暂停后恢复、新连接、改档和 TTL 到期都会失效；断线后新设备必须主动发布现状，不能重放旧菜单。已提交的世界事实仍保留。

## 消息与裁定

1. **取得活动代号。** 有菜单权限且声明了槽位的设备从 `session.ready.capabilities[]` 读取本能力的 `contextGeneration`。Host 在活动切换、退出或重新挂载时发送 `capability.context_scope`，带设备消息头（`id/capabilityId/version/deviceScope`）和新代号。`null` 表示当前不能发布。代号只在本次连接、本能力和本次挂载内有效。只获菜单权限的设备也能收到代号，无需读取玩家视图。通知中不含活动 ID 或参与者名单。
2. **按生成菜单时的代号提交。** `capability.context` 必须带设备消息头、原 `contextGeneration`、`key`、非负安全整数 `revision` 和符合 schema 的对象 `value`（最多 16 KiB）。`character` 槽再带 `characterId`。若设备有视图权限，还可用 `expectedActivityId` 核对生成菜单时看到的活动。Host 始终自行确定当前活动。换代后要根据现状重新生成菜单，不要给旧菜单换代号重发。
3. **核对结果。** `capability.context_ack.admission` 为 `accepted`、`stale` 或 `unavailable`。过时代号、活动不匹配和修订号未递增都会返回 `stale`，不会抬高当前修订号。缺失代号或没有前台活动时返回 `unavailable`。同一代内，TTL 到期和视图重同步均保留各槽位与角色的修订高水位。换代后可重新从 1 开始。

Unity 和 Godot 模板自动回传代号。有视图权限时，模板会附上 `expectedActivityId`。无视图设备可在连接就绪时发布现状，并通过 Unity 的 `MenuScopeChanged` 或 Godot 的 `device_event("context_scope", …)` 获知后续变化。自行实现协议的设备也需要回传代号。旧版无代号的菜单帧无法绑定到当前活动。

Host 投影里的候选绑定随菜单修订、活动和连接世代变化，不包含原始值。真正发送前复查同一个已发行候选，并在 `capability.invoke.expectedContext` 传该设备所需的 `key`、`activityId`、`contextGeneration`、`revision`、可选 `characterId` 和剩余 `validForMs`。设备在接单及新效果发生前均复核，旧候选、过期与旧连接不会被当成新菜单重新执行。

设备确认接单后若已经消费技能、推送新菜单，原动作仍按派发前的授权与现有 V2 规则完成入队及回执结算；不会拿已经更新的菜单倒扣原操作。回执、奖赏与角色感知仍由包作者声明及 Host 裁定。宿主与设备之间的 TTL 核对不构成跨程序原子租约。

## 有限真实模型复验（可选）

常规试玩与自动化不发真实模型请求。只有显式运行以下公开临时样例才使用本机模型网关：最多两次上游请求，只把一个公开虚构场景中暮宁的技能选择交给模型；其他决策用本地桩。

```powershell
node --import tsx examples/unity-carrier-bridge/menu-live.ts --run-loopback-fixture
```

该脚本使用 http://127.0.0.1:8025/v1 上的 opencode-go/deepseek-v4.1-flash。一次 Windows Unity 联测中，模型在唯一授权的 seal 候选下选中并执行，实际发送一条请求，Host 核对两步后发一枚章。这只证明这次短试，不是通用角色表现评测。
