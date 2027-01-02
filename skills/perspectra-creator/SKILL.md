---
name: perspectra-creator
description: 把构想、角色卡或大纲做成可试玩的 Perspectra v5 世界，按作者反馈接续同一作品、验证并交接。也用于直接改包、酒馆卡迁移、编辑器协作和原生预设。
---

# Perspectra 创作

先用作者给的材料确定玩家、出场角色和第一件可玩的事。可持续编辑的作品使用 v5 源目录。有目标程序时，用它核对实际支持和玩家能看到的结果。

## 选择本次工作

- 从一句构想、角色卡、大纲开场，或接手续作、按试玩反馈推进下一幕，读[逐幕创作与接手](references/authoring.md)。多轮作品可在作者工程中沿用现有记录或取用 [AUTHORING.md 模板](assets/AUTHORING.md)。
- 只咨询时直接回答。明确的一次小改直接定位原包、改动并核对效果，可跳过工作区模板。
- 原创或修改源包：读[源包与人物](references/world-pack.md)和[直接写文件](references/editor-handoff.md#直接写文件)。可用随附脚手架和活动模板，无需编辑器 CLI。
- 配合作者：读[与编辑器协作](references/editor-handoff.md#与编辑器协作)，沿用现有源目录、ID、草稿和布局，并交付可重开的导出包。
- 酒馆角色卡分析／转换：读[酒馆卡迁移](references/tavern.md)。本 Skill 已收录旧 tavern-to-perspectra 的提取器、容量分析与迁移／验收方法，不依赖另装旧 Skill。只评估时不建包；明确转换时继续完成源包与所需规则。
- RPG 玩法（战斗、队伍、副本地图）：读[RPG 玩法](references/rpg.md)，在包里写 `rpg.json`。
- 从零写一种玩法，或把它做成可跨作品安装的原生插件：读[玩法插件与 SDK](references/gameplay-plugins.md)，内含两种入口、可复制示例、宿主服务清单与验收步骤。
- 条件遭遇、委托和奖励抽取：按作品已有变量写[遭遇与委托表](references/gameplay.md#遭遇与委托表)，用同一份条件预览匹配和排除原因。
- 跑团玩法（AI 主持人、可信掷骰、检定）：读[跑团玩法](references/trpg.md)，在包里写 `trpg.json`。
- 预设创作／修改：读[原生预设](references/presets.md)，按包推荐或命名交换格式输出。仅做预设时不生成游戏包；同时迁移卡和创作预设时共用本次选定人物及风格。

按作者指定的原卡、作品与还原范围工作。大型卡按原始条目和可玩路线记录覆盖、差异与剩余工作。

## 找到目标程序

创作只需要能写文件。运行 skill 中的 .mjs 工具可用系统 Node 或程序内 runtime/node.exe。需要校验时，使用目标程序的 worldpack.cmd，先看 --version、--help；编辑器命令另查 editor --help。目标源格式为 worldpack-source/v5，编译制品为 worldpack/v5。多个程序可能共用版本号，按实际可用命令和运行结果交付。只有 skill 时可完成源包，注明尚缺哪些运行验证。

目标构建的 `--help` 提供 `catalog` 时，先用 `worldpack.cmd catalog definitions` 查内置声明，用 `worldpack.cmd catalog list` 找配置示例，再用 `catalog detail <id>` 查提供者版本、配置字段、依赖、示例和验证命令。示例清单片段合并到原包，按本包稳定 ID 补齐所列条件。示例只覆盖部分内置定义。按 `capability.editor.path` 和 `fields` 找表单，区分 `readOnly`、`scriptOnly`。用 `editor capabilities` 核对本包声明，按 `verify` 检查重新导出的作品。即使 `catalog coverage` 或快照比对通过，仍须重开作品检查字段、引用、未改文件和实际回合。旧构建没有目录或查不到 ID 时，按本版帮助、随包参考和实际运行记录支持范围，未经核对的能力记为待确认。

## 创作或修改

需要把成果交给作者继续编辑时，先查[工作台协作与读写命令](references/editor-handoff.md)。优先保留可编辑的变量、节奏、反思、牌桌和知识配置。活动的固定参与者、结果受众、状态告知和唤醒机会分别验收，用同场参与者、同场旁观者和异地角色对照。已有手写状态、节拍和活动要保留作者源码，勿改写生成段。把插件依赖、网页能力声明与本机安装和授权分开核对。游戏中的创作者信息只提供本局观察。

先给一段玩家与角色的互动例子，明确核心角色、开场、信息差和当前确实要追踪的玩法。普通文案与目录选择可自行决定；只有答案会实质改变作品时才询问。用户要求完整作品时，脚手架只是起点，继续实现内容和必要规则，不能以空模板代替交付。

世界包新作品用脚手架创建**不存在的新目录**，随后把人物、地点和认知改成用户的内容：

```powershell
& '<程序目录>/runtime/node.exe' '<skill目录>/scripts/create-world.mjs' '<作品目录>' 'pack:my-world' '我的世界'
& '<程序目录>/worldpack.cmd' validate '<作品目录>'
& '<程序目录>/worldpack.cmd' test '<作品目录>'
```

脚手架仅生成一个玩家、一个 NPC、一个地点的文件结构，不含剧情、玩法脚本或固定结局。编辑已有作品时先读清单与相关文件，不运行脚手架覆盖它。独立作品使用新 packId，发布内容更新时提升 packVersion；不要改旧存档或强行修改摘要来续玩新内容。

试玩时要保留可重复进入的进度，用「保存进度」建立故事节点。宿主会压缩并回收失效的内部回合起点，勿依赖 `.tail` 下的文件路径、格式或保留时长。

读 [源包与人物](references/world-pack.md) 了解文件引用、初始认知和知识。涉及物品、客观状态、活动（含多场、自动开始和隐藏回合）、剧情节奏、角色自主、短信、插件或界面时再读 [玩法扩展](references/gameplay.md)，有物品规则需求才使用 `assets/status-items.js`；只想换官方舞台的配色、字体或卡片样式时，复制 `assets/theme.css` 到作品的 `frontend/theme.css` 再改。

多个玩法共用状态时，先读[共享状态与引用检查](references/gameplay.md#共享状态与引用检查)。保留一个定义，分别核对谁知道、谁能提议改变和谁会得到行动机会。改名、删除前先查影响。

同一个动作同时用于平时和活动时，先读[复用操作与角色授权](references/gameplay.md#复用操作与角色授权)。核对目标构建有 `operation-grants` 命令。只注册一次基础操作，把活动限制和局部结算留给绑定。用未授权角色和暂停后的同一操作分别验收。

- 角色的情绪、好感、信任等主观态度默认写进人设、预设、记忆与对白；只有用户明确要追踪这项机制时才设计数值。
- 不将秘密塞入公开描述、公共前端或全员初始观察。背景设定与亲身经历分开；知识条件只检查接收者授权的材料，不能靠条件扩大文档受众。
- 重要位置、物品归属与明确追踪的状态由 Action／规则／事件路径裁定。普通姿态和语气保留自由，不扩成闭合动作码；拒绝后不靠台词或旁白补成成功。
- 调度给角色机会，不能代替它决定态度与行为；固定脚本演出只用于用户确实需要的片段。
- 酒馆原卡、HTML、EJS 和第三方脚本先当数据静态阅读，所需逻辑另写包内代码，不直接执行原卡。复杂迁移单独列出待核查内容，不把本 Skill 当自动兼容层。

## 用推演自查

要录制标准用例、调试角色回复或与作者同看一次运行，先读[世界帧调试与标准用例](references/frame-debugger.md)。用 `worldpack debug --help` 确认目标程序支持，再查询真实工具与候选。调试只在隔离实例进行。工作台按 `#` 加 `trace.entries[].index` 定位记录。先对齐实例和路径，分别核对世界帧号、工具实际回填和角色投递。回复未使用时，在同一条路径的 `report.routes[].unused` 中核对步骤和决策点。

需要从同一快照对照多套外部策略时，先[区分调试与评测](references/frame-debugger.md#选择调试或评测)。`worldpack env` 是实验性源码入口（2027-01-01 核对），使用前查目标程序的 `worldpack env --help`。

已有工程时优先调用 `worldpack editor assistant-capabilities <包目录> [--query <关键词>] [--activity <活动键>]`。使用返回的完整标识查单项详情，结果不完整时缩小范围。第三方插件需要在命令末尾添加 `--plugins <本机设置.json>`。命令失败时不要复用上次结果，不要把本机设置送给模型。

目标构建支持时，用 `worldpack catalog definitions` 查看内置插件和功能。打开作品后改用「设置 → 工程能力」或 `worldpack editor capabilities <包目录>` 核对已选插件、状态归属和活动操作。单项查询追加返回的完整标识。草稿需要导出推演，当前角色能否执行要查当时的候选和裁定。

升级前保存完整目录快照。使用 `worldpack catalog check <引擎基线.json>` 或 `worldpack editor capability-check <包目录> <工程基线.json>` 核对声明和历史数据版本。用 `catalog coverage`、`editor capability-report <包目录>` 查缺项。退出码 2 代表报告发现问题，复核项另看 `review`。需要手册时取 `catalog docs`、`editor capability-docs <包目录>` 返回的 `markdown`。运行时提供方和玩家候选从创作者检查器「世界 → 运行能力」核对。

用「设置 → 插件配置」或 `worldpack editor plugin-configs <包目录>` 确认本工程可修改的条目和专页。编辑已授权插件、保留扩展字段和处理冲突见[玩法插件说明](references/gameplay-plugins.md#用工作台编辑插件配置)。

按 `editor plugin-configs` 的真实字段、引用和诊断填写配置。用 `editor operation-grants` 检查授权，`editor tests-book` 查操作参数。自定义输入只覆盖本步明确设置的值。保留原始 JSON，导出后用同份测试复验。详见[声明与试玩](references/gameplay-plugins.md#用工作台编辑插件配置)。

用工作台「流程地图」或 `worldpack editor pack-flow <包目录>` 查看全包流程。多阶段、多结局作品可按[编辑器交接说明](references/editor-handoff.md)维护可选的 `creator-flow.json`。

配置开局归属、容器或物品模板时，按[物品与容器的 CLI 操作](references/editor-handoff.md#物品与容器的-cli-操作)先用 `editor item-placement` 预览，再将 `saveRequest` 交给 `record-save`。查已选模块的组件目标、物理权限、时间钩子和所需服务用 `editor capabilities <包目录> --include-gameplay`。查操作具名工具和潜在冲突用 `editor operation-tool-guidance <包目录>`，实际候选需在对应协议和场景验证。

使用 `editor location-exits` 预览单向出口、`editor state-references` 核对组件适用范围、`editor upgrade-check` 检查候选源包与已有存档的兼容性。请求示例与只读范围见[地点、组件和存档预检](references/editor-handoff.md#地点组件和存档预检)。

先查目标程序的 `--help`。用 `editor records` 核对对象 ID，用 [simulate 单剧本推演](references/gameplay.md#推演脚本)探索动作和状态。构建提供 `accept` 时，对正式导出的完整源目录按[清单与断言示例](references/gameplay.md#交付验收)运行。按 ID 筛选用于局部回归。当前版本的交付结论、旧构建的可验范围及同版试玩，按[交接时怎样记证据](references/authoring.md#交接时怎样记证据)记录。

## 校验与实际运行

有永久告别、失踪或分队的章节，按[角色退场](references/gameplay.md#角色退场)安排各人的可达地点、队伍与回程，再用已经开门的地图试着让她跟来。

凡是脚本写了「某角色告诉玩家、答应或亲手交给玩家某物」，就在下一轮用自然语言回头问这个角色。分别核对玩家看见的文案、当事人有权收到的观察、实际对白与世界状态。再问一位没在场的人。活动等待选择时，按作者意图设置自由发言、固定台词或禁言。允许自由提问的作品，在原选项上直接问在场角色，聊完再选一次。[活动发言与剧情选择](references/gameplay.md#活动发言与剧情选择) · [正式 Host 试玩入口](references/tavern/validation.md#用命令行做真实模型试玩)

用目标程序的 `validate` 修正文件、引用和资产错误，再运行 `test`。读取退出码及 JSON；非零失败不得当成功。包契约诊断通常有 `details.diagnostics[].file/jsonPointer/message`，命令错误使用 `INVALID_REQUEST`。

当前 CLI 的 `validate` 编译源包、校验启用的插件组合，检查已声明的共同玩法脚本及绑定前端。活动具体分支、知识命中、玩家可见结果仍需推演或实玩。`test` 只编译适配，`assertionsExecuted: 0`；`compile` 的 JSON 制品不替代 Launcher 所需的完整源目录。预设另用 `preset validate <file>` 或包推荐的 `preset validate <file> --pack`，它们复用原生校验器，只检查字段／宏／正则语法，不证明风格效果。不要使用 `activate` 冒充完整游戏启动或断言执行。

把完成的源目录载入本版本 Launcher，在**新实例**中检查启动与扩展配置，然后按作品核心循环检查自然回应、信息差、可见选项、规则拒绝和成功后状态；需要续玩时再验证停止与重新启动。后台记忆整理、模型调用、外部服务沿用用户已有授权，未授权或缺少配置时完成其余工作并明确未验证项，不索取或记录明文凭证。

复现长期召回或注意力问题时，核对 Launcher「全局设置 → 嵌入模型」中的两项选择和高级参数。记忆默认优先使用本机 Ollama 的 EmbeddingGemma 2，可回退到随程序分发的 E5。注意力默认只用本地词语。玩家手选云端后会发送相应记忆或观察文本。不要把服务地址、凭证、模型权重或玩家设置写进世界包，也不要在试玩时擅自开启云端嵌入。

游戏源文件和程序运行环境分开保存；不改程序 runtime，不写历史数据目录，不把原始角色卡、凭证、数据库、模型请求和私人日志装进公开作品。后端玩法脚本是可信代码，前端沙箱不意味着任意游戏包都安全。

交付说明玩家能做什么、源目录位置、所需程序版本、校验结果、宿主启动和真实模型试玩各自的范围，以及已接受的限制。没有实际运行的步骤写成待验收步骤，不标成通过。用户没要求时不发布、推送或安装额外插件。
