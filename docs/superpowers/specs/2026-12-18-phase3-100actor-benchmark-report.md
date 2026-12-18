# Phase 3B 百人世界 SQLite 压测与生态回归

2026-12-18 · `feat/next-gen-mind-phase0` · 生产基线 `37840e17`。本次测量使用真实文件数据库和本机回环模型。时间均为毫秒，分位数取升序第 ⌈n × p⌉ 项。每个配置各执行一次，保留冷启动后的首轮样本，不把微小分位差解释为确定趋势。

## 复现

Windows 10.0.19045 x64，AMD Ryzen 7 5700X（8 核 16 线程），31.914 GiB RAM，Node v24.14.1 内置 SQLite 3.51.2，pnpm 11.7.0。使用工作树的锁定依赖。全仓回归另需固定的六项 E5 资产，本机从已有副本读取后在本工作树独立校验。

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
node scripts/setup-memory-assets.mjs
node --import tsx tests/experiments/phase3-100actor-bench.ts
```

[独立驱动](../../../tests/experiments/phase3-100actor-bench.ts)不在默认回归列表中。复测优化前结果时，在独立的 `37840e17` 检出中仅放入同一驱动，按上面命令运行。驱动将数据作为 JSON 行写到标准输出。结束时关闭服务和数据库，删除系统临时目录中的包及存档。没有修改原示例或读取玩家存档。

## 测量口径

- 扩展 `prototype-g1` v5 源包，保留 1 玩家和 2 名近场 NPC，另加 27、57、97 名远场 NPC。每人两个独立地点，以本人观察为授权来源安装两条习惯。每日 [22, 6) 外出，[10, 12) 返回。初始午夜属于第 0 周期，48 小时每人移动 5 次。24 时的外部到期回调检查首名远场角色的位置并写入一次观察。
- FullTick 和 CausalLOD 分别打开同一份已关闭初始档的副本。每段推进使用一次事件读缓存。FullTick 逐小时推进、处理到期效果、结算习惯，CausalLOD 从上个观测点推进到目标，通过占位查询追平。两者均检查在场者、空地点、指定角色是否缺席。总耗时含推进和这些探测，剔除建档、安装习惯、状态对比和完整性审计。
- 在 0、6、10、21、22、24、30、34、46、48 时比较完整有序事实、事务分组、逻辑时刻、所有角色位置和挂起记录。只去掉物理 tick 与时钟检查点事件，并按首次出现顺序一一映射事务、回合、动作、参与者及派生观察 ID。保留来源哈希、版本、动作结果和习惯回执。另对每库执行 `verifyBranchIntegrity`，核对所有回执均完成、午夜效果恰好一次。
- 包装真实 `WorldStore.commitRound`，要求每次返回 `committed`，计数与存储 tick 增量逐库核对。耗时包含方法内校验与事务。单独统计 `WriterLeaseService.acquire` 次数，租约读写不计入 `commitRound`。在申请处捕获计数后原样抛出错误，任何 `WORLDSTORE_BUSY` 都会使驱动失败。

## 多日等价性和 SQLite 成本

各组 10/10 个观测点（含终点）等价，基线与优化后均为 30/30。所有库完整性校验通过，忙冲突 0。下面的步骤、提交次数在两版间完全相同。加速比为同版 FullTick 总耗时除以 CausalLOD 总耗时。

| 人数 | 路径 | 步 | 提交 | 租约申请 前 → 后 | 总耗时 前 → 后 | 单次提交 p50 / p95 前 | 单次提交 p50 / p95 后 | LOD 加速 前 → 后 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 30 | FullTick | 49 | 183 | 2694 → 183 | 13918.815 → 3173.712 | 3.296 / 3.815 | 3.099 / 4.093 | |
| 30 | CausalLOD | 11 | 145 | 604 → 145 | 4079.025 → 2110.185 | 3.028 / 4.027 | 2.707 / 3.821 | 3.412× → 1.504× |
| 60 | FullTick | 49 | 333 | 5634 → 333 | 36932.153 → 7893.747 | 3.057 / 3.956 | 3.109 / 4.067 | |
| 60 | CausalLOD | 11 | 295 | 1264 → 295 | 11395.597 → 5713.691 | 2.988 / 3.884 | 3.057 / 4.166 | 3.241× → 1.382× |
| 100 | FullTick | 49 | 533 | 9554 → 533 | 77779.870 → 18509.659 | 3.168 / 4.132 | 3.146 / 4.277 | |
| 100 | CausalLOD | 11 | 495 | 2144 → 495 | 24522.860 → 13612.566 | 3.166 / 4.213 | 3.101 / 4.075 | 3.172× → 1.360× |

## 100 人同库并发与 50 回合玩家交互

[Host 组合](../../../tests/support/roleplay-runtime.ts)挂载真实 `WorldHostCore`。每轮最多激活一个近场角色，回环 HTTP 服务在随机端口返回带序号的固定 SSE 回复。服务收到请求时通知驱动，不等待后台写入就发送回复。每轮并发派发远场具化、同分支观察写入、占位与空地点探测，并对派发时的已提交前缀逐个读取 100 个角色视图。待玩家和后台任务均完成才开始下一轮。共 50 个请求、50 次可见回复、5000 次视图读取，485 次习惯移动均完成。

| 指标 | 样本数 | 基线 p50 / p95 | 优化后 p50 / p95 |
| --- | ---: | ---: | ---: |
| 玩家提交至 playerFeed 首次含本轮回复 | 50 | 267.381 / 636.576 | 264.704 / 365.029 |
| 玩家提交至 submit 返回 | 50 | 484.774 / 922.653 | 385.545 / 901.071 |
| commitRound | 685 | 3.273 / 5.357 | 3.409 / 5.791 |
| 同分支观察写入派发至获得写租约 | 50 | 1794.420 / 4002.623 | 233.995 / 2863.817 |

总写租约申请 10144 → 735，忙冲突 0 → 0。写者等待包含逻辑排队、前序任务、事件循环调度和申请本身，不能解释为 SQLite 锁等待。玩家可见时间取 Host 回调，未测屏幕绘制。单次投影为 `CharacterViewBuilder.readFieldsFromEvents`，共享一次读取的前缀，每行各 100 个角色。内存是本进程轮末快照，包含前面六次世界运行可能尚未回收的分配，未强制 GC。

| 回合 | 投影 p50 / p95 前 | 投影 p50 / p95 后 | RSS MiB 前 → 后 | heapUsed MiB 前 → 后 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 0.013 / 0.028 | 0.012 / 0.027 | 365.590 → 359.727 | 121.626 → 143.135 |
| 10 | 0.012 / 0.016 | 0.011 / 0.013 | 372.082 → 368.051 | 111.102 → 119.991 |
| 25 | 0.010 / 0.011 | 0.011 / 0.012 | 373.035 → 364.777 | 109.746 → 119.294 |
| 50 | 0.011 / 0.015 | 0.010 / 0.013 | 374.164 → 368.176 | 143.391 → 123.453 |

## 热点与修复边界

百人 FullTick 原先每步对 194 条习惯逐条申请并释放 SQLite 写租约，即使窗口关闭或本周期已完成，也会加载完整 Manifest 并进入回合准备。49 × 194 加上 48 次时钟推进，正好解释 9554 次申请，其中 9021 次没有对应提交。独立回归在其他写者持有租约时复现了空结算抛出 `WORLDSTORE_BUSY`。这个刻意制造的冲突单测独立于压测统计。

[习惯执行](../../../packages/core/src/application/habit-execution.ts)现在先在原排序位置结算到期效果，按最新授权前缀判断触发条件、冷却与延迟句柄。只有可能写入时才进入[受租约保护的回合](../../../packages/core/src/application/world-round-execution.ts)，复核事件序号与哈希后才使用预算、执行规则和提交。实际可执行的移动仍会被其他写者挡住。[回归](../../../packages/core/src/application/mind-policy.test.ts)还检查了排在前面的时钟推进可以打开原本关闭的窗口。

百人两条路径的总耗时分别下降约 76% 和 44%。FullTick 省下更多空结算，因此修复后 LOD 的相对加速比变小。LOD 只减少 38 次时钟提交，仍须完整执行 485 次移动。单次提交本身未见稳定改善。并发写者 p95 仍达 2.86 秒，集中开窗时会连续执行大量真实裁定。未批量合并这些事务。共享前缀投影未出现持续变慢，四个内存采样无法证明长期无泄漏。仍存在逐候选扫描策略及空间占位的成本，本轮未单独归因或引入额外缓存。

## 示例包与生态回归

以下命令在仓库根目录执行。八个 v5 包全部通过校验。五份剧本依次通过 3、4、4、4、12 步，合计 27 步。分叉、末端回合、跨场景节点和因果投影四个文件共 64 项通过。Launcher、Creator、Editor 均通过 Vue 类型检查和 Vite 生产构建。

```powershell
$packs = 'prototype-g1','model-girls-official','rainy-manor','launcher-demo','investigation','rpg-core-demo','card-table','dynamic-scheduling'
foreach ($pack in $packs) {
  $result = corepack pnpm@11.7.0 worldpack validate "examples/world-packs/$pack"
  if ($LASTEXITCODE) { throw $pack }
  Write-Output "$pack validated"
}
$scripts = 'investigation/scenario','rainy-manor/scenarios/hidden-rolls','rainy-manor/scenarios/scenario-game','rainy-manor/scenarios/theme-game','hill-ruins/scenarios/clear-and-rest'
foreach ($scenario in $scripts) {
  $pack = $scenario.Split('/')[0]
  $result = corepack pnpm@11.7.0 worldpack simulate "examples/world-packs/$pack" "examples/world-packs/$scenario.json"
  if ($LASTEXITCODE) { throw $scenario }
  $data = ($result | Select-Object -Last 1) | ConvertFrom-Json
  if (!$data.passed) { throw $scenario }
  Write-Output "$scenario passed $($data.steps.Count)"
}
$env:VITEST_MAX_WORKERS = '5'
corepack pnpm@11.7.0 vitest run tests/host/new-world-manifest.test.ts tests/host/tail-round.test.ts tests/scenarios/cross-scene-story-nodes.test.ts tests/host/causal-lod-equivalence.test.ts
corepack pnpm@11.7.0 --filter @perspectra/launcher build
```

### 未验证范围

- 单机、单进程、同一分支的异步并发与受控单写者。没有模拟跨进程争锁、100 路并行推理、网络延迟或长时间多实例运行。首轮调试曾出现回环发送失败，原因未确认。正式前后两轮服务均逐请求关闭连接，不依赖闲置连接复用，未调整超时。
- 远场使用显式 Core 驱动和内置移动规则。未将 LOD 接到普通 Host 默认路径。独立地点有利于证明因果封闭，不代表共享热点区域同样加速。对比只承诺上述观测点的规范化权威事实等价，不承诺不同 tick 数下的数据库字节相同。
- 桩模型、离线推演和程序隔离测试不能验证真实模型自由文本的一致性、角色自然表达或供应商缓存命中。本轮未做真实玩家浏览器交互、原生 Tauri 点击、安装包或发行验收。

## Phase 1–3 稳定内部接口公开评估建议

本轮未修改 `@perspectra/sdk` 或 `@perspectra/world-pack` 公开契约，未修改 [P0 导出快照](../../../tests/host/p0-public-exports.test.ts)。下列成熟度只针对现有用途。若将来公开仍需单独评审权限、版本与生命周期。

| 接口或能力 | 现有依据 | 建议 |
| --- | --- | --- |
| `WorldStore.logicalTime`、`periodicWindow` | 前缀时间、跨午夜及初始截断周期有回归，百人时间序列等价 | 内部语义稳定。可优先评估只读时刻和纯窗口计算，不交付 Store 实例 |
| `inspectMind`、`suspendedHabits`、创作者决策计量 | 按授权来源投影，分支回放、撤回和挂起有测试 | 保持创作者只读用途。可评估脱敏计量，不公开私有策略原文或角色间查询 |
| `settleHabits`、`evaluateHabit`、`moveFootprint` | 规则、预算、到期与撤权复核有回归，空结算已实测 | 分层可复用。写入口、可信动作声明和低风险绑定继续由 Host 与 Core 控制 |
| `reserveOrder`、`registerDueEffect`、`commitHabitInOrder`、写租约和运行实例代际 | 依赖挂载、顺序、分支及原子提交边界 | 继续留在内部，不向作者或插件授予排队和提交权限 |
| `frozenContext`、`attention`、`habitExecution`、`mindProjection` | Host 分别选择，涉及授权增量、证据和模型适配 | 继续显式启用，未形成通用世界包配置 |
| `createCausalLod` 与 `potentialArrivals`、`occupantsAt`、`absentAt` | 已验证封闭移动和观察追平，仍有集中结算尾延迟 | 继续内部试用。可能到达列表不能证明缺席，正式查询需要排序与具化 |
