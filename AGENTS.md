# Perspectra — Agent 开发指令

默认使用中文沟通。本文与当前源码优先于历史文档（`docs/adr/`、`docs/spec/`、`docs/superpowers/`、`docs/archive/` 均视为历史参考，不构成现行约束）。

## 1. 当前阶段与需求边界

Perspectra 是以角色为中心的 AI 原生游戏引擎（融合 Galgame / RPG / 生活模拟 SLG）。**当前功能已基本完备，处于稳定、收口与优化阶段**：默认只做修缺陷、收敛复杂度、提升体验与性能，不主动扩展新机制。

| 级别 | 服务对象与范围 | 变更原则 |
| --- | --- | --- |
| **P0 核心保障** | ① 普通玩家（Launcher / 舞台体验、规则可信、存档分叉、长会话稳定）<br>② 世界包创作者（World Pack 格式、作者钩子、舞台换皮、CLI 校验、调试页）<br>③ 插件开发者（`@perspectra/sdk`、Cordis 组合、能力替换、MCP 接入） | 公开契约默认冻结（变更须先确认）；内部实现优先优化体验、延迟、成本与清晰度 |
| **P1 保持可用** | 酒馆迁移、外部引擎桥接（Unity / Godot / RPGM）、无头推演与审计 | 保持接口不断、回归测试常绿；不主动扩新特性，不为其反向污染 Core |
| **实验性** | `runtime-director`（独立分支 / 实验能力） | 保持与 P0 主干隔离，不把实验性接口升级为 P0 稳定契约 |

产品优先级：**角色主体性与自然表达 > 玩家自由互动 > 认知隔离 > 权威事实一致 > 代码简洁**。不得为了理论完备或过度防御牺牲以上目标。

## 2. 不可退让的硬边界

以下红线约束主干与官方插件，不得以简化或优化为由放宽：

1. **事实与叙事边界**：`World Event Log` 是权威事实唯一来源；模型只能提出行动，不得绕过规则修改权威状态。不把全部对白/姿态/神态强制编码为闭合枚举，也不默认新增语义分类器或 Grounding 阶段；不把具体玩法硬编码回 Core。
2. **权限与安全边界**：严禁越权读取私密信息、关键事件部分提交、凭证或私密上下文泄露。第三方插件不做沙箱，但官方默认路径不得使其容易无意绕过不变量。
3. **角色主体性边界**：调度器、节奏脚本与实验性 Director 只能提供刺激、机会、预算或舞台条件，**不得预先规定角色台词、情绪或行为策略**。
4. **分层隔离边界**：依赖方向、显式 `.ts` 本地导入及外部只读路径禁令以 `scripts/check-host-boundaries.mjs` 为准——世界包作者脚本不得碰 `@perspectra/sdk` / Cordis；插件只通过 SDK 组合且按 Cordis Fiber 生命周期清理资源；Host/Launcher 不得绕过 Core 提交。
5. **存储与外部路径**：SQLite 保持短事务原子提交，已提交事实必须一致（未提交的临时计算/反应计划允许丢弃）；`D:/worlds` 与 `../deepseek-harness-dsh-v0.1.1-rc.1` 默认只读，严禁记录凭证。

## 3. 变更、排障与优化纪律

- **先判断再动手**：只解决真实试玩、可复现缺陷或明确需求；无证据支持的未来风险记为已知限制。除非明确要求，不新增框架、协议版本、状态机、抽象层或废弃协议的兼容分支；新增概念必须说明它替代了什么。
- **修 Bug 规范**：最小复现 → 定位根因 → 最小可回退修复 → 保留回归测试。严禁用 `try/catch` 吞错误、跳过校验、加无条件 sleep 或改弱断言来“让测试变绿”。
- **优化规范**：先采基线指标（首字/回合延迟、无效 LLM 重试、Prefix 缓存命中、SQLite/投影耗时、长会话退化）→ 定位主瓶颈 → 最小改动 → 前后对比并验证不变量未退化。
- **工作区卫生**：禁止将临时试玩产物（`output/`、`trace-*` 等）混入提交，不触碰无关文件或分支。

## 4. 分层验证与常用命令

机械校验命令：
- 依赖边界与导入校验：`node scripts/check-host-boundaries.mjs`
- 类型与风格检查：`corepack pnpm@11.7.0 typecheck` / `corepack pnpm@11.7.0 oxlint <files>`
- 局部/单包测试：`corepack pnpm@11.7.0 vitest run <test-file-or-dir>`（如 `packages/core/`）
- Launcher 检查：`corepack pnpm@11.7.0 launcher:check`
- 文档链接与模块地图检查：`node scripts/docs/check-links.mjs`
- 全仓检查（耗时较长，且集成测试需本机已通过 `node scripts/setup-memory-assets.mjs` 准备 E5 资产）：`corepack pnpm@11.7.0 check`

按改动风险选验证范围（不追 100% 覆盖率，不写无价值防御测试；**日常单包/局部修复默认不跑全仓 `check`**，避免长耗时阻塞）：
- 文档/纯文案：仅跑 `check-links.mjs`，不跑测试。
- 局部逻辑、单模块缺陷或不变量修复：跑 `check-host-boundaries.mjs` + `typecheck` + 相关单测/所属包测试（如 `vitest run packages/core/`）+ 变更文件 `oxlint` / `prettier --check`。
- 跨包改动、SDK/WorldPack 公开契约变更（含 `tests/host/p0-public-exports.test.ts`）或合入主干前终检：再跑全仓 `corepack pnpm@11.7.0 check`。
- 角色协议、Context、Memory、调度或舞台体验：除自动化测试外，**必须区分程序隔离与自由文本语义一致性**；测试通过不等于真实试玩体验通过。

## 5. 文档边界与交付要求

从功能或关键词定位公开入口、源码和回归测试，见[功能源码导航](FEATURE_MAP.md)。

- **产品交付资产（豁免清理，改功能须同步）**：`skills/perspectra-creator/`、`docs/current/guides/`、`README*.md`。
- **研发活文档（改公开架构/包职责时同步）**：`docs/current/architecture/README.md`、`docs/current/architecture/modules.md`（写作规范见 `docs/current/architecture/maintenance.md`）。纯内部整理不改文档。
- **每次交付简报 4 项**：① 解决的问题/根因或瓶颈；② 改动与简化点；③ 实际运行的验证与**未验证范围**（严禁把单测通过写成体验验收通过）；④ 有意识接受的限制或风险。
