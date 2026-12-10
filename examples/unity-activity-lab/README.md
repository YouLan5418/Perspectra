# Perspectra × Unity：黄铜天文台

这是一个原创的小活动，不是把 Perspectra 舞台迁到 Unity。玩家与暮宁在风雨中的天文台修复航标：玩家请求对准铜镜，暮宁在自己的正常活动回合请求扣稳中继。**Unity** 持有机关、实际执行与终态；**Perspectra** 持有谁能行动、谁知道结果及活动是否结束、获得多少纪念章。

## V2：让回执自动交棒

保留下面的手动 V1 示例。已有 Player 时，改运行 `node --import tsx examples/unity-activity-lab/run-demo.ts --v2` 即可加载示例的 V2 包覆盖层。网页开始「修复雾港航标」、校准铜镜、对暮宁说「请扣稳中继」。在 Unity 勾选 **Request optional NPC wake for next seal receipt** 再确认中继；终态会自动结束活动并给一枚章，随后暮宁在空闲时回应，无需点等待。V2 宿主指令、语义和实测命令见[外部能力 V2](../../docs/current/guides/external-capability-v2.md)。

## 在本机试玩（V1 手动核对）

准备现有仓库的 Node 开发依赖和 Unity 6.6 编辑器（Windows x64 Mono 构建支持）。不用打开或改动自己的 Unity 工程。在仓库根目录运行：

```powershell
$editor = Read-Host '请输入 Unity.exe 的完整路径（不加引号）'
./examples/unity-activity-lab/build.ps1 -Editor $editor
node --import tsx examples/unity-activity-lab/run-demo.ts
```

构建输出在 `%TEMP%\PerspectraUnityActivityLab`。运行器自动配对 Player、正式 Host、临时存档和本机模型桩；没有模型密钥或正式存档。直接双击 Player 不会配对。请只在本机打开终端显示的试玩链接，勿转发完整链接。

1. 在网页开始「修复潮灯航标」，选「对准黄铜反光镜」。**这是预约**，不是已执行；切到 Unity，按钮亮起后点 **Apply player mirror alignment**。
2. 回网页对暮宁说「请扣稳中继」。模型桩让她按原有活动规则提出操作；切到 Unity 点 **Apply NPC relay seal**。铜镜和中继的状态都能在 Unity 看到。
3. 回网页点「核对航标并领取纪念章」。包在正式行动里读取进度，同一裁定提交活动结束和一枚纪念章。重复核对、重复终态回执、重新进入活动都不会多给奖励。
4. 可关闭 Player 或 Ctrl+C 停止。自动清除此轮临时数据；不会修改你的已有作品或 Unity 教程。

### 手动看两类断线

- **发出前断开**：在 Unity 点 **Disconnect Host link (test)**，然后在网页请求调镜，宿主会反馈外部操作未被接收，原活动仍可继续。点 **Allow Host to reconnect**，等面板显示连接，然后作一次新的操作选择。
- **实际执行后、回执前断开**：启用 **Test: disconnect after next application, before receipt** 后应用中继。在 Unity 已能看到 SEALED，网页此时不能核对领奖。点 **Allow Host to reconnect**；同一个 Player 对原故事线补发原结果，不再执行机关。**Replay verified receipts** 可再投递同一结果。可选唤醒复选框只请求暮宁的一次额外机会，提交回执本身不会调用模型，在活动占用时顺延。

## 状态、权限与对账

- `queue` 只在 Unity 预约；适配器从正式 Host 查询本分支、本提供方、本方法和**实际活动实例**的已提交排队证据，查到才发 `arm`。没有证据就不能执行。拒绝连接、没有待发写入与发出后无响应是不同结果；不能查明不自动重派。
- Unity 的结果只给绑定的房间，读取时检查返回的活动 ID 与请求一致，并分别核对铜镜和中继的原行动。回执是发起者的私人观察，不负责结算。结算由作者包读取受限事实，重新走活动规则；“外部已完成”不会变成任意状态写入许可。
- 配对绑定工作区的世界、分支及已选存档版本。不复用其他故事线状态。只重开 Host 时保留原 Player，重连可重查预约或补投终态；保持原 ID。**若 Player 退出，房间/回执会丢失，不能证明没执行。** 本实验不处理双端崩溃后的配对存档、打包/发布一个 Unity SDK 或公网服务。
- 限定可信本机适配器与 Unity Player，不能把它当通用防伪/不可信脚本沙箱。本机控制用于示例和联测，限回环端口及一轮随机密钥。同一 Player 的并发/预约数有限。Host 目前在有效分支已提交的状态/行动记录中查证，本轮未对超长存档做基准。
- 不在这里实现通用「外部程序作为表现层」。后续可另用已授权的 `activityStage` 和现有 `perform` 做显示客户端，而不把同一玩法裁定再做一次。

## 自动验收

```powershell
$env:PERSPECTRA_UNITY_ACTIVITY_PLAYER = Join-Path $env:TEMP 'PerspectraUnityActivityLab/UnityActivityLab.exe'
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/unity-activity.test.ts
```

此用例启动独立 Windows Player，通过正式 Host HTTP 进入活动，验证两种断线、一次性机关、私人回执、同局重开、旧分支拒绝及唯一原子结算。Unity 控制命令走 GUI 按钮同一主线程方法；没设置 Player 路径会跳过，不用 Node 模拟代替 Windows Player。
