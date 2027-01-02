# Perspectra 文档

**语言 / Languages：[简体中文](README.md) | [English](README.en.md)**

| 我想了解 | 入口 |
| --- | --- |
| 从游玩、制作世界到扩展引擎，一项功能怎样落地 | [玩家、创作者和开发者眼中的 Perspectra](current/engine-map.md) |
| 产品愿景：最终想做什么游戏 | [Perspectra 项目愿景与核心设计理念](current/vision.md) |
| 当前阶段、P0/P1 边界与开发约束 | [AGENTS.md](../AGENTS.md) |
| 普通玩家开始试玩 | [玩家指南](current/guides/player-playtest.md)、[门廊便笺公开示例](../examples/public-world/README.md) |
| 整包创作工作台与全部操作指南 | [Perspectra Studio 工作台](current/guides/world-workbench.md)、[操作指南总表](current/guides/README.md) |
| 共享状态、统一操作与声明驱动配置 | [共享状态](current/guides/shared-state.md)、[统一操作](current/guides/unified-operations.md)、[插件声明指南](current/guides/registry-authoring.md) |
| 运行调试、世界帧调试与外部策略评测 | [创作者调试接口](current/creator-debug-api.md)、[世界帧调试](current/guides/creator-playtest.md#世界帧调试与外部协作)、[环境模式（实验）](current/guides/environment-mode.md) |
| 外部引擎接入（Carrier Bridge）、外部能力与 MCP 桥 | [Carrier Bridge v1](current/guides/carrier-engine-integration.md)、[外部能力 V2](current/guides/external-capability-v2.md)、[MCP 能力桥](current/guides/mcp-capability-bridge.md) |
| 代码架构、插件规范与功能源码定位 | [代码技术文档](current/architecture/README.md)、[核心与插件规范](current/architecture/plugin-standard.md)、[功能源码导航](../FEATURE_MAP.md) |
| 便携包构建与验收方法 | [构建说明](../scripts/release/BUILD.md) |
| 历史快照、研究记录与旧设计 | [归档](archive/README.md)、[历史状态快照（2026-10）](archive/snapshots/PROJECT-STATE.md)、[研究归档](archive/studies/ai-girls/README.md)、[ADR](adr/README.md)、[冻结规格](spec/README.md) |

目前没有最新预编译安装包，请从源码运行或按 [BUILD.md](../scripts/release/BUILD.md) 自行构建。

目录约定：`current/` 放现行指南、架构与契约，`experiments/` 放实验证据，`archive/`、`adr/`、`spec/`、`superpowers/` 存历史过程与快照（默认只读，不代表现行约束）。
