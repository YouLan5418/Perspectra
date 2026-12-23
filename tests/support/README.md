# 测试共用场景

默认回归和 `tests/experiments` 里的真实模型驱动共用这里的世界装配、夹具和崩溃子进程。例如告示板回归与告示板试玩驱动使用同一份内容包与能力夹具，回归只换成脚本化模型。

依赖方向只有一个：研究驱动可以引用本目录，本目录和 `*.test.ts` 不得引用 `tests/experiments`。`node scripts/check-host-boundaries.mjs` 会检查这一点。跨场景电话等装配仍是实验能力，放在这里只表示被回归使用，不表示已进入默认宿主。

## 默认回归与本地游戏验收

MCP 桥接示例独立维护依赖。首次跑完整回归前执行 `npm ci --prefix examples/host-plugins/mcp-bridge --ignore-scripts`，CI 按同一份锁文件安装。

`corepack pnpm@11.7.0 test` 和打包 CLI 自检不需要安装游戏。测试通过 `packFixture` 在临时目录生成源码，复用仓库里的规则模板，按需组合角色、场景、插件参数和作者钩子。夹具名称只用来选取数据，不会查找同名的游戏目录。同一测试文件内共享的源码按只读使用，需要修改时先复制。测试结束后自动清理。

`corepack pnpm@11.7.0 test:games` 按文件串行运行本地验收，避免多个世界同时运行导致脚本超时。可以在命令后加文件名筛选，例如 `corepack pnpm@11.7.0 test:games external-salon`。

请在本机 `examples/world-packs/` 下准备所选测试使用的目录。缺包时对应验收将报错。请勿提交本地游戏包。

| 验收内容 | 世界包目录 |
| --- | --- |
| 聚餐、甜蜜日常、卧底、狼人杀和官方演示 | `model-girls-dinner-v2`、`model-girls-sweet-days`（含卧底）、`model-girls-werewolf`、`model-girls-official` |
| 客厅电台与牌桌 | `external-salon` |
| 社团与周末邀约 | `second-sola-club`、`second-sola-weekend` |
| 未命名之梦 | `second-sola-unnamed-dream` |
