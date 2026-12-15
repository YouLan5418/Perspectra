# 运行时创造

要让 Codex、Claude Code 或独立客户端按玩家要求添加地点和人物，请从[外部 Agent 试玩](./agent-guide.md)开始。[新角色实测](./agent-insertion.md)记录了活动、私聊、移动、存档和交换联系方式的验证结果。另见[自主起草实验](./agent-study.md)。下文保留旧温室的各阶段示例。

## 旧温室开放日（V1 内容，Phase 0 同档发布）

旧温室是隔离的本机试玩。示例用仓库里的 v5 基础包创建临时包和存档，不动原作品。使用本机桩模型，不需要模型密钥。此示例不使用公网导演接口、MCP、生成脚本或插件热安装。

## 自己试玩

在仓库根目录执行：

```powershell
node --import tsx examples/runtime-creation/run-demo.ts
```

1. 打开终端显示的本机试玩链接。此时提案已预检，但世界里仍没有温室。
2. 回终端输入「确认」，将地点、NPC、委托活动和未来公告一次发布。已打开的网页会收到新快照，不用手动刷新。
3. 选择「前往 旧温室」，向园艺社学姐说话。她会通过正常角色回合回应，不是导演代她发言。
4. 点「快进到两天后的深夜」，跨过第二天午后的开放日。只有跨越时在温室的角色有权收到公告，公告不额外唤醒角色，也不会直接开始活动。
5. 玩家此时可以选择「开始 温室开放日」，再点「抽取候选 → 接受委托 → 交付委托 → 离开」。这是现有委托模板的正式活动裁定。
6. 回终端按回车结束，释放本机 Host 和临时存档。

## 权限与范围

- 包必须声明锁定的 `director.json`，选择 `encounter-quest/v1` 及包内公开的天数/时段变量；本地 Host 所有者还必须显式开启运行时创造。
- `ctx.director` 提供 `inspect`、`prepare`、`propose`。它只能提出有限格式的新内容，不能确认、替 NPC 决策或修改日志。可信 Host 所有者用独立确认入口；公共玩家 HTTP 不暴露导演方法。
- V1 一次新增一组，最多八组。只支持新标识、文本地点和 NPC、已有委托模板及同场可见的一次性公告。默认地图移动仍用包原有规则；不新增地理图约束或媒体资产。支持正式 Host 管理的只读外部能力及已收口的外部写入。带原生玩法或角色私有数值的包暂不开放发布。
- 离线 `worldpack catalog list` 的 `runtimeCreation` 与在线 `inspect.definition` 来自同一份 Host 内部声明。离线没有当前故事线的授权与可用状态。外部 Agent 以本次授权下 `director_inspect` 返回的可用字段为准。
- 预检票据绑定当前 Host 运行代、分支、事件头和内容修订，10 分钟有效；前缀改变需重检，确认前可用 `runtime.withdrawDirector(ticket)` 撤回。活动（含暂停待续）、后台工作或外部账本未收口时不重建。
- 同一分支的发布记录包含提案哈希、解析后的内容和模板版本，和初始化一同提交。同 ID、同内容返回原结果；同 ID 改内容拒绝。基础包的文件和既有事件不变。
- 可信 Host 可调用 `directorPublicationStatus(requestId)` 判断未提交（无记录）、已落盘待加载、已加载或加载失败。最后一种情况下，旧实例不再接新输入，**不要再次提交**：停止 Host 后使用同一包和同一存档目录启动即可恢复。上面的演示始终清理临时目录；要用正式恢复路径，请由调用方保存自己的测试存档目录。
- 同档发布不改变 Carrier 原设备作用域，但旧连接被关闭，客户端需以本机授权重新握手，取得新视图，重建临时菜单。Phase 0 要求先通过原回执流程收口，之后才能发布；设备可以在正常同档恢复后补原不可变回执，重复投递只回已有结算，不再调用设备。未确认是否执行时保持待核对，不允许靠重建绕过。真正切档的旧授权仍被拒绝，外部写能力的故事节点和回退限制不变。
- 发布经现有提交机制推进逻辑序号和 tick，不推进包日历，不计为玩家回合。每个计划从发布日历锚点起算，跨越与记录按有效分支前缀处理。支持故事节点继承与正常重开；开启此模式后不做末轮重生成或候选切换。
- 已见证的公告经原有角色观察入库，不把新地点或角色相关信息凭空发给其他角色。离开并重返场景可看到当下可行动作，不会补写之前没观察到的公告。

## 自动验收

```powershell
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/runtime-director.test.ts tests/scenarios/runtime-director-phase0.test.ts
```

测试通过真实 Host HTTP 验证开始前没有变化、确认后正常进场和 NPC 回话、等待日历跨越后手动委托、重开去重，以及按三个故事节点恢复。新增验收另用真回环 WebSocket 客户端模拟设备，覆盖发送后未知、正式排队后丢失回执、同档重开、旧设备作用域重新配对、一次结算及跨档拒绝；注入加载失败证明恢复无需二次初始化，Web SSE 保持连接并收到新快照。这些测试不是 Unity/Godot 真机、真实模型试玩、强制杀进程或公开发行包验收。

## Phase 1：找钥匙 → 温室委托 → 解锁

```powershell
node --import tsx examples/runtime-creation/run-demo.ts --phase1
```

打开终端显示的试玩链接。发布前可以先在网页写一句草稿。回到终端输入「确认」后，网页会自动出现「前往 旧温室」。

1. 去旧温室，向园艺社学姐说一句；桩模型会用她自己的角色上下文回应。
2. 在温室点「快进到两天后的深夜」，见到开放公告。公告不会自动唤醒学姐或开始活动；未持钥匙时仍不能开始。
3. 去后室点「找出水阀钥匙」，确认物品进背包，再回旧温室。
4. 「开始 温室委托」→「抽取候选」→「接受委托」→「交付委托」。状态栏显示「温室已解锁」「园艺纪念章 1」。离开活动后不会再开放同一结算。钥匙不被没收。
5. 按回车结束，关闭 Host 和模型桩并删除临时包及存档。

### 作者授权和操作格式

- Phase 1 的提案是 `{version: 2, id, operations}`，每批 1–8 项，每个故事分支至多保有 8 批。支持 `append-location`、`append-character`、`schedule-world-event`、`instantiate-activity`，允许只做一项。显式引用已经登记的 ID 或本批**前面**生成的 ID；标识、模板或任意一个引用失效就不发布整批。完整实例在 [greenhouse.ts](./greenhouse.ts)。
- 已有地点需有唯一登记的开放场景。新角色加入它，不复制场景或旧角色历史。不新增地图通行规则；移动托管给原有规则。不支持历史改写、退场、写入新脚本、导入素材或改变插件权限。
- 委托只接受锁定 `director.json` 中 `questBindings` 声明的钥匙物件、结果点 ID、公开解锁旗标和奖励数值。正常玩家拾取给出真实物品归属，不能靠对白拿到钥匙。正常活动裁定同时提交结算证据、旗标和奖励，每个分支只允许一条生成的委托引用同一个结果点；活动进度和该点的解锁旗标共同防止重复领取。公告与活动互不强启。
- 基础包须明确声明 `allowPrivateDefaults` 才给新增角色运行已有状态初始化器；只追加新增角色自己的默认状态和本人知情记录，不写旧角色的值，也不接受宣告为他人公开可见的角色私有状态。不向新角色复制创建前私聊。原生玩法包的发布仍未开放。
- Phase 0 已保存的四元组继续可读，旧试玩入口保持不变。纯活动或事件批次可以不改变基础 manifest；有效运行时内容修订仍随确认前进。设备待核对时仍须先收口，不得借发布重建或回退外部副作用。

### 验收

```powershell
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=2 tests/scenarios/runtime-director.test.ts tests/scenarios/runtime-director-phase0.test.ts tests/scenarios/runtime-director-phase1.test.ts
```

如需验收真实网页草稿，在本机安装的 Chromium 系浏览器上设置其 exe 路径：

```powershell
$env:PERSPECTRA_DIRECTOR_CHROME_EXE = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/runtime-director-phase1-browser.test.ts
```

浏览器用单独的临时配置连接本机 Host，不接触个人浏览器、账号或线上模型。协议部分用旧消息格式的独立 WebSocket 客户端；不把它和 Unity/Godot 画面验收算成同一件事。


## Phase 2：审阅卡、原型、退场

在仓库根目录运行 `node --import tsx examples/runtime-creation/phase2-demo.ts --phase2-demo`。终端会显示两个**只在本机使用**的地址：
一个是宿主审阅卡，一个是玩家页面。两个凭证不同；不要分享链接或粘贴进外部 Agent。临时公共温室包、存档和桩模型会在退出时清理。

1. 从审阅页确认已准备的「旧温室」提案。也可以先撤回，从 `greenhouse.ts` 的 `greenhousePhase2Batch` 取同结构 JSON 重新预检。草稿改动后不能使用之前的确认按钮。票据 10 分钟有效、前缀变化失效，提案 ID 已落盘后不可换内容。
2. 在玩家页进入旧温室。到约定日期后先到后室找水阀钥匙，回温室按「开始温室委托 → 抽取候选 → 接受委托 → 交付委托 → 离开」。正式规则结算一次，获得 1 枚园艺纪念章。
3. 想验证关闭时，将下面的 JSON 粘进宿主卡预检。它只作用于本分支，当前活动或仍有外部动作/结算待核对就不能发布。在温室里的玩家仍可正常回前室，但以后不再出现温室入口；退场的学姐不再接受新回合。已经取得的道具、纪念章、角色 Source、原 ID 和历史都不动。

```json
{
  "version": 2,
  "id": "greenhouse-close-and-depart",
  "operations": [
    { "kind": "update-location-access", "key": "close-greenhouse", "locationId": "location:director-greenhouse", "access": "closed" },
    { "kind": "retire-entity", "key": "guide-departs", "characterId": "character:director-greenhouse-guide" }
  ]
}
```

本版本只允许关闭已发布的导演地点、让已经发布且活跃的导演 NPC 退场。不能关闭基础地点、退场玩家或作者基础角色，不能重开/复活/复用 ID，也不强制搬走任何人或更新原包。对已发布的旧委托和回执只按原规则结算，不补发。已经落盘但载入失败时，使用卡上的请求 ID 核对状态，重开**同一存档**恢复，不重新发布或者再次领取。

### 单独启用正式宿主页面

正式 Web Host 默认不会开启审阅。使用者启动它时显式设置 `PERSPECTRA_DIRECTOR_OWNER_TOKEN`，值是仅操作员持有的 64 位小写十六进制随机串。正式启动会消费并移除此环境变量；用终端显示的独立本机审阅地址，在浏览器 URL 后加 `#owner=<本机凭证>`，凭证不会进入 HTTP 网址或日志。审阅页加载后移除片段，要刷新时请从可信入口重新打开。仅绑定 `127.0.0.1` 和当前存档/分支，可从卡片结束授权；不等同于 Launcher 已内置入口、玩家试玩、Carrier、Creator Debug 或对外 Agent 的权限。

### Native Carrier（可选）

`director.json` 可声明至多 16 个 `visualArchetypes: [{"id":"garden.greenhouse","kind":"location"},{"id":"garden.guide","kind":"character"}]`。两种新增实体可引用同类别链路中的 `visualArchetypeId`；包不发布载体代码、绝对路径、URL 或新资产。现有 `session.hello` v1 不变；原生客户端在 ready 后可单独发 `{"type":"presentation.subscribe","version":1,"archetypes":[...]}`。宿主回复 ready 或 unavailable；只按已获授权的当前地点和现场可见角色发出最多 32 项的独立 `presentation.snapshot`，标有当前 `viewEpoch`、`viewVersion` 和逻辑原型 ID，不发送世界清单或历史。其中 `fallback` 提示本地池缺少，客户端仍自行落到本地占位。Unity 示例仅带温室外形，Godot 示例仅带学姐标记，其他各用占位。两者都由 Perspectra 裁定，断开后重新连拿当前快照，不重播放置/发奖/公告。

同一 grant 只给一个活跃原生载体使用。可以在上述演示命令后另外传 `--unity-exe "…UnityCarrierBridge.exe"` 或 `--godot-exe "…Godot_v4.x-stable_win64.exe"`（二选一）。用宿主卡确认后，在原生窗口点 Reconnect/重连，沿用上面的玩法。Unity 可用 `examples/unity-carrier-bridge/build.ps1 -Editor <Unity.exe> -OutputDirectory <独立目录>` 先构建。

复跑（可选依赖路径不足会跳过对应实机测试）：
```powershell
$env:PERSPECTRA_DIRECTOR_CHROME_EXE = '<本地 Chrome.exe>'
$env:PERSPECTRA_DIRECTOR_UNITY_EXE = '<本分支构建的 UnityCarrierBridge.exe>'
$env:PERSPECTRA_GODOT_EXE = '<官方原生 Godot 4.x 便携版>'
node node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/runtime-director-phase2.test.ts tests/scenarios/runtime-director-phase2-browser.test.ts tests/scenarios/runtime-director-phase2-native.test.ts
```

测试用真正宿主、临时库与桩模型。Native 验收可在 Unity Windows Player 的 batch 模式、Godot 原生 headless 运行，验证与普通窗口相同的原型/占位生成路径和实际玩家指令；不等同于肉眼画面验收，也不包括 WebGL 或真模型。

## Phase 3：旧温室夏日祭

运行 `node --import tsx examples/runtime-creation/phase2-demo.ts --phase3-demo`。在终端给出的**本机宿主审阅页**确认「greenhouse-festival-phase3」，然后在另一个**玩家页**试玩：

1. **演出**：进旧温室，开始「园艺值班簿」，点「阅读线索」。学姐的固定台词告诉你后室水阀钥匙的银叶刻纹和之后换种子牌的条件。没有要求模型即兴编造线索。
2. **调查**：点「快进到两天后的深夜」，去后室「找出水阀钥匙」。返回温室「开始 物证登记 → 核对随身物证」，须真的持有钥匙且见过前面的演出。
3. **交付和兑换**：完成原「温室委托」（抽取、接受、交付、离开），获得一枚园艺纪念章。然后去前室「开始 前室兑换 → 交还物件并兑换」：钥匙回到工作台、陈列的种子牌进背包，两条实际库存变更同时提交。
4. **里程碑**：带种子牌返回温室，「开始 温室里程碑 → 领取里程碑」，获得一枚夏日祭徽章。既有园艺纪念章仍保留。重新加载不会再次发放。

这些实例都需要实际到达指定地点并见到规定 NPC。开始后可以选择「离开（不结算）」，再次进入不会补做。在导演审阅卡提交过提案还不等于已经玩过某步，普通玩家动作仍走正式裁定。

作者在锁定的 `director.json` 中通过 `storyBindings` 开放 `scripted-scene/v1`、`clue-investigation/v1`、`exchange-shop/v1`、`status-milestone/v1`。每条定义固定地点、角色、结果点与公共完成标志、文本、受众、允许前置；调查/里程碑额外查已声明且随身的物件，兑换查两个不同的已声明物件（输入由玩家持有，输出在同地点可见且未被人持有）。导演提案只能选择已有版本、白名单结果点和明确 `after` 活动 ID；引用必须指向本分支既有记录或同批更早的记录，顺序与作者指定的结果点完全一致。指定前置不仅需要公共标志，也需要已提交的活动结果证据。自设/清空旗标不补演出、不重发奖。

演出与调查只投递给当次参与者，兑换和里程碑的文字结果只投递给玩家；不把物件归属或私人上下文扩散到包的其他角色。步骤不是强制串联或后台自动执行，需要玩家手动启动。同一批最多八项；既有的旧式温室和 `encounter-quest/v1` 仍可使用，不开放生成 JS、脚本资源、任意 state patch 或通用流程 DSL。

专项验收：
```powershell
node node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/runtime-director-phase3.test.ts
```

用临时包、桩模型、真实 HTTP 玩家动作和独立宿主审阅，涵盖同批及跨批依赖、兑换原子性、日期、退出、重开、按节点前缀分叉、观察范围和重复结果。阶段 2 的可选原生入口仍可用于本例；本阶段没有新增 Carrier 协议。


## Phase 4（有限切片）：用已审核的静态立绘替换占位

从项目根目录运行：

```powershell
node --import tsx examples/runtime-creation/phase4-demo.ts --phase4-demo 'C:\Program Files\Google\Chrome\Application\chrome.exe'
```

在打开的隔离 Chrome 中，先用本机宿主卡确认公开温室提案；切换到玩家页，前往旧温室。学姐先用默认的首字占位。点「核验园艺立绘」后，正式 Host 先接受排队回执；单独授权的环回设备确认原动作已经提交，再交付原动作的不可变终态。下一次视图更新显示合成的 64×64 立绘，不需要刷新网页。普通调查、委托、交易和出入仍然使用原玩法。关闭临时浏览器或 Ctrl+C 结束；日志不输出浏览器/设备凭证。

- **作者与本机装配都要同意**：锁定的 `director.json` 中 `portraitBindings` 最多 8 项，固定角色 ID、能力及版本、方法、包内操作和 SHA-256。只有已发布的导演角色可以绑定。运行 Host 的受信任本机装配另外提供 `WorldHostOptions.directorAssets` 中对应的 `id + Uint8Array`，不从提案、模型、回执或任意路径读取文件。不配置等于不提供；这不是上传或在线生成服务。
- **类型和尺寸固定**：本期仅非隔行 8 位 RGBA PNG，最大 24 KiB、边长 256 像素；校验摘要、CRC、像素行大小和有界解码，不收 SVG、HTML、动画、附加元数据、原始文件路径或 URL。Web 携带单张现场角色的小图，不广播目录、能力参数或历史；仅播放器当前授权场景里仍可见的角色会显示，离场和退场撤下显示。不能收回玩家已经保存的像素副本。旧 Carrier 保持原协议和本地原型，未新增 Native 图像传输。
- **设备回执不是写世界指令**：只有在现有账本的原动作已正式提交、包启用该方法的回执，并且装配确认匹配的同档设备返回已执行，才能随正常终态结算提交一条受管引用。素材回执仅接收结果 ID，不接收文本、字节、路径或唤醒请求。不存在或校验失败时继续用占位；重开若没有同一份登记字节也不会画旧图。设备、动作、档案、分支、旧代授权仍按旧规则核验；原终态可在同档重新配对后核对一次，不重派发、不允许跨档重复贴图，也不为此放开外部副作用档的回退。
- **仍未开放**：无真实图像模型、远程资产、通用下载、MCP 异步替代、生成 JS/HTML 或活动页。此验收用公开合成图、桩模型、独立临时保存及真实环回设备协议。

专项测试（设 Chrome 路径才运行实际浏览器用例）：

```powershell
$env:PERSPECTRA_DIRECTOR_CHROME_EXE = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/runtime-director-phase4-assets.test.ts
```

### 若后续单独批准生成脚本与活动页

先定可审计的最小输入/输出与独立隔离边界。未知脚本不得接触宿主文件、网络、进程、密钥、数据库、真实模型、设备或操作员会话；固定 CPU、内存、时间、输出量和取消策略，输出只允许经类型检查的候选结果，再由正式规则裁定。现有 `node:vm` 或时限不是安全隔离，也不因此获得执行新代码的能力。

`prepare` 可以在独立公开替身/临时状态中测试开局、合法操作、缺少前置、取消退出、重复调用与恢复；测试通过只证明这组用例，不能代替隔离与权限的独立审查。活动页单独审查沙箱和最少授权桥，仅接收批准的视图及操作，不继承宿主审阅、调试或外部设备权限。明确失败与回退行为之前，不合并运行时执行入口。
