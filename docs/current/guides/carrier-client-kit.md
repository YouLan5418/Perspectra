# Carrier Client Kit：接入原生 Unity 或 Godot

这套可复制的**源代码模板**不含雾港航标业务，也不是跨平台发行包。[Carrier v1 接入指南](carrier-engine-integration.md) 负责说明操作员授权、协议和 Host 配置。

| 模板 | 接入方法 |
| --- | --- |
| [Unity](../../../examples/carrier-clients/unity/) | 以本地 Unity Package 安装；添加可被程序集引用的 `Newtonsoft.Json`。Windows 示例构建脚本从本机 Editor 复制所需 DLL，不随仓库分发二进制。[既有 Unity 示例](../../../examples/unity-carrier-bridge/) 直接使用该包。 |
| [Godot](../../../examples/carrier-clients/godot/) | 复制 `carrier_client.gd`、`carrier_device.gd` 到原生 Godot 4 工程；实例化客户端并加到 SceneTree。`demo/` 是独立接入示例，不是 SDK 必需文件。 |
| [Node](../../../tests/support/carrier-client.ts) | 此仓库的协议验收夹具，不是第二游戏引擎，也不是浏览器载体。 |

## 怎么接

1. **会话。** 启动器把 Host 授权交给原生客户端：本机 URL、独立令牌、实例、世界、分支、玩家。双方都检查绑定。令牌不进游戏包、URL 参数或日志。只使用 IPv4 回环 `ws://127.0.0.1`，不支持公网、浏览器、Unity WebGL、Godot Web 或 Electron 渲染页。
2. **视图。** Unity 主线程每帧调用 `Pump()`，监听 `Ready`、`Disconnected`、`ViewChanged`、`InputChanged`；用 `CurrentView` 读取副本。Godot 在 SceneTree 自动轮询，使用 `connect_grant()`、`view_changed`、`input_changed`、`current_view()`。只画已授权的 PlayerView，版本断层请求快照。Godot 的传输缓冲设为 512 KiB，容纳报文和开销；两端和 Host 仍保持 **256 KiB 应用报文上限**。
3. **输入。** 通过 `Speak` / `speak` 和 `Perform` / `perform`，使用当前选项的 `optionId`。保留稳定 `inputId` 对账；仅 `committed: true` 表示已提交，且已提交的输入也可能仍在等待完整结果。相同授权重连时会有限次数退避查询尚未确认的输入；如果还是 pending，可按同一 ID 继续查询（`QueryInput` / `query_input`），不重发输入。新授权不复用旧 ID。
4. **设备。** 连接前用 `RegisterHandler` / `device.register_handler` 注册能力、版本、方法。立即完成的 handler 仅供无副作用查询；改变本地状态的 handler 使用 queued。模板按设备作用域与动作 ID 保留预约，确认正式入队后再核对活动、连接、菜单、有效期，才调用业务 handler。用 `applied` / `not-executed` 返回确知的终态；返回空值表示未知，不再执行。根据独立的设备授权，也可用 `SubmitObservation` / `device.submit_observation` 提交观察。
5. **菜单。** 从当前实际可执行的选项生成菜单，通过 `PublishMenu` / `device.publish_menu` 提交；角色、槽位、活动、能力和连接分别限定，修订单调增加。离开活动或重连后重新发布，旧菜单不复用。Host 对候选做最终筛选，原始菜单不上存档。

只补投**相同终态内容**，不重做机关。回执 ACK 表示 Host 收到了证据，不代表端上规则发了奖励。客户端账本在载体进程内保留；若载体崩溃、真实执行证据已丢失，仍报未知。模板不宣称跨进程恰好执行一次，权威结算仍由 Perspectra 的 V2 账本和游戏包负责。

## 运行与验收

在安装好项目依赖的工作树根目录执行。所有演示都用公开包、临时存档和模型桩，不需模型密钥或网页。

```powershell
$unity = Join-Path $env:TEMP 'PerspectraCarrierClientKitUnity'
./examples/unity-carrier-bridge/build.ps1 -Editor 'C:\Path\To\Unity.exe' -OutputDirectory $unity
node --import tsx examples/unity-carrier-bridge/menu-demo.ts (Join-Path $unity 'UnityCarrierBridge.exe')

$godot = 'C:\Path\To\Godot_v4.8-stable_win64.exe'
node --import tsx examples/carrier-clients/run-godot-demo.ts $godot
```

Godot 默认界面可发言、移动、进入活动、重连或查询上次输入。雾港设备/菜单由自动化入口在同一原生项目内验收，不是完整的技能菜单 UI。选择不覆盖旧版的 Unity 输出目录。

```powershell
$env:PERSPECTRA_CARRIER_UNITY_EXE = Join-Path $unity 'UnityCarrierBridge.exe'
$env:PERSPECTRA_GODOT_EXE = $godot
node node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache tests/scenarios/carrier-unity.test.ts tests/scenarios/carrier-observatory.test.ts tests/scenarios/carrier-menu.test.ts tests/scenarios/carrier-client-kit.test.ts
```

验证使用 Unity 6.6（`6000.6.12f1`）真 Windows x64 Player，以及 [Godot 4.8 stable 官方 Windows 标准版](https://godotengine.org/download/archive/4.8-stable/)，两者均为连接正式 Host 的独立原生进程。Godot 用 `--headless --path` 跑项目，不是手工点按，也没有导出 Godot 独立分发包。实测 Godot 从正式 Host 接收一帧 260,067 字节的合法快照（上限 262,144 字节），并在正常增量、断层重同步、断线查输入、设备回执补投及旧菜单失效场景走真实连接。参见 [Godot WebSocketPeer](https://docs.godotengine.org/en/stable/classes/class_websocketpeer.html) 的本机握手头与默认缓冲限制。
