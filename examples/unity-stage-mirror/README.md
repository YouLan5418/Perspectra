# Perspectra × Unity：外部只读 RPG 舞台

同一场正式 Perspectra RPG 战斗在两个窗口展示。**网页负责操作；Unity 只是副屏。** 授权后它显示官方 RPG 已提交的战斗回合、角色/敌人名字和生命变化，不模拟伤害、不提交行动。这和[黄铜天文台](../unity-activity-lab/README.md)由 Unity 持有自己的机关事实是两种不同用法。

## 构建与试玩

需要仓库原有 Node 开发依赖，以及 Unity 6.6 编辑器和 Windows x64 Mono 构建支持。从仓库根目录运行：

```powershell
$editor = Read-Host '请输入 Unity.exe 完整路径（不加引号）'
./examples/unity-stage-mirror/build.ps1 -Editor $editor
node --import tsx examples/unity-stage-mirror/run-demo.ts
```

构建输出到 `%TEMP%\PerspectraUnityStageMirror`。此示例打开一个**正式 Host、隔离临时 RPG 存档、本机桩模型**和一个独立 Unity Player；不需要 API Key。只在本机浏览器打开终端里的网页链接，不要分享这个链接。Unity 没有网页的令牌，直接双击 Player 也不会连接。

1. 网页选「普通攻击」，目标「遗迹守卫」，进行两回合。Unity 副屏更新回合与生命；变化只在实际提交后出现。
2. 关掉 Unity 窗口，再在网页行动。回终端输入 `m`，同一短期授权尚有效且仍是同场活动时，Unity 以**最新一帧直接同步**，不会快放离线时的演出。
3. 网页暂停活动或打赢，Unity 清空原画面。恢复暂停的活动后用 `n` 授权当前舞台，旧凭证不会复活。输入 `r` 立即撤销；输入 `q` 或 Ctrl+C 关闭示例，不影响正式存档。

## 白名单与授权边界

- 数据从现有 `GameplayDefinition.playerView → FrontendActions.view().activityStage` 取；不读 Core、SQLite、原始事件、角色/模型上下文或创作者历史。
- 独立 HTTP **只绑定 127.0.0.1**。默认 Host/Launcher 不开放镜像端口；示例操作员主动启动并授权一场当前活动。票据由服务随机生成，最多 5 分钟，可由同一 Host 所有者撤销。不使用玩家/作者 token，不允许浏览器 Origin，也没有把票据写进 URL 或日志。
- 请求 `GET /stage-mirror/v1/view`，需要独立 Bearer token 和 `X-Perspectra-Stage-Activity` 匹配这一场活动的实例 ID。只有 `official-rpg.battle` 按字段从玩家授权的投影摘取 `activityId/revision/round/units[].name/team/hp/maxHp`；不会交付原 `payload` 或可选动作。错误授权、过期、撤销、当前活动失效均不返回旧舞台。没有写接口。
- 本版以小间隔轮询新快照，**不订阅历史事件**。失联时发现网络错误即清空旧画面；重连以首帧基线开始，只有之后的新版本才做本地高亮。它不是通用 Unity 前端 SDK，不实现远程控制、MCP、全作品播放、跨平台发行或公网访问。

## 跑真实 Windows 双端联测

```powershell
$env:PERSPECTRA_STAGE_MIRROR_PLAYER = Join-Path $env:TEMP 'PerspectraUnityStageMirror/UnityStageMirror.exe'
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/unity-stage-mirror.test.ts
```

测试通过正式浏览器的 HTTP 入口出招，检查真实 Unity Player 的 IMGUI Repaint 在同一图形面板渲染的活动 ID、版本、回合和生命值。覆盖窗口关闭期间网页继续玩、重开只显示当前版本、阶段暂停/获胜释放、撤销/过期、猜错活动、玩家凭证不能替代和拒绝写请求。没有设置 Player 路径时跳过跨进程测试，不用替身冒充 Unity。
