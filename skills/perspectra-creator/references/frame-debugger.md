# 世界帧调试与标准用例 v1

工作台和外部 Agent 可以在同一测试世界观察角色实际看到的请求、提交桩回复、验证裁定，最后把一次经历保存为可重放的包内测试。这里使用真实 Host、隔离副本和离线桩，不连接真实模型，也不挂载正式存档。运行中的创作者观察页不提供实验控制。

## 选择调试或评测

- 创作期排障、录制、重放和断言用 `worldpack debug`（`WorldTestSession`）。下文的工作台操作、标准用例和协议均适用于这一入口。
- 比较外部策略、并行跑多局或从同一快照反复分叉评测，用 `worldpack env`。它有独立的服务、连接和实例。只把本角色的 `policyInput` 交给模型，控制程序负责核对增量记录、留样和判分。采样结果不能替代用例断言或真实模型试玩。详见源码仓库的[环境模式指南](../../../docs/current/guides/environment-mode.md)（实验性，2027-01-01 核对）。只有随包 Skill 时，先查目标构建的 `worldpack env --help`。

## 工作台录制

1. 保存作品，从顶部「世界帧调试器」或「测试」打开。选「新建录制」从公开开局开始。已有文件可以「载入起点」严格执行，或「沿用起点录制」改走一条新路线。
2. 在玩家输入中发言、静观、移动或选择当前可用操作。点击「提交玩家输入」后再推进。一次世界帧是一笔已经提交的完整事务，可以包含多条事件。一次输入可能产生多帧，也可能没有提交。
3. 用「决策前」查看真实请求，用「决策后」核查回执。角色过滤只指定想停下的位置。「下一回合」推进至这一步输入及相关工作完成。遇到未答的窗口，先核对角色、本次工具和授权候选。添加调用、填写参数、排列顺序，选择「提交桩回复」或「本次不行动」，再继续推进。查询可能产生后续窗口。严格回放禁止手动替换。
4. 在右栏切换角色和记录粒度，查看裁定、状态变化和收件人。回合结束后「从实测生成用例」，从轨迹添加断言，或在左栏按角色和决策点核对是否收到特定文字。保存文件并重新打开，「保存并回放」会再次实际运行。要核对同版本的两次执行，请点「对比重放」。改过输入或断言后，先运行新版本再比对。
5. 只有没有在途工作的静止点可以保存快照或分叉。轨迹与报告单独下载，可能含作者视角和其他角色的私密资料，公开前请审阅。

切换左侧标准用例会保留正在运行的实例。右栏「实测」给出产生证据的用例、文件名和路径。即使两份文件内容相同，或仅改了一条断言，也要用「保存并回放」取得当前版本的结果。若外部 Agent 已更新文件，先核对差异，再从「文件与启动信息」重读或将本地修改另存。

### 怎样对应工作台与 Agent 的同一次执行

- 先核对实例、用例文件和路径，再比对 `trace.entries[].index`。右侧「世界帧历史」按执行顺序显示每条记录，按步骤和分支分组，每页最多 32 条。换页只换列表。进入下一页时，「续」表示前一组还没结束。
- 点击放大镜，输入 `#` 加记录号，例如 `#47`。回车找下一条，Shift + 回车找上一条。跨页查找限于当前步骤和类型筛选，可搜步骤标识、标题、所列摘要、裁定的操作标识或已变化的状态键。完整请求需在详情或角色收件记录里查阅。公开发言取自已提交事件，角色旁白不代表规则裁定。
- 记录号、世界帧号、事件序号分别计数。选中一次提交，在详情查看事件范围、状态前后值和裁定。一次提交可以记录多个事件。一次决策可能只读数据，也可能关联多次提交。工具的调用次序、回填次序和所关联的帧各自取自实际证据。提交前看到的是准备好的请求和候选。
- 点击记录或用上下方向键阅读。翻旧页时「正在回看」与「当前停点」可以不同。点正在回看的编号可在本页重新定位，翻到其他页时用底部「定位」。按步骤限制范围后，「本步末条」保留筛选，「全程最新」解除筛选并跟随实例。以上操作都不向 Host 提交行动。
- 先「定位首个失败」或「定位缺失证据」，再展开「关联断言」核对期望、实测、证据编号与原始路径。多条记录共同支撑同一个断言时，仅在报告中算一次。拒绝也可能是期望结果。诊断附近最后一笔提交只能证明已写入的位置。
- 在作者视角的活动提交详情中展开「玩家菜单」。提交前只认上一回合结束时与本帧起始序号一致的记录，提交后只认本步在提交序号上的记录。两处都要求玩家有唯一且完整的 `player-ui` 菜单。缺少菜单时查玩家实际投递，不按下标反推操作标识。选择结果看本帧裁定。
- 「知识投递」从当前实例、实测路径和步骤的报告中定位待核对的条目。可切换条目，再逐个核对真实请求。修改右侧预期只影响准备添加的断言。没有普通请求时无法判断实际投递。
- 「载入起点」「保存并回放」「对比重放」都会在用例已修改时先保存，未修改时不重写用例文件。
- 「回放中」统计已验证的项目。若出现未使用的桩回复，按实例与路径定位 `report.routes[].unused`，连同 `step.branch`、`step.stepId` 和整个 `at` 一起核对。点击提示中的回看按钮检查这一步的真实请求。后续步骤里激活编号相同的请求不能替代这条回复。该提示本身不新增世界帧或决策。
- 选择角色的「实际收到」，按「收件步骤」和「收件来源」查看本人的投递。角色筛选限于观察区。左侧仍在编辑测试，现场控制仍用于作者提交桩回复。只核对某次请求时，按角色、步骤、激活、窗口和尝试匹配。查不到请求时，不能用空列表证明角色没收到线索。使用「跨角色保留筛选」可保留来源，并在新角色确有投递的情况下保留同一步。角色重名时核对标识。`test-author` 是协议的作者视角标识，与其冲突的角色无法单独切换收件视角。
- 收件高亮只在所示文本中定位首处匹配。`received` 检查实际投递里的字符串值。玩家界面显示的外层字段名或格式化缩进不会单独命中。`request` 还会检查实际消息原文、已解出的决策内容、观察、工具与响应定义，参数名也能命中。最终以该次回放的 `checks[].actual` 和状态为准。
- 在小屏幕上可「专注调试」，用「用例」「推进与回复」「历史」定位。详情在列表下方时可点「详情」。点「还原布局」恢复导航。上下文提示也可用键盘焦点阅读，按 Esc 先关闭提示。

### 如何核对录制范围

- 在静止点生成用例时，只复制已完成的回合。尚未运行的步骤仍在原用例中。若实例已失败或终止，先下载轨迹，检查最后的提交位置。此时不能把已提交的前半段直接录成完整成功用例。
- 右侧轨迹可以独立查看。要从轨迹添加断言或编辑对应回复，打开原文件的同一版本，或直接从当前实测生成新用例。换文件、改动输入或切换到其他实例后，先执行「保存并回放」。分叉录制会把已走过的路径整理成一条新的主线，原文件的其他分支仍保留。
- 快照保留角色的工具连接设置。普通决策不能临时切换连接。若某次活动只允许单次决策，请读取这次 `tools.request.protocol` 的实际值，原连接会在普通决策中继续使用。反思的「决策后」暂停点已结束本次反思裁定。是否采纳仍以实际的习惯或认知提交记录为准。

- 要把另一种结局保存在同一份文件里，先在中途保存快照，走完主线后生成并保存标准用例，再恢复到新实例。走完另一条路径，点「把续录加入当前用例为分支」。给新增步骤加上结果断言，保存后分别回放两个结局。系统会核对开局和快照前的输入、桩回复。前缀不同或没有新的完整回合时不会覆盖原稿。若要保留一条独立的线性路径，使用「从实测生成用例」。
- 在已提交帧中展开移动或交接，点「断言移动起点和终点」或「断言物品移交」。核对角色、物品、来源和去向。系统针对该帧统计相同事件，只写稳定选择条件。改动行动后，检查原帧序是否仍合适。
- 「断言该角色已收到原文」要求实际观察与收件人、原文、本步和提交位置匹配。回放检查本步截至该帧是否收到该段文字。要证明之前没收到，还需在更早的边界加反向检查。要证明某次模型请求携带线索，另查那个角色的请求与知识条目。
- 右栏「定位首个失败」指向具体步骤。事件断言选择「仅指定的世界帧」时，帧序从本步的第 1 帧重新计数。增加角色行动可能改变这个序号。要检查整步出现一次，在核实轨迹后选「本步全部帧」。这不会自动更改必达停点或事件筛选。
- 「上个完整回合」仅显示玩家界面在收尾时投递的地点与活动。回合中途请看正在检查的世界帧。下载报告与轨迹、保存用例后，可在顶部关闭不再需要的实例，给后续回放腾出空间。

### 修改回复与恢复现场

- 调试服务仍运行时，重新打开同一工程并在「切换测试实例」核对名称、事件序号与修订。先刷新确认对方推进到哪里，避免重复提交。服务关闭后实例失效。保存作品只保留已写入工程的内容。使用「从实测生成用例」后还要保存标准文件，再打开严格回放验证。
- 玩家输入和角色回复在提交前只保留在当前表单。要换实例，先提交或显式放弃。另一端已经推进或关闭实例时，刷新前会请你确认是否放弃尚未提交的输入。取消会保留原表单并停用提交。复制需要保留的内容后再刷新。编辑角色答复时选中移动候选只代表提议，请在轨迹中核实实际位置变化。
- 改写作品后点「刷新实例」。旧录制仍对应启动时的作品。版本不一致时，右侧按稳定标识展示，不用新知识库解释旧投递。要在新版上检查原流程，先保存副本，再核对绑定和引用并重放。保留旧构建用于原版复核。
- 固定参与者缺席时，活动暂不参与自动选择。分别测试先到、会合和离场，核对本次已提交的移动、活动启动、通知受众及未满足条件。不要从缺少活动启动事件直接推断整轮成功。

- 修改「参数原文」或「断言原文」后，用相应的应用按钮确认，或还原单个输入框。重复键、负零和不安全的整数会被拒绝。要验证规则拒绝，只需按原协议提交能够表示但规则不允许的参数。
- 修改用例中已录制的角色回复时，先点「应用到用例」再保存。如有未应用的内容，选择「定位未应用的修改」展开对应表单。「还原本条回复」仅放弃该回复的本次编辑。
- 在同一个待答窗口点击「刷新实例」会保留已填写的调用。其他客户端已先行提交时，点「重新获取当前请求」，核对实际结果。请求已经结束时不会把旧回复发给下一次决策。切换工程、关闭页面或切到其他实例前，请先完成本次操作。尚未提交的表单不会写入快照。

## 同机连接

用目标程序的帮助核对支持范围。源码工作区可用 `node --import tsx apps/host/src/cli/worldpack.ts` 替代下列 `worldpack`。有已批准的插件时，将 `--plugins <settings.json>` 放在 `debug serve` 或工程能力命令最后。

```sh
worldpack debug --help
worldpack debug schema
worldpack debug schema scenario
worldpack debug schema service
worldpack debug schema trace
worldpack editor capabilities ./my-world
worldpack editor records ./my-world
worldpack editor tests-book ./my-world
worldpack debug serve --service harbor --project ./my-world --access edit --editor
```

最后一条命令持续运行，返回本机工作台入口。含令牌的地址只给当前操作者使用。若工作台已打开，可以从「与本机 Agent 共用实例」启用连接，将服务名提供给同机客户端。操作同一实例须复用这个服务名及原句柄，另起进程会创建新的实例集合。

`read` 允许读取，`operate` 增加测试操作，`edit` 再增加用例写入。只读连接也能读作者视角和角色的完整请求。仅授权受信任的本机使用者，完成后断开连接。服务超时或关闭后旧连接失效。

`observe` 选定角色后，投递记录、`status.actors` 和 `status.pending` 都限定到这个角色。句柄、步号、冻结状态和进度仍描述同一个测试实例。`diff` 只开放给 `test-author` 视角。角色观察用于核实投递，不能向不受信的角色进程交出作者服务连接。

另开终端，用一行一个完整的 UTF-8 JSON 对象发送请求。可以连续发送，按行读取应答。

```sh
printf '%s\n' '{"apiVersion":"perspectra/debug/v1","requestId":"lookup-1","method":"describe","params":{}}' | worldpack debug request --service harbor --json
```

应答带 `requestId`、`method` 和 `ok`。成功读 `result`。失败读 `error.layer / code / pointer / message / retryable` 以及可用的 `hint`、`current`。先查 `describe` 的方法、现场推进与回看范围、限额、工程及已打开的实例。下表列出常用参数，完整约束取自目标版本的 Schema。

| 方法 | 参数与结果 |
| --- | --- |
| `describe`、`schema` | 前者传空对象，后者传 `reference`，值为下文三个 URN 之一。 |
| `case.get` | `ref={projectId,caseId}`。文件名为 `creator-tests/<caseId>.json`。ID 不含路径与扩展名。返回 `base`、模式与解析结果。 |
| `case.validate`、`case.put` | 都传 `ref,scenario`。校验另传 `mode` 为 `syntax` 或 `resolve`，后者检查当前发布内容和引用。校验时 `scenario` 也接受原始 JSON 字符串，可发现重复键和会被错误舍入的数值。写入时传通过校验的对象。写入另传 `base`，新建为 `null`，修改用最后读到的原值。 |
| `create` | 文件启动传 `ref,base,route,policy`。主线用 `main`。策略为 `strict` 或 `interactive`。也可传 `projectId,pack,start,determinism,budget,title,policy` 直接创建交互录制。返回状态。 |
| `read`、`freeze` | 读传 `handle`，冻结传 `expected`。返回状态。`freezing` 仍在等待在途工作，`frozen:true` 表示已停住，`drained:true` 表示没有未完成的回合工作。严格执行还要检查 `nextStepId`，有值时仍有后续步骤。 |
| `options`、`tools` | 传 `handle,actorId`。玩家用 `options` 取 `candidates`。只有本次 `canWait` 为真才提供静观，旧服务未返回此字段时请先核对当时的玩家界面。角色用 `tools` 并附 `pointRef`，读取 `request` 中的协议、参数、同场角色、候选、上下文和剩余额度。 |
| `submit` | `expected,proposal`。玩家传 `{kind:"player",id,input}`。角色传 `{kind:"stub",pending,reply}`，照用当前完整的 `pending`。只排入提议，用 `advance` 继续。返回 `status`。 |
| `advance` | `expected,to`。目标为 `{unit:"frame"}`、`{unit:"decision",edge:"before"}`、`{unit:"decision",edge:"after",actorId}` 或 `{unit:"round"}`。决策目标可省略角色过滤。读 `status,stopped,observed,committed,diagnostics`。若为 `needs-input`，先逐个提交待答窗口，再推进。 |
| `observe`、`diff` | 传 `handle,perspective`。视角取 `test-author` 或角色 ID。观察另传 `after,limit`，从 0 开始，若有 `more` 则按 `cursor` 续读。差异另传 `afterFrame,throughFrame`。 |
| `record` | `handle,route`。回合结束后取 `draft`。这是一条尚未写文件的线性路径。追加期望再用 `case.put`。保留原有多分支文件。 |
| `result` | `handle`，可带 `step={branch,stepId}` 或 `includeTrace:true`。返回当前 `status,report` 与可选的 `trace`。 |
| `snapshot.save`、`snapshot.load`、`fork` | 传 `expected`。静止点保存传 `id`，取 `snapshot`。恢复传原 `snapshot`。分叉传新 `route` 和可选快照。恢复或分叉返回新实例状态，原实例保留。 |
| `replay` | `expected,ref,base,route`，可带原实例的 `compareTrace`，值取完整轨迹的 `normalizedDigest`。生成新严格实例，仍须推进并读结果。成功受理也会更新源实例的修订号。若要继续操作源实例，先对原句柄调用 `read` 取回新的 `handle`。仅同一起点和路径可以直接比较。若 `trace.fromSnapshot` 存在，运行记录从该快照之后开始。先从头执行录制的完整用例，再对比相同范围的两次结果。 |
| `stop` | `expected`。终止此实例。服务同时最多保留八个实例。 |

读取 `advance` 时先看暂停原因。若 `stopped` 为 `boundary`，即使 `status.state` 是 `frozen`，也可以用返回的最新 `status.handle` 继续推进。只有 `drained` 为真且没有 `nextStepId` 时，严格路径才可能已全部执行。最后核对 `result.report.status`。遇到 `budget`、`failed` 或并发冲突，请先查看诊断，避免反复推进同一步。只有轨迹完整且带 `normalizedDigest` 时，才适合传给 `replay.compareTrace`。

帧序号在每一输入步骤重新从 1 计数。`budget.branches` 至少覆盖文件列出的所有分支。直接创建非主线实例消耗一次分支额度。批跑中实际提交后才发现轨迹超额时，报告保留已执行的步骤，其余分支列为 `not-run`。

写操作用最新状态的完整 `handle` 作为 `expected`，其中包括实例、分支、世代、修订和世界头。只改了管理状态也会变化。同客户端在同一服务世代重试相同写入时，复用相同 `requestId` 和内容。新命令另取 ID。遇到 `STALE_SESSION` 或结果不确定，先读实例和轨迹，不自动重交。遇到 `FILE_CONFLICT` 重新读取并比较版本，保留原稿。

## 从空白文件开始

同一协议可用 CLI 导出，也可通过 `@perspectra/sdk/debug` 的 `debugSchemas` 读取。三个 JSON Schema 使用 Draft 2020-12。按各自 `$id` 全部注册后校验，跨文件引用使用 URN。

- `urn:perspectra:scenario:v1` 描述旧剧本与 `perspectra/scenario/v1` 文件。
- `urn:perspectra:debug:v1` 描述命令和应答。
- `urn:perspectra:trace:v1` 描述单次 `perspectra/trace/v1` 和 `perspectra/report/v1`。

下例是一个 Node 客户端，在允许静观的公开集市包 `status-market` 副本上新建 `creator-tests/first-look.json`。先按上文开启服务，并将 `worldpack` 所在的目录加入 PATH。已存在同名文件时会停止。

```js
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
function ask(method, params) {
  const request = {apiVersion: 'perspectra/debug/v1', requestId: randomUUID(), method, params}
  const call = spawnSync('worldpack', ['debug','request','--service','harbor','--json'], {
    input: JSON.stringify(request) + '\n', encoding: 'utf8', maxBuffer: 32 * 1024 * 1024
  })
  if (call.status !== 0) throw new Error(call.stderr || 'CLI unavailable')
  const answer = JSON.parse(call.stdout)
  if (!answer.ok) throw new Error(JSON.stringify(answer.error))
  return answer.result
}
const {project} = ask('describe', {})
const ref = {projectId: project.projectId, caseId: 'first-look'}
const scenario = {
  schemaVersion: 'perspectra/scenario/v1', title: '静观时的事务',
  pack: project.pack, start: {}, unmatched: 'abstain',
  budget: {rounds: 4, frames: 64, decisions: 40, toolCalls: 30, virtualMs: 10000, branches: 1, traceBytes: 4000000},
  determinism: {
    profile: 'recorded', generator: 'splitmix64/v1', seed: '0000000000000042',
    clock: {mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1}
  },
  steps: [{id: 'look', wait: true, expect: {evidence: [{kind: 'frames', count: 1}]}}]
}
const validation = ask('case.validate', {ref,scenario,mode:'resolve'})
if (!validation.valid) throw new Error(JSON.stringify(validation.diagnostics))
const {base} = ask('case.put', {ref,base:null,scenario})
let state = ask('create', {ref,base,route:'main',policy:'strict'})
try {
  do {
    const r = ask('advance', {expected:state.handle,to:{unit:'frame'}})
    state = r.status
    console.log(r.committed, r.stopped, r.diagnostics)
    if (['needs-input','budget','frozen','failed','ended','conflict'].includes(r.stopped)) break
  } while ((!state.drained || state.nextStepId) && state.state !== 'failed')
  console.log(JSON.stringify(ask('result', {handle:state.handle}).report))
} finally {
  ask('stop', {expected:state.handle})
}
```

静观要求作品提供回合状态且没有前台活动。调查包 `investigation` 的初始场景不允许静观，可以改用发言或读取 `options` 后选择操作。示例断言集市开局静观只有一笔提交。若触发活动、事件或角色行动，实际帧数可能不同。请检查原因再决定期望值。断言不成立时报告会标记失败。

### 输入与回复

- 以当前 `project.pack` 为准，包含包版本、发布摘要、引擎与插件身份。先核实差异再重新绑定。空的 `start` 使用正常开局。也能指定开局状态、场景、跳过的自动活动或同机测试快照。跨机器分享优先从公开开局重建。
- 玩家 `input` 可以是 `{say:"…"}`、`{wait:true}`，也可以复制 `options.candidates[i].selector`。普通与绑定操作填 `arguments`，活动控制填 `parameters`。按 `argumentSchema` 填写，固定参数保留在 `select.fixed` 里。操作版本、目标类别、活动入口、阶段和开启步骤可消除歧义。失效时重新读菜单。
- 提供方可以用业务字段 `choice` 区分同一操作的多种选项，例如 `"select":{"version":1,"fixed":{"choice":"B"}}`。复制 `selector` 时保留它。外层候选的临时编号 `choice` 只供当次模型调用使用。重放若找不到唯一候选，检查 `NO_CANDIDATE` 或 `AMBIGUOUS_CANDIDATE`。
- 角色决策点 `at` 由 `actorId,activation,window,attempt` 定位，序号从 1 开始，按步骤和角色计。查询后续是新窗口，格式修复是同窗口的新尝试。步骤的 `decisions` 保存 `{at,reply}`。严格模式未命中按文件 `unmatched` 处理，交互模式先暂停。用 `fail` 可捕获意外唤醒。
- 回复的 `protocol` 取本次 `request.protocol`。不行动用 `{protocol,abstain:true}`。行动用 `{protocol,calls:[…]}`。调用次序与提议次序一致。按 `tools` 或批次封装下的 `members` 的 `proposal` 填 `{kind:"query",name,arguments}` 或 `{kind:"tool",name,arguments}`。候选型工具只允许 `{kind:"move",locationId}` 或 `{kind:"operation",...selector,arguments}`。单项窗口只提交一项。查询无直接写入，之后再查实际请求和回执。
- 文件中不写本次的 `pointRef`、调用号、候选序号、临时活动实例号、绑定令牌和访问凭据。分支为 `{id,after,steps}`，从指定主线步骤之后运行替代路径。步骤的 `stops` 用于核对到达指定观察点，批跑会继续。现场停在哪里由请求的 `to` 决定。

### 判定边界

- `expect.evidence` 可检查 `rule`、`event`、`frames`、`atomic`、`call`、`failure`、`state`、`received`、`knowledge` 和 `request`。保留旧版 `expect` 的兼容项。世界、角色、活动状态分别用结构化 `ref`。活动局部量用开启步骤与次数定位。
- `event.match` 选取事件明细的顶层字段。例如 `{"actorId":"character:cheng"}` 允许事件还含有其他字段。每个选中字段的值都要完整相等，嵌套对象须包含该对象的全部字段，数组还要匹配顺序。稳定的业务裁定优先用 `rule`，不把活动实例号写进用例。
- `received` 的 `player-ui` 来源核对本步玩家投影，包括面板、控件、可见操作、场景及新增消息。投影不完整时，肯定与否定检查都会报告证据不足。界面投递只证明 Host 给客户端的数据，实际排版仍需浏览器验证。`request` 可核对决策和反思请求中含引号、换行的原文，也核对实际工具名、说明、参数结构和反思回复 Schema 中的文字，包括参数名。作者专用选项标签不算角色接收。
- 角色收件视角的「实际工具参数与反思输入」来自同一次模型请求。用 CLI 复核时，先按角色用 `observe` 查投递，再由测试作者用 `result` 加 `includeTrace:true`，按 `step`、`at` 和 `asOfWorldSeq` 精确关联到 `trace.decisions[].prepared`。核对 `tools` 的名字、说明、参数，以及 `observations` 和 `responseSchema`。`proposal`、`candidates` 和调试器的习惯版本清单仅供作者参考。
- 检查个人状态可使用 `{"kind":"state","ref":{"scope":"character","key":"pass","holderId":"character:player"},"as":"character:player","at":"after","equals":0}`。持有人与读取视角是两个独立选择。`"as":"truth"` 核对实际值，换成具体角色则只查它在指定位置已知的值。由日常交互初始化的个人状态需通过实际操作改变，不能写进 `start.status`。
- `event` 不写 `at` 时统计本步全部提交。写 `{"unit":"frame","ordinal":2}` 时只统计该步第 2 帧，指定决策边界时累计至该决策位置。若没有到达指定边界，即使期望次数为 0 也不能算通过。
- 检查剧情泄露时，用 `request` 在同地两名角色的真实窗口各查一次。进入阶段前两人均不得看到特定线索，进入后只允许指定角色看到。没有请求不能证明没有看到。`authorized` 是授权视图，`observation` 是观察记录，`message` 是消息，`player-ui` 是回合收尾时的玩家投影，无法证明某个像素实际可见。
- 故意拒绝时使用 `intent:"negative"`。文件把 `kind:"failure"` 写入 `expect.evidence`，交互提议提供 `expectedFailure`。填准失败层、代码和允许的副作用，必要时用 `subject` 指向具体窗口及调用。不会为反例赋予额外权限。
- 两次查询作为一批提交时，如果整次回复在协议检查中被拒，使用 `subject: {at}` 配合 `tool-protocol` 和 `INVALID_OUTPUT`。协议没有逐项回执，指定第几个调用致错会报告证据不足。要精确核验其中一项，请单独发出该调用。录制会把反例绑定到对应窗口，同回合的正常反思仍按原要求校验。
- 负例可能进入正式裁定。以允许重发 0 至 2 次的普通光报操作为例，`repeats:3` 在普通输入时被本轮菜单拦下，诊断为 `proposal / ARGUMENTS_INVALID`，没有新帧。明确指定负例后，同一个合法候选上的越界参数会交给 Core，实测产生一帧拒绝。此例应检查 `{"kind":"failure","layer":"adjudication","code":"GAMEPLAY_ARGUMENTS_INVALID","effect":"recorded-rejection"}`，另查 `frames=1` 和电量前后不变。没有候选、覆盖固定参数、活动启动参数无效时，负例仍可能在更早的层级停止。请用实际响应确定期望。
- 通过 `describe.failureEffects` 或公开 Schema 的 `$defs.expectedFailure.x-runnerEffects` 获取可实测的组合。玩家可核验候选、参数、裁定和结算拒绝。角色回复可检查工具协议拒绝 `INVALID_OUTPUT` 或已写入的正式裁定。多项调用请指定从 1 开始的 `subject.call`，并用相同的 `subject.at` 指定窗口。此时无帧或无业务变化只针对该次调用，不涵盖同一步较早已提交的输入。需要整步零帧时另加 `{"kind":"frames","count":0}`。插件异常、预算中断、快照错误及 `prefix-only` 目前保留为协议词汇，校验返回 `UNSUPPORTED_FAILURE`，不会把崩溃算作测试通过。
- 打开快照起步的文件时，活动引用仍用原路径上真实的 `openedAt` 和 `occurrence`。缺少本地快照时可以查看或编辑原文，解析与执行须核对快照中的开启记录。新步骤不能重用前缀步骤名。活动状态的 `shared`、`private`、`internal` 分别读取对应区域的 `variables`，不能把展示文本或任意脚本字段当作状态变量。对于脚本自有的值守簿等内容，可用 `event.match` 核对 `activity.updated` 的稳定业务字段，再用 `received` 分别检查操作者收到和旁人未收到的文字。
- 同一步内玩家和角色的拒绝分开判定。交互式 `submit` 中，单次调用的角色回复会自动补入当前窗口和调用序号。多次调用须明确指向本次回复中的一项。序号越界或目标不明时保留原窗口，可修正后重交。玩家的裁定拒绝断言省略 `subject`，角色的裁定拒绝应提供实际 `subject.at`，多项调用还要提供 `subject.call`。未能关联调用的角色裁定可以用含角色、操作和版本的 `rule` 检查。
- `passed` 要求有实际断言且通过。每条替代路径在分叉后也应有自己的结果断言。只有共享前缀断言或停点时，该分支返回 `insufficient` 和 `MISSING_ROUTE_ASSERTION`。`not-run` 表示没有执行，`insufficient` 可能源于未用桩、证据不足、未走完或没有断言。`failed` 时，在 `report.diagnostics` 查找 `ASSERTION_FAILED`，按 `step` 和 `pointer` 定位该路径的首条失败断言。实际执行中的预期拒绝也会出现在诊断中，不能只读第一条。其余检查在 `report.routes[].checks`。失败类型或次数不符时，查看 `actual.value.observed` 的来源、层级、代码和可核实的副作用。缺少 `effects` 表示依据不足。核实报告的 `spent` 以及完整轨迹的 `normalizedDigest`。
- `policy: "strict"` 按文件匹配桩回复，不能手动覆盖。`determinism.profile` 描述的是可复现性，当前可执行值为 `"recorded"`。使用 `"strict"` 的原文件可读取、保存、做语法检查，解析引用和运行会报告 `UNSUPPORTED_DETERMINISM`，请按实际环境确认后显式改选。
- Host 正常用完角色行动名额可以结束回合。测试文件的总预算独立计量，超过预算会中止。若结算插件失败，检查 `HOST_CYCLE_FAILED` 对应步骤和 `committedThroughSeq`，已经提交的玩家输入仍可能有效。
- 玩家直接操作抛出的意外插件异常会给出 `HOST_PLUGIN_FAULT`，显式声明并匹配的 `expect.fault` 仍是可通过的回归。作者诊断标记该步骤实际出现的插件、操作和可核实的关联角色。它不会把脚本异常原文转交给角色，多个报点也无法独立证明因果或发生次数。
- 已提交世界帧的失败步骤计入报告 `executed`，不代表结算完成。查看 `committedThroughSeq` 与轨迹内的提交，保留未完成执行的证据。工具批次缺回执时，`cancelled` 只说明应答中断，已提交事务仍有效。可以下载报告和轨迹，未完整结束的步骤不能录成通过的用例。
- 隔离桩的工具回执时间戳取本实例的虚拟时钟。它会出现在同次角色决策的后续请求中，比较时保留。数据库租约和外部进程保护仍用真实时间。实际轨迹保留每次新分配的 ID，规范化比较会按关联关系对齐临时标识。用例标题或引擎版本变化后，须核对差异，在各自版本下重新生成对照摘要。
- 内置调度器用测试种子打破同优先级的平局，每次抽样留在轨迹里。等待人工回复期间，回合总时限、调度时限和本次角色时限暂停计时，外部终止仍然生效。无法保证第三方自行读取的系统时间、网络或插件随机值完全可复现。同一用例比较必须核对实际轨迹。报告与轨迹单独保存，用例只保存稳定输入与期望。
- 无版本旧剧本仍可使用原推演入口，迁入 v1 时请保留原文件。未知版本与未知字段保持原稿并报告。用例在创作工程中，交付验收请使用「导出验收套件」和 `worldpack accept`，玩家发布内容与测试资产分别交付。
### 知识投递的正反检查

在知识库的「投放对照试玩」中，用同一句玩家发言检查两个独立开局。勾选应收到的读者，取消勾选应收不到的读者。A、B 使用同一种子，分别保存为新的标准用例，保存后要在世界帧中回放验证。只有一个普通请求且证据完整的角色才能由这里自动定位。未发起请求、缺少知识条目清单、同一角色有多个窗口时，不自动生成该角色的断言。

验证同一世界内的阶段变化，请逐步推进，在阶段前、后各让两名角色真实发起一次请求。两步都检查双方，除应知者在第二步收到以外，另外三个窗口都应未收到。完成录制后点「从实测生成用例」，在右栏「回看步骤」定位第一步。展开「知识投递」，选择条目并逐个确认预期，点「加入本步投递断言」。切到第二步重复检查。左侧「步骤与分支」和右侧记录会一起定位。最后「保存并回放」，四次真实请求各有一条检查。普通 `request` 检查整份请求中的文字片段，角色听到一句对白也可能匹配。核对具体条目的投递，在相应步骤的 `expect.evidence` 使用以下形式。

```json
{
  "kind": "knowledge",
  "at": {"actorId": "character:companion", "activation": 1, "window": 1, "attempt": 1},
  "documentId": "document:notice",
  "present": false
}
```

替换成当前包的角色、条目和实际普通决策窗口。检查只认该角色当次请求的结构化知识清单。作者端可读 `prepared.knowledgeDocumentIds`，该字段由 Host 从同一请求的正文提取。缺少字段表示无法据此裁定，空数组表示已核实清单为空。清单为空才代表其中没有任何条目。缺请求、内容不可读或无法唯一识别时会返回 `insufficient`，即使期望未收到也不会通过。条目正文由绑定的包版本固定。另用原文检查可发现其他渠道的泄露。此检查不推断角色是否理解或记住了内容。

## 角色行为树

用「角色与认知 → 角色行为树」给个别 NPC 选择策略。作品需要官方角色循环。CLI 可用 `worldpack editor actor-tree <pack>` 查阅同一份字段、候选和当前配置。用 `actor-tree-enable` 创建空配置，`actor-tree-save` 接收当前 `file`、上次读取的 `base` 与新 `config`。启用会在包清单中登记 `official-actor-tree` 和配置资产。没有启用的包保持原行为。

以 `node examples/gameplay/build-field-study.mjs <新目录>` 生成的公开包为例，可使用这份配置。

```json
{
  "characters": [{
    "characterId": "character:cheng",
    "branches": [
      {"atLocation":"location:library","action":{"kind":"move","locationId":"location:start"}},
      {"context":"activity","action":{"kind":"operation","definitionId":"investigation:search","version":1}},
      {"context":"ordinary","action":{"kind":"operation","definitionId":"investigation:search","version":1}}
    ],
    "fallback": "abstain"
  }]
}
```

1. 用「角色自主机会」、对话或活动给角色一次实际决策机会。树本身不安排出场。每个分支按顺序检查所填条件，地点 `atLocation` 与同场角色 `withCharacter` 都要满足。选择器只读自己当时的场景和可用菜单，不读其他角色的记忆。
2. 操作来源 `context` 可取 `any`、`ordinary`、`activity`。移动使用可用目的地。操作需精确匹配一个已获准的候选，所需参数都要由候选提供。可用 `targetId` 限定静态目标。找不到、存在歧义或还需填参时继续下一分支。向 Core 提交后即结束本次选择，包括动作被拒绝的情况。
3. 所有分支都未命中时，`model` 交回原角色决策，`abstain` 结束本次机会。工作台的「测试 → 世界帧调试器」可按「只看角色行为树」查看选择和跳过原因。记录中的 `branch` 从零开始，后备策略使用分支总数。这里没有模型调用，操作是否生效需检查对应世界帧与规则回执。
4. 树包含根优先选择器、各分支的条件序列和单个动作叶节点。不能自行发放权限、修改事实、指定台词或增加唤醒次数。角色的学习习惯与前台活动图有独立生命周期。自定义角色循环与该树同时启用时会报冲突。

行为树的操作下拉框只列出勾选「允许 NPC」的日常交互。可用「核对日常交互」修改并保存。取消勾选后，旧树保留原引用，玩家的操作定义也保留。插件和手写脚本列出静态定义，最终以该角色当时获得的候选及世界裁定为准。

在「角色行为树」和「角色自主机会」之间切换时，先确认页面显示的关联角色。已有配置会定位到该角色，未配置时需显式添加。自主角色可以发言或移动而不勾选交互。移动时起点和终点均需在可活动地点中。未设置对象限制时还要遵守操作本身的授权。勾选了对象限制却不选择任何对象时，角色无法自主执行交互。

回合结束后展开「本步角色行为树」，选一行并点「加入本步行为树断言」。也可在用例的「添加断言」里选择「行为树分支」。界面从第 1 个分支开始数。外部程序写入 `expect.evidence` 时，`branch` 与本步 `trace.entries` 的 `tree` 记录相同，从 0 开始。两条分支可以移动到同一个地点，单看位置无法分辨哪条被选中。以下用例片段要求同一角色跳过第一个分支一次，第二个分支有一次已接受的提交。

```json
[
  { "kind": "tree", "actorId": "character:friend", "branch": 0, "outcome": "skip", "count": 1 },
  { "kind": "tree", "actorId": "character:friend", "branch": 1, "outcome": "accepted", "count": 1 }
]
```

- 每项按本步、同一角色、分支下标和结果统计。次数 `count` 是正整数。验证跳过必须出现 `skip` 记录，角色没有出场不能证明跳过。多次激活时同一步内累计次数，两条独立断言不保证发生在同一次激活，也不校验先后顺序。
- `accepted` 和 `rejected` 分别表示动作提交获准和被拒。`model` 和 `abstain` 验证转回角色决策和本次不行动这两种后备选择，此时 `branch` 填分支总数。后备转交是否产生请求、角色最终做了什么需另加检查。
- 回放失败时从 `evidenceEntries` 定位轨迹，`actual.value.observed` 给出本步该角色的实际分支和结果。要确认最终生效的操作、状态变化或移动，请再断言 `rule`、`state` 或 `event`。习惯学习和执行仍用各自的 `event`。
- 未使用这类断言的 v1 文件无需修改。让外部 Agent 先用 `worldpack debug schema` 查看目标引擎的 `$defs.evidence` 是否接受 `kind: tree`。早期 v1 读取器会拒绝新项，不应删掉断言来绕过校验。

## 反思窗口和日常习惯

在作品的「角色与认知 → 反思与习惯」中配置触发器。测试页新建录制时可选反思模式，或在 v1 文件顶层及交互 `create` 参数中填 `mind`。省略时不额外发起反思。选 `reflect` 只记录草案，`move-habits` 只允许测试实例走已有的自动移动授权。该选择和包一起参与起点校验，快照恢复不得改变授权。正式存档和包不会因此开启自动执行。

角色有新的个人证据且达到触发条件时，`tools` 返回 `request.protocol="reflection"`、真实的 `context` 和 `responseSchema`。`observations` 是该角色本次可读的观察原文选项。用其中一句或能且只能匹配一条观察的片段作为 `evidenceContains`。只有内部编号、被截断或无法提取原文的记录不会作为选项。证据序号由运行时解析。普通决策和反思分别定位，避免把学习提议发到行动窗口。

例如，在公开的 `prototype-g1` 上为同行者设置两条对话触发，玩家依次说“第一条消息。”和“第二条消息。”。下面是第二步可以保存到 `decisions` 的一项。

```json
{
  "at": {"actorId":"character:companion","purpose":"reflection","activation":1,"window":1,"attempt":1},
  "reply": {
    "protocol":"reflection",
    "habit": {
      "habitId":"patrol","version":1,"summary":"空闲时去后室巡查。",
      "evidenceContains":"第二条消息",
      "trigger":{"period":24,"from":0,"until":24,"locationId":"location:front-room","maxPerCycle":1},
      "destination":"location:back-room"
    }
  }
}
```

要跳过本次更新可提交 `{"protocol":"reflection","abstain":true}`。若名称已存在，按 `habitVersions` 将版本加一，已撤销名称不可复用。调试器的反思提议范围限于单个移动习惯，不能据此提交其他认知修改、交互自动授权或任意模型原文。以实际 `character.mind-policy` 事件的 `op=upsert_habit`、`automatic=true` 判断是否学会自动习惯。点名角色时先核对没有移动，再静观一回合，检查 `op=habit_result`、`outcome=completed`、实际目的地和同一事务内的行动裁定。不要用学习成功代替移动成功。
