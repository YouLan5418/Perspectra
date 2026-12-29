# 从声明到可试玩的玩法

同一个宿主插件可以生成配置表单、状态引用候选、可绑定的操作和测试参数。作者改配置，开发者维护声明和实际玩法。能查到某项能力，只说明工程有这份声明。配置能否保存、某个角色能否使用、执行后谁能知道结果，要分别验证。

## 给已有插件加上可编辑的参数

按[宿主插件制作指南](host-plugin-authoring.md)导出纯描述 `packPlugin`，在安装时注册同一份生成器。工程要选中插件，并在资源清单登记配置文件。只启用你审阅过的本机插件。工程查询需要读取模块并运行纯生成逻辑，请勿在模块顶层、校验或生成期间安装服务、访问外部资源或改写工程。

下面的片段可放进已有描述。把一个世界布尔开关作为开场条件，可选地调整轮数和提示语。

```js
configFile: 'rounds.json',
configSchema: {
  type: 'object',
  properties: {
    signal: { title: '开场开关', type: 'string', minLength: 1 },
    rounds: { title: '轮数', type: 'integer', minimum: 1, maximum: 6, default: 2 },
    mode: { title: '顺序', type: 'string', enum: ['fixed', 'random'] },
    announce: { title: '广播结果', type: 'boolean' },
    message: { title: '结果文字', type: 'string', maxLength: 80 },
  },
  required: ['signal', 'mode'],
  dependencies: { announce: ['message'] },
  additionalProperties: false,
},
editorFields: [
  { path: ['signal'], reference: 'state' },
  { path: ['mode'], choices: { fixed: '固定', random: '随机' } },
],
```

1. 在生成的 gameplay 模块中声明实际读取的状态，如 `stateReferences: [{ key: config.signal, scope: 'world', type: 'boolean', access: 'read', version: 1 }]`。使用[已有状态定义](shared-state.md)，不要再声明同名状态。没有默认填值时，生成逻辑要能处理省略的字段，例如 `const rounds = config.rounds ?? 2`。
2. 在「规则与玩法 → 插件配置」选中插件。工作台按 `configSchema` 展示类型、必填项、范围和可用值。点「使用默认值」才把该默认值写进草稿。属性依赖检查的是字段是否存在，`announce: false` 仍要求填写 `message`。若只在值为真时需要文字，在 `validateConfig` 中检查，返回如 `[{ path: '/message', message: '开启广播时需要填写文字。' }]` 的具体问题。
3. `editorFields` 只提供展示和选择提示。字符串引用可以是 `character`、`npc`、`item`、`location`、`operation` 或 `state`。列表元素或字典键用路径片段 `'*'` 表示。状态选择写入原键，操作选择写入业务 ID。能够唯一对应输入字段与已生成状态引用时，工作台按作用域、类型和归属筛选候选。不能唯一对应时检查完整声明，必要时手填并编译。插件仍须校验其业务输入。
4. 保存失败先看具体字段和文件。路径是 JSON Pointer，`/teams/0/member` 表示第一个小队的成员，键内的 `~` 和 `/` 分别写作 `~0` 和 `~1`。无法定位的问题会保留在整体诊断中。修改后重试，外部文件已变更时先核对两份内容。
5. 组合结构、歧义枚举、无法用当前表单表示的已有值等会说明原因，改用完整 JSON。普通文本保留换行，已有回车符的值请在 JSON 中用 `\r` 或 `\r\n` 表示。不要为了通过表单而删掉陌生字段。没有可写配置的纯运行能力只可观察。专页接管的文件请走对应专页。

## 授权、绑定与验证

- 进入「工程能力」，查找操作 ID 或具名工具名，核对来源、版本、作用域、访问方式和绑定模式。用[角色授权](unified-operations.md)检查默认、组和个人规则。显式拒绝优先，授权不会替代当回合的资格、目标或资源裁定。
- 用活动出口的「绑定操作」选择现有定义和版本，按候选模式绑定。放行不追加结算。追加结算可更新活动局部进度，物品、移动、告知与个人记录应由基础操作负责或另设独立活动步骤。新建或修改后，绑定的说明只向操作者投递。手写 `settle` 必须显式写 `audience: 'self'` 才会投递说明。旧版脚本原样导出时保持记录方式。用 `knows` 验证谁看见了什么。
- 在试玩测试中选择玩家动作或角色计划。操作有可表示的参数结构时，按字段填写，指定为角色的字符串参数可以选人。活动本地操作按活动和操作一起查找，不能借用另一个活动的同名结构。缺少可用结构时保留原始参数。测试中省略字段、填入 `false` 和填入 `0` 是不同输入。
- 关闭并重开工程，导出到新目录再编译。核对源脚本没有被改写，运行同一份导出包的正反用例。例如开关开启时执行一次并检查余量，关闭时核对候选消失或实际拒绝。没有候选时未产生裁定，不能据此断言收到拒绝事件。在运行中的创作者观察页按操作 ID 和事件记录检查真实结果与角色观察。

## 命令行复验

在已安装依赖的仓库根目录执行。`PACK` 指向包含 `creator-tests` 的公开源包，`OUT` 指向不存在的导出目录，`SETTINGS` 指向本机已授权插件设置。仅使用内置能力时可省略每行的 `--plugins "$SETTINGS"`。

```sh
run_perspectra_worldpack() { node --import tsx apps/host/src/cli/worldpack.ts "$@"; }
run_perspectra_worldpack editor capabilities "$PACK" --plugins "$SETTINGS"
run_perspectra_worldpack editor plugin-configs "$PACK" --plugins "$SETTINGS"
run_perspectra_worldpack editor operation-grants "$PACK" --plugins "$SETTINGS"
run_perspectra_worldpack editor tests-book "$PACK" --plugins "$SETTINGS"
run_perspectra_worldpack editor export "$PACK" "$OUT" --plugins "$SETTINGS"
run_perspectra_worldpack compile "$OUT" --out "$OUT.compiled.json" --plugins "$SETTINGS"
run_perspectra_worldpack editor tests-run "$PACK" --plugins "$SETTINGS"
TRY=$(mktemp -d)
cp -R "$OUT" "$TRY/export"
cp -R "$PACK/creator-tests" "$TRY/export/creator-tests"
run_perspectra_worldpack editor tests-run "$TRY/export" --plugins "$SETTINGS"
```

玩家包不含 `creator-tests`。上面最后三步把测试复制到临时副本，保留原始导出目录。

`editor assistant-capabilities` 提供精简的发现信息，不含整份参数结构或原始配置。需要具体字段时读取 `plugin-configs` 和 `tests-book`。当前工程可确定的纯生成器、包脚本与状态引用会在配置检查或编译阶段核对。依赖只能在运行时装配的提供方时，请按诊断继续到真实宿主检查。保存测试配置不代表动作会被接受。
