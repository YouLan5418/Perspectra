# 模型接口协议

角色决策与玩家意图经 [pi-ai](https://github.com/earendil-works/pi) 发出，支持 OpenAI 兼容 Chat Completions、OpenAI Responses、Anthropic Messages 和 Google Gemini Developer API。按连接指定协议，按角色选择决策和记忆整理模型。原有 `openai` 连接沿用 Chat Completions。

## 配置

例如让普通角色使用 Flash、重要角色 Claude 使用更强模型：先添加两条连接，在实例“模型 → 修改”设置默认决策模型，再在“按角色单独设置”取消 Claude 的“跟随默认”，选择另一连接和模型。记忆整理默认跟随该角色的决策模型；取消对应勾选后可单独选择。保存并重新启动生效，游戏详情显示“另有 N 个角色单独配置”。模型选择不支持角色组；角色组仍只用于预设。

Launcher 设置窗口（右上角 ⚙）的“模型接口”管理多条模型连接，每条连接记住名称、协议和规范化的接口地址，可以“查看模型”列出该接口当前可用的模型。本局抽屉的“模型”页从这些连接里选对话模型。API Key 按连接存入 Windows 凭据管理器，重启 Launcher 后仍在。它不写入 `launcher.json`、实例配置或分享文件，只在列模型、测试连接和启动游戏时由桌面壳读取并随请求传给 Node 后端。对话模型的“测试连接”与游戏走同一条 pi-ai 流式通道，所以也能发现接口不支持流式的问题。

嵌入连接在[全局设置 → 嵌入模型](guides/player-playtest.md#嵌入模型)中单独选择。OpenAI 兼容连接将 `/chat/completions` 换成 `/embeddings`，也可填完整的 `/embeddings` 地址作为专用连接。使用 HTTPS，本机回环地址还可使用 HTTP。测试和实际调用都发送文本数组，读取按 `index` 排序的浮点向量。输出维度填 0 时省略 `dimensions`。本机 Ollama 模式单独探测 `/api/tags`，仅向已安装并标为本地嵌入模型的 `/api/embed` 发送文本。请求失败或向量不完整时游戏尝试回退 E5，测试按钮直接报告首选服务的错误。

可以填完整地址，也可选厂商预设或填基址。OpenAI 兼容 Chat 的根地址补全 `/v1/chat/completions`，OpenAI Responses 的根地址补全 `/v1/responses`。已有 `/v1` 时只补操作路径，保留网关前缀。Anthropic 根地址补全 `/v1/messages`。Google 根地址默认使用 `/v1beta/models`，请求时按模型选择补全。

列模型的地址由完整请求地址推导：两种 OpenAI 协议分别把末尾 `/chat/completions` 或 `/responses` 换成 `/models`；Anthropic 把 `/messages` 换成 `/models` 并跟随分页；Google 取 `/models/模型:generateContent` 前的 `/models` 并只保留支持 `generateContent` 的模型。网关不提供列表时会提示失败，仍可直接输入模型标识。

| 协议 | 完整请求地址示例 | pi-ai API | 认证 |
| --- | --- | --- | --- |
| OpenAI 兼容 Chat（`openai`） | `https://服务地址/v1/chat/completions` | `openai-completions` | Bearer |
| OpenAI Responses（`openai-responses`） | `https://api.openai.com/v1/responses` | `openai-responses` | Bearer |
| Anthropic Messages | `https://api.anthropic.com/v1/messages` | `anthropic-messages` | x-api-key |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/models/模型标识:generateContent` | `google-generative-ai` | x-goog-api-key |

DeepSeek 官方填 `https://api.deepseek.com/chat/completions`（OpenAI 兼容）或 `https://api.deepseek.com/anthropic/v1/messages`（Anthropic）；Ollama 填 `http://127.0.0.1:11434/v1/chat/completions`。pi-ai 需要 SDK 式的基础地址，适配层按协议去掉末尾操作路径；Anthropic 补全后须以 `/v1/messages` 结尾，保存连接时就拒绝其他路径，避免保存成功后才在调用时失败。Google 的实际 URL 模型段以模型标识字段为准；地址中不允许 API Key 查询参数。Google 只支持 Developer API 的 API Key 认证，没有接入 Vertex AI / OAuth；Google 协议的连接必须填写 Key。

源码网页入口不读取 Launcher 配置，由环境变量拼出一个默认目标：`PERSPECTRA_MODEL_ENDPOINT`（完整地址）、`PERSPECTRA_MODEL`、可选 `PERSPECTRA_MODEL_PROTOCOL=openai|openai-responses|anthropic|google`（默认 openai）、`PERSPECTRA_MODEL_API_KEY`、`PERSPECTRA_THINKING_LEVEL`。地址或模型缺失时直接报错，不再回退到内置默认地址。Launcher 启动游戏时只传 `PERSPECTRA_ROLE_MODELS`（全部解析后的目标，不含 Key）与 `PERSPECTRA_MODEL_KEYS`（仅被引用到的连接 Key），游戏进程读取后立即从环境删除 Key。

## 角色工具调用

官方模型通道在连接未指定 `toolProtocolMode` 时使用自动模式，优先 `native_multi`。只有网关返回 HTTP 400 或 422 且明确拒绝工具格式时，才在剩余额度内依次尝试 `batch_single`、`legacy_single`。每种格式最多尝试一次切换，格式修复不触发切换，每次发送单独计费。通过宿主校验后，当前实例为该角色记住可用格式。启动器「模型接口 → 编辑连接 → 高级设置 → 角色决策工具协议」可固定任一模式，固定后不自动切换。角色覆盖沿用所选连接，记忆模型不携带该设置。切换始终使用原来的接口协议和地址。

| 模式 | 一次回复可以提交的内容 |
| --- | --- |
| `native_multi` | 分别调用表达、移动、交互等工具，每次调用单独接收回执 |
| `batch_single` | 通过 `submit_actions` 提交操作数组，合并接收回执 |
| `legacy_single` | 一次提交一个决策，允许时可在行动前附带表达 |

前两种模式可以单独查询角色本人有权回忆的经历和私信。临时活动沿用单决策，自定义模型通道和传输插件沿用自己的协议。认证失败、限流、超时、模型输出格式错误和游戏规则拒绝不会触发协议降级。连接测试只检查文本响应，验证工具兼容性还需要实际运行角色回合。

自由探索和活动中，`native_multi` 都可根据[当前合法候选](guides/unified-operations.md)生成具名操作。编号菜单中 `choice` 选择本步的目标，`arguments` 补充业务字段，无需补充时可以省略。具名工具只有一个合法候选且目标为角色当前地点时，可省略编号。名称冲突时使用通用的 `interact`。普通提案中多个业务调用按顺序检查，后一步失效不会撤回先前已完成的操作。实际调用 ID 与回执按原协议配对，名称变化不改写历史。

活动保留连接的工具协议。在 `native_multi` 下，作者显式指定的 `native` 工具随候选出现或撤回。`auto` 只在当前菜单显示名称和说明，使用 `interact` 选择编号。`batch_single` 仍在一项交互操作中填写编号。活动实例、修订号和固定参数由宿主绑定，原始业务约束仍然生效。每步只允许一次获准表达、一次获准行动或沉默。通用工具保持声明，具体权限看「当前处境」和「本步许可」。自定义查询及其覆盖的同名内置查询不会出现在活动工具列表中。活动中禁止查询和停用习惯，移动须有当前候选，固定对白须原样选取且最多一个对白片段。

### OpenAI Responses

在 Launcher 的「模型接口」选择「OpenAI Responses」。源码入口设置 `PERSPECTRA_MODEL_PROTOCOL=openai-responses`，例如将 `PERSPECTRA_MODEL_ENDPOINT` 设为 `http://127.0.0.1:8025/v1/responses`，并把 `PERSPECTRA_MODEL` 设为网关实际列出的模型 ID。连接测试与角色决策均需 SSE 流式响应。记忆整理跟随该连接时还需支持非流式 JSON，嵌入模型仍单独配置。

- 按[函数调用规范](https://developers.openai.com/api/docs/guides/function-calling/)在 `tools` 直接声明 `name` 和 `parameters`。显式使用 `strict: false` 保留可选参数，沿用 Host 的完整校验。`native_multi` 使用 `tool_choice: "auto"`，两种单工具模式指定 `submit_actions` 并关闭并行调用。
- 每次请求发送 `input`、`store: false` 和 `max_output_tokens`，不引用服务端 `previous_response_id`。原生多工具和批量工具续步按 `call_id` 回传 `function_call_output`，传统单决策沿用上下文中的行动结果。需要回送的[加密推理项](https://developers.openai.com/api/docs/guides/reasoning/)只在当前角色本次唤醒内使用，不进入检查器或下次唤醒。
- 等待响应完成再接纳工具提案。流中断、拒答、未完成、调用 ID 缺失或重复时整次失败。网关的 HTTP 错误保留状态码与工具拒绝分类，避免把响应原文中的敏感内容转交给玩家。
- 缓存用量读取 `usage.input_tokens_details.cached_tokens`。官方地址自动使用 `prompt_cache_key`，未知网关默认不加缓存字段。跨唤醒追加时，只回放已获准保留的调用和最小成功回执。

## 角色缓存适配与观测

**跨唤醒消息追加**　官方 Host 在 `native_multi` 下默认尝试续用同一实例、同一角色的消息。OpenAI 兼容 Chat 和 Anthropic 使用 `messages`，Responses 使用 `input`，Google 使用 `contents`。每次仍会发送完整的消息列表。自动冻结下，普通角色移动填写 `locationId`，交互使用编号菜单。显式配置 `frozenContext` 时移动也使用编号。显式选择 `passive` 退出默认追加。普通交互和具名操作只有在通过本步校验、收到对应成功回执且没有携带业务输入时才有机会跨唤醒追加。活动操作不跨唤醒回放。同一活动实例和修订号下，现场、许可和私有视图都未变化时，仍可追加已核对的公聊表达或沉默。

重新组装时，窗口保留历史基线，按组核对物品与组件、认知、状态、现场、查询、规则、候选和活动等信息。自建窗以来保持不变的组放在「新增经历」前。发生变化、新增或重新获得授权的组放在新增经历之后，直到下次建窗。这样，牌局修订号变化时，仍可复用前面不变的物品清单。每次都按当前授权生成正文，已撤销的内容立即移除。简短的候选编号始终放在靠近本次刺激的位置。

Google 的 `native_multi` 冻结窗口包含物品清单时，适配器在清单末尾把角色上下文分成两条相邻的 `user` 消息。两段拼接后与原文一致。这样，即使后面的现场或活动有变化，网关仍可按整条消息复用前一段。跨唤醒追加沿用首轮的分段位置。

资料变化且此前累积的经历更长时，窗口会将这部分经历移到资料之前。检查器中的 `append` 表示逻辑窗口延续，`wireAppended` 表示实际追加了消息。供应商缓存命中量以响应中的用量为准。

引擎先按本次授权生成完整窗口，再核对预设、工具、场景受众、记忆和可用行动。条件一致时，已执行的原生调用与最小成功回执、沉默或新增观察可以接在旧消息后。地点变化仅在新旧位置都属于同一份可用目标、其他场景信息仍一致时续接。私有推理、签名、查询结果、取消和拒绝的提案不会随工具历史进入下一次唤醒。来源撤回、角色档案变化或归档移除了已发送的历史时会重建窗口。刷新记忆后仍在近期记录中的原文可以继续使用。按各协议实际组装的请求计算预算。扩展消息超出预算时先退回本次已授权的完整窗口。每个窗口都只驻留在当前实例的内存里。

**消息重建与记忆归档**　发送前按完整请求的估算输入加 512 token 协议余量检查。默认触发值为 17 万，单批整理目标为 12 万。模型可用输入容量更小时会提前检查。Core 按来源序号合并角色观察和自身经历，排除已归档部分和必须保留的最新一组。

- 可整理的经历不足一批时，先去掉旧的跨唤醒消息。若冻结窗口还积累了多版状态，按本次授权的原文、最新认知、目标和有效策略重新生成基线，重新定位刺激引用。只在需要时估算这份候选。能回到触发值以下就直接发送，下一次从这里续接。重建不调用记忆模型，也不推进归档进度。
- 可整理的经历足够一批，或去掉回放并重建后仍达触发值时，按完整来源组选择历史。实际批次可以小于目标。只有最新一组时没有可归档内容。单批目标本身不会提前触发归档。

创作者检查器展示当前授权的逻辑内容。诊断中 `rotation: append` 只表示冻结窗口延续，`wireAppended: true` 才表示上次请求的整组消息原样保留。两者都不能证明供应商命中。实际输入缓存覆盖率为缓存读取 token 总和除以同批已上报的输入 token 总和。手动关闭追加仍可能读到上游隐式缓存。

**供应商缓存字段**　下列适配独立决定额外的请求字段和请求头。自动模式对未知网关可以采用被动的字段策略，同时继续使用跨唤醒消息追加。

例如 Claude 与 Gemini 都通过 OpenCode Go 回应玩家，交替调用时各自沿用本次运行的固定会话 UUID；另一局即使使用同名角色，也分配不同 UUID。角色不需要看到这个标识，创作者不需要逐个角色配置。

Launcher 连接编辑器的“高级设置 → 缓存适配”默认为自动。只对已核对的 HTTPS 官方主机和路径主动适配；未知中转默认不加缓存字段，可以手动覆盖。解析与请求处理见 [prompt-cache.ts](../../packages/providers/src/chat/prompt-cache.ts)，实际识别范围以该文件为准。

| 策略 | 实际请求行为 |
| --- | --- |
| auto | 按接口地址和协议选择以下策略；不凭模型名字识别服务商 |
| passive | 不主动添加字段或缓存点；不能关闭上游隐式缓存 |
| deepseek-user | DeepSeek Chat 顶层 user_id；其 Messages 接口为 metadata.user_id。仅手动选择：auto 对 DeepSeek 官方解析为 passive |
| prompt-key | 给支持的接口发送 prompt_cache_key，包括 OpenAI 官方 Chat 和 Responses，以及方舟 Chat |
| prefix | 在系统前缀末尾放一个短 TTL 的 cache_control，不给动态 user 上下文尾部打点；自动识别 Claude 官方及已核对百炼地址 |
| openrouter | Chat 发送 session_id；Messages 发送 x-session-id 头。对规范 Claude 模型 ID 和官方文档列出的部分百炼模型，额外标记稳定系统前缀；未知别名只传会话标识 |
| opencode-go | 发送 x-opencode-session 及 Perspectra User-Agent；保留上游自动缓存，不强制插入模型专属缓存点 |

OpenCode Go 同时识别 /inference/go 下的协议路径与已使用的 /zen/go/v1 地址；不改写接口地址。OpenRouter 默认路径为 /api/v1/chat/completions 或 /api/v1/messages。自定义二级代理可显式选对应策略，但需要代理透传字段/请求头。供应商仍可能因失败、容量、过期或路由变化未命中，固定标识不等于固定机器。依据：[OpenCode Go](https://opencode.ai/v2/docs/console/go/)、[OpenRouter 会话与缓存](https://openrouter.ai/docs/guides/best-practices/prompt-caching)。

DeepSeek 自动不加 user_id（2026-11-07 调整）：例如玩家点“重新生成”，新运行实例的角色会拿到新 UUID；DeepSeek 按 user_id 隔离 KVCache，这时连原回合几乎相同的前缀和角色间共用的系统说明都读不到。官方直连对照中有无 user_id 的预热后读取都是 90.23%，显式组首次请求均为 0，被动组首次已能读到公共前缀，所以默认改为 passive。多人共用同一 Key 需要隔离时再手动选择。

源码入口可设置 PERSPECTRA_MODEL_CACHE_MODE，值与表中策略相同。Launcher 的 cacheMode 从连接经过目标解析与进程环境进入角色 Provider，只用于角色决策；Core 记忆整理、连接测试、玩家意图调用和第三方替换通道不会自动获得这些设置。每个角色已经独立建立 Provider，标识就在该 Provider 内生成，无需新增世界身份或缓存持久化文件；重开实例/候选后重新预热。

轻量 onCall 回调与现有运行时诊断的 lastProviderCall 携带 SDK 用量，不需要开启正文捕获。创作者请求页在已捕获请求中展示实际策略、总输入、非缓存输入、缓存读写、输出及合计。总输入是 SDK 的 input + cacheRead + cacheWrite，而不是只计 SDK 的非缓存 input。SDK 的零值可能表示上游未报告，不能据此断言真实未命中；读取比例也不等于费用节省比例。

角色正文按档案、经历原文、本次资料、当前处境分块。容量预检会在首次发送前选择授权窗口。工具定义、预设或可见材料变化都会影响实际前缀，命中率以供应商上报为准。Gemini 显式缓存对象、方舟 Responses 会话链、跨启动保温均未接入。调研与离线复现见[缓存研究](../archive/studies/2026-11-06_character-prompt-cache-report.md)。

## 模型能力声明

思考档位等能力由 pi-ai 内置目录提供，不让用户手填。按模型 ID 查目录，分两层：

- 能力层只要 ID 匹配就继承：是否支持思考、哪些档位不可用、上下文与输出上限。网关上用 OpenAI 协议接的 Gemini 3 仍不能选“关闭”；DeepSeek Flash 目录不提供“中”。同 ID 多条时优先声明了档位的条目。
- 线格式层（思考参数格式、max tokens 字段等兼容开关）只在协议一致且主机相同时继承，例如 `api.deepseek.com` 上的 DeepSeek 模型按 `deepseek` 思考格式发送。

目录里没有的 ID（网关私有名、别名）按保守默认：四档都可选、不设兼容声明。Launcher 的思考选项按声明置灰；保存与启动时再校验一次，已保存但不再支持的档位会在启动时提示重新选择。

## 调用边界

- 复用现有 ChatCall、授权角色上下文和决策 Schema。适配器只转换请求与响应；perform 仍经过 Host / Rulebook / Event 提交。
- 两种 OpenAI 协议和 Anthropic 协议使用扁平决策 Schema 生成工具，避免兼容网关把根 `oneOf` 只解释为首个 `abstain` 分支。OpenAI 兼容单工具请求不把对白字符预算用作分段数组上限，固定单段选项仍保留上限。Host 继续按原始角色协议检查输出。
- 通过 OpenAI 兼容接口调用 Gemini 时，`batch_single` 的普通上下文发送时省略 `ops.maxItems`，冻结上下文保留该字段。Host 和 Core 对普通批次校验最多 16 项，对活动校验最多 1 项，超限时整批不执行。
- `native_multi` 通常使用自动工具选择，允许一次返回多个原生调用。DeepSeek 官方接口在关闭思考且使用编号行动时可要求必须调用工具。两种单工具模式只声明 `submit_actions`，OpenAI 兼容一般强制指定该工具，Anthropic 通过提示要求调用并禁用并行，Google 使用 ANY 并限定函数名。
- 未设置思考强度时请求不含任何思考字段（包括 OpenRouter 的 `reasoning`；pi-ai 默认会写入“关闭”，适配层剥掉），唯一例外是 DeepSeek 思考格式的角色决策沿用 `thinking: disabled`。显式“关闭”由 pi-ai 按协议发送；OpenAI 兼容模型没有声明关闭映射时，适配层补默认 `off: none`，使普通兼容接口收到 `reasoning_effort: none`，目录里的禁用档位与供应商映射仍优先。低、中、高交给 pi-ai 换算，开启思考时输出上限至少提到 8192 / 16384 / 32768。
- 没有继承到兼容声明的地址，按改造前的请求形状发送：OpenAI 兼容保留 system 角色和位置、用 `max_tokens`、不发 `store`；Anthropic 不发 eager 工具流；缓存字段和标记由连接的缓存适配决定；未知地址的 auto 与显式 passive 不主动添加。
- pi-ai 总是流式请求（OpenAI 兼容带 `stream_options.include_usage`）。接口返回非 SSE 时明确报“未返回流式响应”。传输层的 `maxRetries` 为 0。启用传输重试时，每次重发和输出格式修正均单独计入调用预算。
- 两种 OpenAI 协议与 Anthropic 请求拒绝跟随重定向，避免 Key 随跳转发往其他主机；pi-ai 的 Google 实现不能注入请求函数，这一防护对 Google 协议不生效，是已知限制。工具参数不是合法 JSON 时，模型原文交给 Host 校验与检查器，不当作空对象。OpenAI 兼容协议下，后置的 system 预设节点在 DeepSeek 等目录内模型上同样保持原位。
- Anthropic 总是走 SDK 的 beta 客户端（请求地址带 `?beta=true` 并附 beta 头），这一点无法关闭。
- 当前 Node 记忆整理通过 [utility.ts](../../packages/memory-core/src/node/utility.ts) 直接请求该角色生效的记忆模型。Responses 使用 `store: false` 和 [`text.format.type: json_object`](https://developers.openai.com/api/docs/guides/structured-outputs/)，仅解析已完成的助手消息中的 `output_text`。决策思考强度不传给记忆整理。
- 请求检查器按转换前消息保留来源标签。有工具历史时只记录逻辑请求，避免保存签名和私有推理。其他请求记录 pi-ai 发出的请求体（Google 为 SDK 参数形状）。检查器不接收认证头。

## 预设与已接受限制

system/developer 预设节点在两种 OpenAI 协议下保持原位置。Anthropic 和 Google 汇集为系统指令，before/afterContext 位置不再代表交错会话位置。这两种协议须以 user 结束，末尾 assistant 预填会明确报错。

OpenAI 兼容 Chat 的 topP、penalty 与 stop 原样传递。Responses 不支持 stop、presencePenalty 与 frequencyPenalty，配置后会在发送前报错。显式开启思考时使用 `reasoning.effort`，省略 temperature 和 top_p。Anthropic 传 topP 与 stop，设置 penalty 时明确拒绝，开启思考时去掉 temperature / top_p；Google 映射到 generationConfig。不同模型可能进一步限制这些参数，建议首次连接使用空采样参数的预设。

发行包体积：后端包 `playtest.mjs` 由约 1.8 MB 增至约 6.3 MB（pi-ai 带入 OpenAI、Anthropic、Google GenAI SDK；未打入 Bedrock）。pi-ai 升级可能改变目录声明或请求形状，视为需要真实模型复验的变更。连接测试只验证文本响应，不证明完整 Schema 被供应商接受。

## 验证

本机 8025 网关的 `openai/gpt-6.1-terra` 经 `/v1/responses` 验证了三种固定工具格式。合成世界中，取走和归还钥匙分别产生一次保管变更。先发言再行动的复合要求受角色选择和后续调用预算影响，允许发言后再行动时三种格式均完成了该样例。另验证了文本连接测试、原生双调用逐项回执与记忆 JSON。样本限本机网关与短回合，未直连 OpenAI 官方服务。

2026-11-06 缓存改动：边界、类型、Lint 和格式检查通过；默认回归 1963 项中 1945 项通过，另外 18 项受沙箱 taskkill 限制，随后在允许结束测试自建子进程的环境复验对应两份文件，38 项全部通过。Launcher 类型检查与 99 项单测通过，三个前端生产目标构建通过。Mock 浏览器核对连接识别/保存和缓存用量展示。

随后通过本机 Magpie 网关完成 OpenCode Go GLM-5.3-Flash 的首轮 60 次合成输入对照，原样重复的预热后读取占比为 89.59%，实验分块为 88.72%。再追加 60 次真实存档长历史对照，输入约 2.9～4.9 万 token：原样重复的连续和交替组均为 97.35%，但历史自然增长时，显式 Go 交替组为 16.09%，分块 Go 组为 35.83%，且后者只有一名角色持续命中；分块被动组为 81.30%。这些是本轮条件下的输入加权读取比例，不是费用节省或稳定保证。用量均与原始上游计数一致；长历史有 2 次工具格式失败，未当成可用角色输出。生产上下文尚未分块。具体条件、记录与限制见[实测报告](../archive/studies/2026-11-06_glm53flash-character-cache-live.md)。OpenRouter 与自然角色体验仍未在线验收，发行包未重建。

同日追加 [DeepSeek 官方直连对照](../archive/studies/2026-11-06_deepseek-character-cache-live.md)：用户明确授权相同长历史外发，使用其用户级 Key 和 `deepseek-flash` 完成 48 次请求，全部通过工具 Schema。原布局的连续、交替及有无角色 `user_id` 四组预热后读取占比均为 90.23%，分块两组为 83.03%；全部 36 次预热后请求均有读取，SDK 用量与官方 hit/miss 计数一致。暂不强制生产分块；由于模型与服务端也改变，该对照不能独立证明 Magpie 网关存在缺陷。

2026-11-07 再经同一网关用 Go 的 `deepseek-v4.1-flash` 跑相同长历史（[44 次对照](../archive/studies/2026-11-07_go-deepseek-character-cache-live.md)）：原布局四组预热后读取占比 13%～65%，逐字相同的请求也会连续未命中；同模型系列直连官方为 90.23%。随后绕过网关直连 Go，同一长历史两种顺序均为 77.50%，逐条读数一致；波动主要来自本机 Magpie 这一层，余下差距来自 Go 自身。直连 Go 不带 `x-opencode-session` 会返回 400 `MissingSessionID`，因此官方 Go 地址只接受“自动”或“OpenCode Go 角色会话”，其他选择在保存连接和启动时报错；连接测试与意图调用也带会话头。本机网关地址不受此限制。


2026-10-27 自动化：本机流式模拟供应商覆盖三种协议的请求字段（强制工具、采样、思考字段、输出上限、认证头与无 Key）、响应提取、截断、非流式、HTTP 失败、取消与检查器；三种协议都跑通取钥匙 → 放回 → 续写，检查两次受控事实提交与最终保管状态。全量回归 1507 项通过。

2026-10-27 真实模型：DeepSeek 官方 OpenAI 兼容（思考未设与低）及 Anthropic 兼容地址各 3 轮短场景全部成功，请求字段与事实提交符合预期，Key 未落盘，见[实测记录](../archive/studies/unified-provider-playtest-20261027.md)。

2026-10-28 审查修复的回归范围：本地模拟请求验证未知 OpenAI 兼容模型显式关闭、OpenRouter 未设与关闭的区别、非法工具参数原文同时进入 Host 与检查器，以及保存连接时拒绝不支持的 Anthropic 路径。这轮修复未调用真实模型或重建发行包，不扩展前述真实体验验收范围。

尚未验证：8045 网关 Claude + Gemini 的改造前后对比、Ollama 小模型工具调用稳定性、经 Launcher 的 Core 记忆整理，以及较长游玩中角色表现是否退化。2026-10-17 的旧实现验收记录见[按角色模型研究](../archive/studies/launcher-role-models-20261017.md)与 [DeepSeek Anthropic 实测](../archive/studies/deepseek-anthropic-20261008.md)，不代表当前实现。

协议依据：[Anthropic 工具](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools)、[Anthropic API 使用](https://platform.claude.com/docs/en/claude_api_primer)、[Google generateContent](https://ai.google.dev/api/generate-content)。
