# Phase 0 主干基线与新世界一致性

2026-12-17，基于 `origin/main` 的 `1bb2bb46`，叠加观测提交 `f1032b28`。本次没有改调度、提交规则、Schema、提示词或缓存策略。测量目标是为相同负载下的后续对照保留参照值。

## 复现条件

Windows x64，Ryzen 7 5700X，Node 24.14.1，SQLite 3.51.2，pnpm 11.7.0。仓库根目录执行，计时用例单独运行，避开全仓并行测试。

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
corepack pnpm@11.7.0 vitest run tests/host/new-world-manifest.test.ts tests/host/tail-round.test.ts tests/scenarios/cross-scene-story-nodes.test.ts
corepack pnpm@11.7.0 vitest run tests/experiments/phase0-baseline.test.ts --reporter=verbose --disableConsoleIntercept --silent=false
```

[基准用例](../../../tests/experiments/phase0-baseline.test.ts)在系统临时目录创建 `prototype-g1`，关闭时清理。使用默认无长期记忆组合、串行调度、每次请求最多一次激活、固定问候模板和带轮次的单句回复。真实 Host、pi-ai、回环 HTTP/SSE 与文件 SQLite 全程运行。服务端仅在内存中解析请求，统计体积和检查诊断字段，只打印聚合数据。每次新建存档跑 60 回合，不预热，包含首回合，不计启动与关闭。分位数取升序第 ⌈n × p⌉ 项。

## 新世界与严格事件注册

[一致性回归](../../../tests/host/new-world-manifest.test.ts)覆盖 `prototype-g1`、`dynamic-scheduling`，2/2 通过。每包经 Host 创建、关闭、同目录重开，比较地址、头序号、tick、事件链头哈希、完整性报告和锁定的 Manifest v10。再以当前 head 分叉，比较子分支继承的 Manifest 与有效历史。

每包在 Genesis、父分支提交、子分支提交各注入一次未声明的 `phase0.undeclared@1`。Genesis 使用重新计算的合法哈希，提交遵守 tick +1，六次均命中 `assertManifestEvents()` 的指定拒绝原因。失败激活未占用子地址，失败提交未推进头，父子均通过 `verifyBranchIntegrity()`。此处直接分叉位于初始历史。已进行游戏的存档另由 [故事节点](../../../tests/scenarios/cross-scene-story-nodes.test.ts)和[末端重演](../../../tests/host/tail-round.test.ts)覆盖，包括恢复、候选隔离、重开与继续。没有旧存档兼容矩阵或副本迁移。

## 延迟与吞吐

| 观测点 | 样本数 | p50 (ms) | p95 (ms) | 计时范围 |
| --- | ---: | ---: | ---: | --- |
| 模型首 Token 的离线代理 | 60 | 1.601 | 5.893 | 客户端发起 fetch 到收到首个 SSE 数据块。模拟端一次发完，首帧含内容 |
| 完整决策 | 60 | 11.276 | 16.261 | 决策插件调用 next 至其返回，含请求准备、传输、组装与格式处理 |
| 玩家首个可见反馈的 Host 代理 | 60 | 179.826 | 201.334 | submit 至 playerFeed.publish 首次包含本轮 NPC 回复，排除输入回显 |
| 完整玩家回合 | 60 | 212.122 | 237.597 | submit 至 HostState 返回，包括回合管理与结算 |
| 单次 commitRound | 120 | 3.476 | 4.907 | WorldStore 方法入口至成功返回，含校验、哈希、编码、SQLite 事务和相关收尾 |

串行吞吐为 **4.59 回合/秒**，按 60 除以 submit 耗时总和计算。各行起点不同且相互嵌套，分位数不可相加减。当前 [Chat 适配器](../../../packages/providers/src/chat/provider.ts) 等待 `.streamSimple(...).result()`，没有逐 Token 发布到玩家界面。首块包含回环服务解析与估算开销，无法推断厂商生成首 Token 的速度。玩家反馈止于 Host 发布，未测 WebView 接收、排版和首帧绘制。commitRound 覆盖整个存储调用，未拆出纯 SQL、刷盘或多写者等待。

## 上下文与投影随回合的变化

体积按 UTF-8 计。context 取末条用户消息中重新序列化的角色上下文，完整请求含预设、工具定义与传输字段。两者均用 `estimateRequestTokens`（ASCII 字符数 / 3 加其他字符数，向上取整）。投影在真实决策的 `CharacterViewBuilder.readFieldsFromEvents` 入口计时，保留请求内前缀与增量优化。这里只测角色字段投影，不含整套上下文组装或舞台渲染。

| 采样回合 | context 字节 | 估算 Token | 请求字节 | 请求估算 Token | 投影窗口 | 次数 | p50 / p95 (ms) |
| ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| 1 | 5800 | 1934 | 16099 | 5367 | 1 | 2 | 0.070 / 0.116 |
| 10 | 12951 | 4317 | 24066 | 8022 | 2–10 | 18 | 0.049 / 0.104 |
| 20 | 14197 | 4733 | 25456 | 8486 | 11–20 | 20 | 0.034 / 0.097 |
| 30 | 14065 | 4689 | 25318 | 8440 | 21–30 | 20 | 0.028 / 0.097 |
| 40 | 13955 | 4652 | 25200 | 8400 | 31–40 | 20 | 0.047 / 0.131 |
| 50 | 14202 | 4734 | 25461 | 8487 | 41–50 | 20 | 0.025 / 0.088 |
| 60 | 14065 | 4689 | 25318 | 8440 | 51–60 | 20 | 0.041 / 0.091 |

第 60 回合上下文字节约为第 1 回合的 2.43 倍。第 20 至 60 回合的五个采样点在 13,955–14,202 字节间波动，投影窗口 p95 未呈持续增长。首窗口仅两次调用。固定短对白、无长期记忆、单角色激活限制了外推范围。

## 计量核对

60 次发送均从实际请求体核验未出现顶层诊断字段 `decisionId`。[已有回归](../../../packages/providers/src/chat/character-context-text.test.ts)另核验检查器保留关联 ID，作者嵌套同名字段保留。60 次角色决策、60 次发送、60 次 HTTP 尝试，额外格式发送 0/60，HTTP 重试 0/60。单周期 `state.debug.execution.usage` 实测样本如下。

```json
{
  "logicalDecisions": 1, "sends": 1,
  "observedHttpAttempts": 1, "observedHttpRetries": 0, "opaqueTransportCalls": 0,
  "usageReported": 1, "usageMissing": 0, "invalidUsageReports": 0,
  "inputTokens": 1000, "uncachedInputTokens": 150,
  "cacheReadTokens": 800, "cacheWriteTokens": 50,
  "outputTokens": 20, "totalTokens": 1020
}
```

- 角色循环开始一次 decide 计一次逻辑决策，含脚本或插件直接回应。意图解释与反思不会增加角色决策数。原 calls 继续服务预算。模型通道 send / dispatch 计发送，插件多次 next 和格式修复可增加发送。HTTP 仅统计可见尝试，Host 通过 onAttempt 逐次记账，onCall 不重复累加。Google 等不可观察的传输保留 opaque 口径。
- 定向用例中，格式修复为 1 次决策、2 次不透明发送，HTTP 和用量未知。429 后成功为 1 次发送、2 次 HTTP 尝试、1 次重试。不能将所有额外发送归因于无效输出。
- 模拟端固定上报输入 1000 = 未缓存 150 + 读 800 + 写 50。80% 为注入的读占比，与表中估算值来源独立。没有发起真实厂商调用，未测真实命中率、计费、模型重试分布、中文 RP 或自由文本语义一致性。未配置单价，不推算金额。
- pi-ai 会将 OpenAI 负未命中数截到零并重算总数。适配器先查可见原始帧，再查 SDK 数值。Core 按发送校验安全非负整数与输入拆分，异常整份排除，记入 invalidUsageReports 和 usageMissing，保留有效决策。显式零与缺报分开。不可观察的上游原始帧只能检查 SDK 返回值。

## 进入 Phase 1A / 1B 前需对齐的源码事实

1. **存储与外部执行**。[world-schema.ts](../../../packages/core/src/store/world-schema.ts) 当前为 v22，路线图所述 v21 已被 Tier 3 外部行动账本推进。Manifest 仍为 v10。复用 [external-action-ledger.ts](../../../packages/core/src/store/external-action-ledger.ts) 的 intent / queued / terminal、结算状态与隔离，以及 [world-events.ts](../../../apps/host/src/runtime/world-events.ts) 的回执与唤醒。外部写结果未知时禁止盲重发。MCP 已可经显式能力映射接入。
2. **1A 时间与写入顺序**。区分每次提交 +1 的存储 tick、playerRoundNumber 和 firstPackTimeCrossing。逻辑检查点及观察 T 前结算 ≤ T 的外部效果需覆盖 RoundCoordinator、CharacterTurn、executeWorldRound。当前 CharacterTurn 的 WeakMap 仅按 Store 实例串行。activity.onPublished 和 afterAction 可产生额外效果。保留单 Round 原子性与 Host 钩子顺序（嵌套返回 −25、状态 −20、世界事件 −15、自动进入 −12、节奏 −10）。[executeWorldRound](../../../packages/core/src/application/world-round-execution.ts) 在异步裁定前取得逻辑租约，带 fencing token 裁定并提交，最后释放。SQLite 写事务与该租约的持续范围不同。
3. **1B 来源撤权**。增量投影已按观察者索引，角色视图包含移除事件。[scheduler-round.ts](../../../packages/core/src/application/scheduler-round.ts) 的 observationsSince、wakeups 和刺激回读共用只查 upsert 的路径，另有 seen 与提名缓存。[authorized-sources.ts](../../../packages/core/src/memory/authorized-sources.ts) 同样按 upsert 读历史。复用 ContextSourceRef，在派发、迟到结果安装和提交前重新校验来源，覆盖状态、反思证据、记忆索引和已组装请求。保留已提交客观事实。本轮只核查源码，未实现撤权闭环。
4. **1B 代次与重演**。branch-administration 的退出维护和 quarantine 的隔离恢复已有 runtimeEpoch 增量。可写接管须与只读打开分开，联合校验实例、地址、分支、worldVersion 和代次。保留故事节点与尾部候选隔离，遵守 [assertSettled](../../../apps/host/src/tail-storage.ts) 的未完成输入、Round、关键投递和活跃租约检查。反思仍有固定 afterSeq + 2 假设，后续增加事件时需读取真实提交头。
5. **性能与接口**。保留主干的请求内事件前缀、冻结历史复用、增量字段与索引、大记录 zstd 压缩和逻辑哈希验证。基线不能当成冷全量重放或百人竞争数据。1A/1B 先在 Core 与 Host 内部对齐，不需要预先扩展 SDK 导出或世界包格式。若后续须向插件暴露时间或代次，另行确认。

## 分层验证记录

- `node scripts/check-host-boundaries.mjs`、`node scripts/docs/check-links.mjs`、`corepack pnpm@11.7.0 typecheck` 通过。12 个 TypeScript 改动文件通过 oxlint 和 Prettier，另用 `--ignore-path .gitignore` 纳入默认忽略的实验目录。
- `corepack pnpm@11.7.0 vitest run tests/host/p0-public-exports.test.ts` 通过 2/2。导出集合与快照未改动。另单跑计量、上下文、Manifest、插件重演、MCP、诊断和故事节点等 9 个文件，53/53 通过。
- 全仓回归需要另行安装独立示例依赖，执行 `npm ci --prefix examples/host-plugins/mcp-bridge --ignore-scripts --no-audit --no-fund`，并将 `HCW_HINDSIGHT_ONNX_DIR` 指向已准备的 E5 目录。首次跑到测试阶段时有 6 项 MCP 相关失败和 1 项 100 ms 脚本超时。补齐依赖、设置 `VITEST_MAX_WORKERS=9` 后执行 `corepack pnpm@11.7.0 check`，330 文件通过、7 文件跳过，2911 项通过、18 项跳过、0 失败。保留原始断言与超时，未将跳过项算作通过。60 回合实验独立执行，不计入上述全仓总数。
