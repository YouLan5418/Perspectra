# 外部回执联调台

这是一个可独立运行的 Node.js 本地脉冲设备，用来检验外部程序经真实 TCP 回传异步结果。它不需要第三方依赖，不用公网，也不读取游戏存档、角色模型或凭证。正式 Cordis 插件 [receipt-lab.mjs](../receipt-lab.mjs) 只连接 `127.0.0.1`；由 [program.mjs](program.mjs) 自己维护待执行动作、设备执行次数和投递记录。它不是 RPG Maker MZ 或 VRChat 适配器。

## 一条命令复跑

在项目根目录安装项目原有开发依赖后运行：

```sh
node ./node_modules/vitest/vitest.mjs run --config vitest.config.ts --configLoader runner --no-cache --maxWorkers=1 tests/scenarios/external-receipt-process.test.ts
```

联调启动独立设备进程、临时世界包和 SQLite、正式 Host 原生插件加载器，以及本机角色模型桩。测试结束关闭 Host、TCP 连接和模型桩，再清理设备进程与临时数据。不要指向已有的世界存档。

验收需核对设备自己的统计，不只看 Host 返回值：先排队但不执行；确认完成后设备才增加执行计数。另一条明确未执行的回执不增加计数。重开 Host 时保持同一个设备 PID，通过同一 Host 动作 ID 原样重投，不能再次排队或执行；已落盘的私人回执不会重复写入或再次刺激角色。若首次投递还没真正落盘，可让设备重投同一终态，不重新发送原操作。

## 单独启动设备

给两个本地进程配置同一个临时随机密钥（`PERSPECTRA_RECEIPT_LAB_TOKEN`，64 位十六进制）。在终端运行：

```sh
node examples/host-plugins/receipt-lab/program.mjs
```

设置 `PERSPECTRA_RECEIPT_LAB_PORT` 可指定监听端口，不设则使用系统分配的回环端口。启动后 stdout 打印一行含 `port` 和 `pid` 的 JSON；将该端口传给加载插件的 Host。临时密钥不写到世界包，也不要提交到仓库。设备停止即丢弃本次队列；这里验证的是 **Host 重开**，不模拟设备重启或两端掉电。

测试控制端通过单独的 TCP 连接，以逐行 JSON 发送带 `id`、`token`、`method` 的指令：`inspect` 读设备计数；`settle` 传原 `actionId`、`outcome`（`applied` 或 `not-executed`），可带 `wakeCharacter`；`replay` 只传原 `actionId`，从设备中取同一终态重发。应用插件和测试控制端共享临时密钥，均为本地可信开发控制端，不是面向外网部署的服务。
