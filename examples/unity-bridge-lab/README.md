# Perspectra × Unity 本机双向联调

这是一间独立的最小场景，不是用 Unity 替换 Perspectra 前端。Unity 持有灯和执行计数；Perspectra 决定哪个角色能操作、谁能观察到结果，以及角色是否得到额外处理机会。只用本机回环连接、临时存档和桩模型，不需要 API Key。接口契约见[双入口指南](../../docs/current/guides/dual-plugin-entrypoints.md)。

## 构建 Unity Windows Player

在仓库根目录用 PowerShell。先准备仓库原有的 Node.js 开发依赖和 Unity 6.6 编辑器（Windows x64 Mono 构建支持）。不要打开或修改自己的教程工程来做这个示例。

```powershell
$editor = Read-Host '请输入 Unity 6.6 编辑器的 Unity.exe 完整路径'
./examples/unity-bridge-lab/build.ps1 -Editor $editor
```

请输入路径本身，不要加外层引号。脚本构建仓库里的独立 `UnityProject`，输出到 `%TEMP%\PerspectraUnityBridgeLab`；同目录的 `build.log` 应包含 `PERSPECTRA_UNITY_LAB_BUILD_OK`。

## 两个窗口手动试玩

```powershell
node --import tsx examples/unity-bridge-lab/run-demo.ts
```

1. 用终端显示的本机链接打开 Perspectra，向「澄」发送 **请 Unity 闪一次灯**。Unity 面板会显示已排队，**FLASHES** 仍为 0。
2. 切到 Unity 点 **Apply pending lamp command**。灯实际闪一次，**FLASHES** 变为 1。Unity 以原行动 ID 向 Host 回传完成；此回执只记给原发起者澄，不显示在玩家的公共对话里。这个按钮不会额外请求唤醒。
3. 点 **Send console observation (quiet)**，这是一条**独立观察**，不绑定上一步的行动。在本示例中玩家有权看到「收到外部转述」，但不会因此触发模型。点 **Send console observation (request wake)** 再发一条观察，接收时仍不调用模型；这时在 Perspectra 点一次等待，澄才能在下一次合资格交互里获得一次机会。桩模型会回「收到 Unity 的消息」。
4. 关闭本次 Unity Player 或按 Ctrl+C 停止演示；不用改你的存档或全局设置。

如果已有另一个输出目录的 Player，可在运行命令最后附上 `UnityBridgeLab.exe` 的完整路径（路径含空格时加引号，并保留同目录的其余构建文件）。启动脚本会自动配对 Player 与 Host；**直接双击 exe 不会完成配对**。终端上的完整链接只供本机这次会话使用，不要分享或提交。

### 常见问题

- 构建失败：先检查 `-Editor` 指向的是否为编辑器的 `Unity.exe`，并看输出目录的 `build.log`。本示例要求 Windows x64 Mono 构建；关闭正在用同一个示例工程的编辑器实例后再构建，别关你的教程工程。
- 看到了 Unity 窗口但没有连接：用上面的启动脚本，不要单独启动 Player。它会等 Unity 报告本机监听就绪，再开正式 Host。只有终端显示试玩链接后才打开网页。
- 闪灯按钮灰色：必须先由 Perspectra 请求闪灯，Unity 收到排队项后按钮才可用。若通信中断，`busy` / `unavailable` 不算送达；只重投同一结果或观察，不重新发送原闪灯命令。

如只想查看编辑器里的画面，打开独立 `UnityProject`，从 **Perspectra Lab → Open Lab Scene** 进 Play Mode。未为编辑器配本次联调的临时连接参数时，场景可见但不监听。手动试玩优先用上面的 Player 入口。

## 自动验收与实测范围

```powershell
$env:PERSPECTRA_UNITY_LAB_PLAYER = Join-Path $env:TEMP 'PerspectraUnityBridgeLab/UnityBridgeLab.exe'
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/unity-bridge.test.ts
```

- [双向联合测试](../../tests/scenarios/unity-bridge.test.ts)实际启动 Unity 6.6 Windows x64 Player，通过正式 Host HTTP 接口执行，使用临时 SQLite 和本机桩模型。测试控制器和 Unity 按钮走同一个主线程处理入口。它核对排队时没闪、完成后只闪一次、发起者的私有记忆来源、另一条独立观察、未授权的异地角色隔离、可选唤醒，以及只重开 Host 后重投不重复写入、不再次执行。没有设置 Player 路径时跳过，不拿 Node 设备替身代替它。
- 同一轮验收在隔离工程用批处理实际进入 Editor Play Mode，TCP 能连接；退出后同一端口拒绝连接。也看过 Windows Player 运行窗口。批处理结果不是 Editor 可视点击验收；双向断言来自联测，而非手动点击录像。未用真实模型。
- [独立 Node 回执联调台](../host-plugins/receipt-lab/README.md)是另一项证据，只检验外部设备的异步回执路径，不启动 Unity，也不提交独立的外部观察。

## 约束

- [Cordis 适配器](../host-plugins/unity-bridge-lab.mjs)使用本机回环 TCP / UTF-8 JSONL、每轮独立令牌，以及有限的帧大小和并发数。实验控制端仅供本机验收，不对外网部署，不提供 MCP。
- 已排队不等于成功。仅 Unity 明确确认没有执行时才能报告 `not-executed`，断线或超时不能当作没执行。对 Host 已提交的排队项，可以让**原 Unity Player 保持运行**，在同一分支重开 Host 后重投回执。Unity 重启会丢失此示例的队列、终态和计数，没有两端掉电后的配对恢复。
- 作者控制受众与唤醒。回执只告诉发起者这次调用的外部结果；独立观察不冒充世界内发言。两者都不会替外部程序修改背包、剧情变量或其他世界事实。
- 目前只验证这一个 Windows 示例，不是通用 Unity SDK，不保证任意工程、平台或 Player 构建配置。不包括 VRChat、实时语音或跨应用存档同步。