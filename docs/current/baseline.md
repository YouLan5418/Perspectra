# 验证基线与常用检查命令

> 本页保留常用自动化检查命令与 CI 验证口径；当前项目阶段、P0/P1 边界与开发规则见 [AGENTS.md](../../AGENTS.md)，现行实现入口见[当前架构](architecture/README.md)，早期 2026-09～10 快照归档在[历史项目状态](../archive/snapshots/PROJECT-STATE.md)。

## 按风险验证

```powershell
# 默认轻量检查：边界、类型、Lint、格式、默认回归；不调用真实模型
corepack pnpm@11.7.0 check

# 按 Prettier 配置格式化源码（世界包、文档、前端资产和 JSON 不参与）
corepack pnpm@11.7.0 format

# 仅默认冒烟
corepack pnpm@11.7.0 test

# 按修改文件选择相关测试，必须在命令中填写路径
corepack pnpm@11.7.0 test:related packages/core/src/store/store.test.ts

# 按需单独运行仍有诊断价值的旧测试，例如观察隔离
corepack pnpm@11.7.0 test:related tests/integration/observation-session.test.ts
```

默认 `vitest.regression.config.ts` 按目录运行全部包内单元测试（`packages/**/*.test.ts`），并自动发现 `tests/host`（游戏宿主）、`tests/desktop`（Launcher 后端）、`tests/scenarios`（跨包玩法与角色行为）和 `tests/integration`（跨包集成）下的测试，包括当前角色互动、记忆、活动、故事线、进程中断和宿主入口回归；只有 `tests/experiments` 不在默认回归内。`test:related` 使用 `vitest.config.ts`，发现范围是全部 packages 与 tests，用于按路径运行单个测试。宿主入口测试会临时构建后端，验证 TypeScript、源码仓库内的构建产物与隔离发行目录均可启动；使用原生记忆，不依赖真实模型。它不覆盖全部新契约；旧版本断言可以随已明确改变的行为更新。新增功能需补充相关验证，不可仅凭默认测试通过宣布完成。

本机跑完整 `check` 有两个环境前提：故事分享等集成用例需要本地 Node/E5 记忆环境（用 `node scripts/setup-memory-assets.mjs` 准备资产，可用 `HCW_HINDSIGHT_ONNX_DIR` 指定目录）；硬中断测试需要能执行 `taskkill`。受限沙箱里这两类用例会失败，这是环境问题，不要靠跳过用例或改断言来“修好”。

`vitest.config.ts` 保留广泛测试发现，供 `test:related` 与显式诊断使用。覆盖率不再作为门槛；已移除旧阶段与硬终止专属命令。`test:related` 不带路径会选择全量，日常必须明确路径。

GitHub CI（[流水线](../../.github/workflows/p0.yml)）使用 `windows-2025`、[固定 Node 版本](../../.node-version)与 pnpm 11.7.0，并行运行静态检查、Launcher 检查与前端构建、四片完整默认回归、后端构建与隔离创作 CLI 验证。所有任务成功后，原有 `check` 汇总检查才通过。触发范围、故障诊断与本地复现见 [CI 检查说明](guides/ci.md)。

- 回归和后端构建任务先调用现有资产准备脚本，按固定 revision 和 SHA-256 检查全部 E5 资产，再实际执行 SQLite 与 Node CPU E5 推理。环境缺失在准备阶段失败，不再等到故事分享测试才暴露。缓存命中仍核验资产。
- 四个回归分片使用相同的默认发现配置，片内 `--maxWorkers=1` 串行，片间使用独立托管机器；不删除测试、不自动重试失败测试，不改变运行时或测试内部时限。
- Launcher 与每个回归分片生成 JUnit 报告，成功或失败均尝试上传，保留 14 天；安装或环境准备失败可能尚无测试报告，需查看对应步骤日志。
- CI 不调用真实模型，不构建 Tauri、便携包，也不发布候选产物；真实角色互动、原生窗口与干净系统仍需另行验收。本次仅重设计 CI，CD 不在范围内。

类型检查和 Lint 暂时仍扫描旧源码与测试；尚未按新运行时依赖拆分。是否进一步缩小，应依据实际阻碍决定，不因历史文件很多就先重做工具链。上述自动化验证均不能证明真实角色自然度或自由叙述一致性；按契约另做连续试玩。
