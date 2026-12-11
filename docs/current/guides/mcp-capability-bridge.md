# 本机 MCP 能力桥与操作者只读诊断（第三梯队首批）

Perspectra 在这里是 **MCP 客户端**。角色看到的是世界包声明的游戏动作，例如「查阅测试笔记」，不是对方服务器的工具菜单。它仍要满足地点、角色、参数与操作者授权；回来的结果必须先过作者的 `resolve` 和原有裁定。这个插件不通过 Carrier，也不是让 Codex 控制 Perspectra 的 MCP Server。

## 跑一遍

在已经安装 Perspectra 工程依赖的源码仓库根目录执行：

```powershell
npm ci --prefix examples/host-plugins/mcp-bridge --ignore-scripts --no-audit --no-fund
node --import tsx examples/mcp-capability-lab/run-demo.ts
```

演示启动真实 Host、独立 stdio MCP 进程和本机模型桩。数据都在新建临时目录；不连接私人笔记、不调真实模型。浏览器链接只用于本机试玩。点「查阅测试笔记」「写入测试笔记」，再点「测试外部结果未知」。这时写入选项隐藏，只读查阅、独立的「请求设备确认」、普通对话都能继续。

要检查或恢复，在本机演示终端输入 `ledger`，找到待核对行的 `actionId`，然后输入 `verify <actionId>`。这条命令只在**公共演示**里通过临时笔记库核实原执行；找不到证据就不解封，也不会重发。真实接入由可信操作者先单独核实设备事实，再调用既有的 `reconcileExternalAction`。只检查三态而不打开浏览器，可加 `--check`；结束输入 `q`。

## 用在自己的开发环境

- 宿主插件默认关闭。源码入口为 `examples/host-plugins/mcp-bridge/index.mjs`，由操作者从可信的本地插件设置显式启用；根项目不依赖 MCP SDK，也不自动装进便携包。它自带独立 npm 锁文件，目前验证 SDK 1.32.2 与 MCP 2025-11-25 stdio。
- 插件清单只有操作者自己的绝对路径 `configPath` 和固定可选密钥 `mcpToken`。样例映射的完整生成方式见 [setup.ts](../../../examples/mcp-capability-lab/setup.ts)。`servers[]` 中每个进程指定绝对可执行程序、固定启动参数、精确的包哈希／本机存档摘要／租户／世界／分支和逐方法的角色名单。启动后还锁定首次授予的运行世代；同一 Host 切换世界候选不会沿用该进程授权。
- 世界包的 `capabilities[].config` 不参与任何进程、外部账户或端点选择。操作者声明调用参数与实际出站参数两组方案；固定命名空间由操作者注入，包不能改。能力外部写另有显式开关。`actionIdField` 仅为可信工具承诺的去重合同预留，不代表会重试或保证跨系统恰好一次。
- 首版只接受`structuredContent`、有界且封闭的 Schema 子集。启动时精确核对白名单工具在服务端公布的输入输出 Schema；未映射工具、资源、工具声明文本、stderr 都不进游戏。单条 stdio 消息小于 64 KiB，筛过字段的结果最多 16 KiB UTF-8。插件不是给不可信本地程序的沙箱；进程权限与外部数据隔离仍需操作者负责。首批仅验证公共临时数据。
- 读失败不冻结写入。确定未发送或可信方法明确保证无副作用的拒绝记为未执行。已出站的写若断线、超时、无法分类或结果不合约，保留原意向并冻结该能力的写入，不重发。成功同步结果只走原 `resolve`；设备已执行但本地未结算不能靠重发补奖。没有通用异步 MCP 回执或主动唤醒。

## 独立诊断

正式网页 Host 仅在操作者以环境变量 `PERSPECTRA_EXTERNAL_DIAGNOSTICS_TOKEN` 提供独立的 64 字符小写十六进制随机串（32 字节）时，启动回环只读监听。启动输出、可信父进程的 ready 消息只提供诊断端口与实例 ID，不打印凭据。原生本机客户端以该凭据和实例 ID 查询：

```text
GET /operator/v1/external-capabilities
Authorization: Bearer <独立的操作者密钥>
X-Perspectra-Instance: <诊断实例 ID>
```

它不是试玩站点同一路由。普通试玩、Carrier、外部 Agent 的密钥都不能读取；换档、切换候选或关闭 Host 后旧实例失效。提供已注册、当前已绑定、在线／离线／未观测、最新 50 条账本和并存的冻结原因。它不返回参数、原始终态、角色观察、密钥、设备授权信息或私有菜单，也没有写接口。不将没有游戏提交的意向当成动作事件或最近的模型请求。调试页 UI、Launcher 徽标、Carrier 菜单与唤醒摘要还没接。

首批不做 Streamable HTTP、反向 MCP、第二引擎 SDK 或长局真实模型验收。旧的 Carrier、V2 对账和普通试玩入口不因此更换协议。

三套可复跑场景及记忆交付证据见 [外部能力 3C 联验](external-cognition-lab.md)。
