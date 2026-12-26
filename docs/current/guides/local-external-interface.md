# 本机外部 Agent 接入 V1

这是已在运行的 Perspectra Host 给另一个**本机进程**的接口，不是游戏包编辑 API，也不是把现有玩家页面端点交给 Agent。只提供三种操作：查询当前授权能力、请求一名 NPC 通过原有引擎处理一次、查询该请求的结果。

- **玩法对外调用**仍由作者在包里声明、玩家启用 Cordis provider。外部设备也仍通过绑定的 provider 提交观察或最终回执，不走这组三条接口。参见[双入口指南](dual-plugin-entrypoints.md)。
- **外部 Agent 请求 NPC**由运行 Host 的人单独启用和授权。请求不接受自由文本、模型上下文、角色身份替换或世界变更。NPC 可以发表、行动或沉默；模型预算和世界裁定还是 Host 的。进行中的前台活动不会被这条接口抢走角色轮次。
- 此版默认无监听。启用后在另一个随机本机 IPv4 回环端口监听，拒绝浏览器来源、外部地址和玩家令牌；不会注册进前端的 action 或 creator API。关闭 Host 或切换实际挂载的世界线后原授权失效。无需创建云端服务。

## 启用与调用

从仓库根目录，在正常的空存档开发启动命令上显式设置两个变量。以下为 PowerShell 7 示例；先在本机生成一个独立 32 字节随机令牌（编码为 64 位小写十六进制），不要复用玩家或创作者令牌，也不要把实际令牌放进命令行、世界包、日志、URL 或代码。下方 NPC ID 来自示例包，请换成当前世界的模型控制角色。

```powershell
$env:PERSPECTRA_EXTERNAL_TOKEN = Read-Host '本次外部接入令牌（不回显）' -MaskInput
$env:PERSPECTRA_EXTERNAL_SCOPE = '{"characterIds":["character:companion"],"operations":["capabilities","request-character","read-result"]}'
node --import tsx apps/host/src/runtime/web-entry.ts --pack '<现有世界包目录>' --data-dir '<独立试玩数据目录>'
```

正常的模型设置和原生插件设置照旧；启用外部入口不启用任何额外模型权限。Host 会在终端显示「本机外部接口」地址和「外部接口实例」ID，不打印令牌。关闭后清除父终端中的两个变量，再次启用时重新生成令牌。此版由拥有 Host 启动权限的人配置，不提供 Launcher 图形开关。可信原生 Node 插件不是安全沙箱。

在拿到明确授权的另一个本机进程中，设置环境变量 `PERSPECTRA_EXTERNAL_URL` 为这个接口的回环地址（如 `http://127.0.0.1:51000`），以不回显的方式提供同一个独立 `PERSPECTRA_EXTERNAL_TOKEN`，然后用仓库的客户端：

```powershell
node scripts/external-interface.mjs capabilities '<Host 本次显示的实例 ID>'
node scripts/external-interface.mjs request '<同一个 instanceId>' first-turn character:companion
node scripts/external-interface.mjs result '<同一个 instanceId>' first-turn
```

可在同一实例中重复查结果。客户端不会自动提交、重试或换到新实例。若只需其中一种权限，在配置中只授权需要的操作；查询能力并不会自行放宽权限。能力查询返回当前仍有效的已授权角色、操作、可用状态、世界/分支和实例号。它不是离线的 `worldpack catalog`。

## 客户端契约

所有调用使用 `Authorization: Bearer <独立令牌>`，不要传浏览器 Origin。包括能力查询在内，都还要带固定的 `X-Perspectra-Instance`。只把这一启动实例发出的 ID 用于这个实例；即使误复用了令牌，旧实例 ID 也不能查到新实例。

| 方法 | 路径 | 含义 |
| --- | --- | --- |
| GET | `/external/v1/capabilities` | 查看被授权操作及该分支当前可用的角色。 |
| POST | `/external/v1/characters/requests` | JSON 只含 `requestId` 和 `characterId`。请求 ID 可含 1 至 96 个 ASCII 字母、数字、点、下划线、冒号或连字符，单独的 `.` 和 `..` 会被 URL 规范化，不能用作 ID。202 / `accepted` 仅表示已登记，不代表 NPC 已回应。200 / `duplicate` 不再执行。不同内容复用 ID 返回 409。 |
| GET | `/external/v1/characters/requests/<requestId>` | 需要独立的 `read-result` 权限。结果只有执行状态、角色本轮的调用计数和已进入玩家可见会话记录的本次 NPC 新表达；不返回角色上下文、私下说给他人的原文、系统或创作者调试信息。 |

- 结果 `pending`：等待同一 ID。结果 `completed`：查看引擎状态；可能是沉默、无表达或没有合法动作，不代表角色必然说话。
- 结果 `not-admitted`：Host 确认没有进入角色回合，如暂时暂停、忙碌或有前台活动。保持原 ID 可查到同一结果，就绪后可有意发起一个新的请求。HTTP 409 且 `admitted:false` 表示此次未登记，可在同一实例用原 ID 再提交；先确认不是 `request-id-conflict`。
- 结果 `unknown`、请求连接中断或旧实例失效：不要为这一次改用新的请求 ID 或新实例重发。网络失去应答时，优先在原实例查询原 ID；无法访问原实例时，由玩家先核对游戏记录。当前只维护有界会话请求表（一次在途、最多 512 个登记，满额时发现结果报告 `session-request-limit`，仍可查询原结果或确认同 ID 重复登记），不保存跨进程执行账本，也不保证恰好一次。
- 不接收任意世界写入，不加入世界事件订阅，不支持公网、MCP、运行时创作或 Unity/MZ 配对存档。旧的 provider 能力、世界包和现有前端不需要更换协议。
