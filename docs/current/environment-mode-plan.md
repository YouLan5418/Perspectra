# Perspectra 环境模式设计方案

**已完成阶段 1–4 主干实现与全仓回归验证（源码已接通并本地提交，尚未合入 `main` 或随发行包发布）**　｜　2027-01-01 按当前工作区源码核对

环境模式（Environment Mode）让外部程序在本机独立启动一组隔离世界，读取角色当时能看到的内容，提交决策，查看规则实际裁定的结果。外部程序决定运行多少个实例、每个实例何时继续、分叉或结束。Perspectra 继续负责角色授权、世界规则、调度和事实提交。

`worldpack env` 是本机实验与评测入口。接入步骤见[使用指南](guides/environment-mode.md)，请求与结果以[协议类型](../../apps/host/src/simulation/environment/protocol.ts)和[请求校验](../../apps/host/src/simulation/environment/validate.ts)为准。本文区分设计目标和[已有实测](#measurements)。当前工作区接线不代表已合入 `main` 或随发行包发布。创作期录制、回放与断言仍使用[世界帧调试器](../../skills/perspectra-creator/references/frame-debugger.md)。

[产品范围](#scope) · [启动与连接](#entry) · [接口清单](#api) · [调用示例](#examples) · [实例管理](#instances) · [快照与分叉](#snapshots) · [长时运行](#long-run) · [失败处理](#failures) · [源码导航](#changes) · [实施与验收](#verification) · [实测记录](#measurements)

<a id="scope"></a>

## 1. 产品范围

### 已确定的边界

- **独立开启。** 普通游戏、Studio 和日常调试默认关闭环境模式。世界包、插件、模型回复和远端请求均不能自行打开它。
- **只提供环境接口。** 外部程序负责角色策略、模型推理、实例池、奖励、胜负指标、训练终止与截断、样本保存、数据编码和算法。引擎不引入 Python、Gymnasium 或训练框架依赖。
- **外部决策接入点。** 环境提供真实授权的逻辑模型请求、工具定义、菜单与同次激活历史，首版同时支持**结构化策略回复（`structured`）**与**标准化模型输出（`model`，含完整反思提案）**，经正式协议解码、格式修复与 Core 裁定执行。不承诺复现特定模型供应商的原始 HTTP 请求、流式异常、上下文缓存或协议自动降级；供应商传输适配、真实推理次数、Token 成本与推理延迟均由外部控制程序负责。
- **取消环境中的累计配额。** 同时打开的实例数、累计请求数、运行回合及分叉次数由调用方决定。环境公开实际用量，方便调用方落实自己的预算。
- **沿用真实世界规则。** 外部策略只能回答当前角色获得的机会。所有事实经过 Host 和 Core 原有路径裁定并提交。运行中的权威来源仍是 World Event Log。

| 决策 | 环境负责 | 外部程序负责 |
| --- | --- | --- |
| 开局 | 核对冻结发布包与引擎身份，创建隔离副本，提供初始基线 | 选择世界包、开局参数、连接协议、种子和并发量 |
| 执行 | 产生真实决策窗口，走正式解码/格式修复/规则裁定，返回不可变结果流 | 选择玩家输入和每个角色的回复来源，决定推进粒度与策略适配 |
| 评估 | 分开提供策略白名单载荷、不可变执行归因与按需读取的控制端事实差异 | 计算奖励、成败、偏好、真实模型推理成本与 Token，决定是否继续 |
| 生命周期 | 打开、暂停、派生、关闭实例，校验跨进程只读快照 | 分配机器资源、管理任务队列、选择保留哪些快照与轨迹 |

首版不建设训练页面、内置模型池、批量调度平台、远程多租户服务或训练数据仓库。允许调用方用同一组接口做自动化试玩、模型评估、强化学习采样和剧情分支比较。正式玩家存档不接受环境控制。

### 分清运行总量与世界内的规则

| 项目 | 当前独立调试服务 | 环境模式 |
| --- | --- | --- |
| 同时打开的实例 | 8 个，含正在创建的实例 | 不设固定数量上限 |
| 不同的变更请求 | 每个服务最多登记 20,000 个，读请求不占用 | 不设累计上限，实例版控 + 创建单调准入防重 |
| 回合 / 事务帧 | 每份实验预算最多 512 / 8,192 | 只统计，拆分玩家输入与真实周期 |
| 角色决策 / 工具调用 | 最多 4,096 / 8,192 | 只统计，细分逻辑窗口、外部请求、格式修复与逻辑操作 |
| 虚拟时间增量 | 最多 86,400,000 毫秒 | 只统计，允许跨多天运行 |
| 轨迹累计字节 | 最多 32 MiB | 不以累计量终止，不可变增量读取并按封闭回合释放 |
| 分叉 | 最多 32 次，派生实例沿用同一份预算 | 不设上限，父子实例独立统计 |
| 服务无请求时长 | 独立 `debug serve` 约一小时后退出 | 不自动按空闲时长结束，由外部管理进程 |

上表为服务上限，调试用例还可声明更小的预算。依据见 [会话服务](../../apps/host/src/simulation/debug/service.ts#L56)、[命令回执](../../apps/host/src/simulation/debug/command-receipts.ts#L37)、[实验预算](../../apps/host/src/simulation/debug/experiment.ts#L72)和 [CLI 生命周期](../../apps/host/src/cli/debug.ts#L66)。

**仍然生效的约束**包括一次唤醒允许的行动与查询次数、世界包规则、回合内调度机会、格式修复预算、单次运行故障保护、数据库租约、原子提交和角色权限。例如本轮工具机会耗尽，调度器仍可结束这轮唤醒，环境继续接受下一次合法输入。单个请求的体积、分页条数与响应字节边界、数值可表示范围也需要验证。

[服务能力](../../apps/host/src/simulation/environment/service.ts)在 `describe.timeouts` 中公开[角色激活总时限](../../apps/host/src/play-settings.ts)（默认 120 秒）、[反思请求时限](../../packages/core/src/application/character-reflection.ts)（25 秒）和[数据库写租约](../../apps/host/src/runtime/world-runtime.ts)（180 秒）。前两者在停点挂起，租约按真实时间计。[LensSimulation](../../apps/host/src/simulation/simulation.ts) 的 10 秒传输超时只作用于普通模型传输。

<a id="entry"></a>

## 2. 启动与连接

### 推荐入口与传输分工

[worldpack 命令行](../../apps/host/src/cli/worldpack.ts)通过 [env](../../apps/host/src/cli/environment.ts) 启动独立服务或转发请求。每个服务绑定一个源工程，启动时冻结发布基线。需要不同包、进程级故障隔离或多核扩展时，由控制程序启动多个服务进程。

```sh
worldpack env serve --project ./my-world --service study
worldpack env request --service study --json
```

第一条命令在前台运行，输出 `command`、`service`、`port` 与 `linkFile`。获准的插件可通过启动命令末尾的 `--plugins <settings.json>` 加载。第二条命令从标准输入逐行读取请求。查询状态使用协议方法 `read`，终止单个实例使用 `stop`，整个服务用 Ctrl+C 退出。

| 事项 | 当前行为 |
| --- | --- |
| 默认状态 | 只有 `env serve` 可以创建环境服务。启动游戏、工作台或 `debug serve` 不启用该入口 |
| 控制协议 | [本机回环 HTTP 服务](../../apps/host/src/simulation/environment/server.ts)监听 `127.0.0.1`，仅接收 `POST /api/environment`，使用请求头 `x-env-session` 传入连接文件中的 `secret`。支持多连接并发和连接复用，不挂载编辑器、舞台或正式游戏接口 |
| CLI 辅助工具 | `worldpack env request --service NAME --json` 定位为人工调试、Shell 脚本与最小接入工具。仅检查传输体积与单行边界后原样转发，避免与服务端重复 JSON 词法与 Ajv 校验；保持逐行串行语义，长推进时需另开连接发 `freeze` / `stop` |
| 连接文件与崩溃恢复 | [本机连接](../../apps/host/src/simulation/environment/local-link.ts)使用当前用户主目录的 `.perspectra-env/<服务名>.json`，含 `pid, port, service, startedAt, secret`。启动同名服务时核验已有进程与端口，存活的同名服务拒绝覆盖 |
| 身份 | 每次启动取得新的连接凭据与 `projectId`。服务名是定位信息，不授予权限 |
| 服务退出 | 正常退出信号触发关闭屏障：停止接收新任务，阻止迟到的初始化结果注册，等待所有在途创建、事务与快照操作进入安全清理位置，最后撤销连接文件。关闭某个客户端连接不会销毁实例 |

服务只向**可信的本机控制程序**开放。它有权调度本服务的所有隔离实例和查看评估资料。控制程序必须严格按策略输入白名单构建模型输入，不能把服务凭据、外层控制信封、其他角色窗口或调试诊断交给模型。首版不为互不信任的第三方提供同进程租户隔离。敏感连接信息不得写入日志、世界包、轨迹或样本。

### 架构分层与复用边界

```text
外部控制程序（HTTP/1.1 并发连接，或轻量 CLI）
       │
       ▼
环境服务（独立 Environment 会话层，启动时冻结不可变发布基线）
       ├── 实例 A ── 私有运行副本、独立 Host、世界库、角色会话、实验时钟与调度队列
       ├── 实例 B ── 私有运行副本、独立 Host、世界库、角色会话、实验时钟与调度队列
       └── 工程级不可变快照目录 ── 跨服务进程只读共享，按发布 ID 与读者目录协调删除

每个实例内的执行顺序
授权逻辑请求 → structured / model 决策提案 → 正式协议解码与格式修复 → Core 裁定与原子提交 → 不可变增量结果流与角色增量投递
```

[调试协议](../../packages/sdk/src/debug/service.schema.json)的交互开局要求 `budget`，用例与报告也各有预算语义。环境采用独立的 [EnvironmentService](../../apps/host/src/simulation/environment/service.ts) 和 [EnvironmentSession](../../apps/host/src/simulation/environment/session.ts)，与 [WorldTestSession](../../apps/host/src/simulation/debug/session.ts) 共享执行能力，分开管理计量与作者断言。

首版接口列为实验性，使用 `env` 专属入口区分。不新增 SDK 包、不改写 `perspectra/debug/v1`、不定义另一套世界事件协议，同时遵守 [check-host-boundaries.mjs](../../scripts/check-host-boundaries.mjs#L76) 的官方 Provider 装配限制。需要注意：[官方调度器](../../packages/providers/src/scheduler/index.ts#L42)已接入实验时钟与恢复状态，第三方自定义调度器未必支持虚拟时间与调度恢复，在 `describe` 中应如实标注。

<a id="api"></a>

## 3. 外部接口

### 3.1 请求、返回和标识

第一条请求可以直接用于发现能力，示例如下。

```json
{"requestId":"hello","method":"describe","params":{}}
```

其余请求带上发现时返回的 `projectId`。下例的标识仅供说明，实际调用必须原样使用服务返回值。

```json
{
  "requestId": "req-instA-001",
  "projectId": "project-example",
  "method": "submit",
  "params": {
    "expected": {
      "instance": "instance-a",
      "branch": "main",
      "generation": 1,
      "revision": 0,
      "headSeq": 12,
      "headHash": "example-head"
    },
    "proposal": {"kind": "player", "id": "s1", "input": {"say": "我们从哪儿开始找？"}}
  }
}
```

- 成功返回 `{requestId, method, ok: true, result}`。失败返回 `{requestId, method, ok: false, error, current?}`。控制端用 `requestId` 配对，不能用响应到达顺序推断执行顺序。
- `projectId` 只对这一次服务启动有效。同名服务重启必须重新发现。项目标识、句柄和游标均不代替连接授权。
- `handle` 标识读取对象，`expected` 表示调用方准备修改的完整版本。六个字段沿用 [DebugHandle](../../packages/sdk/src/debug/protocol.ts#L475)：`instance` 唯一定位实例，`branch` 是路径名，`generation` 区分派生代次，`revision` 跟踪控制版本，`headSeq/headHash` 标识权威事实位置。按实例更新本地句柄，重试返回的旧回执不能覆盖更新版本。
- `status` 至少包含 `handle, state, frozen, drained, queued, pending, playerId, nextStops, virtualMs, lastEntry, lastFrame, sealedThrough, releasedThrough`，以及显式动作能力位（`canSubmitPlayer, canAdvance, canSnapshot, canFork`），避免客户端自行组合推断内部状态。
- **服务端单调生成 `nextStepId`。** 当前调试器 [session.ts](../../apps/host/src/simulation/debug/session.ts#L377) 仅在有预设步骤时返回 `nextStepId`，空白交互局缺失该值。环境模式改为服务端单调分配：
  - 初始空闲或上一轮封闭后返回下一可提交编号；
  - 玩家提案预检失败不消耗编号；
  - 玩家输入成功入队后锁定该编号，禁止再提交新玩家输入；
  - 入队后执行失败或产生零事务时记录该次尝试，**不复用**已入队编号；
  - 快照恢复继承下一编号，`ack` 释放历史不影响编号递增。
- `status` 不在每次响应中返回历次步骤 ID、全角色上下文或全量轨迹。
- **传输与分页边界。** 请求按 UTF-8 严格解码，检查重复键和安全整数，上限 8 MiB。分页的 `limit` 为 1–500 条，`maxBytes` 默认为 4 MiB，可在 1 字节到 4 MiB 之间调低。单条大记录或初始基线可单独成页，允许超过字节目标。`more: true` 时将 `cursor` 原样传回 `after`。

### 3.2 服务和实例

下表的参数均位于 `params`。问号表示可省略。写操作仅列出成功结果，防重与失败恢复见[第 7 节](#long-run)和[第 8 节](#failures)。

| 方法 | 读写 | 参数 | 结果和调用条件 |
| --- | --- | --- | --- |
| `describe` | 读 | 空对象 | `mode: "environment"`、`projectId`、`pack`、`engine`、`nextCreateSeq`、可用方法、推进单位、回复轨（`structured`/`model`）与连接协议、玩家能力面 `playerCapabilities`、真实生效时限、传输/分页边界、`quotas: "external"`。不枚举全部实例 |
| `list` | 读 | `after?, limit?, maxBytes?` | `{instances, cursor, more}`。每个实例列出 `title, status, origin`，按来源的 `projectId, createSeq, requestId` 对账 |
| `create` | 写 | `createSeq, pack, start, determinism, title?, mind?, protocols?` | `{status}`。服务级单调序号准入，登记与异步初始化分离（不阻塞并发开局），初始化与核验全部完成后可见。没有 `budget` 字段 |
| `read` | 读 | `handle` | `{status}`。同一实例和代次可用旧版本刷新，不能跨实例定位 |
| `freeze` | 写 | `target: {instance, generation, advanceRequestId}` | `{status, applied}`。绑定具体的活动推进请求标识，不因该推进正常提交事务而 `STALE_SESSION`，也不会误停下一次新推进 |
| `stop` | 写 | `target: {instance, generation}` | 共享关闭任务。阻止新工作、取消待答窗口、等待在途事务/保存/派生安全结束并清理资源后，才返回最终回执（含关闭前状态、最后可核对位置、本轮完整性与清理结果）。不级联到子实例 |

**开局参数。** `pack` 直接取自 `describe`，校验冻结发布内容、引擎和获准插件身份（含影响行为的非秘密配置摘要）。`start` 为默认开局 `{}`、经过校验的开局覆盖项（`scenes`、`status`、`skipAutoStart`）或 `{snapshot}`，三者按实际开局类型使用。覆盖项只写入新实例私有副本。运行中不提供写状态、写事件或替换角色私有记忆的接口。

`determinism` 要求 `profile: "recorded"`、`generator: "splitmix64/v1"`、16 位小写十六进制种子和虚拟时钟。可选 `mind` 取 `reflect` 或 `move-habits`，默认不额外开启反思。`protocols` 为 `{default?, characters?}`，默认 `native_multi`，可按角色 ID 覆盖为 `native_multi`、`batch_single` 或 `legacy_single`。快照恢复须匹配原 `determinism`、`mind` 和规范化后的 `protocols`。离线推演[默认装配](../../apps/host/src/official-bundle.ts)为 `memory-none`，`EnvironmentCreate` 未开放 `memory-core` 选项。

**创建期间的取消边界。** `create` 完成前尚无可用句柄，首版不提供通用的 `cancel(requestId)`，避免引入取消与登记竞态。客户端断线不会取消已登记创建，可凭原 `requestId` / `createSeq` 对账并在创建完成后立即 `stop`；服务退出时由关闭屏障统一中止并清理所有在途创建。

### 3.3 观测、行动和推进

| 方法 | 读写 | 参数 | 结果和调用条件 |
| --- | --- | --- | --- |
| `observe` | 读 | `handle, perspective, after, limit, maxBytes?` | 纯视角页 `{baseline?, deliveries, observedThroughEntry, cursor, more}`。只接受真实角色 ID，只返回本人的授权内容。没有顶层 `status`，实例状态由 `read` 查询 |
| `options` | 读 | `handle, actorId` | 玩家回合之间的 `{candidates, canWait, expression, supportedInputs}`。覆盖正式玩家菜单中的发言权限（`free`/`choices`/`none`、`speechChoices`、`narration`）、活动继续/重试与告示操作 |
| `tools` | 读 | `handle, actorId, pointRef` | `{policyInput, controlMeta}`。严格分离**正式模型载荷**（逻辑消息、工具定义、协议、反思 `responseSchema` 与激活内历史）与**控制端/结构化辅助信息**（`candidates`、标签、`schemaDigest`、`asOfWorldSeq` 等） |
| `submit` | 写 | `expected, proposal` | `{status, queued: true}`。接收玩家输入或 `structured`/`model` 角色回复；成功入队不代表裁定成功 |
| `advance` | 写 | `expected, to, includePrepared?` | `{status, goalReached, stopped, exact, observed, committed, prepared?, diagnostics}`。分离“目标是否到达”与“停止原因”；`includePrepared: true` 时可随 `needs-input` 附带当次待答请求，省去一次 `tools` 往返 |
| `result` | 读 | `handle, after?, limit?, maxBytes?` | `{entries, usage, cursor, more}`。`entries` 为只追加的不可变记录，`usage` 为读取时的实例累计用量。无 `status`、训练得分或整局通过标记 |
| `diff` | 读 | `handle, afterFrame, throughFrame, after?, limit?, maxBytes?` | `{events, changes, cursor, more}`。控制端按 `(afterFrame, throughFrame]` 读取已提交事件和状态差异，空区间合法 |
| `ack` | 写 | `expected, throughEntry` | `{status, releasedThrough}`。静止点只释放至 `round.sealed` 的采样记录与授权投递。重复确认不会重复释放，权威日志与累计 `usage` 保留 |

#### 玩家动作空间与能力声明

- **首版支持**：自由发言、限定选项发言（按 [activity-projection.ts](../../apps/host/src/gameplay/activity-projection.ts#L83) 正式规则校验）、移动、交互、活动管理、活动继续与重试、静观，以及正式菜单实际提供的**告示栏操作**（阅读、报名、撤回，已核实经由 `LiveStep` 提交）。
- **首版暂缓并显式声明**：发言与行动复合输入（[world-runtime.ts](../../apps/host/src/runtime/world-runtime.ts#L1926) 可含多笔玩家事务与额外回合标记，不可简单拆成两次独立输入）、定向发言/旁白等超出当前提交模型的扩展表达。`options` 同时返回正式表达权限与环境实际可提交能力，防止调用方误将不可提交项当作可用动作。
- **不绕过 `canWait=false`**：[world-runtime.ts](../../apps/host/src/runtime/world-runtime.ts#L2336) 要求无活动且存在状态机制时才允许静观。外部仅训练 NPC 时须由外部提供合法玩家脚本；禁止把 [processStimulus](../../apps/host/src/runtime/world-runtime.ts#L776) 包装成绕过玩家的 NPC-only tick。
- **玩家提交格式**：`{kind: "player", id: status.nextStepId, input}`。结构化操作复制本次 `selector`，按 `argumentSchema` 补充 `arguments` 或 `parameters`，不能复用另一局临时编号或覆盖固定参数。

#### 角色双轨回复与完整反思

每个实例在首版约定**单一外部写入协调者**。多个待答窗口可由外部策略并行推理，协调者按最新句柄串行提交；若因先提交窗口 A 导致实例 `revision` 递增，协调者在确认窗口 B 的 `pending` 身份未变后，可直接携带新句柄提交窗口 B 原推理结果，无需重新推理。

角色提交统一为 `{kind: "stub", pending, reply}`，完整复制该窗口的 `pending`（`pointRef, step, at, schemaDigest`），并区分两条显式轨道：

| 回复轨道 | `reply.mode` | 接受内容 | 预检与进入正式路径的行为 |
| --- | --- | --- | --- |
| 结构化策略 | `"structured"` | 普通决策用 `calls` 提交 `operation`、`move`、`query` 或 `tool`，反思用 `habit`，也可 `abstain: true` | 选择器未命中、固定参数覆盖或参数格式错误时在 `submit` 预检拒绝，不消耗正式决策机会，保留当前窗口 |
| 标准化模型输出 | `"model"` | 普通决策传 `content`、`toolCalls` 或放弃，调用项使用 `name`、可选 `callId` 和互斥的 `arguments` / `rawArguments`。反思用 `protocol: "reflection"` 和 `output` | 先检查报文、窗口与协议，模型输出经正式解码和[格式修复](../../apps/host/src/runtime/decision-format.ts)。`batch_single` 与 `legacy_single` 需要使用该次请求中的信封工具 |

[环境回合](../../apps/host/src/simulation/environment/round.ts)把普通决策转成[脚本模型](../../packages/providers/src/scripted-model/decision.ts)内部的 `calls` 或 `raw`。`raw` 不属于外部 `EnvironmentReply` 字段。

- **反思容错忠实于正式路径。** `model` 轨道提交的反思 JSON 不在入队前用 `responseSchema` 整包拒收，而是交由 [reflection-proposal.ts](../../packages/providers/src/mind/reflection-proposal.ts#L161) 与 [character-reflection.ts](../../packages/core/src/application/character-reflection.ts#L323) 执行正式处理：认知 `updates` 整批校验、习惯提案逐项过滤并剔除重复 `habitId`、合法认知更新可与错误习惯提案共存。同时明确：schema 允许的习惯提案种类不等于环境已授权执行的行为种类（`move-habits` 与自动交互各有独立授权）。
- **格式修复状态机。** 沿用原有 `activation / window / attempt`：当模型输出触发整批格式违规时，产生不可变的 `invalid_output` 结算记录；仅当 [character-turn.ts](../../packages/core/src/application/character-turn.ts#L1182) 正式路径成功预留修正机会并生成修复请求后，才出现同 `activation/window`、`attempt + 1` 且拥有新 `pointRef` 和新 `schemaDigest` 的待答窗口。活动单步、预算耗尽或底层取消时不会出现二次尝试。

#### 推进目标与 `NON_STEPPABLE` 语义

| `to` | 推进目标 | 关键语义 |
| --- | --- | --- |
| `{unit: "frame"}` | 下一笔完整事务之后 | 在首个可暂停位置返回本次新增的全部事务帧；若受 [experiment-boundaries.ts](../../packages/core/src/application/experiment-boundaries.ts#L45) FIFO 边界约束一次新增多帧，返回 `exact: false` 与 `NON_STEPPABLE` 诊断，**不使实例进入 `failed`** |
| `{unit: "decision", edge: "before", actorId?}` | 角色决策准备完成 | 只能读实际准备好的请求，不能强迫该角色被唤醒；途中发现多帧正常计量继续 |
| `{unit: "decision", edge: "after", actorId?}` | 本次决策收到处理结果 | 不表示该角色之后再无查询或行动；同时出现后续必答窗口时，`goalReached: true` 与 `stopped: "needs-input"` 分开表达 |
| `{unit: "round"}` | 本次玩家输入及相关工作全部封闭 | 从合法玩家输入开始执行起，直至派生工作、调度、`experiment.drain()`、必要投递与结算完成，且无待答窗口。包括零帧或仅提交 tick 的合法告示操作；中途需外部回答时先返回 `stopped: "needs-input"` |

**每次推进先检查 `goalReached` 与 `stopped`。** `stopped` 取值：`boundary`（到达目标）、`needs-input`（等待外部回答）、`frozen`（已暂停）、`drained`（本轮已封闭且有事务或决策目标完成）、`no-frame`（本轮已封闭且无新增事务，如合法空告示操作）、`failed`、`ended`。若本轮未出现目标角色的决策，返回 `goalReached: false` 与 `DECISION_NOT_REACHED`。只有事务链断裂、世界头无法验证或执行本身异常时才进入 `failed`。

### 3.4 快照和派生

显式快照通过 `create` 的 `start: {snapshot}` 恢复。`EnvironmentSnapshotRef` 必须原样携带六个字段 `id, publicationId, format, digest, prefixDigest, producerEngineDigest`，其中 `format` 为 `perspectra/env-snapshot/v1`。只有 `fork` 使用当前实例作为起点，不提供 `snapshot.load` 或 `fork(snapshot)`。详见[快照实现](../../apps/host/src/simulation/environment/snapshots.ts)。

| 方法 | 读写 | 参数 | 成功结果 |
| --- | --- | --- | --- |
| `snapshot.save` | 写 | `expected, id, title?` | `{status, snapshot}`。在静止点原子发布，分配永不复用的 `publicationId` 与完整不透明引用 |
| `snapshot.list` | 读 | `after?, limit?, maxBytes?` | `{snapshots, cursor, more}`。每项含 `snapshot, title, origin, savedAt, head, nextStepCount`。来源字段是 `sourceProjectId, sourceCreateSeq?, sourceRequestId` |
| `fork` | 写 | `expected, route` | `{sourceStatus, status}`。仅从当前静止点开启命名分支，生成的新实例独立计量 |
| `snapshot.drop` | 写 | `snapshot` | `{dropped}`。按精确引用删除，已撤销时为 `false`。恢复读取期间返回 `SNAPSHOT_BUSY`，不接受磁盘路径 |

`fork` 返回的 `sourceStatus` 与 `status` 都要保存；即使父实例没有新事件，其 `revision` 也已不可逆推进。

<a id="examples"></a>

## 4. 从一次接入看完整流程

### 4.1 玩家发起一轮，外部程序回答角色

以下为调用顺序示意。每条新命令带唯一 `requestId`，首次 `describe` 之后再附加 `projectId`。检查 `ok` 后取 `result`。策略完全由调用方提供。可复制的回环 HTTP 示例见[使用指南](guides/environment-mode.md)。

```text
D = call("describe", {})
绑定本次连接的 projectId = D.projectId，记下 createSeq = D.nextCreateSeq

S = call("create", {
  createSeq: createSeq++,
  pack: D.pack,
  title: "勘查实验 A",
  start: {},
  protocols: {default: "native_multi"},
  determinism: {
    profile: "recorded",
    generator: "splitmix64/v1",
    seed: "0000000000000042",
    clock: {mode: "virtual", epochUtc: "2030-01-01T00:00:00Z", tickMs: 1}
  }
}).status

查看 = call("observe", {handle: S.handle, perspective: S.playerId, after: 0, limit: 100})
菜单 = call("options", {handle: S.handle, actorId: S.playerId})
输入 = 玩家策略(查看.baseline, 查看.deliveries, 菜单.candidates, 菜单.canWait, 菜单.expression)
起始帧 = S.lastFrame

若 S.canSubmitPlayer 为真:
  S = call("submit", {
    expected: S.handle,
    proposal: {kind: "player", id: S.nextStepId, input: 输入}
  }).status

循环
  A = call("advance", {expected: S.handle, to: {unit: "round"}, includePrepared: true})
  S = A.status
  若 A.stopped 为 needs-input
    // 外部可并行推理 S.pending 中的所有窗口，由单协调者按最新 S.handle 串行提交
    对每个待答窗口 P（可复用 A.prepared 或调用 tools 获取 policyInput）:
      回复 = 该角色策略(policyInput)  // controlMeta 只留给控制程序
      S = call("submit", {expected: S.handle, proposal: {kind: "stub", pending: P, reply: 回复}}).status
    继续循环
  若 A.stopped 为 drained 或 no-frame，结束循环
  其余情况交给暂停、停止或故障处理，不自动重发玩家输入

按游标分页读取不可变 result 流（至本轮 round.sealed）和各角色 observe（无新增则为空）
如需控制端事实差异，按需调用 diff(起始帧, S.lastFrame]
等所有必要视角的 observedThroughEntry 覆盖 S.sealedThrough，保存所需数据后提交 ack:
S = call("ack", {expected: S.handle, throughEntry: S.sealedThrough}).status
继续下一轮，或调用 call("stop", {target: {instance: S.handle.instance, generation: S.handle.generation}})
```

以下给出同一待答窗口的两种合法角色回复示例（占位值仅示意结构，实际调用须原样复制完整 `pending`）：

- **结构化轨道（`mode: "structured"`，适合脚本或程序化策略）：**

```json
{
  "kind": "stub",
  "pending": {
    "pointRef": "example-window",
    "step": {"branch": "main", "stepId": "s1"},
    "at": {"actorId": "character:cheng", "activation": 1, "window": 1, "attempt": 1},
    "schemaDigest": "sha256:0000000000000000000000000000000000000000000000000000000000000000"
  },
  "reply": {"mode": "structured", "protocol": "native_multi", "abstain": true}
}
```

- **模型输出轨道（`mode: "model"`，适合真实 LLM 评测与 RL 采样，支持直接透传原生工具调用或错误参数原文进入格式修复）：**

```json
{
  "kind": "stub",
  "pending": {
    "pointRef": "example-window",
    "step": {"branch": "main", "stepId": "s1"},
    "at": {"actorId": "character:cheng", "activation": 1, "window": 1, "attempt": 1},
    "schemaDigest": "sha256:0000000000000000000000000000000000000000000000000000000000000000"
  },
  "reply": {
    "mode": "model",
    "protocol": "native_multi",
    "toolCalls": [
      {"callId": "call_1", "name": "interact", "arguments": {"choice": 1, "arguments": {}}}
    ]
  }
}
```

### 4.2 从同一起点比较两种策略

以[《灯下勘查》](../../examples/gameplay/field-study.js)和[调查规则](../../examples/gameplay/investigation.cjs)为例。外部程序希望比较“一次有效搜查后离开”和“再搜一次后离开”。

| 顺序 | 父实例 A | 子实例 B | 要核对的证据 |
| --- | --- | --- | --- |
| 1 | 通过本次菜单启动勘查，推进到静止点 | 尚未创建 | A `canFork=true`，无待答窗口、无排队输入，记下当前世界头 |
| 2 | 调用 `fork`，保存返回的 `sourceStatus` | 保存返回的 `status` | 实例 ID 不同，世界头、菜单和时钟位置一致。子实例的玩家基线不含父局上一步操作的确认消息 |
| 3 | 重新取菜单，搜查一次后离开 | 重新取菜单，搜查两次后离开 | 每次使用各自稳定业务 `selector`（不跨实例复用临时 `choice` 编号） |
| 4 | 读取 A 的不可变 `result` 与授权展示 | 读取 B 的不可变 `result` 与授权展示 | 默认精力 3 且无其他影响时，预期剩余精力为 2 和 1，双方各有一条线索；**登记次数须从活动提交事件或对应授权展示读取**（因原脚本将其写入 `game.public.records` 而非 `variables`，[field-study.js](../../examples/gameplay/field-study.js#L57)、[timeline.ts](../../apps/host/src/simulation/debug/timeline.ts#L37)） |
| 5 | `stop(A)` | 仍能读取 B，结束后 `stop(B)` | 两条轨迹独立，关闭父实例不影响子实例 |

[环境验收用例](../../tests/host/environment-acceptance.test.ts)覆盖这条路径。外部程序可以按新线索数、精力消耗或活动完成情况评价结果。环境只报告实际变化，奖励由外部计算。

<a id="instances"></a>

## 5. 实例管理

### 5.1 发布基线、创建与隔离

一个服务在启动时冻结本次工程的**不可变发布基线**、获准插件集合及影响行为的非秘密配置摘要，消除当前 [debug-project.ts](../../apps/host/src/editor/debug-project.ts#L63) 每次 `describe`、`create`、`fork` 全量重导出与重编译的瓶颈。外部插件模块在磁盘上发生变化时，拒绝新开局并要求重启服务（禁止把插件凭据纳入对外身份信息）。

| 资源 | 生命周期与隔离要求 |
| --- | --- |
| 发布基线与插件 | 服务启动时构建一份不可变发布基线与插件清单。创建、派生时核对基线与外部插件摘要。工程变化不得热替换已有实例 |
| 私有副本与数据库 | 首版每实例仍建立私有运行包副本（因 `start.scenes`/`skipAutoStart` 与编译核对存在写操作，[simulation.ts](../../apps/host/src/simulation/simulation.ts#L238)、[tail-runtime.ts](../../apps/host/src/runtime/tail-runtime.ts#L514)）、独立数据目录、世界库与角色会话；不得使用普通硬链接共享可改写文件、共用正式存档路径或修改源包 |
| 运行对象 | 每实例独立 Host、有状态插件实例、角色记忆与缓存、随机数位置、虚拟时间、调度队列、等待窗口、取消信号与最近写入回执 |
| 临时目录 | 环境运行目录独立于按 24 小时清理的 `perspectra-lens-*` 临时副本，防止跨进程误清长时活跃实例 |
| 采样统计 | 每个实例维护本地累计计数、独立不可变结果流与游标。调用方自行汇总任务、批次或跨进程用量 |

创建前完成包与参数校验，登记在途创建任务集合（替代当前 [service.ts](../../apps/host/src/simulation/debug/service.ts#L89) 仅有 `#opening` 计数、无法等待创建结束的缺口）。只有 Host 初始化、初始投影基线与必要的恢复核对全部成功才登记可用实例。若途中失败，释放部分创建的插件、连接和临时目录。服务进入关闭屏障后，迟到的初始化结果必须自行清理，禁止重新注册。

同一服务可以交错推进多个实例，但单进程内共享 CPU、堆内存与故障域。多核扩展或插件故障隔离由外部启动多个服务进程实现。引擎不偷偷排队、淘汰最旧实例或拒绝第九个实例。

### 5.2 可执行操作

沿用 [现有会话状态](../../packages/sdk/src/debug/protocol.ts#L476)和 [LiveStep](../../apps/host/src/simulation/debug/live-step.ts) 的暂停机制，并通过 `status` 的显式能力位降低误判风险。

| 状态 | 调用方的可用操作 | 关键说明 |
| --- | --- | --- |
| `ready` | `canSubmitPlayer=true` 时读菜单/提交玩家输入；已排队时 `canAdvance=true` | 明确区分空闲开局与已排队输入 |
| `running` | `read`、`freeze`（绑定当前推进）、`stop` | 同实例只允许一次活动推进，不接受并发写入 |
| `freezing` | `read`、`stop` | 等待写入方离开租约，尚不能当作暂停完成 |
| `needs-input` | 读取 `tools` 并提交当次 `pending` 的回复 | 不允许新玩家输入、快照或分叉 |
| `frozen` | 读取当前边界，按剩余工作继续推进，或 `stop` | 暂停没有消除在途回合；仅当处于静止点时 `canSnapshot/canFork` 才为真 |
| `settled` | 读取封闭结果、取菜单、保存、分叉、提交下轮、`ack` | 只表明当前玩家输入回合已封闭，外部任务可继续 |
| `failed` | 读取已核对前缀、未完成标记与诊断，随后 `stop` | 不在有疑问的位置接着写；可从上一个可信快照 `create` 新实例 |
| `terminated` | 使用最终停止回执 | 已清理完毕并从活跃表移除，旧句柄失效 |

**静止点**要求实例处于可用状态，`drained=true`、`queued=false`、`pending` 为空，且无正在执行、保存、派生或关闭的工作，由服务端通过 `canSnapshot/canFork` 最终判定。

### 5.3 并发、暂停和退出

1. **每实例单一外部写入协调者。** 普通写操作先查在途合并与最近完整回执，再校验完整 `expected`，并在首次异步等待前**不可逆地推进 `revision`**（即使后续执行失败亦不回退）。不同实例互不争用业务写锁。
2. **`freeze` 与 `stop` 的精确目标语义**：

| 请求到达时的实例状态 | `stop` 的 `target: {instance, generation}` | `freeze` 的 `target: {instance, generation, advanceRequestId}` |
| --- | --- | --- |
| 正在推进（匹配目标） | 阻止新工作，取消待答窗口，等待安全关闭后返回最终回执 | 申请暂停该次推进，可能先返 `freezing` |
| 正在推进（不匹配推进号） | 正常执行关闭 | 返回 `applied: false`，绝不误停下一次推进 |
| 已完成本轮（`settled`/`ready`） | 正常关闭并清理，保留完成位置 | 返回 `applied: false`，未施加暂停 |
| 等待角色输入（`needs-input`） | 取消未答窗口并关闭 | 返回已暂停状态及当前 `pending` |
| 已经失败（`failed`） | **保留原始失败状态与诊断**，再关闭并清理资源 | 返回失败状态，`applied: false` |
| 正在关闭 | 共享同一关闭任务并返回最终回执 | 返回当前状态，`applied: false` |
| 已关闭 | 回执保留期内返回终止回执，过期返回 `INSTANCE_NOT_FOUND` | 返回 `INSTANCE_NOT_FOUND` |

3. **暂停不持写租约。** 延续 [experiment-boundaries.ts](../../packages/core/src/application/experiment-boundaries.ts#L32) 与 [logical-order.ts](../../packages/core/src/application/logical-order.ts#L128) 的机制，暂停只在完整提交之外生效，不持数据库写租约等待外部回复；暂停期间保留真实数据库租约计时与进程终止能力。
4. **先清理再回执。** `stop` 必须等待在途事务、保存与派生进入安全边界，先关闭读者、Host 与插件，再清理运行目录、临时缓存和活跃登记项，最后产出包含关闭前状态、最后可核对位置与各阶段清理结果的最终回执。清理失败须如实报告失败阶段。
5. **断线与崩溃恢复。** 客户端断线只中断通信，重连同一服务用 `describe`（确认 `projectId` 与 `nextCreateSeq`）和 `list → read` 恢复。服务崩溃后旧句柄全部失效，未显式保存的实例不承诺恢复；外部监督器重拉服务后按已保留的显式快照与外部样本决定重跑。

<a id="snapshots"></a>

## 6. 快照、恢复与分叉

### 6.1 何时用哪个操作

| 外部程序的目标 | 调用方式 | 对来源实例的影响 |
| --- | --- | --- |
| 全新一局，可换随机种子或连接协议 | `create` 加普通开局 | 无。原实例由调用方单独停止 |
| 反复比较当前静止点的多个选择 | 在静止点 `fork(expected, route)` | 推进父实例 `revision`，事实位置不变 |
| 保留一个可跨重启、跨服务进程共享的起点 | `snapshot.save(expected, id)` | 不修改既有事实，可继续运行 |
| 从已保存快照打开新局（无论来源实例或原服务是否仍在） | `create({createSeq, start: {snapshot}, …})` | 无父实例锁争用与版本影响 |
| 外部框架需要 `reset` | 新实例初始化成功后切换引用，再 `stop` 旧实例 | 创建失败时仍可保留原实例 |

首版不开放角色正在思考时的内存复制。要比较**同一个角色决策窗口**的多种答法，应先在该轮输入前保存或分叉，再让各实例推进到目标窗口，核对实际请求与观察前缀后比较。不同实例的 `pointRef` 与临时 `choice` 编号（[action-menu.ts](../../packages/providers/src/chat/action-menu.ts#L62)）不可互换，跨恢复比较须使用稳定业务 `selector`。

### 6.2 快照包含什么与恢复核验

- **保存世界进度。** 使用现有 Host 备份路径取得一致的世界库与会话数据，保留世界头、逻辑时钟、冻结发布包与引擎身份、插件集合（含非秘密配置摘要）及必要开局参数。
- **保存继续运行所需的位置（不依赖历史录制）。** 包括随机抽样位置、虚拟时钟、调度公平性与冷却、未到期唤醒、反思与习惯位置、**下一输入编号（`nextStepId` 计数）**、**仍有效的活动来源**和**连接协议（`protocols`）**。不再将不断膨胀的调试 `steps` 录制数组纳入环境快照或 [validate.ts](../../apps/host/src/simulation/debug/validate.ts#L298) 的历史步骤 ID 校验。
- **加强恢复核验。** 现有 [checkpoints.ts](../../apps/host/src/simulation/debug/checkpoints.ts#L75) 仅校验 `sim.perceived()` 观察文本，不足以证明菜单、知识和状态一致。恢复后须核对世界头、调度队列、角色授权视图、玩家授权菜单及插件与模式配置；任何校验失败必须拒绝，严禁静默退回全新开局。
- **分离采样数据与重新计量。** 不将凭据、回执、奖励、未完成窗口或旧实例游标带入新实例。`status.virtualMs` 继承时钟位置，`usage.*` 全部从零独立累计；新实例本地帧号与结果日志从头计，世界事件序号沿用保存点。父实例只在 `fork` 成功时递增 `branches`。

### 6.3 跨进程共享快照与删除保护

[快照目录](../../apps/host/src/simulation/environment/snapshots.ts)由当前系统用户和规范化工程路径共同确定。同一工程的多个本机服务可以从同一份显式快照独立恢复。每次保存重新分配 `publicationId`，在 `origin` 中记录 `sourceProjectId`、可选的 `sourceCreateSeq` 和保存请求的 `sourceRequestId`。快照与 Studio 快照、玩家存档和服务临时目录分开。

跨进程读写使用目录互斥。恢复读者从校验元数据到复制完备份期间持有读者目录，后续在实例私有副本上核验恢复结果。

```text
~/.perspectra-env/snapshots/<project-key>/<publication-id>/
  checkpoint.json          # 不可变元数据
  tail/                    # 不可变世界与会话备份
  readers/
    <restore-operation-id>/  # 恢复期间存在的临时子目录
```

- **恢复流程**：在 `readers/` 下非递归创建随机 `<restore-operation-id>` 子目录（严禁递归建父目录）→ 创建成功后读取、核验并复制到实例私有目录、关闭全部文件句柄 → 在 `finally` 中删除自身子目录。
- **删除流程（`snapshot.drop`）**：对 `readers/` 执行非递归空目录删除（`rmdir`）→ 非空时返回 `SNAPSHOT_BUSY` 且不删内容 → 成功后该 `publicationId` 立即停止接受新恢复 → 将发布目录移入待清理区并物理清理 → 清理失败须明确报告“已停止发布、物理释放未完成”。
- **平台边界。** 仅限本机文件系统。Windows 与 Linux 已启用在线删除，其他平台返回 `OFFLINE_ONLY`。双进程实测范围见[第 10.3 节](#measurements)。强杀恢复进程可能遗留读者目录，服务不会按年龄删除。确认相关服务全部停用后再离线维护。

普通 `fork` 生成的临时复制目录由本服务在成功或失败后立即释放，不积累为永久快照。

<a id="long-run"></a>

## 7. 取消累计配额后如何长时间运行

### 7.1 正交计量与停止

环境模式在执行点采用只计量路径，调试器的 `BudgetLedger` 维持原上限校验，不修改共享 `limits` 常量或加全局无限开关。为了避免告示栏操作、空闲调度、格式修复与活动内置脚本污染统计口径，`result.usage` 拆分为正交字段：

| `result.usage` | 计量口径 |
| --- | --- |
| `playerInputs` | 经解析通过并实际开始执行的玩家输入次数（含告示操作，单纯排队不计） |
| `cycles` | Host 在 [host-round.ts](../../apps/host/src/runtime/host-round.ts#L67) `openCycle()` 成功开启的执行周期数（含 `experiment.drain()` 触发的空闲周期，可按类型细分） |
| `frames` | 已核验的完整权威事务帧数（以事务核验为准，不依赖 `action.resolved` 存在与否） |
| `decisions` | 正式逻辑决策窗口数（同窗口内格式修复不重复计；查询后新窗口单独计） |
| `externalRequests` | 实际向外部发布的请求尝试数（含首次与格式修复尝试） |
| `responsesConsumed` | 正式执行路径实际消费的外部回复数（含回复被消费后因预算耗尽未进入 `submit` 的情况） |
| `formatRepairs` | 正式路径实际派发的格式修复尝试数 |
| `scriptedResponses` | 由活动脚本等非外部策略提供的回复数（[activity-runtime.ts](../../apps/host/src/runtime/activity-runtime.ts#L445)），不归因于待评估策略 |
| `toolCalls` | 外部模型回复中实际提交的外层工具调用数（不含内部自动封装） |
| `operations` | 经 Core 规范化并交给执行路径的逻辑操作数（如 `batch_single` 单调用可展开为多项操作） |
| `virtualMs` | 本实例开局或恢复后，虚拟时钟实际前进的毫秒数 |
| `traceBytes` | 本实例产出的不可变增量记录按约定序列化后的累计字节数（不含重复翻页传输，释放后不回减） |
| `branches` | 本实例 `fork` 成功派生的子实例数（失败不计，关闭子实例不回减） |

**不设环境侧 `modelAttempts`。** 外部控制程序对同一窗口可能执行一次推理、Best-of-N 并行采样、网络重试或规则脚本，环境无法独立观测外部推理次数；真实模型推理次数、Token 与模型延迟由外部自行计量。

外部程序可在 `advance` 后调用 `result` 获取 `usage`，据此决定继续、保存或停止。按帧推进只能在安全位置暂停，可能一次返回多帧。已提交事实保留，规则拒绝由外部单独判分。

### 7.2 不可变增量结果流、释放与长局资源治理

#### 不可变增量流与精准归因

现有 [Journal](../../apps/host/src/simulation/debug/journal.ts#L177) 原地覆写决策状态，[decision-round.ts](../../apps/host/src/simulation/debug/decision-round.ts#L225) 事后按角色与状态启发式回填 `resolution.subject`，逐帧读取时易发生脏读或奖励错归因。环境 `result` 改为**严格只追加（append-only）不可变记录流**（不进入 World Event Log）：

| 记录类型 | 发布时机 | 不可变语义与用途 |
| --- | --- | --- |
| `decision.prepared` | 实际窗口生成 | 绑定 `decisionId`、`at`（含 `attempt`）与唯一 `pointRef` |
| `frame.committed` | 事务经完整性核验 | 权威事实成立，暂不预先猜测其归属 |
| `decision.settled` | 正式回执、格式违规或决策终止到达 | 标明执行来源（外部策略 / 活动脚本 / 行为树 / 其他）、规范化 `proposal.ops` 零基 `opIndex`、可选外层 `callId`、状态/原因及已核验的 `transactionId` / `frame`（无事务明确标空；反思报告整笔事务与实际落地 `operationId/recordId`、`habitId/version`；无法证明归因标 `unverified`） |
| `round.sealed` | 本次玩家输入完整封闭 | 完整回合样本发布与可释放边界 `sealedThrough` |
| `round.interrupted` | 异常、停止或未封闭终止 | 标明最后可核对位置与缺失范围 |

外部程序可以在回合中途读取 `decision.settled` 计算单步奖励或提前截断。已发布的记录内容不回改，完整回合样本以 `round.sealed` 为准。停止实例后无法继续读取记录，强制中断时以终止回执中的 `complete`、`committedThroughSeq` 与 `diagnostics` 核对进度，清理情况另查 `cleanup`。

#### 读取、游标与释放（`ack`）

| 数据类别 | 保留策略 |
| --- | --- |
| 权威事实、会话与运行所需状态 | 实例存活期间保持完整，`ack` 无权裁剪 |
| 本轮在途数据 | 保护未答窗口、当前事务关联、后续调度与快照所需状态，直至 `round.sealed` |
| 已封闭的采样记录 | 外部按游标分页消费并持久化后，在静止点调 `ack({expected, throughEntry})` 释放至确认水位 |

- `result` 与 `observe` 的续页固定首次读取的上界。新增记录留到本次读完后再拉取。`entries` 发布后不改写，`usage` 取读取时的累计值，单调不减。`after: 0` 从保留范围开始，早于释放位置的游标返回 `CURSOR_EXPIRED` 和 `releasedThrough`。
- [确认释放](../../apps/host/src/simulation/environment/stream.ts)只回收已封闭的采样记录和对应授权投递。初始基线、权威日志、运行所需状态和引擎缓存保留。`throughEntry` 必须指向 `round.sealed`，已释放的位置重复确认不再释放。超过已封闭位置或指向其他记录会返回 `ROUND_NOT_SEALED`。
- `observe.observedThroughEntry` 供控制程序检查消费进度。即使某个角色没有新投递，也要等所有必要视角都读到目标水位且所需数据已落盘，再提交 `ack`。服务不替控制程序追踪最慢消费者。长期不确认会积累采样缓存。

#### 长局运行的六处成本与当前处理

前置引擎调优见 `a63d7765`，包括跨连接冻结前缀复用、`logicalTime` 单类型索引、取消信号归属、冻结记录编码与记忆来源校验复用。下表列出环境路径在此基础上的处理。性能数据见[实测记录](#measurements)。

| 成本来源 | 当前环境路径 |
| --- | --- |
| 每回合压缩备份 | [实例](../../apps/host/src/simulation/environment/session.ts)使用 `tailBackup: false`，[Host](../../apps/host/src/runtime/tail-runtime.ts)保留 `setTailAnchored` 写入保护和显式快照能力 |
| 模型输入累积 | [离线装配](../../apps/host/src/simulation/simulation.ts)接受 `recordScriptedInputs: false`，环境实例不向 `scripted.inputs` 累积完整输入 |
| 逐帧全表读取与差分 | [事实读取](../../apps/host/src/simulation/environment/facts.ts)通过 `readEventsRange` 增量读取，按事务核验。`diff` 按需重建区间两端，仍有历史读取成本 |
| 重建全体角色视角 | 增量交付实际获得的观察、请求和查询回执，跳过空内容。决策输入来自[当次窗口](../../apps/host/src/simulation/environment/round.ts) |
| 完整录制与摘要 | 环境独立维护[采样记录](../../apps/host/src/simulation/environment/stream.ts)，按增量累计 `traceBytes`，不维护调试用例草稿 |
| 反复导出与校验 | 服务启动时[冻结发布副本](../../apps/host/src/simulation/environment/publication.ts)。[请求校验](../../apps/host/src/simulation/environment/validate.ts)按方法复用，菜单参数使用[有界缓存](../../apps/host/src/simulation/debug/player-menu.ts)。[模型格式校验](../../apps/host/src/runtime/decision-format.ts)仍按协议选择编译路径，不能视为全部命中缓存 |

### 7.3 长期去重与请求重试（混合防重）

现状 [CommandReceipts](../../apps/host/src/simulation/debug/command-receipts.ts) 保留最近 24 个完整结果、旧摘要上限 20,000 个。原评审稿建议的全局 `sender_seq` 在多实例并发时容易造成队头阻塞与 sender 表膨胀；而若对 `create` 仅用有界 LRU，实例停止且 LRU 淘汰后旧 `create` 重试仍会导致确定性二次创建。

首版按操作分别[保留在途任务与近期回执](../../apps/host/src/simulation/environment/receipts.ts)。普通写入按实例保留最近 8 条完成回执，服务分别保留最近 64 条创建回执和 64 条终止回执。

| 操作类别 | 防重依据 | 过期与重试语义 |
| --- | --- | --- |
| 实例普通写（`submit`、`advance`、`fork`、`snapshot.save`、`ack`） | **实例版本不可逆预留**（首次 `await` 前递增 `revision`，失败不回退）+ 实例私有的在途请求合并与近期完整回执 | 先查同号在途/缓存回执再做 CAS 校验。回执保留期内同号同参返回原结果、同号改参返 `REQUEST_ID_CONFLICT`；已预留版本的回执过期后，原 `expected` 会被 `STALE_SESSION` 拦截；换新 `expected` 属新写入意图，须使用新 `requestId`。实例 `stop` 时回执随实例释放 |
| `create` | **服务级单调创建序号 `createSeq`**（登记占号与异步初始化分离）+ 在途创建表 + 服务级有界完整回执 | 仅登记阶段按 `createSeq` 串行占号，随后各实例并发初始化；缺口返回下一期望序号（可从 `describe` 重同步），过旧已登记序号绝不再次创建，回执过期返回 `RECEIPT_EXPIRED` 并凭 `list`（含 `createSeq`/`requestId`）对账 |
| `freeze` | `instance + generation + advanceRequestId` | 幂等作用于指定活动推进，不改变未匹配推进 |
| `stop` | `instance + generation` + 共享关闭任务 + 有界终止回执 | 并发与重试共享同一次关闭，回执过期后返回实例不存在 |
| `snapshot.drop` | 永不复用的 `publicationId` + 精确引用 | 重复删除同一已释放发布身份不会误伤同名重新保存的快照 |

服务重启后旧 `projectId` 失效，外部程序重新 `describe` 并结合已持久化快照与外部记录对账。该机制不承诺进程崩溃前后恰好执行一次。

<a id="failures"></a>

## 8. 观测隔离与失败处理

### 8.1 策略输入白名单与初始基线

| 接收方 | 允许收到的白名单内容 | 严禁混入的内容 |
| --- | --- | --- |
| 玩家策略 | 创建/恢复时的玩家投影基线、本人新增授权投递、当前 `options`（候选、`canWait`、`expression`、`supportedInputs`） | 其他角色私有内容、后续剧情、作者差异、`handle`/全局进度、调试诊断 |
| 角色策略 | `tools.policyInput` 中的正式模型请求载荷（逻辑消息、工具定义、反思 `responseSchema`、激活内历史与授权查询结果） | 控制端信封（`step`、`handle`、`asOfWorldSeq`、其他角色 `pending`、读取水位）、玩家私有面板、权威全量状态、无关角色的空投递 |
| 可信控制程序 | 实例状态、待答窗口、不可变结果流、`controlMeta`、按需读取的事实差异 | 连接凭据的日志副本、正式游戏存档与其他服务的实例 |

**零回合初始态与基线语义。** [world-runtime.ts](../../apps/host/src/runtime/world-runtime.ts#L2271) 的 `autoStart` 检查挂在周期结算钩子中，并非初始化即触发活动。环境开局与快照恢复以实际初始化完成时的世界头为准，禁止为制造观测而暗中结算或静观。

| 场景 | 初始基线（`observe.baseline`） | 增量投递（`observe.deliveries`） |
| --- | --- | --- |
| 新实例 · 玩家 | 初始化完成时的真实玩家 UI 投影（固定绑定开局世界头，延迟首读也不得用最新投影冒充） | 初始化完成后新增的本人投递 |
| 新实例 · NPC | 初始化中实际产生且可证明属于本人的观测，可为空 | 后续确有新增的本人投递；无新内容不写空投递 |
| 恢复实例 · 玩家 | 恢复核验通过时的真实玩家 UI 投影（绑定恢复世界头） | 恢复点之后的新增投递 |
| 恢复实例 · NPC | 不重放父实例历史请求与历史投递（未唤醒时无待答窗口属合法初始态） | 恢复点之后的新增投递 |

**反思证据编号的边界。** [Core 的反思证据](../../packages/core/src/application/character-reflection.ts)与[反思提供方](../../packages/providers/src/mind/reflection.ts)使用世界事件序号、`known-status:<seq>` 和 `evidenceSeq` 关联授权来源。环境适配层保留正式协议的 `evidenceSeq`，不重映射。[窗口装配](../../apps/host/src/simulation/environment/round.ts)将控制信息与策略输入分开。绝对编号、窗口时机和可观察延迟仍可能透露进度，程序隔离测试也不能保证模型的自由文本始终符合角色认知。

### 8.2 三层错误分类与失败处理

接口层 `ok`、策略格式/规则结果与外部任务成败分开判断，错误对象沿用 `layer, code, pointer, message, retryable`，可确认进度时附 `committedThroughSeq`：

1. **环境报文或 `structured` 轨道预检错误**：在进入正式模型通道前拒绝，**不消费正式决策机会**，保留当前窗口。
2. **`model` 轨道的协议/格式无效输出**：已进入正式执行路径，按原引擎规则消费机会并决定是否派发 `formatRepair`（`attempt + 1`），记录不可变 `invalid_output` 结算。
3. **世界规则拒绝（如精力不足）**：真实裁定并提交结果，完成结算后实例保持健康可继续，不自动结束外部任务。

| 情况 | 环境行为 | 外部程序处理 |
| --- | --- | --- |
| 消息格式、字段或权限错误 | 分派前拒绝，未改变世界 | 修正报文或连接，勿向无关角色泄露错误详情 |
| `STALE_SESSION`、`BUSY` | 不使用过期版本执行新写入 | `read` 刷新对账，避免盲重发 |
| `STALE_WINDOW`、`NO_WINDOW`、`PROTOCOL_MISMATCH` | 拒绝向旧窗口或错误协议写入 | 仅处理当前 `pending` 中的窗口，重取 `tools` |
| `structured` 候选未命中 / 参数无效 | 预检拒绝，保留当前待答窗口或 `nextStepId` | 重读菜单或修正提案 |
| `model` 原始输出格式违规 / 截断 JSON | 进入正式解码与格式修复；若生成修复窗口，以新 `pointRef`（`attempt+1`）继续 | 如实计入评测，或按新窗口继续推理 |
| 回复已消费但预算耗尽未进 `submit`（[character-loop](../../packages/providers/src/character-loop/index.ts#L32)） | 产出零事务 `decision.settled`，标明预算耗尽原因 | 不误判为规则拒绝、格式错误或卡死窗口 |
| `NON_STEPPABLE`（仅 `frame` 边界） | 在首个安全点返回全部新增帧与 `exact: false`，实例继续可用 | 按实际返回帧集合继续处理 |
| `REQUEST_ID_CONFLICT`、`RECEIPT_EXPIRED`、`CREATE_SEQ_GAP` | 不执行第二次；`create` 缺口返回下一期望序号 | 对账或同步 `nextCreateSeq`，严禁换号盲重发未知结果操作 |
| `CURSOR_EXPIRED`、`SNAPSHOT_BUSY` | 明确报告已释放边界或正在被恢复占用 | 查外部落盘样本；待恢复完成后重试 `snapshot.drop` |
| 规则拒绝（精力不足等） | 返回真实拒绝码与已提交帧，回合正常封闭 | 外部自行判分，实例继续运行 |
| 插件异常、结算中断、事务链断裂或无法核对世界头 | 保留已提交事实，标明最后可核对位置与 `round.interrupted`，涉及一致性时置 `failed` 禁止续写 | 采集诊断并 `stop`（回执保留原始失败），从可信快照另起实例 |
| 临时目录、内存或磁盘不足 | 可捕获时报告失败与清理阶段；进程级崩溃无响应 | 调整并发、释放资源，按服务存活状态对账或从快照恢复 |

例如一次输入已提交移动，随后角色处理异常或 `perform + before` 第一笔提交后中途停止：已提交事实永久成立，结果精确标注已核验帧与未执行/未知部分，禁止描述为“整轮未发生”或自动重发移动。

<a id="changes"></a>

## 9. 源码与文档导航

### 与 Debug 子系统的复用边界

| 复用层级 | 模块与职责 |
| --- | --- |
| 直接复用 | Core 事务边界与提交、跨连接冻结前缀缓存与 `logicalTime` 索引、Core 请求取消归属传播（`combineExecutionSignals`）、真实调度、Host 裁定、授权投影、稳定选择器、正式工具协议解码、官方 Context 免克隆与反思提案过滤 |
| 共用执行能力 | [LiveStep](../../apps/host/src/simulation/debug/live-step.ts) 负责在完整提交之外暂停与恢复。环境与调试器复用实验时钟、玩家菜单、决策菜单、反思菜单和 Host 备份能力 |
| 环境独立实现 | `EnvironmentSession` 与 `EnvironmentService` 管理隔离实例和生命周期。`EnvironmentRound` 接入双轨回复与事务归因，另有独立的回执、增量流、快照存储和回环服务 |
| 留在 Debug | 作者负测、严格回放、用例断言、完整录制与草稿重建、全局轨迹规范化、用例预算上限与编辑器操作 |

### 具体源码与文档清单

| 范围 | 当前入口与职责 |
| --- | --- |
| 启动与传输 | [命令分派](../../apps/host/src/cli/worldpack.ts) → [环境命令](../../apps/host/src/cli/environment.ts) → [本机连接](../../apps/host/src/simulation/environment/local-link.ts)与 [HTTP 服务](../../apps/host/src/simulation/environment/server.ts)。只在显式启用时监听回环端口 |
| 契约与校验 | [协议](../../apps/host/src/simulation/environment/protocol.ts)定义请求、结果、用量和诊断。[校验器](../../apps/host/src/simulation/environment/validate.ts)复用调试协议中的句柄、选择器与时钟定义，独立校验环境请求 |
| 装配与生命周期 | [冻结发布](../../apps/host/src/simulation/environment/publication.ts) → [服务](../../apps/host/src/simulation/environment/service.ts) → [实例](../../apps/host/src/simulation/environment/session.ts)。[回执](../../apps/host/src/simulation/environment/receipts.ts)管理重复写入与创建准入 |
| 决策与归因 | [环境回合](../../apps/host/src/simulation/environment/round.ts)连接[脚本模型](../../packages/providers/src/scripted-model/decision.ts)和[正式格式校验](../../apps/host/src/runtime/decision-format.ts)。[Core 私有边界](../../packages/core/src/application/experiment-boundaries.ts)提供决策与操作关联信息，按核验后的事务标识归因 |
| 观察与释放 | [事实读取](../../apps/host/src/simulation/environment/facts.ts)核对世界头、提交和状态差异。[记录流](../../apps/host/src/simulation/environment/stream.ts)按视角分页并处理确认。两者的保留周期不同 |
| 分叉与恢复 | [快照存储](../../apps/host/src/simulation/environment/snapshots.ts)通过 [Host 备份恢复](../../apps/host/src/tail-storage.ts)复制世界，校验队列、投影与玩家菜单 |
| 操作与发行 | [环境模式指南](guides/environment-mode.md)给出源码命令与控制程序示例。[创作参考](../../skills/perspectra-creator/references/frame-debugger.md)说明与调试器的分工。[CLI 构建](../../scripts/build/build-worldpack-cli.mjs)和实际发行验证需单独核对 |

### 保持原样的部分

- Core 的事务边界语义、规则裁定、角色授权、事件提交、存储结构与公开 SDK 导出保持不变（仅允许在私有 `experiment-boundaries.ts` 增加不改变执行结果的轻量只读观测元数据，不构成新公开契约）。
- Launcher、舞台、正式游戏的存档并发限制、Studio 实例计数与用例预算；普通 `debug`、`simulate`、`accept` 和 [批量验收](../../apps/host/src/simulation/debug/batch.ts) 保持现有行为。
- 现有调试 Schema、世界包格式、作者脚本权限和插件依赖方向。不要直接手改由 [生成脚本](../../scripts/debug-protocol.mjs) 维护的类型文件。

**暂缓项。** 共享只读编译包目录、CLI 单连接多路复用与合并 `submit + advance` 仍待实际瓶颈支持，当前接入不依赖这些能力。

<a id="verification"></a>

## 10. 实施顺序与验收

下表保留原实施顺序与验收目标。阶段一至三的主要实现已在工作区接通，阶段四待全仓终检和收口提交。矩阵中的目标不等于逐项验收通过，实测范围见[第 10.3 节](#measurements)。

### 10.1 分阶段交付

| 阶段 | 交付内容 | 进入下一阶段的条件 |
| --- | --- | --- |
| 一　架构底座与单实例长局闭环 | 独立 HTTP/CLI 入口、冻结发布基线、关闭自动重生成备份（独立保留结算写入保护）、独立 Environment 会话层、单实例只计量（无累计配额）、双轨回复与完整反思、Core 最小只读观测归因、不可变分页结果流、初始基线、`ack` 释放与玩家动作补齐 | 外部进程完成 `structured` 与 `model` 双轨真实裁定与格式修复闭环；完成单实例 100 / 500 / 2,000 / 10,000 回合分段性能与内存/GC 回收基线；未改源包与正式存档 |
| 二　多实例、混合防重与精细控制 | 多实例并发登记、混合防重（实例版本预留 + `createSeq`）、`freeze`/`stop` 精确目标控制、服务关闭屏障、正交计量、分页字节边界与崩溃连接接管 | 并发跨越旧实例与请求上限，丢响应与旧创建重试不重复执行；多实例并行推进下控制连接延迟与资源曲线稳定 |
| 三　跨进程快照与分叉 | 工程级不可变快照、`create(start.snapshot)`、`fork`、强化恢复核验、临时副本回收与双平台 `readers/` 目录竞争验证 | 同源实例独立演进，多服务进程可共享只读起点并验证跨进程恢复/删除竞争（或按门禁启用离线删除降级） |
| 四　回归和接入说明 | 对照正式规则、现有调试全套回归、源码与打包命令、完整外部 HTTP/CLI 控制示例与架构文档同步 | 接口示例可复现，旧调试器与工作台行为零回归，如实列出实测资源范围与未验证项 |

10,000 回合的真实 Host 长跑仍属待验证目标，不能用同数量的受控记录帧替代。

### 10.2 验收矩阵

| 编号 | 检查方式 | 预期结果 |
| --- | --- | --- |
| E01　默认关闭与连接恢复 | 启动游戏、工作台、普通调试与环境服务；另测强杀环境服务后重启同名服务 | 仅显式环境服务接受环境请求，连接不可互用；残留死连接文件可安全接管，存活同名服务拒绝覆盖 |
| E02　实例数与并发开局 | 同工程按 `createSeq` 并发创建 9 个隔离实例，交错推进，关闭其中一个 | 第 9 个可用且初始化不互相串行阻塞；关闭不影响其余 8 个；普通调试仍返 `SESSION_LIMIT` |
| E03　请求数与混合防重 | 累计 20,001 次有效变更；混入实例写丢包重试、回执过期后旧 `expected` 重试、同号改参、以及 `create` 成功关闭并淘汰回执后重放旧 `createSeq` | 不因累计请求数拒绝；任何过期重试均不触发二次执行；普通实例写无全局内存增长 |
| E04　累计用量与长局退化 | 跨越 513 输入、8,193 帧、4,097 决策、8,193 工具调用、24 小时虚拟时间与 32 MiB 轨迹，并覆盖 100 / 500 / 2,000 / 10,000 回合分段观测 | 环境持续运行，正交计数有真实执行依据；无逐回合备份与 `scripted.inputs` 增长；旧调试仍按原预算停止；单次唤醒规则不被绕过 |
| E05　派生 | 同一静止点累计 `fork` 33 个子实例，并行演进或父局先退出 | 无共享预算耗尽；父子事实、回复、游标与统计独立；普通调试仍执行分叉预算 |
| E06　隔离与侧信道 | 两世界仅增减对目标角色不可见的私密事务，核对目标角色策略输入与增量投递；另核对开启反思时的正式请求一致性 | 环境未新增未授权内容或空投递，目标角色无变化时投递数与内容一致；策略载荷与正式模型一致；正式协议既有 `evidenceSeq` 边界如实记录 |
| E07　双轨协议、修复与非外部来源 | 覆盖三种连接协议的合法输出、截断/非法参数、错误工具、查询混批、格式修复成功与失败；另测修复后预算耗尽未进 `submit`、行为树直出与活动脚本响应 | `structured` 预检失败不耗机会；`model` 进入真实解码与 `attempt+1` 修复；预算耗尽记零事务结束；行为树与活动脚本正确标记来源且不计为外部策略决策 |
| E08　拒绝、拆帧与异常 | 精力不足后换合法动作；测试 `perform.before` 两笔分别裁定与第一笔后停止；测试习惯提交前插入 `settleDueEffects`；测试事务已提交但后续回调/插件异常 | 正常拒绝后可继续；多操作精准按 `opIndex` 与事务核验归因，不把插帧错归给当前决策；异常保留已提交事实并准确标注最后可核对位置 |
| E09　跨进程恢复与校验 | 保存后停原实例并重启服务，另用第二个独立服务进程并行恢复；分别篡改包、插件配置、`protocols`、`mind`、种子与快照内容 | 匹配时多进程可共享恢复，核对世界头、菜单、投影基线与同输入行为一致；失配或损坏时拒绝且不污染已有实例 |
| E10　不可变增量流与释放 | 分页消费中持续推进新回合，校验旧页永不变异；在不同角色消费速率与无新投递角色场景下按 `round.sealed` 确认释放，复读旧游标与跨视角游标 | 旧页不可变、无缺页与重复释放；未越过最慢必要消费者水位；过期游标明确报错；释放后权威事实、认知与快照仍正确 |
| E11　暂停、停止与跨进程竞争 | 在创建中关闭服务、推进中带匹配/过期 `advanceRequestId` 调用 `freeze`、部分操作已提交后 `stop`、`failed` 后 `stop`；双进程并发恢复与 `snapshot.drop` | 创建中由服务关闭屏障安全清理；`freeze` 不误停新推进；`stop` 等清理完毕再返最终回执且保留 `failed` 原因；恢复期 `drop` 返回 `SNAPSHOT_BUSY` |
| E12　长时运行 | 空闲超过原一小时退出点后再推进；核对运行超 24 小时的实例目录与其他进程清理 | 空闲不自动退出；活跃环境副本不被 `perspectra-lens-*` 清理误删 |
| E13　反思专项 | `model` 轨道提交含合法认知更新与错误习惯提案的混合输出、认知整批失效但合法习惯有效、多项更新共帧、全部提案失效 | 忠实复现正式部分采纳容错；准确报告整笔事务与实际落地项，全失效时零帧 |
| E14　玩家能力与告示专项 | 覆盖 `speech: none/choices`、活动继续与重试、`canWait=false`、告示零事务成功、告示仅 tick 提交与帧暂停早于 UI 刷新 | `options` 权限与可提交能力一致；告示正常封闭且不虚计周期或帧数；帧边界与封闭边界清晰分离 |

计量与边缘状态可用轻量测试覆盖，长局与跨进程竞争必须使用真实 Host 与真实双进程验证，验收报告中明确区分“计数/隔离程序断言”与“自由文本真实试玩体验”。

<a id="measurements"></a>

### 10.3 性能和回归证据

2027-01-01 根据本轮实测报告整理。基准使用 `multiple-activities` 与零等待脚本模型（ScriptedModel），衡量引擎和控制路径的开销。末窗为第 951–1,000 回合，P95 表示第 95 百分位。下文的 E1–E4 是性能实验组，E01–E14 是上面的功能验收编号。

#### 前置引擎优化（`a63d7765`）

直接 Host 串行运行 1,000 回合，箭头表示优化前后。Tail 指最近一回合重新生成所需的备份。

| 组别 | 全程均值（ms/轮） | 末窗均值（ms/轮） | 斜率（ms/百轮） | 退出耗时（s） |
| --- | --- | --- | --- | --- |
| D，默认 Tail 备份 | 477.89 → 264.38（−44.7%） | 725.89 → 349.68 | +52.23 → +17.99 | 优化后 0.138 |
| B，关闭 Tail 备份 | 346.56 → 148.73（−57.1%） | 514.31 → 180.66 | +36.38 → +6.15 | 265.292 → 0.253 |
| MC，`memory-core` 加备份 | 804.44 → 391.62（−51.3%） | 1,222.44 → 560.41 | +104.55 → +37.29 | 优化后 0.174 |

B 组优化后末窗 P95 为 250.49 ms，进程常驻内存（RSS）峰值从 3,732 降至 1,654 MiB。B 组与下表 E1 的同期直接 Host 对照是两次独立测量。

#### 环境模式与同期对照

| 实验与范围 | 实测结果 |
| --- | --- |
| E1，完整 HTTP 加 `ack`，1,000 回合 | 全程均值 **165.10 ms/轮**，末窗 **194.28 ms/轮**（P95 **265.56 ms**），斜率 **+6.22 ms/百轮**。同期直接 Host 为 136.85 ms/轮、末窗 159.52 ms/轮、+5.18 ms/百轮。HTTP 传输与编解码约 4.15 ms/轮，只占两路径差值的一部分 |
| E1，垃圾回收后的堆 | 76.18 → 103.01 MiB（+2.08 MiB/百轮），`stop()` 后回落至 **82.91 MiB**，弱引用可达的实例数与剩余临时目录数均为 0 |
| E2，250 回合确认对照 | 未确认时保留 1,642 条记录、2,021 条投递，堆为 105.82 MiB。一次 `ack` 耗时 5.45 ms，两类记录数均归零，堆降至 **87.40 MiB**（释放 18.42 MiB） |
| E3，4 个主实例、10 次分叉、6 次快照恢复，另发 60 次 `read`、60 次 `freeze`、6 次 `stop` | 冻结基线一次 464.53 ms，`create` 501.64 ms，`snapshot.save` 85.09 ms，`fork` 628.00 ms。批量停止后堆从 113.76 降至 84.95 MiB，剩余目录 0 |
| 同版本调试器，100 回合共同窗口 | 环境 HTTP 均值 139.89 ms/轮，读取 10.70 行/轮。调试器 `interactive` 均值 262.08 ms/轮，读取量从 865.50 增至 2,470.50 行/轮，耗时斜率 +145.20 ms/百轮 |
| E4，直接 Host 启用 `memory-core`，关闭逐轮备份 | 前 300 回合均值 162.48 ms/轮，斜率 +25.50 ms/百轮。该组只用于直接 Host 对照，环境创建参数未提供这一开关 |
| 跨进程快照互斥 | Windows NTFS 与 WSL Ubuntu ext4 的双进程竞态各通过 32/32 次，均未观察到快照部分损坏或进程崩溃 |

**残余开销。** [事实读取](../../apps/host/src/simulation/environment/facts.ts)调用 `committedRound` 时，当前索引下的 outbox 查询耗时斜率约 +0.629 ms/百轮。直接 Host 的[模型传输](../../packages/providers/src/llm/transport.ts)与[角色回合](../../packages/core/src/application/character-turn.ts)使用 `AbortSignal.timeout`，本次观察到关闭后约 65 秒才释放部分内存。环境路径的 [LiveStep](../../apps/host/src/simulation/debug/live-step.ts) 会在退出时立即清理其管理的定时器。

**验收边界。** 全仓回归（`vitest.regression.config.ts`，`--maxWorkers=4`）在最后 1 笔 `open()` 早期取消修复前已完成 **5,070 通过 / 19 跳过 / 0 失败**，打包 CLI（`build-worldpack-cli.mjs` 生成的 `worldpack.mjs`）已通过隔离环境真实进程冒烟（`--help`、`serve`、`describe/create/read/stop/list` 与 Ctrl+C 优雅退出；原始 esbuild 写入部分 Windows 临时目录存在权限限制，完整桌面发行包未验收）；最后一笔 `open()` 早期取消修复后已复跑 13 个环境与 CLI 测试文件（212/212 通过）及边界/类型/lint/格式校验。另有 1,000 回合 HTTP 基准、2,000 回合 E04 服务验收和 10,000 帧受控记录流证据。尚未验证真实 Host 连续 10,000 回合、远程大语言模型的自由文本语义体验、真实 E5 向量召回质量、Linux 全套 HTTP 进程集成或桌面端图形界面人工试玩。快照互斥结果只覆盖上述文件系统与双进程场景。

**源码回归入口。** [协议](../../tests/host/environment-protocol.test.ts)、[策略输入隔离与修复](../../tests/host/environment-policy-e2e.test.ts)、[服务与计量](../../tests/host/environment-service-e2e.test.ts)、[采样与释放](../../tests/host/environment-stream.test.ts)、[分叉与玩法](../../tests/host/environment-acceptance.test.ts)、[快照发布与恢复](../../tests/host/environment-publication-snapshots.test.ts)、[命令行与跨进程入口](../../tests/integration/worldpack-env-entry.test.ts)。这些链接指向测试实现，基准数据来自本轮单独实测。

调试器与兼容性对照可查[真实服务与视角隔离](../../tests/host/debug-service.test.ts)、[逐帧暂停和恢复](../../tests/host/debug-live.test.ts)、[与直接 Host 对照](../../tests/host/debug-direct-comparison.test.ts)、[请求重试和并发裁定](../../tests/host/debug-adversarial.test.ts)、[候选选择](../../tests/host/debug-fixed-choices.test.ts)、[调度恢复](../../tests/host/debug-scheduling.test.ts)、[快照绑定](../../tests/host/debug-snapshot-binding.test.ts)、[CLI 进程入口](../../tests/integration/worldpack-process-entry.test.ts)、[SDK 公开导出](../../tests/host/p0-public-exports.test.ts)和 [依赖边界](../../scripts/check-host-boundaries.mjs)。

### 10.4 首版已收敛的架构取舍与已知限制

下表说明当前实现的取舍，运行和发行结论以各自的验收记录为准。

| 决策项 | 首版定案 | 有意识接受的限制或代价 |
| --- | --- | --- |
| 外部策略边界 | 支持逻辑层 `structured` + `model` 双轨与完整反思 | 供应商 HTTP 适配、流式异常、真实推理次数与 Token 成本留给外部 |
| 接入与传输 | 本机回环 HTTP/1.1 为实验控制入口，CLI 作轻量转发工具 | 远端计算节点由外部安排本机代理；CLI 单连接保持串行 |
| 隔离与证据序号 | 策略载荷与控制信息分离，保留正式协议既有 `evidenceSeq` | 不宣称严格信息流不可区分性；正式反思序号与时间侧信道属既有协议限制 |
| 因果归因 | 允许在 Core 私有 `experiment-boundaries.ts` 增加轻量只读观测 | 第三方自定义循环或异常路径无法证实时诚实标 `unverified`；不承诺逐字段解释被过滤反思项 |
| 并发与防重 | 每实例单写入协调者 + 实例版本不可逆预留 + `createSeq` 服务级单调准入 | 不支持同实例多独立进程无协调并发写；首版不支持单次取消在途 `create` |
| 玩家动作空间 | 补齐表达权限与告示栏操作，不绕过 `canWait` | 首版暂缓“发言+行动”复合输入与定向/旁白等扩展表达字段 |
| 跨进程快照与释放 | 工程级不可变快照 + `readers/` 目录互斥 + 按 `round.sealed` 主动 `ack` | 仅限本机文件系统，强杀恢复进程可能遗留读者目录需离线维护；在线 `snapshot.drop` 限 Windows 和 Linux；长期不 `ack` 缓存持续增长 |
| 派生粒度 | 静止点 `fork` 与显式快照恢复，删除冗余 `snapshot.load`/`fork(snapshot)` | 比较同一进行中窗口的多种答法须从上一静止点重新推进 |
