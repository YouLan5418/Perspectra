# 让一个操作同时用于日常、活动和模型

在《灯下勘查》里，搜查房间只定义一次。平时搜查会扣 1 点精力，线索只交给搜查者。打开勘查簿后，活动可以要求轮到自己才能搜查，并把成功次数加一。合上勘查簿后，搜查恢复普通规则。模型、行为树和玩家按钮都只能选择当时提供给自己的选项。

使用已发行程序前，先检查 `worldpack editor --help` 是否列出 `operation-grants` 和 `operation-tool-guidance`。后者接受源包目录，返回每项操作的 `presentation`、可生成的 `modelToolName` 与工程内潜在的 `conflictsWith`。工具重名是否影响本步还取决于协议、系统工具、查询与可执行候选。

需要由世界事件控制一个普通操作和活动的出现时，参见[共享状态与校庆样例](shared-state.md)。绑定选项可追加活动局部赋值和仅操作者可见的文字。物品、移动、告知和个人记录等效果不能混入绑定结算，保存前会按字段报错。

## 先运行样例

准备好仓库依赖后，从根目录执行。目标目录必须尚未创建。

~~~bash
node examples/gameplay/build-field-study.mjs ./study-demo
corepack pnpm@11.7.0 worldpack validate ./study-demo
corepack pnpm@11.7.0 worldpack editor operation-grants ./study-demo
~~~

用工作台打开 `study-demo`。从新的试玩实例开始，先搜查，再发起「灯下勘查」并再次搜查。把勘查簿交给澄后，是否搜查由她决定。搜查成功时，玩家会看到一条标为「活动结果」的搜查回执。澄说的话会单独显示。若她没有搜查，或因精力不足等原因未能登记，等这次处理结束后点「收回勘查簿」，就能继续搜查或合上簿子。收回只交还回合，保留已登记的次数，不扣精力。

已有旧版样例时，用上面的命令生成到另一个新目录，再从新包创建实例。「收回勘查簿」由新版样例脚本提供，旧存档仍沿用原来的活动规则。

下面两组回归测试使用临时世界和本地桩。

~~~bash
corepack pnpm@11.7.0 test:related tests/host/gameplay/field-study.test.ts tests/integration/field-study-native.test.ts --maxWorkers=2
~~~

[生成器](../../../examples/gameplay/build-field-study.mjs)复用[搜查规则](../../../examples/gameplay/investigation.cjs)，在生成的 `scripts/gameplay.cjs` 中增加授权范围和工具提示。活动脚本是[勘查簿](../../../examples/gameplay/field-study.js)。把搜查交给澄后，检查她的精力和个人观察。其他人只应看到公开动作和登记次数。

## 1. 声明操作

在「日常交互」新建操作并打开「授权与模型工具」。工作台可以设置授权范围、工具呈现、名称和说明。勾选「允许 NPC」只解除该交互的 NPC 限制。设为「普通世界 · 仅获授权角色」后还要分配给对应角色。

手写玩法在 `module.exports.operations` 里声明，原生插件在 `ContentGameplay.operations` 里声明。一个定义包含稳定的业务 ID、参数和结果的 JSON Schema、枚举候选的 `offer` 和产生效果提案的 `resolve`。可将下面两项加在已有的 `investigation:search` 定义上。

~~~js
availability: { scope: 'world', access: 'assigned' },
tool: { presentation: 'native', name: 'search_room', description: '搜查当前房间，消耗一点精力。' },
~~~

- `offer({ actorId, state, candidates, locationId })` 读取该角色的可见状态。每个候选都给出 `id`、`label`、`parameters` 和可选的 `targetId`。只固定已确定的参数，其余由调用者按 schema 填写。同一目标有「搜左柜」「搜右柜」两种操作时，把左右位置写进不同的固定参数。仅改变文案会合并成一个可执行选项。
- 通用脚本应让 `projectState` 和 `offer` 只依赖传入的数据。引擎每次读取当前角色、状态和候选。脚本实例只为无回调且完整输入相同的调用保留少量纯数据副本。改变角色、地点、状态或前置候选后，按新输入求值。关闭实例即清空。原生插件、限制检查、裁定和活动结算逐次执行。
- `resolve` 在受信状态上复核精力等条件，返回接受和效果，或带原因的拒绝。拿到一个候选不保证一定成功。不要在 `offer`、`resolve` 或 `settle` 中直接写文件、修改存档或调用设备。
- 按钮名、控件类型、模型工具名都可独立于操作 ID 变化。游戏内引用使用 `investigation:search` 和整数版本 `1`。`investigation:search@1` 是展示写法。不要把 `search_room`、`operation/investigation:search` 或候选编号写进角色授权。

## 2. 为角色分配权限

| `availability` | 基础范围 | 活动内条件 |
|---|---|---|
| `world / everyone` | 所有未被拒绝的角色 | 活动策略仍须放行 |
| `world / assigned` | 至少一个来源允许且没有拒绝 | 同上 |
| `activity / participant` | 未被拒绝的前台参与者 | 必须有有效的 `grant` |
| `activity / assigned` | 另须明确授权给该参与者 | 必须有有效的 `grant` |

省略 `availability` 的普通操作沿用公开范围。旧活动自身的局部操作保留原有参与者、阶段和回合检查。角色授权不会提供私密观察，也不会取消目标、地点、状态、角色自主范围或设备可用性检查。

工作台从「角色」选中角色，打开「操作授权」，选择「继承」「允许」或「拒绝」并保存。默认规则、组和单人声明取并集，任一来源的拒绝优先。「继承」只移除该角色的直接选择。组与默认规则目前通过清单或 CLI 编辑。

下面是 `worldpack.source.json` 的一部分，写法与生成样例中的两份单人授权等价。

~~~json
{
  "operationGrants": {
    "groups": {
      "survey": {
        "members": ["character:cheng"],
        "allow": ["investigation:search"]
      }
    },
    "characters": {
      "character:player": { "allow": ["investigation:search"] }
    }
  }
}
~~~

`default`、每个角色及每个组均可写 `allow`、`deny` 两个 ID 数组。组必须包含 `members`。授权按操作 ID 生效，绑定另行锁定版本。工作台保存会验证当前工程和草稿。若另一窗口先修改了工程，保留本地选择，重新读取并合并后再保存。

命令行先读 `operation-grants`，保留响应中的 `base`，只把这个值和完整的 `operationGrants` 写到新的 `request.json`。保存会替换整组授权，空对象表示删除清单上的授权字段。使用导出的副本验证新开局。

~~~bash
corepack pnpm@11.7.0 worldpack editor operation-grants-save ./study-demo ./request.json
corepack pnpm@11.7.0 worldpack editor export ./study-demo ./study-export
corepack pnpm@11.7.0 worldpack validate ./study-export
~~~

自主角色还有一层行动范围。把业务 ID 加入角色的 `interactions` 时，使用自主行动编辑器里列出的完整标识。旧包可以继续用 `activity:play` 表示局部的「出牌」。若世界另有同名业务操作，短名指向该业务，牌局按钮请选 `activity:cards:play`。同名时角色权限和按操作触发的唤醒也分别判断。新玩法建议用自己的前缀，例如 `investigation:search`。

## 3. 在活动内复用

在单阶段选项或多阶段节点的出口里选择「绑定操作」和「绑定模式」。保留活动自己的「合上勘查簿」等局部操作。例如要在搜查阶段登记结果，可在活动中引用已有的搜查操作。

~~~js
bindings: [{
  id: 'record',
  operation: { id: 'investigation:search', version: 1 },
  mode: 'bind',
  phases: ['searching'],
  requiresTurn: true
}]
~~~

独立活动脚本把这段写在 `activityScript.definition` 内。使用共同玩法定义时写在对应的 `activities[]` 条目。不要再在同一活动的 `operations` 中定义 `record`。活动策略 `policy` 在允许该角色登记时把 `record` 列进返回值的 `operations`。未列出时，不会通过同名普通交互恢复该权限。

| 绑定模式 | 引用范围 | 一次成功提交产生什么 |
|---|---|---|
| `allow` 仅放行 | 普通世界操作 | 基础效果，活动不追加结算 |
| `bind` 绑定并追加结算 | 可本地结算的普通世界操作 | 基础效果，加一次当前活动结算 |
| `grant` 活动授予并追加结算 | 限活动操作 | 先检查参与资格和角色授权，成功后追加一次结算 |

1. 只有当前前台活动的参与者受该绑定约束。暂停时绑定失效，父活动等待子活动时由前台子活动判断。其他活动、后台观察者和不参与活动的角色不认领这笔结算。普通操作仍受各自原有规则约束。
2. 活动别名在一个活动内唯一。同一业务 ID 可以在多个阶段复用，版本须相同，且各别名的 `phases` 不可重叠。省略 `phases` 等于覆盖全部阶段。`phases` 限定阶段，`requiresTurn: true` 限定当前轮次。工作台会按所在阶段自动填写这两项。原有 `status.policy`、状态操作上的 `activities`、角色授权和活动许可必须同时满足。
3. `bind` 和 `grant` 需要同步 `settle({ state, actorId, bindingId, operation, targetRef, parameters, outcome })`。这里的 `bindingId` 是活动别名。返回 `{ status: 'accepted', game, description?, audience?: 'self', points? }` 或 `{ status: 'rejected', rejection: { code, message } }`。如果 `description` 应让本次执行操作的角色看见，请显式填写 `audience: 'self'`。宿主在同一事务中只向该角色投递一次。省略 `audience` 时文字只进入活动记录。其他受众会导致整次结算被拒绝。参与者、实例和修订号由宿主填写。不要在回调里再次调用搜查或另扣精力。
4. 基础操作先提出效果，再追加活动结果并走既有 Core 校验和事务。基础拒绝、结算拒绝、无效状态或同一活动已被推进时，不能留下半次搜查。需要单独回执的外部写入和短信只支持 `allow`。外部事实由已有账本、请求 ID 和回执核对，无法通过撤回本地草稿回滚。
5. 仅放行的图形选项要留在原阶段，不附结果和效果。其他绑定可写活动局部变量、填写个人说明、转到下一阶段或结束。新建或修改后，绑定的结果和结局文字只告知实际操作者。原样导出旧脚本保留旧行为。需要其他角色看到时，请在独立步骤中设置受众。不要追加玩家发言、全局写入、裁定、自动步骤、广播或活动接力。多目标时试玩与旧 HTML 操作入口都要显式选择候选。
6. 保存与导出会检查从绑定出口到下一阶段或结局的路径。若提示 `nodes[2].items`，请检查 `nodes` 数组中第三个节点的物品变化。移动 `moves`、状态告知 `reveals` 和个人记录 `privateNotes` 同理。需要原子提交的效果由支持该效果的基础操作提出。下一阶段的独立活动选项另行结算。

完整实现见[活动样例的 settle 和 policy](../../../examples/gameplay/field-study.js)。如果只想让旧活动继续允许普通交互且不改进度，可以保留已有的 `policy.interactions`。不必为了接入工具改写所有活动。

## 4. 核对模型和玩家真正收到的内容

- `tool.presentation` 可选 `interaction`、`auto` 或 `native`。`interaction` 使用通用交互。冻结原生调用或进入活动后，`auto` 的合法名称和说明出现在当前交互规则的 `operationName` 和 `operationDescription` 中，通过 `interact` 调用。其他原生调用可根据名称生成独立工具。`native` 可省略名称，此时把操作 ID 的冒号替换为下划线。显式名称使用字母或下划线开头，后续允许数字和短横线，最多 64 个字符。非法配置应在装配前修正。派生名称不可用、与系统工具、查询或其他操作重名时，回退到兼容通道。
- 自由探索和活动中，`native_multi` 都从本次合法候选生成具名工具。候选撤回时对应的独立函数也会移除，可能影响前缀缓存。只有一个候选且目标为当前地点时，可以省略编号，例如 `search_room({})`。其他情况须填写 `choice`。
- 活动中，`native_multi` 使用候选标明的工具，未标明时用 `interact({ choice })` 选择当前候选。`batch_single` 在唯一的交互操作中填写同一编号。需要补充的业务字段放入 `arguments`。宿主还原目标和固定参数，重新检查活动修订号和权限。不要从历史消息复用旧编号。
- 工具列表可以包含本步禁用的内置工具。插件查询只在授权时声明，同名覆盖的内置查询也会从公共声明中移除。活动每步只允许一项获准行动、一次获准表达或沉默，禁止只读查询、停用习惯和混合调用。按当前表达许可决定能否发言或旁白。固定对白须原样选择，最多一句。主动 `pass` 是行动，沉默不会提交 `pass`。
- 普通模型决策可提出多项调用，执行按原有顺序逐项复核。前一项改变目标后，后一项可能被拒绝。不要依赖一次响应内的多项调用共同回滚。只读查询、表达和移动保留原有契约。
- 「世界总览 → 运行能力」显示本实例的装配和最近玩家候选。若要查看某个角色的实际请求，先在创作者页面「模型请求」启用采集，等待一次角色决策，再点该角色的「授权观察 → 操作与模型工具」。静态授权、最近候选和成功发出的工具清单分开显示。注意候选时刻，上一轮列出的选项可能已经失效。工具出现不能证明调用已执行，成功结算要看行动与事件记录。停止采集会清空临时清单。
- 行为树通过 `CharacterLoop` 的 `activation.prepare` 读取当前候选，再用 `activation.submit` 提交。外部界面通过玩家视图读取 `optionId` 后执行 `perform`。换目标、换活动或活动推进后应重新读取。网络重试同一动作使用原请求 ID 和相同内容。

## 5. 从已有项目迁移

先让原工程在不添加任何字段时完成校验、导出和旧存档重开。在副本中选一项重复操作，把共同消耗、目标和结果集中到一个定义。保留旧活动的别名，将重复操作改成绑定，并只把局部变化留给活动。最后再配置角色、工具、工作台按钮和回归用例。

旧的局部操作仍按所属活动和版本匹配。新绑定在保存和分享时保留业务引用、版本、模式、阶段和轮次限制。兼容新增与改显示名不等同于删改既有绑定。发布前用旧存档副本和新开局分别验证，不能靠修改存档摘要强制迁移。世界完成装配后不会任意替换已运行的规则。新增玩法、组授权或插件配置在重新装配并通过验证的世界里生效。

参见[共同玩法脚本](creator-fields-gameplay-sdk.md)、[活动编辑器](activity-editor.md)、[工作台](world-workbench.md)、[运行机制](../architecture/creator-runtime.md)。
