# Carrier Bridge v1：原生载体作为玩家前端（2A）

Carrier Bridge 2A 让本机原生客户端读这名玩家已有权看见的视图，并提交正式玩家操作。不另跑一套世界模拟，也不需要浏览器操作。现在有 Windows x64 Unity Player 示例；其他引擎未联调。

## 试玩

从仓库根目录执行（需要本机 Unity Editor）：

```
./examples/unity-carrier-bridge/build.ps1 -Editor 'C:\Path\To\Unity.exe'
node --import tsx examples/unity-carrier-bridge/run-demo.ts
```

试玩默认使用 `$env:TEMP\PerspectraUnityCarrierBridge\UnityCarrierBridge.exe`，也可把自定义 exe 路径作为第二条命令的参数。示例用公开的「多个活动」包、本机模型替身和新的临时存档。会自动配对，不传真实模型密钥，关闭 Unity 后自动关服务。可在原生窗口发言，去后室再回来，开始「讨论周末计划」并选择「结束讨论」。

示例 GUI 显示场景、可见角色、活动和历史，只渲染不需要选人或填写参数的按钮。协议本身支持可填参数、参与者和随行动发言，不代表这些控件已产品化；也未做立绘、音频和演出重放。原官方 RPG 舞台镜像使用更窄的短期只读授权，仍可独立使用。

## 用自己的原生客户端接入

默认不打开额外监听。操作者在启动 Host 前显式设置：

- `PERSPECTRA_CARRIER_TOKEN`：独立随机 32 字节（小写 hex），不要复用任何网页或外部角色接口凭证。
- `PERSPECTRA_CARRIER_SCOPE`：严格 JSON，如 `{"permissions":["view","player-input"]}`，也可只授予 `view`。这两个变量在插件加载前从 Host 环境移除，不由包或插件配置启用。
- 绑定当前正式世界／分支／玩家。Host 的 `ready.carrierBridge` IPC 或 `Carrier Bridge v1: ...` 启动日志提供连接元数据，不打印令牌。启动 Host 的父进程可发 `carrier-revoke`；直接启动时结束 Host 即撤销。

用 `ws://127.0.0.1:<port>/carrier/v1`，请求头 `Authorization: Bearer <token>` 和 `X-Perspectra-Instance: <instanceId>`。只接受 IPv4 回环与准确 Host/path，拒绝浏览器的 Origin（含 WebGL），不支持公网。文本帧、无压缩、合并后的单条消息最大 256 KiB，限握手时间和发送积压并定时心跳。

由客户端第一条文本消息报 `session.hello`：`protocolVersion:1`、`instanceId`、`worldId`、`branchId`、`playerId`、`capabilities:[]`、`client:{name,version}`。成功后 `session.ready` 确认实际权限和连接／视图世代。新连接通过验权后接管；旧帧不能继续读写。已入玩家处理的原输入可完成，但不再从旧连接回传。

- **读取**：`view.snapshot` 携带 `viewEpoch`、`version` 和 `view`；`view.patch` 携带 `viewEpoch`、`fromVersion`、`toVersion` 和 `patch`。只在同世代的对应基线上应用；`historyAppend` 是追加，`history` 是替换，字段 `null` 清掉旧值。缺口发 `{"type":"view.resync"}` 后等待新快照。重连时发送当前玩家投影，不回放演出。历史和通信各自最多保留最新 256 条，共用单帧 UTF-8 字节预算。
- **向前翻页**。快照和补丁的顶层 `older` 给出仍有早期内容的栏目及其游标。例如收到 `{"older":{"history":146,"messages":12}}` 后，可以发 `{"type":"view.page","id":"p1","section":"messages","before":12,"viewEpoch":"当前世代","version":1}`。用快照的 `version` 或最新补丁的 `toVersion`。同一视图的 `view.page_result` 返回关联字段和正序排列的 `rows`，可放到该栏目开头。继续沿返回的 `before` 翻页，缺少该字段即已到头。补丁、重同步或重连后丢弃原游标，收到 `stale-view` 时从最新视图重新读取。翻页只读取同一正式玩家投影中已有的数据，不读取 Core 快照、原始事件、NPC 认知或调试数据。
- **输入**：`player.input` 带短 `id`（本次关联）和稳定 `inputId`（同一个请求，最多 60 个 ASCII 字母、数字、冒号或短线）。`kind:"speak"` 的 `payload` 与网页结构化表达一致，如 `{"text":"你好"}`；以 `/` 开头也是字面文本。`kind:"perform"` 用当前候选里的 `optionId`，可带 `arguments`、`npcIds`、`say`、`order`。不接受原始世界动作，也不开放暂停、逃生、尾轮操作、玩法设置或活动管理按钮。
- **结果**：`player.ack.status` 有 `received`、`busy`、`rejected`，“收到”不等于已写世界。等 `player.result` 或发 `player.query`（含 `id`、`inputId`）读 `player.status`。状态 `pending`、`complete`、`failed`、`missing` 中，只有 `committed:true` 提供正式提交证据。同一运行的 Host 中，同键同内容返回当前状态、不同内容拒绝。断线先查，不自动重发。Host 换代、切档或重新授予不沿用旧请求；旧结果无法确认时保留未知。Web 与原生载体走同一个正式玩家输入服务。

设备能力与回执合流见 [Carrier 设备接入（2B）](carrier-devices-v1.md)；活动内易失菜单见 [实时技能菜单（2C）](carrier-context-v1.md)；全类型演出日志尚未实现。自动化通过真实原生 Player 操作和正式 Host，只用模型桩；不代替手工 GUI 或真实模型验收。

```
$env:PERSPECTRA_CARRIER_UNITY_EXE = Join-Path $env:TEMP 'PerspectraUnityCarrierBridge\UnityCarrierBridge.exe'
pnpm test:related tests/scenarios/carrier-unity.test.ts tests/host/carrier-gateway.test.ts tests/host/capability-plugin-entry.test.ts tests/scenarios/dual-plugins.test.ts
```
