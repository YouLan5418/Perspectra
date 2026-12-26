# 门廊便笺

这是一个可以直接载入的 World Pack v5 源目录。玩家和阿林在门廊，地上有一把开信刀。空手开始「读便笺」时，可以请阿林帮忙或先不拆。先拿起开信刀再开始，就多出「展开便笺」。

从仓库根目录执行以下命令。前三条分别校验源包、写出编译产物、检查运行时适配。最后两条在临时 Host 里使用脚本模型执行玩法断言，不需要真实模型连接。

```powershell
corepack pnpm@11.7.0 worldpack validate examples/public-world
corepack pnpm@11.7.0 worldpack compile examples/public-world --out .tmp/public-world.json
corepack pnpm@11.7.0 worldpack test examples/public-world
corepack pnpm@11.7.0 worldpack simulate examples/public-world examples/public-world/empty.scenario.json
corepack pnpm@11.7.0 worldpack simulate examples/public-world examples/public-world/opener.scenario.json
```

编译命令会写入指定的输出文件。请使用可覆盖的路径。`test` 返回的 `assertionsExecuted: 0` 表示尚未执行玩法断言。两条 `simulate` 都应返回 `passed: true`，分别走完两步和三步。

## 从哪里改起

- 从[源清单](worldpack.source.json)查看文件引用和插件选择。[初始场景](scenes.json)决定玩家开场能见到谁。
- [物品脚本](scripts/status.js)处理拿取。[活动脚本](scripts/activities/read-note.js)根据持有关系筛选选项，在提交时再次核对。
- [页面绑定](frontend/activity-pages.json)把按钮连到活动操作。可以修改[便笺布局](frontend/activities/note.html)和[样式](frontend/activities/note.css)。
- [空手推演](empty.scenario.json)和[拿刀推演](opener.scenario.json)分别检查选项可见性、操作回执和活动结束。改规则时，两条路径都要复验。

本例源自仓库内的[合成夹具](../../tests/fixtures/world-source.ts)。复制整个目录到新位置，修改 `packId` 后再开始自己的作品。其他独立代码样例见[创作指南](../../docs/current/guides/world-pack-authoring.md)。
