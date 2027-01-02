# Perspectra

**语言 / Languages：[简体中文](README.md) | [English](README.en.md)**

**以角色为中心的 AI 原生游戏引擎。**

你和几个 AI 角色共处同一个世界：每个角色由模型单独扮演，只知道自己看到和听到的事，自己决定说什么、做什么；钥匙在谁手里、谁进了哪个房间，由程序按规则记录，不靠模型“记住”。创作者只需编写**世界包**即可定义人物、地点、规则、活动与界面，将 Galgame 的人物互动、RPG 的规则与探索、生活模拟 SLG 的日常与经营放进同一个持续运转的世界。

> **让模型负责扮演角色，让系统负责维护世界，让玩家真正参与游戏，让创作者定义游戏的可能性。**

[产品愿景](docs/current/vision.md) · [快速开始](#快速开始) · [创作自己的世界](#创作自己的世界) · [文档导航](docs/README.md) · [技术文档](docs/current/architecture/README.md)

项目核心功能已基本完备，当前处于**稳定与优化阶段（公开测试中）**，适合试玩、世界包创作与插件扩展；暂不建议直接用于需要长期商业运维的大型正式项目。原项目名为 Cordis World，部分代码与历史文档仍保留旧名。

桌面启动器支持导入 v5 源目录或 ZIP。首次导入后，保存连接并选择「用于当前档案」，再点击「开始游戏」。缺少本地记忆资源时，可在设置中开启轻量模式，下次启动生效。主页「继续上次进度」延续当前时间线游玩。「进度与存档」可从保存点分叉创建新时间线，原进度保留。如需从头游玩，请选择「作品菜单 → 游玩档案 → 新建档案」。详见[玩家指南](docs/current/guides/player-playtest.md)。

普通角色决策默认优先使用原生多工具调用。接口明确拒绝工具格式且额度允许时，自动尝试单工具。可在启动器「模型接口 → 编辑连接 → 高级设置」固定工具格式。详见[模型接口协议](docs/current/model-protocols.md)。

使用官方模型通道和 OpenAI 兼容 Chat 原生多工具时，同一角色再次唤醒会默认尝试在原消息后追加已确认的行动与新观察。授权、场景许可或预设变化时会重新组装。可在连接的「缓存适配」中选择「不主动优化」退出。详见[角色缓存适配与观测](docs/current/model-protocols.md#角色缓存适配与观测)。

## 它和普通 AI 角色扮演有什么不同？

假设玩家在客厅问了一句“谁看见我的钥匙了？”。客厅里的 A 和 B 听见了，厨房里的 C 没听见——而 C 刚才悄悄把钥匙放进了口袋。

![同一个问题，两种处理方式：常见 AI 角色扮演把所有内容放进一段共享的聊天记录；Perspectra 由世界记录事实，每个角色只看到自己能看到的](docs/current/assets/readme/keys.zh.svg)

在 Perspectra 里，A 可能会凭印象答“在桌上”，C 可以装作不知道，但钥匙到底在谁手里，不会因为谁说错了话或撒了谎而改变。核心差异有三点：

- **认知隔离**：每个角色只能看到和听到自己有权知道的事，角色会误解、隐瞒，也会被骗。
- **事实与叙事分离**：物品归属、角色位置等受控状态由程序规则裁定并记录；角色嘴上说“钥匙在我手里”不会凭空改变归属，但对白、语气与神态仍由模型自由发挥。
- **角色自主**　同场交谈时，直接叫到名字的角色优先获得回应机会。角色自己决定接话、行动还是沉默。私有习惯默认只供参考。开启[自动执行](docs/current/guides/story-pacing.md)后，只有已授权的版本能执行。角色刚刚主动改道或被当面叫住时，自动移动会让路。

一轮互动大致按“提出行动 → 规则裁定 → 按视野分发 → 角色各自决定并再次裁定”推进：

![一轮里发生了什么：玩家行动，规则裁定并记录，按位置分发，角色各自决定，角色的行动再经裁定，回合结束](docs/current/assets/readme/round.zh.svg)

## 目前能玩到什么？

- **自由对话与规则行动并存**：输入框里的内容始终当作说话或自我表现处理；移动、拿取或交出物品等会改变世界事实的操作，需通过规则选项发起并经过裁定。[交互与裁定](docs/current/architecture/interaction.md)
- **独立认知与长期记忆**。角色根据自己得知的经历修订对自己和他人的看法。Core 在后台整理这些经历并保留来源和得知时间，整理会使用记忆模型。[认知与记忆](docs/current/architecture/cognition-memory.md)
- **可组合的“活动”玩法**：创作者可以把晚餐、约会、料理比赛、狼人杀、卡牌牌桌或回合战斗组织成一场活动，定义阶段、临时规则、私密信息与结算；活动结束后回到普通日常。[活动与状态](docs/current/guides/activity-and-variables.md)
- **角色的初始关注**　作者可以给 NPC 写下开局就在意的事，例如“合练临时缺人”。角色看到相关线索时可以主动回应，也可以继续做手头的事。默认在本机匹配，独立复核模型需另行配置。[填写示例](docs/current/guides/creator-fields-world.md)
- **自主行动、跨场景通信与剧情节奏**　玩家进出地点时，目击者会记住这次移动。注意力命中或剧情触发时，角色仍可主动回应。两处行动互不影响时，后室角色可以在前室角色想好答复前拿起钥匙。若两人争抢同一份资源，规则按派发顺序裁定。角色还可以通过通讯录发私信。创作者可配置事件疏密、历法世界事件或玩家能关闭的“节拍”刺激。[创作者运行时](docs/current/architecture/creator-runtime.md) · [剧情节奏](docs/current/guides/story-pacing.md)
- **故事线、摘录导出与多模型支持** 支持存档分叉续玩、最近一回合重新生成、从已提交经历导出故事摘录，以及按角色分别指定模型与预设。引擎压缩[回合起点](docs/current/tail-round-regeneration.md)，回收已失效的内部副本，保留手动保存节点。[故事线](docs/current/storylines.md) · [模型预设](docs/current/model-presets.md)

> **试玩现状与代价**
>
> 目前已在小样本真实模型试玩中验证过同居日常、晚宴、谁是卧底、狼人杀、约会邀请及多角色物品博弈，尚未验证超长游玩的稳定性。由于每个角色需单独调用模型，一轮互动会发起多次请求，等待时间（以往试玩中常见每轮 5～47 秒）和 token 消耗明显高于单次对话生成；同时，真实模型仍可能出现偶发格式错误、叙事越权或声明了动作却未执行的情况。早期小样本验收记录见[历史状态快照（2026-10）](docs/archive/snapshots/PROJECT-STATE.md)。

[冻结上下文](docs/current/creator-debug-api.md#角色心智)按角色追加已授权的经历和论坛等列表条目。默认原生 Chat 使用地点 ID 移动、用本步编号选择交互，显式启用编号菜单时移动也用编号。进出活动时复用公共工具定义，当前可用工具和候选随本步许可更新。活动每步只接受一次表达、一个行动或沉默。普通回合允许发言后继续行动时，角色也可以在发言时主动结束本次唤醒。比较用量时请分别看首次调用、后续调用和整局未命中输入量。

## 外部程序接入与运行时扩展（实验性）

核心只守住世界事实、认知隔离与原子提交；在此之外，Perspectra 正在推进外部程序接入与运行时扩展。以下能力均已合入 `main`，但仍处于实验阶段，接口、边界与真实模型体验仍在持续演进：

### 外部程序接入

- **双向连接独立进程、设备与外部游戏**：通过玩家在本地启用的宿主原生插件（`.mjs`）配合世界包模块，宿主可连接独立进程、TCP 设备或外部程序；仓库内已包含 **Unity 6.6 Windows 双向联调示例**、独立 TCP 回执联调台和 RPG Maker 接入桥。外部只按实际行动者返回对应席位的私有结果，并交回世界包规则裁定、原子提交与写入角色记忆。[双入口插件指南](docs/current/guides/dual-plugin-entrypoints.md) · [Unity 双向联调示例](examples/unity-bridge-lab/README.md)
- **异步回执、外部观察与受控唤起**：支持排队动作的异步最终回执、受限范围的外部观察事件注入、在权限与预算边界内定向唤起绑定角色，以及外部拒绝与超时恢复（目前以本机回环联调与桩模型自动验收为主，并非通用 Unity SDK）。

### 运行时扩展

- **可替换运行机制**：调度器、长期记忆、角色循环、剧情节奏、模型传输等运行时模块均可替换为自定义插件，不必修改引擎核心。[插件接口](docs/current/guides/plugin-seams.md)
- **可组合玩法插件**：支持将 **RPG 探索战斗、跑团（TRPG）、可扩展卡牌牌桌（四色接龙/身份战/密封竞价）与骰子检定**等玩法按需组合进世界包（目前以自动化或小样本验证为主）。[核心与插件规范](docs/current/architecture/plugin-standard.md) · [RPG](docs/current/guides/rpg.md) · [TRPG](docs/current/guides/trpg.md) · [卡牌](docs/current/guides/cards.md)
- **活动专属舞台与自定义前端**：除整部作品的自定义网页外，还可以为单个活动绑定独立的 HTML/CSS/JS 沙箱页面（如地图、便笺、战斗面板），订阅授权视图、提交合法操作，或嵌入现场对话与短信浮窗。[活动专属舞台](docs/current/guides/activity-stages.md) · [自定义前端](docs/current/guides/web-ui.md)

## 快速开始

目前没有最新预编译安装包，请直接从源码运行。

- **环境要求**：Node.js 22.19+ 或 24+、仓库锁定的 `pnpm@11.7.0`。
- **原生桌面端额外要求**：Rust / Cargo、Windows 构建工具，以及[本地记忆环境](packages/memory-core/README.md)。

### 方式一：启动桌面 Launcher（推荐）

桌面 Launcher 提供游戏库、独立游玩档案、多模型连接与按角色选模型。左下角可搜索作品或切换简洁视图，启动按钮旁的「作品菜单」可管理当前作品。游戏运行时点「Perspectra Studio → 运行调试」，可在对话旁核对每个角色收到的观察，定位到对应事件，或查看私有策略、注意力计数和最近决策的模型用量。详见[边玩边检查](docs/current/guides/creator-playtest.md#2-用-launcher-测试)。

在「全局设置 → [嵌入模型](docs/current/guides/player-playtest.md#嵌入模型)」分别选择长期记忆与注意力服务，展开「高级设置」调整参数。长期记忆优先使用本机 Ollama 已安装的 `embeddinggemma-2:latest`，不可用时回退到随包提供的 E5。注意力默认只匹配本地词语。两者都可手动选择 OpenAI 兼容的嵌入接口。选择云端前请确认愿意发送相应文本。

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
corepack pnpm@11.7.0 launcher:desktop
```

### 方式二：仅运行本机网页版（无需 Rust）

先启动你的模型服务，设置好接口与模型名称后直接启动示例世界：

```powershell
$env:PERSPECTRA_MODEL_ENDPOINT = "http://127.0.0.1:8046/v1/chat/completions"
$env:PERSPECTRA_MODEL = "gemini-3.7-flash"
corepack pnpm@11.7.0 experience:web `
  --pack examples/public-world `
  --data-dir .tmp/my-playtest
```

默认走 OpenAI 兼容 Chat Completions。使用 Responses API 时把 `PERSPECTRA_MODEL_PROTOCOL` 设为 `openai-responses`，将 `PERSPECTRA_MODEL_ENDPOINT` 指向 `/v1/responses`。另支持 Anthropic Messages 与 Google Gemini，详见[模型接口协议](docs/current/model-protocols.md)。如需密钥，请通过 `PERSPECTRA_MODEL_API_KEY` 环境变量传入，切勿写入世界包、脚本或公开终端输出中带访问令牌的本机 URL。无本地 E5 记忆资产时可加 `--memory-none` 进行纯离线调试。

参考：[模型接口协议](docs/current/model-protocols.md) · [Launcher 说明](apps/launcher/README.md) · [创作者与真实模型试玩指南](docs/current/guides/creator-playtest.md)

## 创作自己的世界

创作者用 **World Pack v5** 定义角色、地点、初始认知、规则、活动和舞台。在 Launcher 右上角点「Perspectra Studio」，选择「新建或打开作品」或「编辑当前作品」。按 `Ctrl+K` 找对象，在地图上安排角色，为活动指定参与者与结果受众，推演路径并保存成测试用例。点「启动」会保存当前编辑并交给启动器，使用正式档案和在启动器中选好的游玩模型。尚未选择模型时会先打开配置页。命令行入口为 `corepack pnpm@11.7.0 worldpack editor serve`。

打开「规则与玩法 → [工程能力](docs/current/guides/world-workbench.md#查询工程能力)」，可以按来源查找活动、操作和状态，查看版本和直接依赖，并跳转到对应配置页。命令行用 `worldpack editor capabilities <源包目录>` 查询同一份目录。运行时仍需按角色和世界状态裁定操作。

在[世界帧调试器](docs/current/guides/creator-playtest.md#世界帧调试与外部协作)里可按回合回看真实提交、角色决策和断言，查明哪些角色收到了线索、哪些操作获准。展开活动提交里的「玩家菜单」可对照玩家当时看到的选项。工作台与外部 Agent 可接力操作同一个隔离实例，用同一份标准用例重放。核对结果时，输入 `#` 加记录号即可在当前历史范围内定位。玩家包和验收套件分别导出。

要从同一起点比较多套外部策略，可用 `worldpack env` 在本机创建隔离实例、分叉或恢复快照，按角色读取授权内容和核对实际裁定。详见[环境模式指南](docs/current/guides/environment-mode.md)（实验性源码入口，2027-01-01 核对）。

插件开发者可以给现有声明添加[状态引用、字段提示和测试参数](docs/current/guides/registry-authoring.md)。工作台可据此提供配置表单和操作候选，作者可以用同一份声明做命令行复验。

让校庆开幕牌同时影响摊位选择、普通操作和角色自主机会。用[共享状态与校庆样例](docs/current/guides/shared-state.md)检查哪些角色知道变化、改名会影响哪些规则。

在「日常交互」定义一次搜查，在角色页给澄授权，再让勘查簿记录活动中的成功次数。显式声明的 `native` 工具在自由探索和活动中都可按授权出现。冻结上下文中的 `auto` 操作通过 `interact` 选择本步候选。参见[统一操作与可运行样例](docs/current/guides/unified-operations.md)。

用[工作台能力表](docs/current/guides/creator-editor-coverage.md)区分表单、源码和运行时能力。升级后用旧稿保存、重开并导出，核对未编辑的文件和真实回合。开发检出可用 `corepack pnpm@11.7.0 test:creator-coverage` 复查登记与历史作品。

「工程能力」里的[核对报告](docs/current/guides/world-workbench.md#核对覆盖和升级兼容性)会列出漏登记的能力。用 `worldpack catalog coverage` 核对引擎内置声明，升级前后可保存目录快照并比较。运行中的世界可从创作者检查器查看实际装配与玩家候选。

外部创作助手可以直接调用 `worldpack editor assistant-capabilities <源包目录> --query 积分`，也可加 `--activity <活动键>` 限定范围。命令返回[精简的查询结果](docs/current/guides/world-workbench.md#让外部助手从命令行查询)，无需启动模型。

在「规则与玩法 → [插件配置](docs/current/guides/world-workbench.md#编辑已选插件的配置)」查看当前作品可编辑的插件。纸牌可以直接选参与角色、调整决策方式和竞价奖励。其他提供配置声明的玩法共用字段表单，也可以编辑完整 JSON。

仓库自带[门廊便笺](examples/public-world/README.md)，可直接载入或离线推演。以下其他示例需另行准备，已有对应本地目录时可对照使用。

- `examples/world-packs/model-girls-official`：官方序章与晚餐、私密交流、跨日回访等基础日常。
- `examples/world-packs/model-girls-sweet-days`：《屋檐下的心动日程》，同居恋爱与生活安排，含《谁是卧底》等可重复游玩活动。
- `examples/world-packs/model-girls-dinner`：《赔罪晚宴》，没有序章和预定结局的四人晚宴。
- `examples/world-packs/model-girls-werewolf`：7 人局狼人杀实验，验证身份隔离与跨局记忆。
- `examples/world-packs/card-table`：《纸灯牌桌》，展示四色接龙、身份战与密封竞价，含私有手牌与存档分叉。
- `examples/world-packs/prototype-g1`：两房间、角色与基础物品交互的最小教学示例。

### 使用创作 Skill 与校验命令

仓库内提供了 `skills/perspectra-creator`（整合原创世界包制作、酒馆 PNG/JSON 角色卡静态提取迁移与原生模型预设创作），将其复制到你的 AI 编码工具 Skill 目录即可辅助生成世界包。写完后可在仓库根目录校验：

```powershell
corepack pnpm@11.7.0 worldpack validate 'D:\我的游戏'
corepack pnpm@11.7.0 worldpack test 'D:\我的游戏'
corepack pnpm@11.7.0 worldpack preset validate 'D:\我的游戏\model-preset.json' --pack
```

> `worldpack test` 仅验证编译与静态适配（`assertionsExecuted: 0`），通过后仍需在 Launcher 中新建实例并用真实模型试玩验收。

参考：[整包创作工作台](docs/current/guides/world-workbench.md) · [编辑器能力与边界](docs/current/guides/creator-editor-coverage.md) · [活动编辑器](docs/current/guides/activity-editor.md) · [World Pack v5 创作指南](docs/current/guides/world-pack-authoring.md) · [活动与状态](docs/current/guides/activity-and-variables.md) · [剧情节奏](docs/current/guides/story-pacing.md) · [自定义前端](docs/current/guides/web-ui.md) · [插件接口](docs/current/guides/plugin-seams.md)

## 开发、文档与反馈

运行自动检查与 Launcher 测试（仅验证机制与类型边界，不能替代真实模型试玩）：

```powershell
corepack pnpm@11.7.0 check
corepack pnpm@11.7.0 launcher:check
```

<details>
<summary>查看代码分层示意</summary>

![代码分层：世界包、可替换的机制、宿主、核心；另有启动器、舞台、模型服务和长期记忆在不同进程里运行](docs/current/assets/readme/layers.zh.svg)

阅读源码建议从上往下：世界包脚本由 `packages/providers` · `plugins` 解释，`apps/host/src/runtime` 将结果绑定到具体角色，最终由 `packages/core/src/application` 与 `packages/core/src/store` 原子提交。各模块详细职责见[模块地图](docs/current/architecture/modules.md)。

</details>

| 想了解什么 | 入口 |
| --- | --- |
| 产品愿景与设计取舍 | [产品愿景与核心设计理念](docs/current/vision.md) |
| 文档总索引与历史快照 | [文档导航](docs/README.md) · [历史状态快照（2026-10）](docs/archive/snapshots/PROJECT-STATE.md) |
| 代码架构与核心机制 | [代码技术文档](docs/current/architecture/README.md) · [功能源码导航](FEATURE_MAP.md) |
| 试玩、创作与脚本指南 | [当前指南索引](docs/current/guides/README.md) |
| 便携构建与发布流程 | [构建说明](scripts/release/BUILD.md) |
| 调试 API 与开发约束 | [创作者调试接口](docs/current/creator-debug-api.md) · [AGENTS.md](AGENTS.md) |

欢迎通过 [GitHub Issues](https://github.com/YouLan5418/Perspectra/issues) 反馈 Bug 与试玩体验（可参考[反馈模板](scripts/release/feedback-template.zh-CN.md)）。**请勿公开 API Key、原始模型请求、完整数据库或角色私密日志。**

## 许可证

除另有标注外，本项目原创源代码采用 [GNU Affero General Public License v3.0（AGPL-3.0-only）](LICENSE) 许可证（仅第 3 版）。第三方代码、依赖和美术素材遵循其各自的许可证或权利说明。
