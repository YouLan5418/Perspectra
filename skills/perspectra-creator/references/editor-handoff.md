# 直接写源包，也能交给作者接着做

比如作者改了同伴的称谓，想让你补一段有两个选择的交接剧情。先识别正在使用的作品目录和活动键。保留人物 ID、既有分支 ID、作者改过的称谓和画布布局。角色名可以改，脚本里的动态 ID 引用要单独检查。

## 直接写文件

运行 skill 的 `scripts/create-world.mjs` 后，源目录本身即可继续创作。用文本编辑工具直接写 v5 清单引用的 JSON、Markdown、JS。脚手架本身只依赖 Node 标准库；有系统 Node 时可直接用 `node`。只有文件工具时，按该脚本里的 `documents` 对象逐文件写实际 JSON，替换变量，保留每个文件各自的 schemaVersion。基础字段、物品、接收者和私有认知见[源包与人物](world-pack.md)。

- 开局选一个玩家槽，绑定的角色为 manual。每个角色至多一个 initialLocationId。一个地点至多绑定一个未关闭场景，active 场景至少有一名参与者，且参与者都在该地点。无人地点可只写地点记录，或将空场景的 lifecycle 设为 created。增加角色时一并补 cognition、memory，进场者还要加入 scene.participantIds。
- 若主线用手写活动，先取随 skill 的[可运行活动](../assets/inspect-activity.js)，改写开场、选项与后果，保存为 `scripts/activities/<key>.js`，加入清单 `assetFiles`，合并 `"plugins":{"pack-scripts":{}}`。名称只用小写字母开头的字母、数字和连字符。活动按钮可开始该段，结束后可继续自由互动。要在首次输入后自动开场，需按[活动](gameplay.md#活动)写 autoStart。长期进度使用包的跨活动状态；受众与活动内显示分别检查。
- 需要物品时，`entities.json` 的一条起始记录可写 `{"entityId":"entity:note","name":"交接单","kind":"document","locationId":"location:start"}`。需要拿取时再接入[物品操作](../assets/status-items.js)，填写 ITEM_RULES 中确实允许的 ID，并登记脚本。物品出现在列表里与玩家能否执行拿取是两件事。
- 作者可用「作品总览 → 手写活动脚本」打开源码。作者想在画布上改选项时，采用下一节的低代码图。编辑器只把自身可无损还原的生成脚本当成低代码，不会把任意 JS 反编译成图。

## 与编辑器协作

普通角色默认使用 `native_multi`。接口明确拒绝工具格式时，官方通道在预算内依次尝试 `batch_single`、`legacy_single`。验收时核对实际工具请求、回执和已提交事件。传统单决策不提供主动回忆工具，临时活动仍用单决策。

当前源码版启动器可从「创作工作台」新建或打开项目，从「编辑世界包」打开选中的源目录。地图上设置初始地点后，另核对开局场景的参与名单。只有确实应当登场的角色才加入。用「离线试玩」检查移动、在场名单和交互，用「测试」添加可复现的正反断言。离线结果不能证明真实模型的选择与对白质量。

下列命令前缀为 `worldpack.cmd editor`。每个请求都是 UTF-8 JSON 文件。先查 `overview <作品>`、`records <作品>`、`open <作品>`。角色、地点等候选用 `candidates`，基础引用用 `references`，活动条件和结果的引用用 `activity-references`。这些查询和编辑器使用相同的稳定 ID。

开局地图先查 `records`，仅在 `sceneMode=managed` 时将 `sceneBase` 作为 `base` 传给 `place-character`（characterId、locationId）或 `location-opening-active`（locationId、active）。用返回的新版本继续编辑。多阶段图使用 `graphVersion: 2`，保留 nodes、edges 和 entryStageId，使用 `play` 的 `operations` 逐步推演。日常交互与通行锁先读 `interactions-draft`，以 `{base,draft}` 调用 `interactions-draft-save`，经 `export` 编译。遇到 handwritten 保留作者脚本。仅在作者要求转为手写时用 `interactions-eject`，该操作会迁移所用的托管变量声明并移除交互草稿。

v2 图可设 `"autoStart":{"condition":{"kind":"held","ref":"entity:note"},"once":true}`。入口条件禁用 local，默认只在没有开始记录时触发，手动开始也要满足。接力先保存包内另一个 v2 图，再在来源 end 节点写 `"nextActivity":"目标键"`。每次新接力可以独立启动目标。未设自动条件的目标可用 `"handoffOnly":true` 限制手动入口。用 `activity-references` 按 `kind: "activity"` 查询来源，用自动化用例在来源结束步断言 `expect.started` 等于目标键，再追加目标操作。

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

条件控制选项，不会自动限制活动入口。比如所有选项都要求船员在场，玩家在别处仍可能打开活动却没有可选项。给这种活动保留一个可用的结束选项，或者用手写 canStart 约束入口。在原地点和异地各试一次；需要返回原进度时走宿主的暂停／继续，next 不接受 suspend。

编辑已有图时，`base` 为最近一次 `open` 返回的原图，`graph` 为修改后的完整副本。保留不涉及的 choices、variables、layout。布局项用 id 定位，title 声明组，parent 指向上层。字段冲突时重读草稿并合并。`record-save` 类似，提交 `{kind,id,base,values}`，base 是读到的 values，新的 values 可只列改动字段。作者继续使用同一源目录；活动画布可重新读取外部保存的草稿，其他页面可重新打开核对。

没有编辑器 CLI 也可以把上例的 **graph 对象本身** 写到 `creator-activities/handover.json`，作者用图形工作台打开后即可编辑并导出。它是作者草稿；运行时载入的是实际活动脚本。需要立即可玩的直接交付走上一节，或用图形工作台导出源包。避免在同一目录给同一个键同时新建手写脚本和图草稿。

对草稿用 `play <作品> <请求>`，例如 `{"key":"handover","choice":"read"}`。用 `export <作品> <不存在的新目录>` 将草稿生成可玩的 v5 源目录；也可用图形工作台「导出世界包」。对**导出的目录**重新运行 validate、test、simulate，重新 open 检查图仍可编辑。保留作者工作目录，向作者说明修改哪个地点、哪个角色、哪一分支，以及接下来打开哪个目录。导出只携带清单与支持的资源，验收剧本可另行交付。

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
