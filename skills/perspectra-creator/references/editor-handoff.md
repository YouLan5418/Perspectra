# 直接写源包，也能交给作者接着做

比如作者改了同伴的称谓，想让你补一段有两个选择的交接剧情。先识别正在使用的作品目录和活动键。保留人物 ID、既有分支 ID、作者改过的称谓和画布布局。角色名可以改，脚本里的动态 ID 引用要单独检查。

## 直接写文件

运行 skill 的 `scripts/create-world.mjs` 后，源目录本身即可继续创作。用文本编辑工具直接写 v5 清单引用的 JSON、Markdown、JS。脚手架本身只依赖 Node 标准库；有系统 Node 时可直接用 `node`。只有文件工具时，按该脚本里的 `documents` 对象逐文件写实际 JSON，替换变量，保留每个文件各自的 schemaVersion。基础字段、物品、接收者和私有认知见[源包与人物](world-pack.md)。

- 开局选一个玩家槽，绑定的角色为 manual。每个角色至多一个 initialLocationId。一个地点至多绑定一个未关闭场景，active 场景至少有一名参与者，且参与者都在该地点。无人地点可只写地点记录，或将空场景的 lifecycle 设为 created。增加角色时一并补 cognition、memory，进场者还要加入 scene.participantIds。
- 若主线用手写活动，先取随 skill 的[可运行活动](../assets/inspect-activity.js)，改写开场、选项与后果，保存为 `scripts/activities/<key>.js`，加入清单 `assetFiles`，合并 `"plugins":{"pack-scripts":{}}`。名称只用小写字母开头的字母、数字和连字符。活动按钮可开始该段，结束后可继续自由互动。要在首次输入后自动开场，需按[活动](gameplay.md#活动)写 autoStart。长期进度使用包的跨活动状态；受众与活动内显示分别检查。
- 需要物品时，`entities.json` 的一条起始记录可写 `{"entityId":"entity:note","name":"交接单","kind":"document","locationId":"location:start"}`。需要拿取时再接入[物品操作](../assets/status-items.js)，填写 ITEM_RULES 中确实允许的 ID，并登记脚本。物品出现在列表里与玩家能否执行拿取是两件事。
- 作者可用「规则 → 规则脚本」打开已有手写活动源码。作者想在画布上改选项时，采用下一节的低代码图。编辑器只把自身可无损还原的生成脚本当成低代码，不会把任意 JS 反编译成图。

## 地点、组件和存档预检

- 用 `worldpack editor location-exits <pack>` 先读全部地点。传包外请求文件 `{"id":"location:start","exits":["location:library"]}` 预览单向出口，把结果内的 `saveRequest` 单独交给 `editor record-save`。用 `"exits":[]` 禁止普通移动离开，用 `"exits":null` 解除限制。不要自动补反向出口。
- 先用 `worldpack editor capabilities <pack> --include-gameplay` 找组件键，再用 `worldpack editor state-references <pack> <request.json>` 查声明，传 `{"kind":"entity","id":"seal-state"}`，地点组件用 `location`。静态目标只覆盖源包中的开局记录，无法预测脚本读写。
- 用户需要沿用旧存档时，先确保游戏已关闭。在导出候选包后运行 `worldpack editor upgrade-check <pack> <save-dir> [--layer <dir>]...`。按顺序传入扩展层，使用已有故事线目录。检查在临时副本上进行，使用内置插件组合。核对 `compatible`、`kind` 和 `issues`，不兼容退出码为 2。这个命令不会执行升级。

- 用 `worldpack editor save-inspect <save-dir> [entity-id]` 读取已关闭故事线的 `pendingExternalActions`。指定物品时检查 `history` 中的创建、随容器或角色移动、移除记录。直接保管读 `holderId`，间接保管读 `effectiveHolderId` 和从内到外的 `ancestorEntityIds`。禁止把作者视图投递给角色。

## 物品与容器的 CLI 操作

先运行 `worldpack editor item-placement --help`。读取 `worldpack editor records <pack>` 中的对象 ID、模板和字段选项。请求保存为包外的 UTF-8 JSON。源文件用 `parent: {kind, id}` 表示归属，用 `access: {open, transparent}` 表示容器。以下字符串字段仅用于编辑器请求。

1. 用 `worldpack editor item-placement <pack> <request.json>` 预览。新建随身盒可传 `{"base":null,"id":"entity:case","values":{"name":"玻璃盒","kind":"case","holderId":"character:player","access":"closed-transparent"}}`。普通物品的 `access` 为空字符串。容器可选 `closed-opaque`、`closed-transparent`、`open-opaque`、`open-transparent`。
2. 核对 `placement` 和 `candidates`。只把结果的 `saveRequest` 对象另存为 `save.json`，运行 `worldpack editor record-save <pack> <save.json>`。如有冲突，重新读取当前版本后合并意图，保留原始冲突信息。
3. 把现有开信刀放进盒中，预览请求用 `{"id":"entity:opener","values":{"containerId":"entity:case"}}`。要移到地点，改用 `{"id":"entity:opener","values":{"locationId":"location:library"}}`。预览后分别按第 2 步保存。物品可随保管人或上层容器推导地点。每条路径最多四层容器，每个容器直接装入最多 64 件。
4. 复用模板时，给 `worldpack editor item-template-save <pack> <request.json>` 传物品 `id`、未使用的 `templateId` 和该物品从 `records` 读取的完整 `values` 作为 `base`。模板只复制名称、种类和容器状态。通过 `item-placement` 在另一件物品的 `values` 中设置 `templateId` 只会关联模板，顶层加 `"applyTemplate":true` 才会套用字段。
5. 给 `item-placement` 分别传保管人和旁观者的 `{"characterId":"…"}`。检查相应物品的 `observer.status` 和 `reason`。关闭且不透明的外层容器会挡住内层物品。命令返回作者视图，包含隔离内容，不能直接投递给角色。对导出包继续验证实际候选、授权和事件。

## 与编辑器协作

普通角色默认自动选择格式，优先使用 `native_multi`。若接口明确拒绝工具格式且额度允许，引擎会尝试单工具。需要固定格式时，在启动器模型连接的「高级设置 → 角色决策工具协议」中手动选择。具名工具只有一个合法候选且目标为当前地点时可以省略编号，无业务输入时可省略 `arguments`。验收时核对实际工具请求、回执和已提交事件。传统单决策不提供主动回忆工具。临时活动保留连接的工具协议，每步只接纳一个决策。

冻结原生调用时，`auto` 的操作名和说明随本步菜单发送，调用 `interact` 并填写 `choice`。需要独立函数时使用 `native`，它在候选撤回时也会移除。活动内公共工具定义可以保留，实际权限看「本步许可」和当前候选。活动不允许查询或停用习惯，活动推进后须重新读取候选。评估缓存时分开记录进入、活动中和退出后的请求，按供应商上报的缓存读取量与输入量计算。

在启动器右上角点「Perspectra Studio」，选择「新建或打开作品」进入项目首页，或选择「编辑当前作品」打开选中的源目录。地图上设置初始地点后，另核对开局场景的参与名单。只有确实应当登场的角色才加入。点「启动」保存编辑，通过启动器使用正式档案和游玩模型。需要单独的测试进度时先在启动器中新建档案。用「调试 → 自动化测试」添加可复现的正反断言。规则测试不能证明真实模型的选择与对白质量。

下列命令前缀为 `worldpack.cmd editor`。每个请求都是 UTF-8 JSON 文件。先查 `overview <作品>`、`records <作品>`、`open <作品>`。角色、地点等候选用 `candidates`，基础引用用 `references`，活动条件和结果的引用用 `activity-references`。这些查询和编辑器使用相同的稳定 ID。

以下读取命令均接 `<作品>`，需要指定选项时再传请求文件。写入命令接 `<作品> <请求文件>`。保留返回的原始 `base`、路径和未改字段。遇到冲突重读当前版本，核对差异后再编辑。

| 创作内容 | 先读取 | 写入及检查 |
| --- | --- | --- |
| 人物与世界配置 | `world-setup` 请求中填 `kind`。角色级 `portrayal`、`memory`、`cognition` 另填 `character`。整包级可选 `world`、`presentation`、`manifestation`、`reaction`。 | `world-setup-save` 沿用 `kind`、`character` 和 `file`，原 `config` 作 `base`。写入完整的新 `config`。旧反应策略只保留声明。 |
| 角色反思与全局节奏 | `reflection`、`pacing`，用 `reflection-references`、`pacing-references` 反查 | `reflection-save` 传读取到的 `base` 和新 `config`。`pacing-save` 只用于 `editable: true`，把原 `config` 作 `base`。自动活动需先设置自动开始条件。 |
| 牌桌与竞价 | `cards`，查看当前配置、路径、玩家和包内角色 | `cards-enable` 新建时指定 `npcIds`，选择 2–8 名不同的非玩家角色。随后 `cards-save` 传原 `file`、原配置 `base` 和完整 `config`。用实际报价验证奖励。 |
| 知识与文档 | `knowledge` 默认只列可投放内容。明确要编辑非投放文档时才传 `{"includeDocuments":true}`。 | `knowledge-save` 传 `base` 和 `row`，非投放文档须带相同的显式选项。勿将作者备注送入助手、模型或公开报告。 |
| 手写状态、节拍、活动与裁定 | 先查 `scripts`。状态用 `script-read` 和 `{"kind":"status","key":"status"}`，节拍用 `{"kind":"pacing","key":"pacing"}`。 | `script-save` 沿用 `kind` 与 `key`，读取的 `source` 作 `base`，只交新的作者 `source`。不要拼接生成段。重新读取并试玩触发前后的差异。 |
| 插件依赖与前端 | `plugin-requirements`、`stage-style` | `plugin-requirements-save` 传 `base`、`rows`。改服务提供方要求时还要传读取的 `serviceBase` 和 `services` 变更项，空字符串清除该项，省略 `services` 保留原值。`stage-style-save` 传原 `kind` 和 `base`，主题传 `source`、`palette`，自定义网页传 `capabilities`。声明不替代实际授权。 |

开局地图先查 `records`，仅在 `sceneMode=managed` 时将 `sceneBase` 作为 `base` 传给 `place-character`（characterId、locationId）或 `location-opening-active`（locationId、active）。用返回的新版本继续编辑。多阶段图使用 `graphVersion: 2`，保留 nodes、edges 和 entryStageId，使用 `play` 的 `operations` 逐步推演。日常交互与通行锁先读 `interactions-draft`，以 `{base,draft}` 调用 `interactions-draft-save`，经 `export` 编译。遇到 handwritten 保留作者脚本。仅在作者要求转为手写时用 `interactions-eject`，该操作会迁移所用的托管变量声明并移除交互草稿。

v2 图可设 `"autoStart":{"condition":{"kind":"held","ref":"entity:note"},"once":true}`。自动条件禁用 local，默认只在没有开始记录时触发。未单列 `canStart` 时手动开始沿用自动条件，设定后手动入口独立检查 `canStart`。接力先保存包内另一个 v2 图，再在来源 end 节点写 `"nextActivity":"目标键"`。每次新接力可以独立启动目标。未设自动条件的目标可用 `"handoffOnly":true` 限制手动入口。用 `activity-references` 按 `kind: "activity"` 查询来源，用自动化用例在来源结束步断言 `expect.started` 等于目标键，再追加目标操作。

新建图用 `save <作品> <请求文件>`。下面这份请求可以原样运行，再改成作者的故事。

```json
{
  "base": null,
  "graph": {
    "key": "handover", "title": "交接", "opening": "到了换班时间，桌上留着一封信。",
    "choices": [
      {"id":"read","label":"读信","condition":{"kind":"always"},"result":"你记下了来信里的约定。","speech":"","next":"end"},
      {"id":"ask","label":"询问同行者","condition":{"kind":"present","ref":"character:companion"},"result":"你转向同伴，等对方回应。","speech":"这封信是给谁的？","next":"end"}
    ]
  }
}
```

每个选项要有 id、label、condition、result、speech、next；没有玩家台词时 speech 填空字符串。next 只接受 `"end"`（结束活动）与 `"stay"`（留在活动重新计算候选）。要做「询问后才能读信」，先给 `rule-save <作品> <请求>` 一份世界变量声明：

```json
{"kind":"variable","base":null,"row":{"key":"asked","label":"已问过信件","type":"boolean","initial":false}}
```

在上例 ask 分支中设 `"next":"stay"` 并加 `"effect":{"kind":"world","ref":"asked","value":true}`，在 read 分支中设 `"condition":{"kind":"world","ref":"asked","value":true}`。只在本场使用的进度可改用活动 variables 和 local 引用。多条件用一层 `{"kind":"all","conditions":[{"kind":"held","ref":"entity:note"},{"kind":"world","ref":"asked","value":true}]}`；all、any 至少两项，成员是具体条件。复杂的嵌套判断可分成有意义的步骤，或写普通脚本。

上例为单阶段图。多阶段 `graphVersion: 2` 的 `npcIds` 可填至多 8 名互异的非玩家角色，开局须与玩家同场。`privateInitial` 按 `{characterId,key,value}` 覆盖参与者的 private 变量初值。需要独立入口资格时用 `canStart` 检查现场或持有物，勿填局部或世界变量。`autoStart` 还可写给玩家的 `notice` 和给同场角色的 `sceneNotice`。手动、自动及接力资格分别验收。

提交或自动节点可写 `reveals:[{observerId,key}]`、`privateNotes:[{characterId,text}]`、`moves:[{characterId,locationId}]` 和 `items:[{entityId,kind?,to?}]`。物品去向是 `{holderId}` 或 `{locationId}`。个人记录与移动只选参与者，状态告知可选同场旁观者。`audience` 用 `self` 或 `participants`，也适用于结局文字。合并段落按较窄受众投递。没有授权时不要把秘密放进玩家发言或现场告示。用 `activity-references` 核对 ID，导出后检查状态真值、角色已知状态、物品持有人与可见菜单。

单阶段图的条件控制选项，不会自动限制活动入口。比如所有选项都要求船员在场，玩家在别处仍可能打开活动却没有可选项。给这种活动保留一个可用的结束选项，或者用手写 canStart 约束入口。在原地点和异地各试一次；需要返回原进度时走宿主的暂停／继续，next 不接受 suspend。

编辑已有图时，`base` 为最近一次 `open` 返回的原图，`graph` 为修改后的完整副本。保留不涉及的 choices、variables、layout。布局项用 id 定位，title 声明组，parent 指向上层。字段冲突时重读草稿并合并。`record-save` 类似，提交 `{kind,id,base,values}`，base 是读到的 values，新的 values 可只列改动字段。作者继续使用同一源目录；活动画布可重新读取外部保存的草稿，其他页面可重新打开核对。

没有编辑器 CLI 也可以把上例的 **graph 对象本身** 写到 `creator-activities/handover.json`，作者用图形工作台打开后即可编辑并导出。它是作者草稿；运行时载入的是实际活动脚本。需要立即可玩的直接交付走上一节，或用图形工作台导出源包。避免在同一目录给同一个键同时新建手写脚本和图草稿。

对草稿用 `play <作品> <请求>`，例如 `{"key":"handover","choice":"read"}`。用 `export <作品> <不存在的新目录>` 将草稿生成可玩的 v5 源目录；也可用图形工作台「导出世界包」。对**导出的目录**重新运行 validate、test、simulate，重新 open 检查图仍可编辑。测试起点、状态、跳过自动启动和故障断言可用「调试 → 自动化测试」表单，嵌套数据须原样保留。用 `tests-export` 单独导出验收集，运行 `worldpack.cmd accept <玩家包> <验收目录>/manifest.json` 核对 `deliveryPassed`。保留作者工作目录，向作者说明修改哪个地点、哪个角色、哪一分支，以及接下来打开哪个目录。导出只携带清单与支持的资源，验收剧本可另行交付。

## 全包流程清单（`creator-flow.json`）

先让工作台自动扫描。章节、调查天数或路线难以从脚本看清时，在源包根目录补这份 JSON。只填译名或结局也能保留自动阶段。工作台导出时原样保留清单，无须登记到 `worldpack.source.json`。它不参与编译，不执行跳转、解锁或调度。

平时写包时养成四个习惯。

1. 给状态写中文 `label`，让条件和读写来源一眼可辨。
2. 文档首行写 `# 标题`，方便从候选知识找到正文。
3. 将知识投放、角色唤醒和反思写入各自的声明式配置，避免只在脚本注释里描述。
4. 用同一套状态键和值写阶段 `when` 和实际规则，方便扫描器按条件归类。

三个顶层字段均可省略。

- `labels` 把状态键、枚举值、活动步骤或事件 ID 映射到中文名。
- `stages` 非空时按数组顺序布置阶段。每项必填唯一 `id` 和 `title`，可写 `kind`、`summary`、`range`。用 `when` 指定状态，键之间同时满足，同一键可列多个候选字符串、数字或布尔值。`next` 数组可填阶段 ID、结局 ID 或组名，也可填含 `to`、可选 `label` 和 `condition` 的对象。写分叉时列全各段去向，多个来源指向同一目标即汇合。
- 阶段用 `activities`、`documents`、`variables` 数组挂载活动键、文档 ID、状态键。指定活动只出现在认领它的阶段，文档和变量与自动结果合并。`milestones` 每项必填 `title`，可加 `id`、`kind`、`summary`、`condition`、`locationId`、`characterIds`、`activityKey`、`variables`。`schedules` 每项用 `slot` 写时段，用 `places` 将角色 ID 映射到地点 ID。
- `endings` 每项必填 `title`，可写 `id`、`group`（默认「结局」）、`summary`、`condition`、`variables`、`characterIds`、`locationId`。用 `from` 指定一个或多个来源阶段 ID，同组结局合并显示。

下面的两条调查路线汇合到一个结局。示例假定包中已定义数字状态 `day`。

```json
{
  "labels": { "day": "调查日" },
  "stages": [
    {
      "id": "start",
      "title": "失踪的钥匙",
      "when": { "day": 1 },
      "next": ["gate", { "to": "library", "label": "查阅登记簿", "condition": "已取得借阅证" }]
    },
    { "id": "gate", "title": "门口的脚印", "when": { "day": 2 } },
    { "id": "library", "title": "书房的笔迹", "when": { "day": 2 } }
  ],
  "endings": [{ "title": "物归原主", "from": ["gate", "library"] }]
}
```

在工作台「流程地图」点「重新扫描」，沿箭头核对路线，在「阶段清单」检查常驻知识上限，在「角色视角」核对日程。运行 `worldpack editor pack-flow <包目录>`，先查 `audit.references` 的断链和 `audit.notes` 的解析、预算提示。脚本只静态识别简单比较，复杂分支仍需逐线试玩。

## 日常交互与通行锁的最小请求

例子在公开的门廊便笺工程副本中开放书房。换成自己的作品时，用 `worldpack editor records <pack>` 核对地点和物品标识，把请求文件放在包外。

1. 用 `editor rule-save <pack> <rule.json>` 新建世界变量。已有同名变量时直接引用它，修改时使用读到的原值作为 `base`。避免重复声明。

~~~json
{
  "kind": "variable", "base": null,
  "row": { "key": "side-open", "label": "侧门已开", "type": "boolean", "initial": false }
}
~~~

2. 在状态保存后运行 `editor interactions-draft <pack>`。以下示例适用于 `mode=managed` 的空草稿。把 `base` 换成刚读到的完整字符串，用 `editor interactions-draft-save <pack> <request.json>` 保存。已有记录时在原 `draft` 内追加，保留其余列表和字段。遇到版本冲突重新读取并合并。遇到 `handwritten` 使用作者脚本入口。

~~~json
{
  "base": "<从 interactions-draft 复制>",
  "draft": {
    "version": 1,
    "interactions": [{
      "id": "porch:open-side", "label": "拉起门闩",
      "targetKind": "self", "allowNpc": false, "responders": "none",
      "when": { "kind": "world", "ref": "side-open", "value": false },
      "effects": [
        { "kind": "set-world-var", "ref": "side-open", "value": true },
        { "kind": "emit-observation", "audience": "self", "text": "你听到门闩弹开。" }
      ]
    }],
    "travelLocks": [{
      "id": "porch:side-gate",
      "fromLocationId": "location:start", "toLocationId": "location:library",
      "condition": { "kind": "world", "ref": "side-open", "value": true },
      "rejectMessage": "请先拉起门闩。", "showBlocked": true
    }]
  }
}
~~~

3. 用 `editor state-references <pack> <query.json>` 查询 `{"kind":"world","id":"side-open"}`，检查交互条件、赋值和门禁三处引用。用 `editor export <pack> <new-dir>` 导出，对新目录运行 `validate` 和 `accept`。先尝试直接进书房，应被拒绝。拉起门闩后，原操作消失，书房可以进入。

`when` 是操作出现条件，`condition` 是通行条件。通行锁必须有 `id`、`toLocationId`、`condition` 和 `rejectMessage`。省略 `fromLocationId` 会检查所有通向目标地点的移动。可选的 `showBlocked` 控制是否显示被挡住的选项。要求手持物品可使用 `{"kind":"held","ref":"entity:opener"}`。多个条件用 `all` 或 `any` 和 `conditions` 数组。

`targetKind` 可选自己 `self` 或同场角色 `scene-character`。交给指定角色时用后者和 `{"kind":"transfer-item","entityId":"entity:opener","to":"target"}`。`allowNpc` 控制是否允许角色选择，角色仍须通过各项资格检查。`responders` 指玩家单独行动后的回应机会，可填 `none`、`scene` 或角色标识数组。只需要角色自主机会时，单独设置自主触发和许可。

将已有操作接入活动时，在出口设置 `"operation":{"id":"porch:open-side","version":1,"mode":"bind"}`。保留普通操作中的实际世界变更，活动内只追加本场进度。画布中已接受的「仅自己」结果会通知亲自执行操作的角色，旧手写结算需显式选择 `audience: 'self'`。可用角色的实际收件记录核实。不要让基础操作和结果节点重复发送同一条信息。

## 为每位操作者保留自己的通行证

在「日常交互」点「新增操作者个人状态」，或按 Ctrl+K 搜索「角色变量」。每人初始各有一张票，核销后只将执行者自己的剩余张数改为 0。门禁检查尝试移动的本人。要让 NPC 自动核票，还要给它一次可用的行动机会和相应的操作授权。

在公开门廊便笺的另一份空白副本中，按上节先读取 `interactions-draft`。下面是要交给 `interactions-draft-save` 的请求。在已有草稿中保留原有内容，将三类记录分别追加到对应数组。

~~~json
{
  "base": "<从 interactions-draft 复制>",
  "draft": {
    "version": 1,
    "variables": [
      {"key":"pass","label":"剩余通行证","type":"number","owner":"character","initial":1}
    ],
    "interactions": [{
      "id":"pass:redeem","label":"核销通行证","targetKind":"self","allowNpc":true,"responders":"none",
      "when":{"kind":"character","ref":"pass","value":1},
      "effects":[{"kind":"set-character-var","ref":"pass","value":0}]
    }],
    "travelLocks": [{
      "id":"need-pass","toLocationId":"location:library","rejectMessage":"请先核销通行证。",
      "condition":{"kind":"character","ref":"pass","value":0}
    }]
  }
}
~~~

- `owner` 省略时沿用公共变量语义。个人状态的类型、初值和选项与同类标量一致。不要填写持有人、公开显示、玩家真值或地点范围。角色和目标同时在场时仍由执行者持有。
- 用 `state-references` 查询 `{"kind":"character","id":"pass"}`。这份草稿应有两处读取和一次赋值。为交互变量保留独立键，不能与其他提供方重名。
- 导出后，先验证未核销时无法进入，再核销、等待一回合并进入。查看 [标准用例](frame-debugger.md#判定边界) 中的个人状态，用本人视角核对玩家 0、同伴 1。核对他人的私有值时，未收到信息会报告证据不足。活动需要相同规则时绑定同一操作，避免重复扣票。
