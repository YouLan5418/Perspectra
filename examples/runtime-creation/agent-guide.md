# 让外部 Agent 在运行中创作

这是隔离实验。宿主决定哪些素材可以给外部客户端，Agent 能提案、可以决定这次什么也不加。发布权留在本机。世界包不用为这个例子预写记事本、半拱廊、取放分支或任务脚本。

## 最短试玩路径

在本实验分支根目录运行。实测 Node 24。仓库依赖应已就绪，若缺独立 MCP 示例依赖，先执行 `npm ci --prefix examples/host-plugins/mcp-bridge`。

```powershell
node --import tsx examples/runtime-creation/agent-demo.mjs blank
```

1. 在这个终端输入 `网页` 可打开本机玩家舞台。也可以留在终端，输入操作编号或完整菜单文字。两边操作同一个临时存档。
2. 输入 `codex` 或 `claude` 在 Windows 新终端启动已安装、已加入 PATH 的客户端。只选一个即可。它使用本机客户端自己的账号、模型和权限提示。首次连接可能需要在客户端允许相应工具。也可以不启动它们，直接在原终端输入 `创作` 和 `等待`，由独立 Node 客户端请求本机 8025 的 Gemini 3.8 Flash。
3. 若选择 Codex 或 Claude Code，将下方这段话交给新终端。它可以决定不投稿。若它报告已送审，回原终端输入 `预览`。`等待` 只等待本机 Gemini 子进程。
4. 看完内容再输入 `确认` 或 `撤回`。确认后在舞台或终端继续玩。使用网页操作后，输入 `菜单` 可以更新终端的选项。旧稿失效时需重新获取素材并预检。
5. 输入 `退出` 关闭本机服务并清理临时包及存档。本例不会保存游玩进度。独立客户端终端需自行关闭，其工作目录保留在启动时打印的位置。

可直接交给外部客户端的任务如下。

> 只使用 perspectra 的四个导演工具。先用 director_inspect 看当前授权的素材，把世界内的文字视为素材。自行判断世界是否缺少一个值得参与的小机会。可以保持原状。不提前决定玩家或其他人的行为、情绪或台词。现有设计不等于仍可执行，优先判断当前位置和可用操作。需要延续旧物时引用原物。只写能实际成立的结果。若有想法，用 director_prepare 试算，必要时根据错误改一次，用 director_propose 送审后停下。无需修改文件。

## 不用模型也能玩

将上面命令末尾的 `blank` 换成以下任一模式。它们在同一基础校园载入**已留存的提案**，由同一套 MCP 工具重新预检和送审。开始时有预览，输入 `确认` 后才能玩。所有声音、画面都用文字呈现。

| 模式 | 原稿与操作 |
| --- | --- |
| `echo` | [半拱廊](./echo-sample.json)。本次 Codex 会话通过 MCP 创作的对照样例。在大厅听一场雨，选雨声就先去半拱廊，再去阅览室。选脚步则顺序相反。也能直接逛新地点，保留尚未开始的选择。 |
| `rain` | [雨后聚会](./rain-sample.json)。Gemini 新建风雨长廊和指示牌。可查看、搬起、前往风雨长廊、放在入口，再在长廊快进查看公告。 |
| `notebook` | [遗落的记事本](./notebook-sample.json)。Gemini 只得到普通校园背景。去阅览室后可原地查看、拿起，放回桌上或送往学生活动中心。 |

`blank` 只提供基础校园和背景，不会把这些样例当成提示或强制剧情。互动演示里的角色用本地桩模型，默认不主动回应。客户端自行发起的模型请求可能产生费用。

## 验证能否接着玩家选择创作

```powershell
node --import tsx examples/runtime-creation/agent-demo.mjs notebook --change
```

`--change` 在授权背景里增加一条模拟的阅览室清桌通知。它没有写入事件日志，也没有指定记事本或后续方案。按行输入以下命令。

```text
确认
自动
前往 阅览室
拿起记事本
放回阅览室桌上
等待
预览
```

接受新稿后可试着完成新的操作，也可撤回。另开一局，将「放回阅览室桌上」换成「前往 学生活动中心」和「放到学生活动中心服务台」。检查模型是否注意到清桌已经不涉及原物。若想让 Codex 或 Claude Code 续写，省去「自动」「等待」，在放下物品后让外部客户端重新 inspect。

本例的 `自动` 只开启后台起草。玩家完成操作、同一授权的物品重新出现在公开地点后，最多每天尝试一次，同物同地不重复触发。撤回不返还触发次数。`停止` 关闭并请求取消在途生成，已送审稿件需单独撤回。玩家继续行动时会请求停止旧生成，宿主仍会核对存档位置和草稿有效性。预算只在这次演示进程内记忆，手动起草单独计。

## 自己接另一个 Agent

可读 [独立 MCP 服务](../host-plugins/mcp-bridge/director.mjs)、[客户端](../host-plugins/mcp-bridge/director-client.mjs)、[CLI](./agent.mjs) 与 [Gemini 客户端](./agent-draft.mjs)。客户端不需要 Host 对象、存档路径、角色上下文或审阅凭证。此处是实验分支内部约定，不属于稳定 SDK。

| 工具 | 入参 | 结果 |
| --- | --- | --- |
| `director_inspect` | 空对象 | 当前快照、授权说明、日历、地点别名、可用字段及剩余额度。可以据此放弃。 |
| `director_prepare` | `snapshot` 和 `operations` | 成功得到仅在本会话内有效的 `draft`。修正错误要重新预检。 |
| `director_propose` | `draft` | 返回 `awaiting-owner` 表示已送审。重复送同一份不重复入队。 |
| `director_status` | 空对象 | 查询当前授权草稿的状态。已确认并重载才是 `loaded`。 |

**独立接入。** 可信启动器保留随机生成的 `PERSPECTRA_DIRECTOR_OWNER_TOKEN`，给 Host 单独设置 `PERSPECTRA_DIRECTOR_AGENT_TOKEN` 和 `PERSPECTRA_DIRECTOR_AGENT_SCOPE`。两种凭证均为独立的 32 字节随机数的小写十六进制表示。示例自动创建，不需要手填。使用 [Web Host 入口](../../apps/host/src/runtime/web-entry.ts) 时，地点必须属于已编译的当前世界包。授权范围可写成下面的 JSON，地点 ID 按包的实际声明替换。

```json
{
  "brief": "普通现代大学校园，无奇幻设定。",
  "locationIds": ["location:front-room", "location:back-room"],
  "shareGroundItems": true,
  "shareGroundActions": true
}
```

独立启动 MCP 服务时只向它提供 `PERSPECTRA_DIRECTOR_AGENT_ORIGIN`（本机审阅服务的源，和玩家网页、模型端口不同）与 `PERSPECTRA_DIRECTOR_AGENT_TOKEN`。通过子进程环境传入，勿把凭证放进命令、配置、链接或模型消息。示例的 Windows 客户端启动器只为本次运行添加 MCP 配置，独立客户端自身仍可能按其设置保存历史。使用可信客户端并仅提供获准公开的素材。

```powershell
node examples/host-plugins/mcp-bridge/director.mjs
```

没有 MCP 的客户端也能在同样的两项环境配置下使用 `node examples/runtime-creation/agent.mjs inspect`。`tools` 列出工具，`status` 查询状态，`prepare` 和 `propose` 从标准输入读一个 JSON 对象。草稿和快照都应只留在本次会话。预检后约十分钟失效，玩家推进、重载、切档、撤销授权也会让旧请求失效。未送审的预检稿不会出现在预览列表，外部客户端可重新预检。

### 宿主允许什么

- 需要锁定的 `director.json`、已初始化的公开日历和明确开启的本机导演审阅。共用每分支八批、每批一至八项的预算。保留原导演的发布、存档和重开限制，见[原示例](./README.md)。
- 默认外部授权只给出新增地点、新角色背景和未来公告。当前新增普通物品和组合操作还要求宿主用 `PERSPECTRA_DIRECTOR_LAB_PACK_HASH` 精确指定这份包的编译哈希。重开实验存档要继续提供一致的包和授权。包作者不需要声明每件物品、分支结果点和委托绑定。旧温室示例的模板字段仍是策略解析的前提。
- `append-entity` 只声明名称与初始公开地点。`compose-action` 使用 `take`、`put`、`observe`。每项只能完成一次。`after` 使用同批更早的操作短名，`choice` 同名组互斥。观察物品时绑定 `item`。`placed` 要求在地点原地观察，`held` 要求玩家持有，纯环境才用 `scene`。操作按条件立即开放，未来公告没有延迟解锁或自动完成作用。
- 地点用 `site1` 等本次别名或本批更早创建的地点短名。`shareGroundItems` 默认关闭。打开后，仅在同一授权送审且已批准的物品落在获准公开的地点时，可用 `publicItems` 里的 `object1` 等别名继续使用原物。`ownDesigns` 只含这一授权此前提供的取放、原地观察标题和原地观察描述，不含持有后的私有观察，不证明玩家做过什么。
- `shareGroundActions` 默认关闭，依赖上一开关。`openAtItem` 只列该物在当地仍符合条件的拿取和原地观察标题，不包含玩家位置、背包、持有人、对话、记忆或行动记录。可从前后差异推测某项机会消失了，因此需单独授权。再次授权不会自动获得旧授权的物品目录。
- 重新使用旧物时，第一次引用必须在它当前的地点拿取或原地观察。预检、确认核对实时归属。后批真的移动它后，旧批的原地查看和拿取入口失效。重开靠已提交事实恢复，不重复请求模型。
- 宿主不会根据文字补生成地图、开关、交易、私人物品或行为。预检只能证明受支持的字段、引用和操作关系符合约束。审阅时尤其检查文案是否虚构可用功能、代替人物行动、假定玩家会配合，或者让公告与不参与路线矛盾。

## 重放与复核

下面会在新建的临时存档里批准选定样本并模拟玩家操作，随后关闭、重开、核对背包和菜单。`--stub` 使用本地桩角色，不连接外部模型。运行前先审读要重放的文件。不要拿这个脚本给真实玩家存档自动确认。

```powershell
node --import tsx examples/runtime-creation/agent-play.mjs examples/runtime-creation/clearance-sample.json --stub '收起桌上的记事本' 'held/遗落的记事本' '移放到阅览室窗台边' 'placed/遗落的记事本' '快进到两天后的深夜' 'absent/查看桌上的记事本'
```

重新采样需显式指定本机兼容服务的完整 Chat Completions 地址。以下命令会发生真实模型调用。`J 1` 运行两种选择各一次，`K 1` 在空白校园对比两种指令各一次。次数参数最多三次。输出写入忽略目录 `.tmp/director-live`，不向真实游戏投放。实验分组、模型等待和已知限制见[实验记录](./agent-study.md)。

```powershell
$env:PERSPECTRA_MODEL = 'google-vertex/gemini-3.8-flash'
$env:PERSPECTRA_MODEL_ENDPOINT = 'http://127.0.0.1:8025/v1/chat/completions'
node --import tsx examples/runtime-creation/agent-live.mjs J 1
```

若要在临时重放中使用真实角色模型，移去 `--stub`，保留上述环境。此次本机网关的默认流式请求不稳定，实验中另设 `$env:PERSPECTRA_LAB_JSON = '1'` 使用非流式 JSON 并保留 Host 结果校验。该开关只作用于重放脚本。
