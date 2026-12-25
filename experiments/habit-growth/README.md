# 习惯生长实验

这是小镇午休场景的隔离实验。程序用临时 SQLite 世界，结束后释放。实验不会给正在玩的世界注册服务，也不改变 SDK、世界包格式或存档结构。正式 Host 只在已有 `habitExecution` 开启时保护当下的角色决定。历史预测和候选提示均留在本目录。

## 离线验收

从仓库根目录执行。Node 版本沿用仓库要求。

```powershell
node --import tsx --test experiments/habit-growth/route-study.test.mjs
node --import tsx experiments/habit-growth/route-study.mjs replay .tmp/routes-3.json
```

第一条只用合成事实和确定性决定。第二条需要下节生成的记录，或交付目录中同名的去标识样本。它不发送模型请求。结尾的 `requests` 必须为零。每对统计数组的第一个数字是猜中次数，第二个是猜测次数。`last` 沿用上次，`three` 要求最近三次有效选择一致，空白对照始终不猜。`holdout` 只对第 6 天以后的可比选择评分。`comparison` 比较第 4 天起的合格机会，日历对照 `spaced` 只在第 4、7 天猜测。

只把有多条可选路线、有一次本人选择、规则接受、真实移动、本人见闻及对应事务权威记录的样本纳入。选择当天先预测，再揭示答案。回程由场景时钟安排，不能计票。第 9 天有临时活动，停止猜测。第 10 天恢复原情境。停留、技术失败和仅此一次都不给路线投票。来源证据或可见条件被撤回、条件不明、菜单变化或项目过期时放弃对应候选。已记录过的路线不因历史投票再次推送。角色仍能基于新证据自己提出或修订习惯。

## 真实模型实验

下面每条带模型的命令都会调用本机 `127.0.0.1:8025` 的 `google-vertex/gemini-3.8-flash`，产生实际推理成本。实验只接收合成世界的数据。结果文件要求新路径。失败的批次单列，勿拼接成完整序列。

```powershell
New-Item -ItemType Directory -Path .tmp -Force
node --import tsx experiments/habit-growth/route-study.mjs live .tmp/routes-3.json 3
node --import tsx experiments/habit-growth/confirm-study.mjs .tmp/routes-3.json .tmp/paired-3.json
node --import tsx experiments/habit-growth/confirm-study.mjs .tmp/routes-3.json .tmp/reverse-3.json --hint-first
node --import tsx experiments/habit-growth/confirm-study.mjs .tmp/routes-3.json .tmp/flexible-3.json flexible
node --import tsx experiments/habit-growth/host-study.mjs ordinary address .tmp/ordinary-address.json
node --import tsx experiments/habit-growth/host-study.mjs frozen address .tmp/frozen-address.json
node --import tsx experiments/habit-growth/host-study.mjs ordinary address .tmp/ordinary-control.json no-execution
```

- 每条 `route-study.mjs live` 按角色编号生成十次独立决定。0–5 为基础角色，6–7 为自由安排偏好补充样本。省略编号会顺序跑全部角色。输出记录只存行动 ID 和用量指标，不能拿任意玩家存档当输入。
- `confirm-study.mjs` 输入单角色十日记录。回放到第一次有历史候选时，从同一前缀分叉，双方原有的午休反思各有一次机会。无候选不进入比较。只有在本人真实反思证据中仍能核实每次移动和当时情境时才显示提示。证据不完整的对照不计为提示成功。`flexible` 在双方都加入偏好自由安排的假设，与原画像分开统计。
- `host-study.mjs` 使用正式的角色扮演组合和 `native_multi`。支持 `ordinary`、`frozen`，场景有当面叫住 `address`、允许离开 `release`、第三人提到 `mention` 和习惯冲突 `conflict`。前面三个场景可以加 `no-execution` 禁止自动结算，同时保留相同的私人习惯摘要。终端只显示合成公开台词，结果文件只保留计数与耗时。看过台词后还要核对 `moves`，口头答应不一定意味着角色移动。

同一组历史先跑对照再跑提示，加入 `--hint-first` 会反转这两个请求的次序。结果按实际请求顺序记录。两次使用的是同一段历史，统计时请分开报告。

## Sola 周月回放

[回放入口](../sola-three-walk/replay-month.mjs)只依赖仓库源码和现有工作区依赖。它在临时 SQLite 世界中恢复三位角色的四周生活，再逐日核对第 29 到 58 天的行动与回执。回放使用记录中的选择，不调用模型。测试自带合成场景，可以在没有历史记录时直接运行。

```powershell
node --import tsx --test --test-concurrency=1 experiments/sola-three-walk/week.test.js experiments/sola-three-walk/month.test.js
```

如有同一实验导出的月记录和四周记录，在仓库根目录执行下列命令，将路径替换为自己的文件。首周读取个人愿望组，后续依次读取 `arms.editable.days`、`arms.auto.days` 和 `arms.living.days`。记录可能涉及个人选择，请保存在仓库外。

```powershell
node --import tsx experiments/sola-three-walk/replay-month.mjs month ../records/month.json ../records/wishes.json ../records/continue.json ../records/learn.json ../records/economy.json
```

第一个参数应匹配原实验。基础组用 `month`，目标结束唤醒用 `month-watch`，条件习惯用 `month-conditions`，临时习惯与压力用 `month-pressure`。结果包含逐日核对后的摘要和行动来源计数。`calls` 统计从历史记录读取的模型决定次数。摘要不一致或缺少原决定时会停止。

## 范围与退出

- `route-evidence.mjs` 只从合成场景控制器获得当时的选项和原始决定来源。权威记录只用于程序核对。普通存档不能证明当时的完整菜单和决策来源，禁止直接按 `sourceRole` 从存档推断。
- `lunch-reflection.mjs` 使用原来的 `reflectionPolicy`、`settleReflections`、`habitProposals` 和 `settleHabits`。午休的一刻对应一天。仅试验单人从广场出发的移动。项目 ID、批次、指标和期限由实验世界通过本人可见状态表达。临时事件、目标结束、取消、换批或条件失效时不沿用。两次不同周期出现相同的明确受阻反馈，先暂停该版本，角色可以重选。这里不提供通用的期限或暂停协议。
- 提案是唯一的本人授权入口。候选不提交事实，不从沉默推断动机，不替角色指定去处。安装固定测试习惯与回放模型选择只是建立测试前提。未启用任何跨存档推荐服务。退出实验无需迁移或改写既有事实。

Sola 四周及后续三十天另用本机漫游目录中的 `replay-month.mjs` 验证。该目录及历史记录不是这组测试的前置条件。
