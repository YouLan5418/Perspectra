# Perspectra × Unity 本机双向联调

这是一间独立的最小场景，不是 Unity 前端替换方案。Unity 持有灯和执行计数；Perspectra 决定哪个角色能操作、看见什么及何时得到额外回应机会。只用本机回环连接、临时存档和桩模型，不需要 API Key。

## 构建 Unity Windows Player

在仓库根目录用 PowerShell。用 `-Editor` 指向本机的 Unity 6.6 编辑器，使用 Windows x64 Mono 组件。原教程工程不参与联调。

```powershell
./examples/unity-bridge-lab/build.ps1 -Editor 'D:\unity\6000.6.12f1\Editor\Unity.exe'
```

构建完成后，%TEMP%/PerspectraUnityBridgeLab/build.log 应包含 `PERSPECTRA_UNITY_LAB_BUILD_OK`。留在同一 PowerShell 窗口继续。不要将 Unity 的构建输出、临时密钥或测试存档提交到仓库。

## 两个窗口手动试玩

```powershell
node --import tsx examples/unity-bridge-lab/run-demo.ts
```

1. 用终端显示的本机链接打开 Perspectra，在「澄」在场时向她发 **请 Unity 闪一次灯**。Unity 面板会显示已排队，计数仍为 0。
2. 切到 Unity，点 **Apply pending lamp command**。灯亮一次，**FLASHES** 变成 1，之后显示回执状态。回执是给提交操作的澄的，不保证在人类玩家的公共对话里显示。
3. 点 **Send console observation (quiet)**，Perspectra 玩家可见日志出现一条「收到外部转述」，无需等模型。点 **Send console observation (request wake)**，接收时同样不调用模型；在 Perspectra 下一次选择等待时，澄才按包的配置获得一次机会，桩模型回「收到 Unity 的消息」。
4. 关闭本次 Unity Player 或按 Ctrl+C 停止演示。它不会改正式游戏数据。

若要看编辑器中的场景，打开上述独立 `UnityProject` 后，从 **Perspectra Lab → Open Lab Scene** 进 Play Mode。开始 Play 前，编辑器进程要继承与 Host 一致的临时 `PERSPECTRA_UNITY_LAB_TOKEN`，并设置独立的 `PERSPECTRA_UNITY_LAB_PORT`。没有这些环境变量时，场景可见但不会监听。上面的 Player 入口会自动完成本机配对，无须手动配密钥。

## 自动验收

```powershell
$env:PERSPECTRA_UNITY_LAB_PLAYER = (Join-Path $env:TEMP 'PerspectraUnityBridgeLab/UnityBridgeLab.exe')
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/unity-bridge.test.ts
```

用真正的 Windows Player 进程、正式 Host HTTP 入口、临时 SQLite 和模型桩；它不把 Node 设备替身的测试当作 Unity 联调。测试控制器走和 Unity 按钮一致的主线程行为，检查原始行动 ID、灯闪计数、发起者的私人记忆来源、独立观察、未授权的异地角色隔离、可选唤醒、重开 Host 后去重，以及不重播外部动作。未设置构建产物时跳过这项 Unity 测试。

## 约束

- 独立原生适配器是 [unity-bridge-lab.mjs](../host-plugins/unity-bridge-lab.mjs)。使用回环 TCP UTF-8 JSONL，端口每次分配、每次运行独立令牌、帧和并发有限；不作为外网服务。Unity 侧的实验控制器只供本机验收。
- 已排队不是完成；Unity 实际更新灯之后才报告 `applied`。`busy` / `unavailable` 只是 Host 还没收下结果；可在同一 Host 分支重投原结果，不能重发闪灯。仅确认未执行才能报告 `not-executed`。
- Host 重开时可以让**同一个** Unity Player 继续重投回执；退出 Unity 会丢弃该演示的设备队列和计数。不支持两端掉电后的配对恢复，不会把回执转成 Perspectra 的世界状态变更。
- 作者控制受众和唤醒。Unity 的主动观察与操作回执是两个入口；前者不冒充世界内发言或改写世界事实。当前不做通用 Unity SDK、VRChat、实时语音或游戏存档同步。
