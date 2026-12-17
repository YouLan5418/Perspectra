# Phase 2 双厂商真实模型验收与中文 RP 评估报告

2026-12-17，基于分支 `feat/next-gen-mind-phase0`（HEAD `fc4090e1`，含 Phase 0–2E 及 Core 瘦身迁出 A1/A2）执行。本报告严格区分**自动化程序隔离验收**与**真实双厂商模型试玩验收**，不以单测通过代替真实体验与成本结论。

## 1. 测试矩阵与复现条件

- **环境**：Windows x64，Node 24.14.1，SQLite 3.51.2，本地只读 E5 ONNX 资产（`HCW_HINDSIGHT_ONNX_DIR`）。
- **驱动脚本**：[phase2-live-gate.ts](../../../tests/experiments/phase2-live-gate.ts)（不落盘任何 API Key，原始实验 JSON 写入仓库外临时目录）。
- **双厂商路线**：
  1. **直连缓存路线**：DeepSeek 官方 `https://api.deepseek.com/v1/chat/completions`，模型 `deepseek-flash`，`cacheMode: 'auto'`（自动 `passive`，由官方服务端自动命中 KV 前缀缓存），`timeoutMs: 60000`。
  2. **本地代理 / 非缓存路线**：本机 `http://127.0.0.1:8025/v1/chat/completions`，模型 `google-vertex/gemini-3.8-flash`，`thinkingLevel: 'low'`，`timeoutMs: 45000`（实测 `cacheReadTokens = 0`，代表零前缀缓存代理链路）。
- **实验场景**：
  - **模块 1（多回合 RP 成本 / 缓存 / 延迟 / 中文自然度对照）**：`examples/world-packs/model-girls-official`（4 个独立 NPC + 4 个地点，`serialScheduling: true`，`maxActivations: 2`），同 8 句（Gemini 6 句）纯自然中文玩家输入。
  - **模块 2（L0 + L2 自主 `retire_habit` 与客观世界双分支自然分化）**：`examples/world-packs/prototype-g1`，给同行者注入周期习惯 `habit:check-back-room`（`period: 3, from: 2, until: 3`，前室→后室检查门窗），前 2 轮自然中文对话后用 `advanceLogicalTime(..., 2)` 推进至周期窗口，比较“维持分支”与“告知后室漏雨拉警戒线”分支的客观状态分化。
  - **模块 3（真实 L3 反思 + 真实本地 E5 & L1b 多哨兵合并复核）**：`prototype-g1` 真实对话观察驱动 `settleReflections(automaticHabits: true)`，并安装 2 条私有哨兵测试硬关键词命中、纯语义近义表达命中与无关干扰拒识。

## 2. 首轮探测暴露的真实缺陷与最小修复

首轮真实模型探测立即暴露出 3 个离线 mock 单测未能发现的实战问题：

1. **`frozen_legacy` 下 DeepSeek 100% 触发格式重试（已修复）**：开启 `frozenContext` 时，[gateway-turn-call.ts](../../../packages/providers/src/llm/gateway-turn-call.ts) 将 `retire_habit` 的 `habitId / expectedVersion / reason` 平铺进顶层工具参数，且缺少范围说明；DeepSeek Flash 在 15/15 次 `decision: "publish"` 决策中全部附带了 `reason`，导致严格分支校验失败（`根对象 不接受字段 reason`），白白将发送次数与延迟翻倍。在 [character-turn-call.ts](../../../packages/providers/src/chat/character-turn-call.ts) 与 [gateway-turn-call.ts](../../../packages/providers/src/llm/gateway-turn-call.ts) 补齐“仅 `decision=retire_habit` 填写”字段说明后，额外格式重试从 **15/15 降至 0/17**。
2. **`native_multi` 下模型偶尔直接输出普通文本而非调工具（已修复）**：在 `tool_choice: "auto"` 下，DeepSeek 首轮出现 6 次重试与 2 次格式错误回合。在 `character-turn-call.ts` 的 `native_multi` 当步指引中明示“必须通过函数调用（`tool_calls`）调用 `express / move / interact`，不要直接输出普通对话文本”后，错误回合从 **2/8 降至 0/8**，额外重试从 **6 次降至 1 次**。
3. **本机 8025 Vertex 代理与巨型单工具 Schema 不兼容（记录为厂商路由约束）**：`legacy_single`（含 `allOf/if/then`）2/2 失败、`batch_single`（大单工具 `submit_actions` + 强制 `tool_choice`）6/6 失败，均在 5.3s–41.9s 内返回 HTTP 200 传输中断；而 **`native_multi`（4 个简洁扁平独立工具 + `tool_choice: "auto"`）直接稳定解锁 Gemini 3.8 Flash**。

## 3. 成本、缓存与延迟实测数据

### 3.1 DeepSeek 官方直连（`deepseek-flash`，8 回合）

| 变体 | 决策 / 发送 / 额外重试 | 错误回合 | 总输入 Token | 未缓存输入 | 缓存读 Token | 稳态命中率 (T2–T8) | 单次决策 p50 / p95 | 单回合 p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_legacy` | 18 / 18 / 0 | 0/8 | 89,164 | 30,028 | 59,136 | 67.54% | 845 / 1,462 ms | 2,212 / 3,208 ms |
| `frozen_legacy`（修复前） | 15 / 30 / **15** | 0/8 | 152,334 | 26,638 | 125,696 | 81.93%（重发虚高） | — | 5,115 / 7,615 ms |
| **`frozen_legacy`（修复后）** | **17 / 17 / 0** | **0/8** | **85,338** | **27,354 (-8.9%)** | 57,984 | **69.56%** | **777 / 1,143 ms** | **1,738 / 4,328 ms** |
| **`frozen_native_multi`（修复后）** | **17 / 18 / 1** | **0/8** | 93,407 | 29,023 (-3.3%) | 64,384 | **70.23%** | 1,016 / 1,924 ms | 2,255 / 4,814 ms |

- **长会话稳态分化**：在 T6–T8 同一角色连续对话阶段，`baseline_legacy` 末轮缓存读占比回落至 **41.7%**（2,432 / 5,838），而 `frozen_native_multi` 稳定维持在 **79.4% → 80.5% → 80.7%**，未缓存输入明显收窄。多角色在 8 回合内交替冷启动各自 S1/S2 基线，因此短会话总未缓存降幅温和（-8.9% / -3.3%），长会话收益将进一步放大。

### 3.2 本机 8025 代理（`google-vertex/gemini-3.8-flash`，6 回合）

| 变体 | 决策 / 发送 / 额外重试 | 错误回合 | 总输入 Token | 缓存读 Token | 单次决策 p50 / p95 | 单回合 p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_legacy_probe` (2回合) | 2 / 2 / 0 | **2/2** | 0 | 0 | 5,302 / 41,958 ms | 5,419 / 42,039 ms |
| `baseline_native_multi` | 12 / 12 / **0** | 1/6（1次45s超时） | 42,449 | **0 (0%)** | 13,940 / 45,017 ms | 38,149 / 67,882 ms |
| `frozen_native_multi` | 16 / 17 / **1** | 1/6（1次45s超时） | 65,483 | **0 (0%)** | 11,456 / 45,022 ms | 31,447 / 96,749 ms |
| `frozen_batch_single` | 6 / 6 / 0 | **6/6** | 0 | 0 | 8,565 / 13,332 ms | 8,642 / 13,408 ms |

- **非缓存代理结论**：8025 代理全程 `cacheReadTokens = 0`。在此类零缓存代理链路上，S0–S4 冻结本身不产生计费折扣，但在 `native_multi` 上保持了低格式重试率（1/16）；非缓存路线的成本与延迟控制必须依赖 **L0 零 LLM 结算** 与 **更轻量的 L1b/L3 模型分层**。

## 4. 四层心智闭环实测（L3 / L1 / L0 / L2）

### 4.1 L0 + L2 自主 `retire_habit` 与双分支客观世界分化

| 厂商与分支 | 协议模式 | 自主停用事件 | L0 自动结算 | 第 3 步后最终位置 | 行为实证 |
| --- | --- | ---: | ---: | --- | --- |
| DeepSeek · 维持分支 | `native_multi` | 0 | **1** | `location:back-room` | 角色保留习惯，逻辑时钟推进至 2 后 L0 零 LLM 自动移动去后室 |
| DeepSeek · 停用分支 | `native_multi` | **1**（第2步） | 0 | `location:front-room` | 角色自然讨论后自主调用 `retire_habit`，L0 静默 |
| DeepSeek · 停用分支 | `legacy_single` | **1**（第1步） | 0 | `location:front-room` | 第 1 步静默停用，第 2 步回复“好，不去了。那个巡查的习惯，我已经停了。放心。” |
| Gemini 3.8f · 维持分支 | `native_multi` | 0 | 0 | `location:back-room` | 保留习惯，第 2 步自主拾取钥匙，第 3 步自主移动至后室 |
| Gemini 3.8f · 停用分支 | `native_multi` | **1**（第1步） | 0 | `location:front-room` | **单决策同时调用 `retire_habit` + `express`（“知道了，我不去了。”）**，L0 静默 |

- **体验亮点**：`native_multi` 让 Gemini 3.8 Flash 在同一轮决策内同时完成“私下停用旧习惯 + 简短自然口头回应”，彻底避免了 `legacy_single` 下“要么静默停用不说话、要么先说话下轮才停用”的割裂感。

### 4.2 真实 L3 反思与真实本地 E5 + L1b 注意力漏斗

| 厂商 | L3 反思耗时与提交 | L1 总耗时（含本地 E5） | L1 计数 (`l0 / l1a / l1b / rej / retry`) | 命中与误唤醒 |
| --- | --- | ---: | --- | --- |
| DeepSeek Flash | 5,069 ms，`committed = 1`（合法认知承诺/态度/内在张力） | 1,365 ms | `1 / 2 / 1 / 0 / 0` | 精准命中硬关键词 + 纯语义近义表达；无关番茄炒蛋 **0 误唤醒** |
| Gemini 3.8 Flash | 13,120 ms，`committed = 1`（合法认知提交） | 9,391 ms | `1 / 2 / 1 / 0 / 0` | 精准命中硬关键词 + 纯语义近义表达；无关番茄炒蛋 **0 误唤醒** |

## 5. 中文 RP 盲评与自由文本语义观察

审阅全部 5 组有效实录（DeepSeek 3 组、Gemini 2 组）得出如下客观评估：

- **角色主体性与活人感**：两组厂商在 `frozen` 与 `native_multi` 下均未出现风格退化，四位角色的个性鲜明且彼此接梗自然——GPT 的过度工程化幽默（“客厅值班表”“番茄炒蛋可是经典基准测试题”）、Claude 的克制毒舌（“别让‘神仙拌饭’变成番茄炒蛋盖稀饭”）、GLM 的务实护短（“什么叫流水线工作啊，做饭又不是跑批处理”）、DeepSeek 的嘴馋机灵均高度贴合人设。
- **零机械工具腔**：全部实录中 **0 次泄露** `decision / segments / retire_habit / mindPolicies / location:* / decisionId` 等系统字段。
- **授权场景一致性**：角色离开后，留场角色能准确意识到对方不在场（如 GPT 在 T6 回应“Claude 已经进厨房了，你这话得等她端菜出来再问”）。
- **如实记录的自由文本语义瑕疵**：在 `DS-baseline_legacy` T3 出现一处轻度模型自由文本误读（DeepSeek 仅在旁白里写“朝厨房挪了两步”未执行 `move`，GPT 误述其“已经往厨房去了”）；这印证了自动化程序隔离通过不等于自由文本零语义误差。

## 6. 默认开关评估与后续建议

基于本次双厂商实测数据，提出明确、克制的开关策略：

1. **`frozenContext`**：在 DeepSeek 直连链路上已实现 0 格式重试、更低单次延迟与更优的长会话缓存命中率，**具备按连接/宿主机可选开启的成熟度**；但在未验证全部第三方 OpenAI 兼容网关前，**暂保持默认关闭（opt-in）**，并在文档与 Launcher 高级连接配置中推荐直连缓存厂商开启。
2. **`toolProtocolMode`**：**不同厂商呈现明显分化**——DeepSeek 上 `legacy_single` 与 `native_multi` 均稳定可用（`legacy_single` 略快、`native_multi` 支持同步表达与停用习惯）；而本地 8025 Vertex/Gemini 代理上 `native_multi` 是唯一稳定协议。建议**保持连接级可配置（默认仍为 `legacy_single` 以守住 P0 零回归，对 Vertex/Gemini 代理显式推荐 `native_multi`）**。
3. **`habitExecution` 与 `attention`**：L0/L2/L1 全链路在双厂商均已闭环且零误唤醒，保持显式启用（待 Phase 3 百人压测与生态收口后再统一评估默认装配策略）。

## 7. 未验证范围

- 尚未覆盖 Anthropic 官方直连、OpenRouter 及 OpenCode Go 实测；
- 尚未开展多人盲测打分面板与原生 Tauri 桌面 Launcher 人工点击试玩；
- 尚未验证 50+ 回合真实长会话下的多次 Epoch 预算轮换与真实 SQLite 百人并发（留待 Phase 3）。
