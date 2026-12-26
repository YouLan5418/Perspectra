# 玩家操作的逐步回执

一次玩家输入可以包含几个分别裁定的步骤。玩家先走进另一间房，然后向原地的角色私语，移动可能成功，私语则因对方已经不在场而被拒绝。此时应保留新地点，告诉玩家私语没有送达，并让玩家重新选择在场的接收者。

## 读取结果

按请求的 `actionId` 匹配 [PlayerActionReceipt](../../../packages/frontend/src/player-view.ts)。`steps` 按实际执行顺序排列，`kind` 取 `speech` 或 `action`。附带发言的顺序由 `order` 决定。快捷活动的开始和操作分别占一个 `action` 步骤。

```json
{
  "actionId": "move-7",
  "committed": true,
  "steps": [
    { "kind": "action", "status": "committed" },
    { "kind": "speech", "status": "rejected" }
  ]
}
```

| 步骤状态 | 含义 | 前端建议 |
| --- | --- | --- |
| `committed` | 该步骤已被世界接受 | 用最新视图展示结果，跳过此步骤 |
| `rejected` | 该步骤被拒绝或未受理 | 呈现原因，保留待修改的输入 |
| `unknown` | 该步骤正在执行，或暂时不能确认结果 | 先查同一请求，避免自动重发 |
| `not_attempted` | 尚未执行到这一步 | 等待请求结束，保留未执行的草稿 |

对于带步骤的回执，`committed` 表示至少有一个步骤提交。请求的 `state` 描述处理过程，`complete` 允许包含拒绝，`failed` 也可能已有提交。先看步骤，再决定保留哪些输入。出现已提交或结果未知的步骤时，整次请求禁止自动重试。请勿从界面语言、提示文案或角色是否回应推断步骤结果。

## 获取位置

- 宿主的 `POST /frontend-api/v1/action` 成功视图或错误响应可以包含 `actionReceipt`。处理中的玩家视图和订阅快照也可以携带该字段。视图更新会移除已经结束的请求信息。`inputProgress` 单独表示可插话时机。
- 宿主用 `GET /frontend-api/v1/action?actionId=move-7` 查询同一请求。结果顶层提供 `state` 和可用的 `steps`、`committed`，失败时检查 `failure.retryable`。步骤尚未开始、准入校验失败、管理操作或旧版本可能没有逐步回执。
- [社区前端](web-ui.md) 使用获准的 SDK 方法与订阅视图。HTTP 路径由宿主调用。
- [Carrier](carrier-bridge-v1.md) 使用原 `inputId` 对账，在 `player.result` 或查询得到的 `player.status` 中读取同样的顶层字段。`player.ack` 的 `received` 仅表示进入处理。

当前运行的宿主按请求身份去重。断线后优先查原请求。重启、切档或更换授权后，`missing` 不能证明旧请求没有提交，应以当前世界的公开历史和视图核对，仍然无法确认时保留未知状态。
