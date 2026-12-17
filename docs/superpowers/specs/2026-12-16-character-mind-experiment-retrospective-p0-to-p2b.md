# Perspectra 角色心智与自主策略架构：Stage P0–P2-B 完整实验复盘报告

2026-12-16 · 阶段性总复盘（待独立复审） · 对照冻结规范 [v0.3.1](2026-12-16-character-mind-autonomous-policy-v0.3.1-frozen.md)

> 本报告系统复盘自 `v0.3.1` 冻结以来，在隔离实验目录 `experiments/mind-runtime-p0/`（共 26 个文件，未修改任何生产包 `packages/*`、`apps/*` 或公开契约）中完成的 **Stage P0、P1-B、P1-A、P2-A/B** 四阶段原型实现、47 项自动化测试与本机真实模型实测结果，并显式暴露各阶段尚未验证的盲区与局限，供独立审计与下一代主架构决策使用。

---

## 1. 实验总览与交付地图

### 1.1 阶段完成状态对照

| 阶段 | 核心验证目标 | 代码文件（均在 `experiments/mind-runtime-p0/`） | 自动化测试 | 真实模型 / 压测验证 | 当前状态 |
| --- | --- | --- | --- | --- | --- |
| **Stage P0** | 异步 `ActionHandle`、SQLite 分叉/崩溃恢复、确定竞争屏障、S0–S4 分段上下文、六工具与 `A–D2` 消融 | `protocol.ts`, `store.ts`, `rules.ts`, `context.ts`, `runtime.ts`, `models.ts`, `scenario.ts`, `cli.ts` | `runtime.test.ts` (22), `scenario.test.ts` (13) | 本机 8025 `google-vertex/gemini-3.8-flash`（4 组共 189 次真实调用） | **通过（含待补诊断）** |
| **Stage P1-B** | L0 低风险日常习惯执行、L3 增量 `MindPatch` 六重校验、双平行分支脱离/接回 LLM 决定性实验 | `habits.ts`, `l3.ts`, `p1b.ts`, `p1b-cli.ts` | `p1b.test.ts` (4) | 本机 8025 `google-vertex/gemini-3.8-flash`（3 次 L3 调用，27s，$0.0169，`allPassed: true`） | **核心押注首测通过** |
| **Stage P1-A** | 可插拔多模态向量层（含本地 `embeddinggemma2` / E5 / Google 云端 / OpenAI 兼容）、L1 三级漏斗与历史重放 | `embeddings.ts`, `attention.ts`, `p1a-dataset.ts`, `p1a-eval.ts`, `p1a-cli.ts` | `p1a.test.ts` (3) | 本地单条 E5 + 本机 8025 `gemini-3.5-flash-lite`（24 条 8 类中文精标集三策略对照） | **漏斗路线跑通（待盲测外推）** |
| **Stage P2-A/B** | 30–100 角色学院都市：轻量时空占用索引、外部检查点队列、分段等价封闭私人聚合、一致性校验器 | `p2-lod.ts`, `p2-bench.ts`, `p2-cli.ts` | `p2.test.ts` (5) | 30 / 60 / 100 角色 × 7 天 + 100 人强耦合祭典（FullTick vs CausalLOD 压测） | **算法与等价性通过（纯内存）** |

**统一机械校验基线（均已实际运行通过）**：
- `corepack pnpm@11.7.0 vitest run --config experiments/mind-runtime-p0/vitest.config.ts` → **5 文件、47/47 通过**
- `corepack pnpm@11.7.0 tsc -p experiments/mind-runtime-p0/tsconfig.json --noEmit` → **0 错误**
- `corepack pnpm@11.7.0 oxlint experiments/mind-runtime-p0/` + Prettier → **0 警告 0 错误**
- `node scripts/check-host-boundaries.mjs`（589 生产文件）与 `node scripts/docs/check-links.mjs`（62 页 / 1313 链接）→ **全部通过**

---

## 2. Stage P0 复盘：异步心智沙盒与真实模型消融

### 2.1 确定性不变量覆盖（35/35 通过）
覆盖 v0.3.1 全部 7 条运行时零容忍红线：私信零泄露、唯一物品/名额零超卖、互换两模型返回延迟后按逻辑顺序稳定胜出、取消后迟到回执被终态与 `revision` 拦截、真实子进程不关库异常退出后的 SQLite 崩溃恢复与 `operationId` 幂等、分支回退后旧 `runtimeEpoch` 迟到回调拦截、预算耗尽与超时零伪造主观决策；并跑通确定性脚本 `A / A' / B / C1 / C2 / D1 / D2` 全 7 组消融。

### 2.2 本机 8025 `google-vertex/gemini-3.8-flash` 真实模型实测（共 189 次调用）

| 组别 | 样本 | 退出码 | L2 调用 | 提交 / 拒绝 / 超时 | 闹钟 / 哨兵 / Epoch 切换 | P50 / P95 公开延迟 | 格式错误（缺/重/非） | 费用 / 缓存比 |
| --- | --- | --- | ---: | --- | --- | --- | --- | --- |
| **C1**（多工具 `speak`） | `screen` | **0** | 42 | 41 / 1 / **0** | 0 / 0 / 0 | **7.51 s** / 30.72 s | **0 / 0 / 0** | **$0.237** / 0% |
| **C2**（混合正文） | `screen` | 1 | 43 | 41 / 0 / **2** | 0 / 0 / 0 | 8.84 s / 27.58 s | **0 / 0 / 0** | `null`（超时缺失） |
| **B**（异步复合 JSON） | `validation` | 1 | 42 | 41 / 0 / **1** | 0 / 0 / 0 | 9.72 s / 41.49 s | **0 / 0 / 0** | `null`（超时缺失） |
| **D2**（`C1` + 硬哨兵 + S0–S4） | `validation` | 1 | **62** | 54 / **6** / **2** | **12** / **11** / **3** | 11.10 s / **19.40 s** | **0 / 0 / 0** | `null`（超时缺失） |

### 2.3 核心结论与暴露的真问题
- **正面证成**：
  1. **协议零错误**：189 次真实模型调用达成 `0 missing / 0 duplicates / 0 invalid`，且 `C1`（极轻 `speak` 工具）在稳定性、P50 延迟与中文 RP 文笔上均优于 `C2` 和 `B`；
  2. **真实自主涌现**：`D2` 中无剧本强迫，角色 A 算准天台 19:00 闭馆规则，连续多天在 **18:55 自设 `schedule_wake` 闹钟**提醒转移去走廊（共 12 次闹钟 + 11 次硬哨兵），三人跨越 7 天自发协同产出《视听通感·漫步校园》三部曲，且在 D5 经历 3 次 Epoch Rotation 后 D7 回忆准确连贯、零串台。
- **暴露的缺口与局限**：
  1. **只靠 P0 预约和哨兵不降反升调用量**：`D2` 调用量从 42 增至 62（因 P0 尚无 L0 日常习惯替代每小时强唤醒，又叠加了角色主动预约），直接印证必须依靠 P1-B 的 L0 习惯沉淀来降本；
  2. **60s 超时与深思考冲突**：实测 `C2 / B / D2` 均出现 1–2 次 `expired`（后续已在 `models.ts` / `scenario.ts` 补齐 `MIND_REASONING_EFFORT`、`MIND_TIMEOUT_MS`、`rejectedReasons` 与 `observedUsage`，但尚未用补齐后的诊断字段重跑全 7 组 `A–D2` 真实对照，且 `D2` 那 6 次 `rejected` 的具体原因尚未在真模型下重抓）；
  3. **Prefix Cache 实测为 0%**：通过 5 秒独立探针验证，本机 8025 上 `google-vertex/gemini-3.8-flash` 在 ~2172 prompt tokens 下默认返回 `cached_tokens: 0`（属网关/厂商隐式缓存门槛与路由特性），因此 **S0–S4 分段冻结在真实缓存命中率上的实际收益至今尚未在支持显式/低门槛隐式缓存的模型（如 DeepSeek 直连）上得到验证**。

---

## 3. Stage P1-B 复盘：L0 习惯执行、L3 增量编译与双平行分支实证

### 3.1 工程实现与安全边界（4 项新增单测全通过）
- **L0 白名单约束**：`HabitAction` 仅允许 `go_and_activity`、`visit_place`、`avoid_place_fallback` 三类低风险日常动作，严格经由 `rules.ts` 统一裁定、重验地点开放时间与过期淘汰（`expiresAt` 参与求值），支持星型地图经 `hallway` 自动中转；
- **L3 六重并发校验**：`applyMindPatch` 在短写事务内依次校验 `operationId` 幂等、分支/运行代次、来源观察授权且未 `denied`、`expectedPolicyRevision`、**`reflectionThroughSeq` 后无新关键人际/情感经历**（防止角色前台和好但未调心智工具时被旧 L3 覆盖），以及低风险白名单与数量上限。

### 3.2 本机 8025 `google-vertex/gemini-3.8-flash` 双平行分支决定性实测
从同一快照 `fork-origin`（角色 A 初始 0 习惯）分叉为两线，全程耗时 **27 秒、3 次真实 L3 调用、总花费 $0.0169**，`verdict.allPassed === true`：

| 阶段 | 分支 1（温暖天台线） | 分支 2（静谧图书馆线） |
| --- | --- | --- |
| **分支隔离** | — | `branchIsolationVerified: true`（0 残留习惯） |
| **Day 2 晚 L3 编译** | 引用 `[19, 20, 21]`，编译 `afternoon_rooftop_rest`（每日 15:00–18:00 天台休息 90m） | 引用 `[14, 30, 31]`，**自发选用 `avoid_place_fallback`** 编译 `library_afternoon_study`（每日 15:00–18:00 避开天台去图书馆自习 120m） |
| **Day 3–4 拔掉 LLM（`0` 调用）** | 自动 `dorm→hallway→rooftop` 完成 **2 次天台休息**（`rooftop: 2, library: 0`） | 自动 `dorm→hallway→library` 完成 **2 次图书馆自习**（`library: 2, rooftop: 0`） |
| **Day 5 晚接回 LLM 和解** | — | 引用 `[93, 105, 106]`，原子提交 `retire_habit(library_afternoon_study, v1)` + `add_habit(rooftop_afternoon_rest)` |
| **Day 6 再拔掉 LLM（`0` 调用）** | — | 旧图书馆习惯归零（`library: 0`），自动完成 **1 次天台 120m 休息**（`rooftop: 1`） |

### 3.3 诚实自我批判与未验证盲区
1. **单模型、单剧本、明显引导性经历**：当前 P1-B 仅在 Gemini 3.8 Flash 上跑通 1 组对比鲜明的经历（赞美 vs 斥责、道歉 vs 施工）；尚未验证在更微妙、渐进、带矛盾情绪的长期多日互动中，L3 是否会过度编译无意义习惯或错误停用有价值习惯；
2. **缺少 L0 + L2 真实混跑压测**：P1-B 实验里把“L3 编译阶段”与“纯 L0 离线阶段”清晰切开了，尚未在真实 7 日多角色自由对话中验证“角色一边按 L0 习惯日常行动、一边被玩家/他人打断唤醒 L2、同时后台 L3 异步并发提交”的长期协同表现；
3. **L2 主动推翻习惯工具未单独暴露**：目前停用习惯主要经由 L3 `retire_habit` 完成，若角色在 L2 对话当下就明确决定立刻废除某条习惯，需要把显式 `retire_habit` 接入 L2 工具面或快轨。

---

## 4. Stage P1-A 复盘：可插拔多模态向量层与 L1 三级注意力漏斗

### 4.1 可插拔架构（3 项新增单测 + 1 项 `embeddinggemma2` 单测全通过）
- `embeddings.ts` 抽象出统一 `MultimodalEmbeddingProvider` + `EmbeddingProfile`（强制 `spaceId` 隔离防跨空间混算、远程隐私显式授权、未脱敏多模态帧硬拦截），已提供 5 种后端：
  - `openLocalE5Provider`（本地单条确定性推理，彻底消除批次组成漂移、拒绝静默截断）；
  - `localEmbeddingGemma2Provider`（本机回环开源多模态 `embeddinggemma2`，支持 `text / image / audio` 同空间、零云端上传与 API 费用）；
  - `googleMultimodalEmbeddingProvider`（云端多模态如 `gemini-embedding-2`）；
  - `openAiEmbeddingProvider`（任意 OpenAI 兼容 `/v1/embeddings`）；
  - `mockMultimodalEmbeddingProvider`（确定性跨模态单测替身）。
- `attention.ts` 落实“授权投影先行 → L0 硬匹配 → 引擎低成本触发器门控 → L1a（词法/扩展线索 ∪ 单条向量）→ 跨模态高分仅直达 L2 复核原证据（受预算控制、不改事实）→ L1b 轻量复核 → 完整 `L1AuditRecord` 零调用确定性历史重放”。

### 4.2 本机真实评测（本地单条 E5 + 8025 `google-vertex/gemini-3.5-flash-lite`，24 条 8 类中文精标集）

| 策略 | Recall | Precision | F1 | 千条误唤醒 | L1b 调用 | 中位延迟 | L1b 花费 | 关键表现 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **S1：纯 E5 固定阈值（0.84）** | 88.9% | 44.4% | 0.5926 | 416.7 | 0 | 5.78 ms | $0 | 漏 `i1`（乌鸦叼金属片）；否定/海报/相似物全误报 |
| **S2：L1a 并集无 L1b（0.835）** | **100%** | 39.1% | 0.5625 | 583.3 | 0 | 5.06 ms | $0 | 捞回 `i1`，但无复核误报 14 条 |
| **S3（校准前）：L1a(0.815)+L1b** | **100%** | 64.3% | 0.7826 | 208.3 | 24 | 915.6 ms | $0.0042 | 隐喻与无关日常全清零，剩 5 条误报 |
| **S3（校准后）：L1a(0.835)+L1b** | **100%** | **100%** | **1.0000** | **0** | 23 | **888.3 ms** | **$0.0044** | 24 条 8 类全命中、零误唤醒 |

### 4.3 诚实自我批判与未验证盲区
1. **旧版 E5 中文区分度偏窄，L1a 截流比未达预期**：在 24 条集上，旧 E5 连无关日常句余弦分都贴近 `0.835`，导致 23/24 条都透进了 L1b（L1a 基本只起到了召回兜底，没起到大幅省去 L1b 调用的作用）。这直接证明了必须尽快用真实部署的 **`embeddinggemma2`** 或高区分度中文向量模型做替换实测；
2. **24 条内部集校准存在过拟合风险**：校准后的 L1b 提示词是在看过首轮 5 条误报后优化的，因此 `F1 = 1.0` 只能证明路线潜力，**绝不能外推为开放世界零误报**，必须构建独立盲测外部语料重新评测；
3. **跨模态视觉/音频尚未跑真数据**：目前 `localEmbeddingGemma2Provider` 与 `googleMultimodalEmbeddingProvider` 仅通过 Mock HTTP 协议单测，尚未跑真实游戏截图/音频片段的跨模态召回与误报压测；
4. **未接入 P0/P1-B 统一主循环**：`attention.ts` 目前是独立评测引擎，尚未与 `runtime.ts` 的 `Sandbox` 联调跑通“自由文本线索唤醒 → L2 行动 → L3 沉淀”端到端闭环。

---

## 5. Stage P2-A/B 复盘：30–100 角色学院都市有界因果 LOD 压测

### 5.1 工程实现与三大反例（5 项新增单测全通过）
严格执行 v0.3.1 §7.2 的三层拆分（轻量时空占用索引 `SpatialOccupancyIndex` + `nextExternalEffectAt` 外部检查点优先队列 + 满足 $M(M(s,t_0,t_1),t_1,t_2)=M(s,t_0,t_2)$ 的封闭私人过程聚合器 + 只读 `ObservedPresenceConstraint` 一致性校验器，绝不做会扭曲历史或躲避玩家的通用事后改道）。

### 5.2 30 / 60 / 100 角色 × 7 游戏日压测总表（FullTick vs CausalLOD）

| 场景（7 天） | FullTick 步进 | CausalLOD 步进 | 步进削减率 | 耗时（Full → LOD） | 加速比 | 逐位等价（资源/偶遇/因果/全员状态） | 在场违例 | 预算护栏（执行/挂起） |
| --- | ---: | ---: | ---: | --- | ---: | --- | ---: | --- |
| **30 角色日常** | 60,480 | 1,105 | **98.17%** | 31.14 ms → 3.76 ms | **8.28×** | **100% 全等** | **0** | 0 / 0 |
| **60 角色日常** | 120,960 | 2,184 | **98.19%** | 24.10 ms → 2.78 ms | **8.67×** | **100% 全等** | **0** | 0 / 0 |
| **100 角色日常** | 201,600 | 3,417 | **98.31%** | 29.19 ms → 2.79 ms | **10.46×** | **100% 全等** | **0** | 0 / 0 |
| **100 角色强耦合祭典** | 201,600 | 3,623 | **98.20%** | 28.94 ms → 9.18 ms | **3.15×** | **100% 全等** | **0** | **12 / 88**（0 伪造） |

### 5.3 诚实自我批判与未验证盲区
1. **高度简化的线性私人状态模型**：当前封闭私人过程仅为整数线性饱和（`fatigue` / `studyProgress`），尚未覆盖带非线性阈值触发（如疲劳达 90 强制晕倒进医务室）、随机事件池或跨日状态重置的复杂日常；
2. **与 P0/P1 运行时解耦，尚未合体**：`p2-lod.ts` 目前是纯内存的独立模拟器，未接入 `store.ts` 的 SQLite 分叉快照，也未与 P0 的异步 `ActionHandle`（含移动耗时/中途打断）及 P1-B 的动态 L3 习惯修订联调；
3. **动态改道重索引成本与队列结构**：当前 `SpatialOccupancyIndex.rebuildActor` 每次覆盖都线性扫描整张地点数组、`queue.sort()` 在每步重排——在 100 人低频改道下仅需 2.79ms，但如果扩展到 500–1000 人高频动态事件，需换成二叉堆优先队列与区间索引结构。

---

## 6. 提请独立复审的 5 个核心决策问题

希望独立复审（GPT-6.3 Astra Max）直接核对 `experiments/mind-runtime-p0/` 全部代码、测试与本报告，重点给出以下 5 个问题的硬核审计结论：

1. **真实性审计**：上述 4 个阶段的实现与 47 项测试中，是否存在“隐藏捷径、测试放水、循环论证、或报告结论超出实测证据边界”的地方？请逐一指出。
2. **模块割裂风险**：目前 P0（SQLite + 异步句柄）、P1-B（L0 习惯 + L3 补丁）、P1-A（L1 三级漏斗）、P2-A/B（百人 LOD）虽然在同一个 `experiments/mind-runtime-p0/` 目录下，但 **P1-A 和 P2-A/B 尚未真正接进 P0/P1-B 的统一 `Sandbox` 主循环**。合并成一个统一可运行的“集成原型”时，最大的架构接缝冲突会在哪？
3. **Prefix Caching 与 L1a 截流的双遗留验证**：P0 实测 `cacheRatio = 0%`（受 8025 Vertex 隐式缓存门槛影响），P1-A 实测旧 E5 下 L1a 只挡掉 `1/24` 条观察。这两项对大规模成本控制至关重要，下一步是否必须先补做“DeepSeek / 支持显式缓存模型的长周期缓存实测”和“真实 `embeddinggemma2`（或高区分度中文向量）的独立盲测语料评测”？
4. **L0 习惯执行与 L2/L3 协同的缺失环节**：P1-B 实测把 L3 编译和纯 L0 离线分开了。如果放到连续 7 天“L0 自动跑日常 + L1 哨兵打断唤 L2 + L3 后台异步整理”的真混跑环境里，最容易在哪些地方失控（例如 L0 刚出门就被 L1 打断、L3 频繁反复新增/撤销习惯、或 L2 口头反悔与 L0 习惯打架）？
5. **下一步工程路线裁决**：在进入 Perspectra 下一代主架构（或启动 P2-C 第三方实时引擎桥接）之前，**最应该优先补齐哪 1–2 个“打通全局闭环”的硬骨头验证**，才不算带着未闭环假设上主干？
