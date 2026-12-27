# Perspectra API 明细

适用版本 **{{version}} · Windows x64**。两个便携发行包使用同一套 API。本文可以离线阅读。代码块中的尖括号表示需要替换的参数，数据示例均为本文构造。可按完整路由、操作名或类型名全文查找。

| 我要做什么 | 从哪里开始 |
| --- | --- |
| 编写游戏页面、读取玩家可见内容、提交行动 | [浏览器 SDK](#browser) |
| 接入本机试玩宿主、订阅变化、查询调试记录 | [HTTP 路由](#http) |
| 从命令行创建、校验、编译、测试或导出作品 | [创作 CLI](#cli) |
| 自动编辑源包、处理并发修改 | [编辑器协议](#editor)、[逐项操作表](#editor-ops) |
| 集成桌面启动器、模型或本地记忆服务 | [启动器与模型](#launcher)、[启动器操作表](#launcher-ops) |
| 编写游戏包、玩法脚本或可信原生插件 | [插件与游戏包](#plugins)、[创作能力目录](#catalog)、[类型和字段](#types) |

<a id="browser"></a>

## 1 · 浏览器 SDK v1

在游戏包前端页面加载 `/frontend/sdk.js`，使用 `window.Perspectra`。宿主通过 `MessagePort` 连接该页面。`ready` 的结果含 `apiVersion`、`frontendMode`、`capabilities` 和初始 `view`。包声明、玩家授权、当前运行时和插件共同决定可用能力。读取角色、选项或历史时使用此视图，它只包含玩家可见的信息。

```html
<script src="/frontend/sdk.js"></script>
<script type="module">
  const game = window.Perspectra
  const { capabilities } = await game.ready
  if (capabilities.includes('view')) {
    const view = await game.getView()
    console.log(view.status)
  }
  const unsubscribe = game.subscribe(event => {
    if (event.type === 'view-patch') console.log(event.view.status)
  })
  window.addEventListener('pagehide', unsubscribe, { once: true })
</script>
```

| 成员或调用 | 所需能力 | 成功值与约束 |
| --- | --- | --- |
| `apiVersion`、`ready` | 初始化 | 常量 `1`；`ready` 是 Promise。先等待连接，再依据本次能力清单显示控件。 |
| `request(method, payload = {}, actionId?)` | 随方法 | Promise。载荷为对象，SDK 生成本次消息的 `requestId`。写操作需另给 `actionId`；三分钟超时时结果可能已提交。 |
| `newActionId()` | 本地 | 返回可用于一次逻辑操作的字符串，同一操作重试沿用原 ID。 |
| `getView()`、`getHistory()` | `view`、`history` | 分别返回 `PlayerView` 和其中的 `history` 数组。低层方法名为 `view` 和 `history`，载荷均为 `{}`。 |
| `speak(text, actionId?)` | `speak` | 普通玩家输入，返回更新的 `PlayerView`。便捷方法的第一个参数是字符串。 |
| `perform(optionId, actionId?, npcIds?, extra = {})` | `perform` | 使用当前视图给出的选项 ID。若选项要求选择参与角色，传选中的 ID。`extra.arguments` 对应选项参数结构；`extra.say` 和 `extra.order` 可将发言与行动合为同一回合，顺序为 `before` 或 `after`。返回 `PlayerView`。 |
| `regenerate(tailId, actionId?)`、`selectCandidate(tailId, candidateId, actionId?)`、`cancelRegeneration(actionId?)` | `regenerate` | 分别生成尾部候选、切换候选和取消生成。使用视图给出的当前尾部和候选 ID，成功返回 `PlayerView`。 |
| `setPluginControl(controlId, value, actionId?)` | `perform` | 设置当前视图声明的插件控件，载荷为 `{id,value}`。值为布尔值或字符串，取值由控件决定。返回 `PlayerView`。0.3.6 的 SDK 没有 `setPacing` 方法。 |
| `resource(path)` | `resources` | 返回 `{url}`。传包内实际发布的资源路径。 |
| `synthesizeSpeech(seq, segmentIndex, text)` | `speech` | 对当前公开段落合成语音，返回 `{contentType,bytes}`，`bytes` 为 `ArrayBuffer`。 |
| `selectBgm(seq, segmentIndex, text)`、`getBgmAudio(id)` | `bgm` | 前者返回 `{track}`，后者按曲目标识返回 `{contentType,bytes}`。插件可以不推荐曲目。 |
| `subscribe(listener)` | 流中的视图变化需要 `subscribe` | 返回取消订阅函数。`view-patch` 事件含 `changes` 和合并后的 `view`。另有 `presentation` 和 `disconnected` 事件。 |

定向发言使用低层方法，例如 `await game.request('speak', {text: '我们单独谈谈。', scope: 'private', addresseeIds: [characterId]}, game.newActionId())`。`characterId` 应取自当前可用角色。`speak` 还接受 `narration`；`scene_public`、`self` 无收件人，`direct`、`private` 需要 1 至 64 个不重复的角色 ID。`perform` 的 `npcIds` 最多 8 个不重复成员。收到陈旧选项或修订冲突时重新读取视图和选项。

默认舞台另用 `request('actionResult',{actionId})` 查询提交结果，`request('stagePreferences', preferences)` 返回归一化偏好，`request('saveProgress',{title})` 返回保存节点 `{id,title}`。这三项仅供随包默认舞台使用。消息回复为 `{type:'response',requestId,ok:true,result}` 或携带 `view`，失败回复带 `error` 和 `retryable`。SDK 将失败转换为拒绝的 Promise。

<a id="http"></a>

## 2 · 本机游戏宿主 HTTP

启动器打开的试玩地址使用动态端口。令牌在初始 URL 的 `#token=…` 中，HTTP 客户端需自行取出放入 `x-playtest-token`。使用游戏宿主的回环地址和同源请求。编辑器有独立的端口和令牌。需要 JSON 的 POST 使用 `Content-Type: application/json`。接口以 JSON 返回对象，音频和事件流除外。下面的终端示例只使用当前会话临时输入的地址。

```powershell
$gameAddress = [uri](Read-Host '粘贴本次打开的试玩地址')
$gameOrigin = $gameAddress.GetLeftPart([System.UriPartial]::Authority)
$gameToken = $gameAddress.Fragment -replace '^#token=', ''
$gameHeaders = @{ 'x-playtest-token' = $gameToken }
$view = Invoke-RestMethod "$gameOrigin/frontend-api/v1/view" -Headers $gameHeaders
$view.status
```

### 玩家前端的宿主桥接接口

| 方法与路径 | 输入 | 成功响应 |
| --- | --- | --- |
| `GET /frontend-api/v1/init` | 可加 `?template=default` 强制默认模板 | `{apiVersion,frontend,frontendMode,frontendOrigin,capabilities,view}`；按模板及资源另带 `activityPages,theme,canSave,stageConfig,stageAssets`。 |
| `GET /frontend-api/v1/view` | 无 | 当前 `PlayerView`。 |
| `POST /frontend-api/v1/mailbox-read` | `{contactId,messageId}` | 当前活动页须启用短信。将该联系人截至指定来信的全部来信标为已读，返回 `{ids}`。 |
| `POST /frontend-api/v1/action` | `{requestId,actionId,operation,payload}`，操作为上节列出的 `speak, perform, regenerate, selectCandidate, cancelRegeneration, setPluginControl` | 当前玩家视图。两种 ID 匹配 `^[a-zA-Z0-9:-]{1,100}$`。同一逻辑动作使用同一 actionId 和相同载荷。 |
| `GET /frontend-api/v1/action` | `?actionId=…` | `{state:'missing'}`、`{state:'pending'}`、`{state:'complete',committed,reply}` 或 `{state:'failed',committed,failure}`。`reply` 只含状态/反馈，当前世界和历史重新读 `view`。 |
| `GET /frontend-api/v1/events` | 保持连接 | `text/event-stream`。解析 `data:` 后的 JSON。首次 `{type:'snapshot',view}`，之后 `{type:'view-patch',changes}` 或 `{type:'frontend-policy',mode}`。检查间隔 500 ms，每个宿主最多 8 个订阅，超出返回 429。重连从新快照开始。 |
| `POST /frontend-api/v1/resource` | `{path}`，已发布路径，最长 512 字符 | `{url}`。 |
| `POST /frontend-api/v1/speech` | `{seq,segmentIndex,text}`，须匹配当前可见段落 | 成功直接返回音频字节与 Content-Type。 |
| `POST /frontend-api/v1/bgm` | `{seq,segmentIndex,text}` | `{track}`。 |
| `POST /frontend-api/v1/bgm/audio` | `{id}` | 插件提供的音频字节与 Content-Type。 |

`view-patch` 替换给出的顶层字段，`historyAppend` 追加历史，`history` 替换历史。可选字段被清除时可能为 `null`。校验失败通常为 400，缺少令牌为 401，跨源请求为 403，不可用资源或服务通常为 404，宿主正忙为 409，音频提供方出错可为 502。常规 JSON 请求体上限默认 8192 字节，玩家输入和动作按 `max(8192, inputCharacters × 6 + 2048)` 扩展。媒体段落请求另有长度校验。

### 试玩控制和创作者诊断

下表的 `HostState` 包含宿主状态。包前端应使用上一节的 `PlayerView` 投影。创作者记录可能包含模型请求、角色认知与世界详情，访问范围与玩家不同。

| 方法与路径 | 请求 | 成功值及效果 |
| --- | --- | --- |
| `GET /api/state` | 无 | `HostState`。 |
| `POST /api/submit` | `{text:string}` | 玩家输入。按本次输入长度配置校验，默认 2000 字符。返回 `HostState`。 |
| `POST /api/perform` | `{actionType:'move' 或 'interact',parameters:object}` | 提交原生行动，返回 `HostState`。参数由相应行动处理器定义。 |
| `POST /api/activity` | `{activityKey?,activityId,revision,operation,parameters,requestId}` | `activityId` 为字符串或 null，`revision` 为非负安全整数，`parameters` 为对象。使用活动视图中的当前版本，返回 `HostState`。 |
| `POST /api/pause`、`POST /api/resume`、`POST /api/escape` | 无业务载荷 | 暂停、恢复、尝试脱离当前互动，分别返回 `HostState`。 |
| `POST /api/memory/refresh`、`POST /api/memory/cancel` | 无业务载荷 | 请求刷新或取消记忆工作，返回 `HostState`。 |
| `POST /api/regenerate`、`POST /api/regenerate/cancel` | 前者 `{tailId,requestId}`；后者无业务载荷 | 为指定尾部重生成或取消，返回 `HostState`。尾部 ID 为 36 位小写十六进制或连字符。 |
| `POST /api/story-save` | `{title:string}`，最多 80 字符 | `{node:{id,title}}`。运行时未接入保存时为 501。 |
| `POST /api/stage-preferences` | 阅读、音量与外观偏好对象 | `{saved:boolean}`。`playView` 为 stage/chat，`fontSize` 14–28，`lineHeight` 1.4–2.4，`autoSpeed` 0.5–2，`volume` 0–100；`autoFollow, muted, voiceEnabled` 为布尔值，`appearance` 为 system/light/dark。 |
| `GET /api/request-inspector`、`POST /api/request-inspector` | GET 无；POST `{enabled:boolean}` | 读取或开关请求检查，返回检查器快照。 |
| `GET /api/creator-meta` | 无 | `{title,storyline,characters:[{id,name}],locations?:[{id,name}]}`。 |
| `GET /api/creator-stage`、`POST /api/creator-stage` | GET 无；POST `{characterId,framing,face?}` | GET 含 `editable,stage,portraits`。POST 保存默认舞台角色标记，返回 `{editable:true,stage}`。 |
| `GET /api/creator-debug` | `characterId?,afterSeq?,limit?,memoryOffset?` | 当前创作者检查快照，按角色、事件游标和记忆偏移选择。 |
| `GET /api/creator-history` | `afterSeq?,eventSeq?,limit?,characterId?,entityId?,eventType?,status?,search?` | `CreatorHistorySnapshot`。`status` 取 accepted/rejected。可查看已记录事件、收件人和关联事件。 |
| `GET /api/creator-records` | `recordId?,branchId?,characterId?,kind?,decisionId?,worldVersion?,status?,search?,offset?,limit?` | `CreatorRecordsSnapshot`。列表及可选记录正文，分页看 `nextOffset,hasMore`。 |

诊断查询拒绝未知参数及重复键。静态文件入口包括游戏壳 `/`、创作者页面 `/creator/`、`/frontend/sdk.js`、`/frontend/default.html`、默认模板样式脚本、包公布的 `/frontend/custom/…` 及活动页资源。`/editor/` 由编辑器自己的监听器提供。静态文件不代表写入或管理权限。

#### 参数和响应的边界示例

- `resource` 输入包内相对路径，例如 `portraits/guide.png`，成功结果中的 URL 才以 `/frontend/custom/` 开头。空路径段、`.`、`..` 不合法。默认静态资源包括 `/frontend/default.css`、`/frontend/default.js` 和 `/frontend/assets/gpt-6.png`。默认页面加 `?theme=1` 可装载包提供的样式。
- `perform` 的 `optionId` 最长 512 字符，`arguments` 必须是 JSON 对象，序列化后最多 16384 字符。`say` 是含 `text` 的发言对象，可加 `narration,scope,addresseeIds`；只传 `order` 而省略 `say` 会失败。`speak` 允许空的 `text` 搭配有效的 `narration`，二者合计受本次字数限制。
- 单个宿主会话最多登记 4096 个不同的前端操作 ID。相同 `actionId` 配不同操作或载荷会报错。查询得到 `missing` 只说明本次宿主没有该 ID 的记录，重启后不会保留这份操作记录。
- 合成语音和选曲校验的是当前玩家视图中的段落。处理期间段落变化返回 409。语音成功响应是非空的 `audio/mpeg`、`audio/ogg` 或 `audio/wav`，最多 32 MiB。
- 创作者记录 `kind` 可取 `request,decision,action,turn,recall`。`offset` 从 0 起，`limit` 为 1–100；`recordId` 形如 36 位小写十六进制或连字符。历史查询 `afterSeq` 从 0 起，`eventSeq` 从 1 起。

<a id="cli"></a>

## 3 · worldpack 命令行

以下命令在解压目录中执行。PowerShell 使用 `.\worldpack.cmd`。路径含空格时加引号。多数单次命令将一行 JSON 写入 stdout，参数或宿主错误将 `ErrorEnvelope` 写入 stderr 并返回退出码 1。`editor serve` 和预览会持续运行。先用 `--version` 取得源格式、编译格式、编译器、限制配置与预设交换格式版本。

| 命令（省略 worldpack.cmd） | 参数、输出和副作用 |
| --- | --- |
| `--help`、`-h`、`help`；`--version`、`version` | 返回该构建的帮助或版本信息。 |
| `validate <源目录> [--plugins <设置.json>]` | 检查源结构、引用、资源、插件选择和已组合限制，成功返回验证摘要。 |
| `compile <源目录> --out <worldpack.json> [--plugins <设置.json>]` | 编译并写入指定 JSON 文件，返回路径及构件摘要。 |
| `inspect <worldpack.json>` | 读取编译产物并输出标识、版本等元数据。 |
| `test <源目录> [--plugins <设置.json>]` | 编译并适配；`assertionsExecuted` 为 0。需要实际断言时用 `simulate` 或 `accept`。 |
| `activate <worldpack.json> --data-dir <数据目录>` | 初始化本地世界、会话、记忆数据库并返回地址及路径。该命令不启动游戏进程。 |
| `preset validate <文件> [--pack]` | 默认检查原生预设交换文件，加 `--pack` 则检查裸 `RolePreset`。返回 `mode` 及条目名称、节点数、文本规则数。上限 100 万字符。 |
| `catalog definitions` | 列出本构建的内置声明、版本、来源、直接依赖与覆盖报告，查询不打开工程。 |
| `catalog coverage`、`editor capability-report <源目录>` | 核对来源清单、登记条数、分类与缺项。登记异常或缺项时仍向标准输出写报告，退出码为 2。 |
| `catalog docs`、`editor capability-docs <源目录>` | 从当前目录生成手册，返回 JSON 的 `markdown` 字段。 |
| `catalog check <引擎基线.json>`、`editor capability-check <源目录> <工程基线.json>` | 用之前保存的完整 `catalog definitions` 或同一作品的 `editor capabilities` 结果核对。声明不兼容返回 2，仅需复核或兼容返回 0。仍需验证实际读档与玩法。 |
| `editor assistant-capabilities <源目录> [--query <关键词>] [--activity <活动键>] [--plugins <设置文件>]` | 供外部助手查询的只读摘要。返回最多 32 项、4 KiB 的条目，包含可复查的完整标识。未匹配时返回空列表，读取失败时退出码为 1。 |
| `editor capabilities <源目录> [完整标识] [--plugins <设置文件>]` | 查询工程收录的插件、功能、活动、状态和操作。可追加返回的完整标识查询单项。草稿有独立来源，查询不授予执行权限。 |
| `catalog list`、`catalog detail <id>` | 前者列本构建带配置示例的创作功能，后者返回该能力的字段、约束与示例。此目录只描述构建定义，实际可用性取决于作品选择和宿主。 |
| `simulate <源目录> <scenario.json>` | 用脚本化模型在宿主运行断言，返回结果和耗时；成功 0，断言未通过 2，输入错误 1。场景结构见类型附录。 |
| `accept <导出目录> <manifest.json> [--only <case-id> …]` | 逐项执行验收；0 为选定检查通过，1 为输入或宿主错误，2 为验收失败。仅完整运行可判定交付通过。 |
| `excerpt <启动器数据目录> <实例ID> --out <新.md或.json> [--rounds <N> 或 --from-node <ID>] [--perspective player 或 world]` | 从已提交故事导出摘录。两种截取起点互斥。区分玩家可见与世界视角；`excerpt --help` 返回参数说明。 |
| `editor --help`、`editor serve [源目录] [--no-open]` | 打开编辑器；无源目录时可从工作台选作品。`--no-open` 只输出本次访问地址。 |
| `editor create <新目录> <opening.json>` | 输入 `{title,player,companion,location}`，每项为非空字符串，最长 200 字符。目标不可已存在，上级目录须存在。返回 `{directory,packId}`。 |
| `editor export <源目录> <新目录>` | 将作品导出到指定新目录。其他 `editor <操作>` 的参数形式见逐项表。 |

```powershell
@{title='接口示例';player='玩家';companion='同伴';location='庭院'} |
  ConvertTo-Json | Set-Content -Encoding utf8 opening.json
.\worldpack.cmd editor create ".\API示例" ".\opening.json"
.\worldpack.cmd validate ".\API示例"
.\worldpack.cmd compile ".\API示例" --out ".\worldpack.json"
.\worldpack.cmd inspect ".\worldpack.json"
```

<a id="editor"></a>

## 4 · 创作编辑器 HTTP 与并发保存

`POST /api/editor` 接收单个 JSON 对象。Header 使用 `x-editor-token`，从本次 `/editor/#token=…` 取得。`operation` 为操作名；多作品模式把 `workspace-select` 返回的 `workspace` 随后逐次带上。固定作品模式默认选中对应目录。请求体上限 8 MiB。成功响应直接是操作结果，无统一的 `data` 包装。

| 工作台专用操作 | 请求字段 | 成功响应 |
| --- | --- | --- |
| `workspace-status` | `workspace?` | `{opened:boolean,picker:boolean}`。 |
| `workspace-select` | `directory`；新建时另传 `create:true,title,player,companion,location` | `{workspace:string}`，需要启用目录选择。 |
| `interaction-preview` | 当前工作区 | `{url,started}`，启动交互预览。CLI 用 `editor interaction-preview <源目录>`。 |
| `rpg-preview`、`activity-page-preview` | 当前工作区及预览参数（见下表） | `{url,started}`。CLI 用 `editor <操作> <源目录> <request.json>`。同一工作区新开预览会关闭前次预览。 |

```javascript
// 在持有本次编辑器初始地址的本机客户端调用
const editorAddress = new URL(initialEditorUrl)
const editorToken = new URLSearchParams(editorAddress.hash.slice(1)).get('token')
const response = await fetch(new URL('/api/editor', editorAddress), {
  method: 'POST',
  headers: {'content-type': 'application/json', 'x-editor-token': editorToken},
  body: JSON.stringify({operation: 'workspace-status'})
})
const status = await response.json()
```

编辑器错误通常返回 `{error:string}`。401 表示令牌无效，405 为 HTTP 方法不符，400 为输入或工作区操作失败。支持并发检查的保存命令需要传回读取时的 `base`（结构随操作变化）。409 返回结构化的编辑冲突，此时重新读取、核对用户修改后再保存。CLI 遇到同一冲突时会输出冲突详情并置退出码 1。辅助创作命令可能调用已配置的模型；读书目、字段和候选项可先从只读操作开始。

#### 自动编辑的读写顺序

1. 使用 `records` 读取 `records` 数组，从目标记录取得 `kind,id,values`。用 `candidates` 加 `kind,field` 查询合法候选，用 `references` 加 `kind,id` 查询反向引用。
2. 修改记录时提交 `{operation:'record-save',kind,id,base:oldValues,values:newValues}`。新建记录的 `base` 为 `null`。可加 `withUndo:true` 请求返回可用的撤销数据。409 冲突详情包含 `field,base,current,proposed`，视类型还可能带 `candidate` 或 `recordCandidate`。
3. 舞台和模式配置采用类似流程。先以 `{operation:'stage',kind:'stage'}` 读回 `config` 与 `schema`，编辑后提交 `{operation:'stage-save',kind:'stage',base:oldConfig,config:newConfig}`。活动图使用 `base,graph`，知识和预设条目使用 `base,row`。
4. 指定本机创作助手的调用接受 `provider` 为 `codex`、`claude` 或 `dsh`，`prompt` 为创作要求。`script-assist` 同时需要当前脚本键和源码。`interaction-script-draft` 接受 `id,label,source`，生成待检查的草稿。

<a id="launcher"></a>

## 5 · 桌面启动器、模型连接和本地记忆

启动器界面通过 `invoke('launcher_request',{request:{operation:'snapshot'}})` 调用 Tauri。请求字段平铺在 `request`。调用成功直接解出结果，失败由 invoke 拒绝。Node 后端的逐行 JSON 通道和工作区类型列在后面；桌面专有的凭据和打开窗口行为由 Rust 处理。包内普通网页没有此桌面入口。

| Tauri 原生操作 | 字段 | 成功结果 |
| --- | --- | --- |
| `data-location`、`data-location-save`、`data-folder-open` | 分别无参数、`directory`、`folder:'root' 或 'instances'` | `{current,next,locked}`；保存选择供下次生效，打开目录需目录已存在。 |
| `plugin-secret-set`、`plugin-secret-status` | `pluginId,field,value` 或 `pluginId,fields:string[]` | 设置返回 `{saved:true}`，状态查询返回 `{stored:string[]}`，列出已保存的字段名。 |
| `connection-key-set`、`connection-key-status` | `connectionId,apiKey` 或 `connectionIds:string[]` | 设置返回 `{saved:true}`，查询返回 `{stored:string[]}`，只列连接标识。 |

模型连接 `ModelConnection` 包含 `id,name,protocol,endpoint,cacheMode?,toolProtocolMode?`。端点是完整的 HTTP(S) 请求地址，不含凭据、查询参数和片段。`openai` 对话接口以 `/chat/completions` 结尾，嵌入专用连接以 `/embeddings` 结尾，`openai-responses` 以 `/responses` 结尾，`anthropic` 为 `/v1/messages`，`google` 为 `/models/<模型>:generateContent`。`ModelTarget` 以 `connectionId,model` 选择模型。决策目标另可指定 `thinkingLevel`，实例可按角色覆盖 `decision` 与 `memory`。可用思考档位和模型列表由本次协议与连接决定，调用启动器 `thinking-levels` / `list-models` 读取。连接密钥由桌面凭据库在实际调用时注入。

实例中的记忆模型负责整理。全局 `preferences.embeddings` 设置长期记忆检索和注意力的向量服务。`memory` 默认 `auto`，优先使用本机 Ollama 已安装的 `embeddinggemma-2:latest`，不可用时回退到随包的 E5。`attention` 默认 `off`，只匹配本地词语。两项均可指定 `auto`、`e5` 或 OpenAI 兼容连接的 `{connectionId,model}`。仅本机回环嵌入地址可使用 HTTP，远程须用 HTTPS。云端会收到相应的查询与记忆片段或观察与关注内容。`advanced.memory` 和 `advanced.attention` 可分别设置服务参数、前缀、维度、批量、时限和阈值。下次启动生效。

原生插件的 `MemorySlotApi` 是开发者扩展整套记忆服务的接口。手动启动试玩使用 `runtime\node.exe runtime\playtest.mjs --pack <源目录> --data-dir <数据目录>`，按需选择 `--memory-core` 或 `--memory-none`。其他开关和宿主配置见下文。

#### 桌面调用与随包运行时

- `connection-save` 的业务载荷为 `{connection:{id,name,protocol,endpoint,cacheMode?,toolProtocolMode?}}`。工具格式可指定 `native_multi`、`batch_single` 或 `legacy_single`。省略时按接口对工具的明确拒绝自动降级。`test-model` 与 `list-models` 使用 `connectionId`，`test-model` 还需 `model`。密钥通过 `connection-key-set` 单独录入。测试嵌入可附加 `embedding:true`、`slot` 和 `parameters`。测试本机 Ollama 时省略连接和模型字段，读取参数中的本机地址和模型名。测试仅发示例文本，失败时直接报告错误。
- `configure` 接收 `{instanceId,models}`。`models.decision` 需要 `{connectionId,model}`，可带 `thinkingLevel`；`models.memory` 可另选连接。切换模型后，可在 `snapshot` 中查看实例的 `needsModel` 和 `brokenConnection`。
- `runtime/launcher.mjs <私有数据目录>` 是桌面内部的逐行 JSON 后端。stdin 每行一个 `{operation,...}`，stdout 每行一个 `{ok:true,result}` 或 `{ok:false,error}`。Rust 负责凭据存取及系统打开操作。
- 手动调用发行包的 Node 入口前，PowerShell 可执行 `$env:PERSPECTRA_RUNTIME_ROOT = (Resolve-Path '.\runtime').Path` 以定位随包 worker 与模型。`worldpack.cmd` 自动设置此变量。

<a id="plugins"></a>

## 6 · 原生插件、世界包和脚本

原生插件由玩家在启动器安装并启用，运行在可信 Host 进程。模块导出 `hostApi`，默认导出安装函数、类或含 `apply` 的对象。`<插件入口>.plugin.json` 供启动器读取声明，含 `name,version,services`，可带 `id,author,description,llmMode,config`。`services` 是给玩家看的能力声明。`config` 支持 string/number/integer/boolean、枚举、界限和默认值；密钥字符串通过系统凭据库管理。Host API 版本要求主版本相同，宿主次版本至少满足插件要求。

```javascript
// 一个无配置、无副作用的原生 ESM 插件入口
export const hostApi = '2.12'
export default function apply(ctx, config) {}
```

对应清单示例 `{"id":"example-api","name":"API 示例","version":"1.0.0","services":[]}`。插件在获得的 Cordis Context 上访问 `frontendServices, capabilities, playerFeed, knowledge, status, activities, communication, autonomy, pacing, dice, scheduler, characterLoop, memory, llm, decisions, rules, worldEvents, content`。每个服务的注册参数、回调、返回值和相关数据形状见 `@perspectra/sdk` 附录。`@perspectra/sdk/contracts` 另含事件、行动、呈现、观察和世界数据契约。类型中的 `readonly` 表示只读；`?` 表示可省略；`null` 与缺省须按各字段声明区分。

游戏包使用 `worldpack.source.json` 显式选择玩法、脚本与内容。源格式 `worldpack-source/v5`，编译产物 `worldpack/v5`；完整字段见 `WorldPackSourceManifestV5` 及引用的记录类型。包内玩法脚本与安装在 Host 的原生插件入口不同。创作者应从能力目录的定义、作用范围、读写字段和示例选取实际所需的能力。权威状态变化需经过行动、规则和事件提交；对白文本不能直接写数据库。`--plugins` 可作为 validate、compile、test 和 editor 的末尾选项，运行中的宿主从 `PERSPECTRA_HOST_PLUGINS` 获取已启用插件设置。另见随包 `skills/perspectra-creator/references/` 中的创作流程和脚本示例。

### 包内玩法定义、静态活动页和预设格式

| 作者入口 | 需要提供的数据 | 运行时行为 |
| --- | --- | --- |
| `scripts.gameplay` | 在源清单指定 `entry`、可选 `config` 和 `responders`，同时将入口列入 `assetFiles`。入口用 `module.exports` 导出自包含的玩法定义。 | 在同步 VM 中读取并执行，拒绝 async/await 和动态导入。源码、序列化输入与结果分别限 1 MiB，脚本执行有 100 ms 的 VM 时间限制。 |
| `GameplayDefinition` | `id,version,dataVersion,requiredServices,configSchema,operations`；依玩法声明状态、活动、展示等。 | `offer` 从当前主体的授权信息返回候选，`resolve` 检查参数并给出结果或业务拒绝。`afterAction`、`onCycleEnd` 等回调按定义参与结算。完整输入和输出见对应类型。 |
| 自定义游戏前端 | `FrontendManifest` 声明 `apiVersion:1` 和 `capabilities`。包内资源最多 2048 个，单文件 64 MiB，总量 512 MiB。 | 普通包通过沙箱 iframe 和宿主端口交互。可信模式有独立来源，需玩家授权。操作权限仍以初始化时列出的能力为准。 |
| 活动内容页 | 在包中注册页面、元素、条件与绑定的操作。活动按钮可以用 `data-activity-operation` 对应宿主当前候选。 | 活动由玩家视图中的 `key,id,revision` 定位。宿主绑定可见性、样式或图片，转交实际允许的操作。 |
| 角色预设 | 裸 `RolePreset` 可有 `prompt,nodes,textRules,temperature,topP,frequencyPenalty,presencePenalty,maxOutputTokens,stop`。 | `PromptNode` 有角色与插入位置。`TextRule` 区分 input/history/output/display 阶段及 speech/narration/both 目标。数值、宏、表达式由 `preset validate` 检查。 |
| 预设交换 | 原生交换外层 `format:"perspectra-model-preset",schemaVersion:1`。单项有 `name,preset`，集合用 `presets` 数组。 | 通过启动器的预设库或 `worldpack preset validate` 读入。裸包推荐的校验模式是 `--pack`。 |

随包 `skills/perspectra-creator/assets/investigation.cjs` 给出一个完整玩法定义。`skills/perspectra-creator/references/gameplay-plugins.md` 说明如何从包内定义注册成原生插件。涉及世界状态、私有观察、可见动作与用户界面的字段，分别查下文的 `GameplayDefinition`、`OperationDefinition`、`PlayerView` 和 `HostServices`。
