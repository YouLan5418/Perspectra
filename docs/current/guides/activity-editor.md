# 在编辑器里制作和试玩活动

在「门廊便笺」里，阿林和玩家同处门廊时，玩家可以请她帮忙。把阿林的开局改到书房，再次试玩，这个选项就会消失。创作者可以用这个例子核对自己写的条件。

## 打开作品

从仓库根目录执行下面的命令。首次使用或更新界面后需要构建页面。

```powershell
corepack pnpm@11.7.0 launcher:build
node --import tsx apps/host/src/cli/worldpack.ts editor serve examples/world-packs/porch-note
```

命令会在本机浏览器打开作品，点总览中的「读便笺」直接进入画布。左侧「活动流程图」可打开活动目录。省略目录可进入[创作工作台](world-workbench.md)首页打开或新建作品。也可以用下面的命令创建一个新目录，再用同一入口打开。

```powershell
node skills/perspectra-creator/scripts/create-world.mjs ./my-world pack:my-world 我的作品
node --import tsx apps/host/src/cli/worldpack.ts editor serve ./my-world
```

## 做一个选择

1. 在「活动目录」选中活动，或点「新建活动」。新活动使用唯一的小写英文标识。在流程图点开场可编辑活动名和开场文字。
2. 点「新增节点 → 玩家选项 → 添加玩家选项」，在右侧填写选项文案。在「查找条件」输入角色名、物品名或 ID，再从「出现条件」选择「阿林在场」或「玩家持有开信刀」。也可以选择「始终可选」。字段存储稳定 ID，同名记录可用 ID 搜索。
3. 在「选择结果」写玩家选择后发生的事。在「玩家发言」填玩家自己要说的话，留空即可跳过发言。「接下来」决定回到日常或留在活动。用「上移」「下移」调整玩家看到的顺序，「移除选项」从当前草稿移走选中的分支。
4. 点「试玩活动」。展开「试玩起点」可以指定角色开局所在的场景。逐个查看哪些选项可用，「定位条件」会选中节点并把光标移到对应字段。「从起点执行」会重新开局并执行一次选项。这里运行正式 Host 的活动裁定，NPC 使用脚本化模型。
5. 点「导出源包」后，提示里会显示新目录。导出内容含标准清单与活动脚本，可以重新打开编辑，也可以用普通的 `worldpack validate`、`worldpack compile` 命令处理。

「保存」在当前源包的 `creator-activities/` 写入草稿。导出会校验并写入一个新目录，手写活动脚本保持原样；列表把它们标作「手写活动」。手工调整过的生成脚本也按照手写脚本处理。当前流程图覆盖单玩家选项、结果、玩家发言和去向，一项活动最多 16 个选项。其他原生玩法和事件的源字段见[创作者字段总览](creator-fields.md)。

### 整理子流程和追踪引用

在「读便笺」点「拆阅便笺」进入子流程。用「新增节点 → 子流程」勾选当前层的玩家选项或其他子流程，或在空子流程内继续新增。点「编辑子流程」调整成员、改名或解散到上层。拖动节点或聚焦后按 Shift 和方向键调整位置。子流程组织编辑视图，玩家选项仍按活动中的顺序和各自条件执行。

点「引用」搜索角色、物品、世界变量、活动变量和裁定脚本。默认列出当前低代码活动；勾选「包内全部低代码活动」扩大范围。「所有使用位置」按对象 ID 和活动变量的所属活动查找。「打开定义」进入相应表单，点来源行定位到选项的具体条件、赋值或裁定字段。失效引用标红，可以点来源修复。这个索引读取结构化字段，手写 JavaScript 中的动态访问需要查看脚本。

外部 Agent 用 `worldpack editor activity-references <源目录>` 查询同一索引，末尾可传 JSON 请求文件。可按 `activity`、`choice`、`kind`、`id`、`scope` 过滤，如 `{"kind":"held","id":"entity:opener"}`。索引会返回 `field`（例如 `condition/1`）、`fieldLabel` 和 `valid`。用 `open` 读取活动，用 `save` 提交 `{base,graph}`。可选的 `graph.layout` 数组用 `id` 定位节点，带 `title` 的记录声明组，可用 `parent` 指向上层组，`x`、`y` 是同层坐标。画布处于前台时会自动载入外部保存的同一活动，以磁盘草稿为准。

### 让「展开便笺」同时检查物品和灯光

1. 在「读便笺」选中「展开便笺」。它已经引用开信刀。点「添加条件」，从「新增条件」选择已有的世界变量「门廊有电」。如需创建，点「新建条件变量」，填写键 `power-on`，选择世界公共、布尔型和初值「是」。把条件的「等于」设为「是」。
2. 在「匹配方式」选「全部满足」。流程图会列出两项要求。点「条件 2」可更换引用或修改值。若选「满足任一项」，玩家持刀或有电就能展开便笺。移除一项后，剩下的一项会成为独立条件。
3. 展开「试玩起点」，勾选「指定门廊有电的开局值」。用下面三组设置各点一次「试玩」。勾选「先拿起开信刀」时，玩家会在起始地点执行包里的拾取操作。每次试玩都从独立副本重新开始。

| 先拿起开信刀 | 门廊有电开局值 | 「全部满足」下的展开便笺 |
| --- | --- | --- |
| 否 | 是 | 不可选 |
| 是 | 否 | 不可选 |
| 是 | 是 | 可选，点「从起点执行」读信 |

保存后，在开信刀的「物品用途」或「门廊有电」的「被哪些地方引用」中点「展开便笺」，会回到该分支并选中对应的条件行。如果外部 Agent 已经调整顺序，编辑器会在最新草稿中查找同一引用。如果引用已删除，页面会提示你核对当前分支。

## 通过 CLI 修改活动

例如让 Codex、Claude Code 或 DSH 添加一个「请阿林帮忙」选项，可让外部 Agent 通过 `worldpack editor open` 读取当前活动和包内候选，使用 `save` 提交修改、`play` 检查选项。下表列出所需参数。

变量条件保存为 `{"kind":"world","ref":"power-on","value":true}`，局部字段使用 `kind:"local"`。结果可通过同样格式的 `effect` 赋一次值。局部定义写在图的 `variables` 列表，每项需要 `key/label/type/initial/scope`，可选 `options`。同一个键可以在不同活动使用。参与者共享、行动者私有、活动内部分别使用 `shared/private/internal`。世界状态更新与活动进度一起提交。完整操作见[做一次门廊停电](world-workbench.md)。

### 用当前地点和同行者配置交付

要制作「独自放下包裹，离开后再结算」，先给活动加一个默认值为否的共享变量「已放下」。把「存放」设为同时满足「玩家在交付点」和「玩家独自在场」，结果写入「已放下 = 是」并留在活动。「结算」则选「已放下 = 是」和「玩家不在交付点」。离开条件读取当前地点，配合存放标记才表示玩家真的到过又离开。选项展示和提交时都检查现场。

条件列表也可直接选某个角色在场或不在场。独处和在场依照玩家能够观察的现场判定。启用官方 RPG 的队伍后可选「角色在场且随队」，只在角色确实同场且玩家已知的队伍名单包含该角色时显示。地图页面使用[宿主移动按钮](activity-stages.md)，出发、跟随、离队等候和再次见面共用角色的实际位置。

## 给选项添加裁定

玩家用 2 点精力搜查房间。在「活动流程图」选中「搜查房间」，在「操作裁定」选「消耗数值」，选择已经声明的精力变量，消耗量填 `2`，不足时的提示填「精力不足。」。「结果赋值」可指向另一个变量，例如玩家自己的「已找到线索」。成功才提交扣费、线索和活动进度。点「试玩 → 从起点执行」可看到玩家能读取的裁定前后值，例如「精力：2 → 0」。专属 HTML 页面的按钮绑定同一个操作即可。

复杂计算可在「规则脚本 → 新建裁定脚本」编写。文件名就是引用键，例如 `scripts/adjudications/search-cost.js`。首行声明名称、变量类型和参数；参数沿用变量表中的键、名称、类型、默认值和可选枚举。

```js
// @perspectra-rule {"title":"搜查消耗","type":"number","parameters":[{"key":"cost","label":"消耗","type":"number","initial":2}]}
export default function adjudicate(value, parameters) {
  if (value < parameters.cost) return { rejectReason: '精力不足。' }
  return { value: value - parameters.cost }
}
```

脚本保存后，在流程图的「裁定方式」选择「搜查消耗」，再选择变量、填写参数。多个活动可以共用脚本并分别填值。一次绑定处理一个可读写的世界公共变量、活动共享变量或玩家自己的活动变量，函数返回同类型的新值或拒绝原因。完整手写活动可自行组织多个输入、调度和世界效果。

在「规则脚本」也能打开已有手写活动，查看源码、已声明的操作及其参数。外部 Agent 也可通过脚本 CLI 读取和修改源码。导出携带裁定源文件并将已引用的函数编入对应活动，重新打开导出目录仍可编辑表单和源码。

## 外部 Agent CLI

### 开局地图、多阶段活动和日常交互

以下接口可通过 CLI 或编辑服务调用。图形工作台的旧版单层选项表不能编辑 v2 图。命令前缀是 `corepack pnpm@11.7.0 worldpack editor`，读取用 `<命令> <源包>`，写入与试玩用 `<命令> <源包> <请求.json>`。草稿要经 `export <源包> <新目录>` 编译后才能作为 World Pack v5 运行。

**开局地图**先读 `records`。仅在 `sceneMode` 为 `managed` 时将返回的 `sceneBase` 作为下次写入的 `base`。每次成功都用结果中的新值替换它，遇到冲突重新读取。自定义多场景保留原来的 `record-save`、`location-opening-save`。

- `place-character` 接收 `{ "characterId": "character:companion", "locationId": "location:library", "base": "读取的 sceneBase" }`，空字符串清除初始地点。角色离开后空场景会停用，抵达已激活的地点会自动入场。
- `location-opening-active` 接收 `{ "locationId": "location:library", "active": true, "base": "读取的 sceneBase" }`。激活时收集该处所有角色，停用时保留初始地点。

**多阶段活动**沿用 `open` 和 `save`，以整张图进行并发检查。示例请求如下。

```json
{
  "base": null,
  "graph": {
    "graphVersion": 2, "key": "letter", "title": "门廊来信", "entryStageId": "porch",
    "nodes": [
      {"kind":"stage","id":"porch","title":"门廊","description":"窗台上有封信。","ports":[{"id":"open","label":"拆信","condition":{"kind":"always"}}]},
      {"kind":"auto","id":"unseal","title":"展开","description":"一张票根掉了出来。"},
      {"kind":"stage","id":"ticket","title":"票根","description":"票上写着昨天的日期。","freeTalk":false,"ports":[{"id":"leave","label":"收起","condition":{"kind":"always"}}]},
      {"kind":"end","id":"done","title":"结束"}
    ],
    "edges": [
      {"id":"a","fromNode":"porch","fromPort":"open","toNode":"unseal"},
      {"id":"b","fromNode":"unseal","fromPort":"next","toNode":"ticket"},
      {"id":"c","fromNode":"ticket","fromPort":"leave","toNode":"done"}
    ]
  }
}
```

- `stage` 的端口 ID 在全图唯一，最多共 16 个，默认允许自由发言。端口和 `effect` 可填玩家 `speech`，禁止发言或自动执行的路径不能提交玩家发言。
- `ruling` 节点的 `ruling` 沿用选项裁定，连接 `pass` 和可选的 `reject`。拒绝未连线或直接回当前阶段会撤销这次操作的全部拟议变更。自动步骤后的裁定须接好退路。
- `effect` 和 `auto` 都用 `next`，带 `description`、可选的 `effects` 赋值数组和 `audience`。默认 `self`，`scene` 在活动内限于活动参与者。自动步骤独立提交，最多声明 32 个。循环必须经过可交互阶段。
- `play` 可传 `{"key":"letter","operations":["open","leave"]}`。自动步骤由 Host 推进。读取 `steps`、`phase`、`currentChecks`，拒绝时检查该步的 `rejectReason`。单步仍可使用 `choice`。

#### 自动开始和跨活动接力

在 v2 画布的检查器展开「自动开始条件（autoStart）」。例如希望玩家在门廊拿起开信刀时进入「门廊来信」，启用自动开始，选「持有开信刀」，再添加「位于门廊」，匹配方式选「全部满足」。对应的图字段如下。

```json
{
  "autoStart": {
    "condition": {
      "kind": "all",
      "conditions": [
        { "kind": "location", "ref": "location:start" },
        { "kind": "held", "ref": "entity:opener" }
      ]
    },
    "once": true
  }
}
```

Host 在回合结算时检查入口。也可以使用始终满足、可读的公共变量、在场、独处、随队或「任意满足」。入口还没有活动局部变量。手动开始同样要满足条件。「仅自动触发一次」默认勾选，手动进入、接力进入和中途退出都会留下开始记录。取消勾选后，只要条件仍成立，结束当轮就可能再次开始。需要间隔时，可在结束前通过提交节点改变触发变量。

先保存另一个 v2 活动，例如 `station`「去车站」。在「门廊来信」的结束节点选择「结束后接力到活动 → 去车站」，该节点会保存 `"nextActivity":"station"`。点击节点上的「接力 → 去车站」或检查器的「打开目标活动」即可切换画布。「引用」可反查来源，失效时回到结束节点修复，选「无」即可移除接力。不能选择自身、单阶段旧图或手写脚本。

接力会结束前一活动，目标从自己的入口开始。默认允许手动打开没有独立自动条件的目标，勾选目标检查器的「仅由接力开始」可关闭手动入口（`handoffOnly: true`）。有独立自动条件时，新接力和独立条件都能启动目标，前者不受 `once` 限制。一次交接只接收一次，即使刚进入就逃离或暂停后放弃，也不会重放。再次走到来源活动的接力结局会生成新交接。

含接力的包会占用一项托管公共状态，键名自动避让已有变量。默认调度下可在同一轮进入目标，已有暂停进度、手写活动竞争或作者的节奏管理仍可能推迟开始。路径推演会显示实际启动的目标。将路径存为自动化用例后，检查结束操作的 `expect.started` 并直接追加目标操作。若拿取物品时已启动，开始断言会记在拿取步骤上。用 `activity-references` 查询 `{"kind":"activity","id":"station"}` 可列出接力来源。

#### 日常交互和通行锁

先读 `interactions-draft`。在 `managed` 模式下以 `{ "base": "读取的 base", "draft": ... }` 调用 `interactions-draft-save`。下面是 `draft` 内容，适用于门廊便笺示例包。

```json
{
  "version": 1,
  "variables": [{"key":"checked","label":"查验过","type":"boolean","initial":false}],
  "interactions": [{
    "id":"porch:check","label":"查验门锁","targetKind":"self","allowNpc":false,
    "when":{"kind":"location","ref":"location:start"},
    "effects":[{"kind":"set-world-var","ref":"checked","value":true},{"kind":"emit-observation","audience":"self","text":"锁口很窄。"}],
    "responders":"none"
  }],
  "travelLocks": [{
    "id":"porch:lock","toLocationId":"location:library","showBlocked":true,
    "condition":{"kind":"held","ref":"entity:opener"},"rejectMessage":"先拿起开信刀。"
  }]
}
```

可选 `group`、`npcHint`。选择 `scene-character` 可对同场角色执行 `{"kind":"transfer-item","entityId":"entity:opener","to":"target"}`，`self` 从脚下拿取，`ground` 放下。观察受众用 `self` 或 `scene`，回应机会另用 `responders` 选 `scene`、`none` 或 NPC ID 列表。通行锁可指定 `fromLocationId`，默认保留被锁目的地以便尝试并看到提示。条件支持公开变量、地点、在场、独处、持有及平铺组合，不读取活动局部状态或 RPG 队伍。

变量可在草稿内声明，也可引用仅供该玩法使用的编辑器公共变量。玩法模块独立拥有这些键，不能接管隐藏变量、手写状态或与活动和事件共用的键。保存会预检临时副本。转为手写时调用 `interactions-eject`，请求只传 `base`。操作会将所用的托管变量声明移入脚本，登记清单并移除交互草稿。手改过的脚本返回 `handwritten`，继续用 `interaction-script` 编辑。

### 现有命令


以下子命令都接在 `node --import tsx apps/host/src/cli/worldpack.ts editor` 后。浏览器和命令行共用相同的读取、引用检查、保存、试玩和导出逻辑。JSON 文件使用 UTF-8。修改现有选项时保留 ID，移除后另建的选项使用新 ID，以便仍在运行的助手能识别原节点已经删除。

| 命令 | 输入与结果 |
| --- | --- |
| `open <源包>` | 返回可编辑活动、手写活动键和角色、物品、场景候选。 |
| `save <源包> <edit.json>` | 提交 `{"base":原活动,"graph":修改后的活动}`。新活动用 `"base":null`。同字段冲突返回非零退出码、冲突值和已有活动的整批候选。 |
| `play <源包> <request.json>` | 必填 `key`，选填 `choice`、角色场景映射 `scenes` 和上次读到的活动 `expected`。可传 `"take":["entity:opener"],"world":{"power-on":true}`。可拿物品和可设置的世界变量取自本活动条件。返回开局可用选项、源包指纹和执行结果。 |
| `export <源包> <新目录>` | 写入经过校验的独立源包。目标目录必须尚未存在。 |
| `assist <源包> <request.json>` | 例如 `{"key":"read-note","selected":"leave","provider":"codex","prompt":"把当前选项改成「待会儿再拆」"}`。可用 provider 为 `codex`、`claude`、`dsh`。成功返回的 `undo` 可原样交给 `save`。 |
