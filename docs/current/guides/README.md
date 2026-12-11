# 玩家与创作者指南

本目录对应当前 v5 源包、Tauri Launcher 与公共玩家接口。标为“当前源码”的功能不在 test3 便携包里，差异见[项目状态](../PROJECT-STATE.md)。历史版本的命令、字段和验收记录不作为当前操作说明。

2026-10-24：本轮程序包不附试玩内容；源包需另行取得或创作。随包 CLI 的命令、退出码及范围见[创作校验](../../../scripts/release/CREATOR.zh-CN.md)。创作工具接通、完整程序构建、真实体验和公开发行分别记录，不能互相替代。

| 使用者 | 要做什么 | 入口 |
| --- | --- | --- |
| 创作者 | 只有程序包时，让 AI 生成和修改自己的源包 | [perspectra-creator Skill](../../../skills/perspectra-creator/SKILL.md) |
| 玩家 | 官方试玩包的序章与生活事件 | [包说明](../../../examples/world-packs/model-girls-official/README.md) |
| 玩家 | 没有序章、没有预定结局的四人晚宴（当前源码） | [赔罪晚宴](../../../examples/world-packs/model-girls-dinner/README.md) |
| 玩家/开发者 | 当前 test3 的交付和验收范围 | [便携构建记录](../studies/launcher-portable-test3-20261009.md) |
| 玩家 | 从配置模型到续玩、预设、故事线和授权 | [玩家试玩指南](player-playtest.md) |
| 创作者 | 复制示例、修改角色与世界、校验 v5 包 | [v5 创作指南](world-pack-authoring.md) |
| 创作者／编辑器开发者 | 按创作任务查可填写的字段、必填条件和默认值 | [创作者编辑器字段总览](creator-fields.md) |
| 创作者／外部 Agent | 修改活动流程、选择引用、用助手创作并试玩导出 | [活动编辑器](activity-editor.md) |
| 创作者／外部 Agent | 打开已有作品，创建玩家、角色和同场开局，试玩第一句对白 | [整包创作工作台](world-workbench.md) |
| 创作者 | 用 Launcher 或源码进行真实模型验收 | [创作者试玩](creator-playtest.md) |
| 创作者 | 在浏览器里只读查看对话、物品去向、模型请求与记忆 | [创作者调试接口](../creator-debug-api.md) |
| 创作者 | 添加活动、经裁定的状态与状态栏 | [活动与状态](activity-and-variables.md) |
| 创作者／插件开发者 | 接入外部程序，区分动作回执、角色观察与可选唤醒（当前源码） | [包内插件与 Cordis 宿主能力](dual-plugin-entrypoints.md) |
| 创作者／插件开发者 | 外部动作持久账本、能力级熔断对账、`onReceipt` 与有界空闲唤醒（当前源码） | [外部能力 V2](external-capability-v2.md) |
| 游戏引擎开发者 | 用 Unity / Godot / Unreal / RPG Maker 等原生引擎作为双向载体接入 Perspectra（当前源码） | [外部游戏引擎接入指南（Carrier Bridge v1）](carrier-engine-integration.md)（专题：[2A 玩家入口](carrier-bridge-v1.md) · [2B 设备接入](carrier-devices-v1.md) · [2C 实时菜单](carrier-context-v1.md) · [Unity／Godot 薄客户端模板（3B）](carrier-client-kit.md)） |
| 创作者／插件开发者 | 受策略治理的本地 stdio MCP 能力桥与独立只读诊断（3A / 3C-1，当前源码） | [MCP 能力桥与操作者独立诊断](mcp-capability-bridge.md) |
| 开发者／创作者 | 外部能力与长期记忆归档、角色反思及有限真模型联验（3C-2，当前源码） | [外部能力 3C：可观测性与跨回合验收](external-cognition-lab.md) |
| 开发者／外部 Agent | 仅从本机小脚本或 Agent 查询能力并请求 NPC 处理一次（当前源码） | [本机外部 Agent 接入 V1](local-external-interface.md) |
| 创作者 | 控制事件疏密，改数值，给角色一次察觉或念头（当前源码） | [剧情节奏](story-pacing.md) |
| 创作者 | 写战斗、队伍和副本地图（`rpg.json`，当前源码，未做真实模型试玩） | [RPG 玩法](rpg.md) |
| 创作者 | 写 AI 主持的跑团：剧本或题目、角色卡、可信掷骰（`trpg.json`，当前源码，只做过一次脚本化真实模型试玩） | [跑团玩法](trpg.md) |
| 创作者 | 按权限和关键词交付设定、区分角色态度与客观变量 | [世界设定](world-knowledge.md) |
| 前端作者 | HTML/CSS/JS、公共接口、沙箱边界 | [自定义前端](web-ui.md) |
| 画师 | 立绘、表情差分和拼合图的尺寸与对齐要求 | [立绘出图要求](portrait-art.md) |
| 源码使用者 | 安装、启动及检查命令 | [本机运行](local-runbook.md) |

详细格式和实现边界见 [预设](../model-presets.md)、[故事线](../storylines.md)、[前端授权](../frontend-authorization.md) 与 [创作者运行时](../architecture/creator-runtime.md)。这些设计与验收文档包含分阶段记录；日常操作优先从上表进入。

[旧 v1–v4 字段手册](../../archive/creator-guides/world-pack-authoring-v1-v4.md) 仅供历史查阅。当前不提供 `worldpack init`，不需要旧 `--action-groups` / `--interactions` 开关。
