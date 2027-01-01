# 环境模式与外部策略评测

2027-01-01 核对。**源码已接通的实验性评测入口**，阶段 4 全仓终检与收口提交待完成。以下命令针对源码工作区，未确认发行包已包含该入口。

在[《门廊便笺》](../../../examples/public-world/README.md)里，玩家空手读便笺和先拿开信刀再读，能看到的选项不同。想让两套外部策略从同一局面出发，可以在玩家行动前分叉，让各自的角色只看本人的请求，最后由控制程序核对两条路线的菜单、投递和实际提交。

| 目的 | 入口 | 能拿到什么 |
| --- | --- | --- |
| 和作者一起排障、录制用例、重放断言 | [世界帧调试器](../../../skills/perspectra-creator/references/frame-debugger.md) `worldpack debug`，使用 [WorldTestSession](../../../apps/host/src/simulation/debug/session.ts) | 工作台、标准用例、完整轨迹和断言报告，受调试预算约束 |
| 在本机运行多个隔离实例、接入外部策略、从快照重复评测 | `worldpack env`，使用独立的 [EnvironmentSession](../../../apps/host/src/simulation/environment/session.ts) | 授权视角、当次工具、增量记录与用量。控制程序负责推理、并发、采样留存、判分和停止条件 |

启动服务时 Host [冻结源工程的发布副本和插件身份](../../../apps/host/src/simulation/environment/publication.ts)。每个实例使用自己的包副本、数据库和调度状态，源包更新后需重启服务才能换基线。控制程序只能提议玩家输入或回答已出现的角色窗口。Host 按玩法和授权检查，Core [原子提交](../../../packages/core/src/application/world-round-execution.ts)到世界事件日志（World Event Log）。隔离实例不挂载玩家正式存档。

## 1. 启动服务并发现能力

按[本机运行指南](local-runbook.md)准备依赖，在仓库根目录打开两个 PowerShell 终端。第一个终端执行以下命令并保持运行。

```powershell
node --import tsx apps/host/src/cli/worldpack.ts env --help
node --import tsx apps/host/src/cli/worldpack.ts env serve --project examples/public-world --service porch
```

需要已获准的本机插件时，在启动命令末尾追加 `--plugins <settings.json>`。只加载可信工程与插件。启动成功输出 `command: "env.serve"`、`service`、`port` 和 `linkFile`。在第二个终端发送一行 UTF-8 JSON。

```powershell
'{"requestId":"hello","method":"describe","params":{}}' | node --import tsx apps/host/src/cli/worldpack.ts env request --service porch --json
```

[命令行](../../../apps/host/src/cli/environment.ts)只有 `serve` 和 `request` 两个子命令。`request` 逐行串行转发，每条应答都要检查 `ok`。成功读 `result`，失败读 `error`。第一次 `describe` 可省略 `projectId`，之后在请求顶层带上返回的 `projectId`，与 `requestId`、`method`、`params` 同级。不要带调试协议的 `apiVersion`。实例状态由 `read` 查询，`stop` 只终止指定实例。结束整个服务时在第一个终端按 Ctrl+C。

## 2. 通过本机 HTTP 完成一次操作

[回环服务](../../../apps/host/src/simulation/environment/server.ts)接收 `POST http://127.0.0.1:<port>/api/environment`。从本次启动的[连接文件](../../../apps/host/src/simulation/environment/local-link.ts)读取 `port` 和 `secret`，将后者原样放入 `x-env-session` 请求头。连接文件默认为当前用户主目录下的 `.perspectra-env/<服务名>.json`，另含 `pid`、`service` 和 `startedAt`。凭据能控制该服务的全部实例，只交给可信本机控制程序，勿写入日志、样本、世界包或模型输入。

服务仍在运行时，在第二个终端执行下例。它使用 Node.js 内置的 `fetch`，从本次菜单选取开信刀。遇到角色窗口时用结构化桩回复放弃行动，以便单独核对玩家操作。脚本只打印记录类型、帧数和玩家能否放下开信刀，退出前关闭本次实例。

```powershell
@'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const link = JSON.parse(readFileSync(join(homedir(), '.perspectra-env', 'porch.json'), 'utf8'))
process.kill(link.pid, 0)
let projectId
async function call(method, params) {
  const requestId = randomUUID()
  const response = await fetch('http://127.0.0.1:' + link.port + '/api/environment', {
    method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-env-session': link.secret },
    body: JSON.stringify({ requestId, projectId, method, params })
  })
  if (!response.ok) throw Error('HTTP ' + response.status)
  const answer = await response.json()
  if (!answer.ok) throw Error(method + ' ' + answer.error.code + ' ' + answer.error.pointer)
  return answer.result
}

const info = await call('describe', {})
projectId = info.projectId
let { status } = await call('create', {
  pack: info.pack, createSeq: info.nextCreateSeq, start: {},
  protocols: { default: 'native_multi' },
  determinism: {
    profile: 'recorded', generator: 'splitmix64/v1', seed: '0000000000000042',
    clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 }
  }
})
const { instance, generation } = status.handle
async function submit(proposal) {
  status = (await call('submit', { expected: status.handle, proposal })).status
}
try {
  const menu = await call('options', { handle: status.handle, actorId: status.playerId })
  const take = menu.candidates.find(({ selector: s }) =>
    s.interact === 'status:take' && s.target === 'entity:opener')
  if (!take || !status.canSubmitPlayer) throw Error('Opening action unavailable')
  await submit({ kind: 'player', id: status.nextStepId, input: take.selector })
  for (;;) {
    const step = await call('advance', { expected: status.handle, to: { unit: 'round' } })
    status = step.status
    if (step.stopped === 'drained' || step.stopped === 'no-frame') break
    if (step.stopped !== 'needs-input') throw Error(step.stopped)
    for (const pending of status.pending) {
      const { policyInput } = await call('tools', {
        handle: status.handle, actorId: pending.at.actorId, pointRef: pending.pointRef
      })
      const reply = { mode: 'structured', protocol: policyInput.protocol, abstain: true }
      await submit({ kind: 'stub', pending, reply })
    }
  }
  status = (await call('read', { handle: status.handle })).status
  const next = await call('options', { handle: status.handle, actorId: status.playerId })
  console.log('canDropOpener', next.candidates.some(({ selector: s }) =>
    s.interact === 'status:drop' && s.target === 'entity:opener'))
  let after = 0
  for (;;) {
    const page = await call('result', { handle: status.handle, after, limit: 100 })
    console.log(page.entries.map(e => e.kind), page.usage.frames)
    if (!page.more) break
    after = page.cursor
  }
} finally {
  const end = await call('stop', { target: { instance, generation } })
  if (!end.complete || end.cleanup.some(s => !s.ok)) throw Error('Check stop receipt')
}
'@ | node --input-type=module
```

`queued: true` 只说明提案入队，`round.sealed` 表示本轮封闭。按[物品规则](../../../examples/public-world/scripts/status.js)，玩家持有开信刀时才有放下它的选项，预期输出 `canDropOpener true`。要核对裁定和投递，可在 `stop` 前读 `diff` 的提交事件与玩家的 `observe` 页面，对照[拿刀路线](../../../examples/public-world/opener.scenario.json)。示例只运行一轮，持续采样时按下文分页并确认释放。

## 3. 18 个方法分别给谁用

完整参数见[协议类型](../../../apps/host/src/simulation/environment/protocol.ts)和[请求校验](../../../apps/host/src/simulation/environment/validate.ts)。下表使用 `params` 内的字段。实例读取传完整 `handle`，常规写入传最新 `status.handle` 作为 `expected`。写入后更新本地句柄，即使世界头未变，控制版本 `revision` 也可能已变。

| 用途 | 方法 | 使用条件和结果 |
| --- | --- | --- |
| 发现与重连 | `describe`、`list` | 前者传空对象，读 `pack`、`nextCreateSeq`、协议、超时和能力。后者分页查活跃实例的 `origin` 与 `status` |
| 创建和刷新 | `create`、`read` | 创建需 `createSeq, pack, start, determinism`。同实例、分支及代次可用旧句柄刷新 `status` |
| 独立控制 | `freeze`、`stop` | 停止用 `target: {instance, generation}`。冻结还要在 `target` 内加 `advanceRequestId` 指定在途推进，另开连接发送，检查 `applied` 与 `status.frozen` |
| 视角与菜单 | `observe`、`options` | 观察传 `perspective, after, limit`，用真实角色 ID。仅在 `canSubmitPlayer` 时以 `actorId: status.playerId` 查玩家菜单 |
| 决策与执行 | `tools`、`submit`、`advance` | 按当前窗口的 `actorId, pointRef` 取请求，交回 `proposal`。用 `to` 推进到事务帧、决策前后或整轮，检查 `goalReached, stopped, exact, diagnostics` |
| 采样与核验 | `result`、`diff`、`ack` | 控制端分页读记录和用量，按本实例帧区间 `(afterFrame, throughFrame]` 取 `events, changes`，在静止点按 `throughEntry` 释放采样数据 |
| 分叉与快照 | `fork`、`snapshot.save`、`snapshot.list`、`snapshot.drop` | 在静止点按 `route` 分叉或按 `id`、可选 `title` 保存。分页查已发布的快照，按完整引用删除 |

### 玩家和角色分别收到什么

- **玩家**只取本人的初始投影、后续授权内容和[当前菜单](../../../apps/host/src/simulation/debug/player-menu.ts)。按 `supportedInputs` 选择 `say`、`move`、`interact`、`activity`、`wait` 或 `board`。发言遵守 `expression.speech` 和 `speechChoices`，静观须 `canWait` 为真。操作复制当前 `selector`，按 `argumentSchema` 补参数。暂不支持复合输入、定向发言和旁白。
- **角色模型**只接收该窗口的 `policyInput`，含 `protocol, messages, tools` 及可选 `responseSchema`。多窗口可以分别推理，由一个控制程序按最新句柄逐个提交。推进带 `includePrepared: true` 时，可从 `needs-input` 的 `prepared` 按 `controlMeta.pointRef` 匹配窗口。
- **控制程序**保留 `controlMeta`、其他窗口、全局水位、差异与诊断。不可整包转发。角色策略和玩家均不能直接持有服务连接。详见[窗口装配与结算](../../../apps/host/src/simulation/environment/round.ts)。

创建时 `protocols` 形如 `{default: "native_multi", characters: {"character:companion": "batch_single"}}`。两项均可省略，默认 `native_multi`，另支持 `batch_single`、`legacy_single`。始终按本次 `policyInput.protocol` 回复。提交 `{kind: "stub", pending, reply}` 时原样复制整个 `pending`。

| `reply.mode` | 普通决策 | 反思窗口（`protocol: "reflection"`） |
| --- | --- | --- |
| `structured` | 用 `calls` 提交候选操作、移动、查询或工具，或用 `abstain: true` 放弃。预检失败保留窗口 | 提交结构化 `habit` 或放弃 |
| `model` | 用 `content`、`toolCalls` 表示模型输出。工具项含 `name`、可选 `callId`，参数用 `arguments` 对象或 `rawArguments` 原文。格式错误进入正式解码和修复流程 | 用 `output` 交回完整 JSON，由正式反思路径决定采纳哪些提议 |

普通决策在[脚本模型适配器](../../../packages/providers/src/scripted-model/decision.ts)内部使用 `calls` 或 `raw`。`raw` 不能直接写入外部 `reply`。开局可选 `mind: "reflect"` 或 `"move-habits"`，默认不额外开启反思。正式反思中的 `evidenceSeq` 保留原始证据编号，不重映射。编号、请求时机和耗时可能透露进度。

### 分页、确认和分叉

1. `observe` 返回纯视角页 `{baseline?, deliveries, observedThroughEntry, cursor, more}`，没有顶层控制状态 `status`。玩家基线固定在创建或恢复时，恢复后不重发其他角色的历史请求。`result` 返回 `{entries, usage, cursor, more}`。要查 `pending`、`sealedThrough`、`releasedThrough` 等实例状态，调用 `read`。
2. 两种流分别从 `after: 0` 开始，按接口和视角保存各自的 `cursor`，作为下次的 `after`。`more: true` 时继续翻页。单请求上限 8 MiB，每页 1–500 条，`maxBytes` 默认及上限为 4 MiB，单条过大的记录可单独成页。详见[增量流](../../../apps/host/src/simulation/environment/stream.ts)。
3. 先保存所需记录，等每个必要视角的 `observedThroughEntry` 都覆盖目标 `round.sealed` 的 `entry`，在 `canSnapshot` 为真时提交 `ack({expected, throughEntry})`。服务不替消费者核对进度。确认只释放截至该处的已封闭采样记录与授权投递，累计 `usage` 单调不减，权威世界日志保留。早于释放位置的游标会报 `CURSOR_EXPIRED`，从 0 重读只能取回保留范围。长期不确认会积累缓存。
4. `canFork` 为真时，`fork` 返回父实例 `sourceStatus` 和子实例 `status`，两份句柄都要保存。父子独立停止。若需跨服务重用，先 `snapshot.save`，保存完整的六字段 `EnvironmentSnapshotRef`，即 `id, publicationId, format, digest, prefixDigest, producerEngineDigest`。其中 `format` 为 `perspectra/env-snapshot/v1`。用新 `createSeq` 和 `start: {snapshot}` 创建实例，沿用匹配的包、引擎、插件、确定性设置、`mind` 与 `protocols`。新实例延续世界头和下一步编号，帧号与用量从零开始。

## 4. 失败、退出和验证范围

- **请求失败或断线。** 先看 HTTP 状态，再看 `ok` 和 `error.code`。断线不会取消已交给服务的操作。重连先 `describe` 核对服务身份，再用 `list`、`read` 对账。创建序号缺口按 `CREATE_SEQ_GAP` 返回的 `nextCreateSeq` 同步。遇到 `BUSY`、`STALE_SESSION` 或提交预检失败时刷新句柄。同一写入重试保留请求号与原参数，改参使用新号。[回执缓存](../../../apps/host/src/simulation/environment/receipts.ts)有界，进程重启后旧句柄失效。
- **回合中断。** `decision.settled` 的 `rejected` 可是正常规则拒绝。`invalid_output` 后仅在出现新窗口时修复。遇到 `failed` 或 `round.interrupted`，先读诊断和[已核验帧](../../../apps/host/src/simulation/environment/facts.ts)，按 `committedThroughSeq` 确认已提交范围，再停止实例。已提交的移动或物品交接仍成立，盲目重发可能重复执行。
- **清理。** `stop` 等待在途执行、保存或分叉结束。`before` 保留关闭前状态，`complete` 表示回合是否完整，资源释放情况逐项看 `cleanup[].ok`，故障另查 `diagnostics`。实例移除后不能继续取样。正常关闭[服务](../../../apps/host/src/simulation/environment/service.ts)会停止剩余实例并撤销连接文件，显式快照保留。
- **快照维护。** [快照存储](../../../apps/host/src/simulation/environment/snapshots.ts)按本机用户与工程路径隔离。Windows 和 Linux 支持在线删除，恢复读取期间返回 `SNAPSHOT_BUSY`，其他平台返回 `OFFLINE_ONLY`。强杀恢复进程可能遗留读者目录，需确认相关服务全部停止后再离线维护。
- **范围。** [离线装配](../../../apps/host/src/simulation/simulation.ts)沿用[默认的 `memory-none`](../../../apps/host/src/official-bundle.ts)，`EnvironmentCreate` 没有 `memory-core` 选择项。超长局仍需关注 `facts.ts` 中 `committedRound` 查询的轻微耗时增长。已测零等待替身和双进程快照互斥，详见[实测记录与未验证项](../environment-mode-plan.md#measurements)。真实 Host 一万回合、远程模型语义、真实 E5 向量召回质量、Linux 全套 HTTP 进程集成与桌面界面人工试玩仍未验证。
