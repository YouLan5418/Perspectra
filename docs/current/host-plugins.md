# 通过 Cordis 加载宿主插件

2026-11-12 B2：例如玩家明确选用一个调度器，它加载失败时停止启动，不再换回官方实现。本机安装记录新增独立的执行许可 `nativeAllowed`，与 `enabled` 加载选择分开；缺省未允许，读取清单不执行模块，换路径撤销旧许可。合流验证进展和已接受限制见 [B2 记录](../superpowers/plans/2026-11-12-composable-engine-b2-lifecycle.md)。下方历史记录中的一律跳过策略以本次说明为准。

2026-11-05 状态机制：API `2.6` 新增 `ctx.status`，官方状态／包内模块解释迁入 official-status；核心保留值、告知与效果检查。见[编写说明](guides/host-plugin-authoring.md#替换状态脚本机制26)，已有玩法脚本继续适用。

2026-11-04 知识机制：宿主 API `2.5` 新增 `ctx.knowledge`，按当前角色的授权上下文选择作者设定。官方选择器已迁入 official-knowledge；资产校验仍由宿主完成。替换、权限与生命周期见[编写说明](guides/host-plugin-authoring.md#替换设定知识机制25)，验证范围见[M0／M1 记录](../archive/studies/2026-11-core-migration-m01.md)。

2026-11-04 角色执行循环：宿主 API `2.4` 新增 `ctx.characterLoop`。例如作者只允许一次操作和一次结果续写，可用 [single-action-loop](../../examples/host-plugins/single-action-loop.mjs)替换官方循环。它决定激活内部如何调用；谁先获得机会仍属调度器。主干继续生成授权上下文、检查受众、裁定并提交事实。入口、故障与生命周期见[接缝指南](guides/plugin-seams.md)和[编写说明](guides/host-plugin-authoring.md#替换角色执行循环24)。下文保留历史 API 的日期范围。

2026-11-04 阶段 9：当前 API 为 2.3，新增“保留官方预设，只替换角色发送”的模型模式。示例 [simple-transport](../../examples/host-plugins/simple-transport.mjs) 与原完整替换 simple-llm 并存，不能同时启用；模块页显示其预计模式。具体凭证、Core 与请求记录边界见[发送指南](guides/host-plugin-authoring.md#只替换角色模型发送23)。

2026-11-04 修复补充：当前宿主 API 为 2.2；已有 2.0、2.1 插件仍可加载，自定义记忆步骤须明确配对交付和历史窗口。默认记忆步骤已处理；见[窗口转接示例](guides/host-plugin-authoring.md#替换记忆步骤时配对交付与窗口22)。存档提示把内部上下文步骤合并展示，原始记录保留逐项信息。

2026-11-04 增量更新：宿主 API 已到 2.1，2.0 插件仍兼容；新增公开 contextSources 与官方扩充的组合替换，写法见[组合指南](guides/host-plugin-authoring.md#组合官方上下文扩充21)。下文 2.0 升级记录保留，当前最低兼容主版本仍为 2。

2026-11-03 选配和依赖：例如玩家装了两个记忆插件，在“全局设置 → 插件”的“模块”分组里选一个；世界包缺插件时，启动器开局前一次列全。各模块能做什么见[插件能替换什么](guides/plugin-seams.md)。下方“在启动器启用”已按新页面改写。清单增加可选的 `id`，世界包的依赖按它匹配。

2026-11-03 世界规则：例如开发者想让某个房间谁都进不去，可以用 `ctx.rules`。写法见[增加世界规则](guides/host-plugin-authoring.md#增加世界规则)。

2026-11-03 模型通道和决策：例如开发者想让角色走自己的本地模型，或在角色开口前加一段天气，可以用 `ctx.llm`、`ctx.decisions`。写法见[替换模型通道](guides/host-plugin-authoring.md#替换模型通道)和[加入角色决策](guides/host-plugin-authoring.md#加入角色决策)。下文说没有 `ctx.llm` 的地方已不成立。

2026-11-02 替换长期记忆：例如开发者想用自己的向量库，不想装 Python，可以用 `ctx.memory` 替换官方 Core。写法见[替换长期记忆](guides/host-plugin-authoring.md#替换长期记忆)。下文说插件没有记忆的地方已不成立：插件可以提供记忆实现，也能读授权来源，但不能直接写入世界。

2026-11-02 可替换模块：例如开发者不满意官方调度，可以写插件让急性子的角色总是抢先回应，玩家启用后立即替换官方实现。插件除了语音、BGM、异步能力和对白订阅，现在还能用 `ctx.scheduler` 替换角色调度。写法见[替换角色调度器](guides/host-plugin-authoring.md#替换角色调度器)。记忆见上一条，其他模块的替换尚未接通，进度见[设计](../superpowers/specs/2026-11-02-plugin-first-runtime-design.md)。下文“没有挂载世界内核、存储”的说法仍然成立：调度器能读事件和角色视图，但不能直接写入。

2026-10-26 插件清单与配置：例如你要用自己的语音服务。把语音插件加进启动器后，设置页显示它的名称“HTTP 语音合成”、作者、简介，声明使用“语音与背景音乐”，下方有“语音服务地址”和“API Key”两个输入框；不填地址就启动，这个插件会被跳过，启动器提示“请先填写：语音服务地址”。

- **清单**：插件入口旁的 `<入口名>.plugin.json`，如 `http-speech.mjs` 配 `http-speech.plugin.json`。字段有 `name`、`version`、可选的 `author` / `description`、`services`（`frontendServices` / `capabilities` / `playerFeed` 中用到的项）和可选的 `config`。启动器读取它时不执行插件代码，这与 DSH 读取包元信息的做法相同。没有清单的插件照常加载，启动器显示“未提供插件清单”，插件收到空配置。`services` 是作者的声明，宿主不强制；插件仍是拥有本机权限的可信代码。
- **配置项**：`config` 是字段名到定义的对象，类型为 `string`、`number`、`integer` 或 `boolean`，可带 `title`（必填）、`description`、`required`、`default`，字符串还可带 `enum`、`maxLength` 和 `secret`，数字可带 `minimum` / `maximum`。启动器按这些定义生成表单。
- **保存在哪里**：普通值写进 `launcher.json` 的插件设置；`secret` 字段由桌面壳写入 Windows 凭据管理器（`plugin-config/<插件ID>/<字段>`），不经过 Node 后端落盘。插件被移除或改指向别的文件时，桌面壳删除它原来的密钥，与模型 Key 不跟随连接换主机的规则一致。
- **交给插件**：启动游戏时，桌面壳只为已启用插件读取密钥，经 `PERSPECTRA_PLUGIN_SECRETS` 交给游戏进程；游戏入口读到后立即从环境中删除，再装载插件。装载器在导入模块前合并默认值、保存值和密钥并检查必填项，通过后作为 Cordis 的 `config` 传给插件：`export default function (ctx, config) {}`。清单无效或配置不符时只跳过这一个插件，原因分别为 `manifest` / `config`，启动器显示宿主写的说明（如缺哪一项），不显示配置值。
- 源码：[清单格式与配置合并](../../apps/host/src/host-plugin-manifest.ts)（启动器页面与宿主共用）、[读取清单文件](../../apps/host/src/plugin-manifest-file.ts)、[凭据存储](../../apps/launcher/src-tauri/src/plugin_secrets.rs)、[设置页插件块](../../apps/launcher/src/components/PluginSettingsBlock.vue)。类型在 [plugin-sdk](../../packages/sdk/src/index.ts) 的 `PluginManifest`、`PluginConfigField`。自动测试覆盖清单解析、配置合并、导入前跳过、启动器保存校验、仅启用插件拿到密钥、密钥晚于设置保存，以及凭据清理规则；没有在 Tauri 桌面版里实际走过一遍保存密钥和启动的流程。

2026-11-04 宿主 API 为 `2.0`：每个插件模块须导出 `hostApi = '2.0'`。装载器在执行插件前比较主次版本，缺失、不兼容或要求更高次版本时跳过，原因为 `version`。本次主版本升级是因为调度器接管了自主和活动处理；旧 1.x 插件不会自动适配。仓库示例已更新，写法见[插件编写指南](guides/host-plugin-authoring.md)。这取代 2026-10-26 的 1.0 声明要求。

2026-10-26 玩家可见事件订阅：例如主播想把对白同步到直播画面。启用 [transcript-file.mjs](../../examples/host-plugins/transcript-file.mjs) 并在设置里填写输出文件，文件会跟着玩家读到的对白更新，OBS 的文字源读取它即可。插件通过 `ctx.effect(() => ctx.playerFeed.subscribe(listener))` 订阅，收到的是宿主已经为玩家投影好的对话记录，与默认舞台的历史相同：没有角色 Context、心理、私有状态或其他角色的视角，监听器的返回值也不会回到世界。

- 事件只有两种：`append` 带新增的行；`reset` 带完整记录，出现在首次推送、重新生成、切换候选或恢复之后，订阅者应整体替换已有内容。
- 重新生成时，候选在被选中之前不推送；取消或失败的候选从不出现在订阅里。
- 宿主在下一轮事件循环里调用监听器，每个监听器拿到独立副本；监听器抛错或返回失败的 Promise 只记录到游戏进程的标准错误，不影响游戏和其他监听器。
- 源码接通点是 [PlayerFeed](../../apps/host/src/host-plugins.ts)、运行时每次刷新玩家投影后调用的 `publishPlayerFeed()`，以及 [TailRoundRuntime](../../apps/host/src/runtime/tail-runtime.ts) 给候选加的闸门。自动测试覆盖比较逻辑、监听器隔离、示例插件写文件，以及取消的候选不泄露；真实模型、真实直播软件和发行包未验收。

2026-10-26 插件故障：例如玩家同时启用了语音插件和设备插件，语音插件文件损坏。游戏照常启动，启动器提示“tts（导入失败）已跳过”，设置页在该插件下标出原因；只有当世界包把设备能力声明为必需而设备插件也坏了时，世界才不打开，启动器会写明缺少哪个能力。做法参考 DSH 的可选插件策略，见下方“装载、授权与退出”。

2026-10-26 双入口：例如澄请求设备确认，包内模块定义操作、私有次数和完成规则，可信 Cordis 插件提供异步设备能力。新增 `plugins.json`／`plugins/*.js` 与 `ctx.capabilities.register`，沿用原有状态和交互提交。会话可以请求绑定 NPC 的原有角色回合，不传出私有 Context。[开发指南](guides/dual-plugin-entrypoints.md)说明声明、能力目录、角色绑定、完成／排队和取消语义；源码及打包后端入口已自动验证，真实模型与发行包未验收。

RPG Maker [双端连接骨架](../../examples/rpg-maker/README.md)已注册 `rpg-maker@0.1.0`，按包配置把宿主调用者绑定到队员；MZ 可请求已绑定 NPC 处理，观察结果可由包内规则提交为本人已知状态。当前没有实际 MZ 工程、AI 战斗输入或配对存档；通信与接口替身测试不能证明实际 RPG Maker 玩法已集成。

2026-10-26 玩法实验：例如玩家与澄对抗两只规则怪物。最初由 Cordis 插件通过 `ctx.gameplay.registerActivity` 在开局生成活动脚本；同日已删除该服务，RPG Core 改为作者端生成器，生成的脚本随包发布，宿主不再为玩法规则加载插件。原因与现状见[实验记录](../archive/studies/2026-10-26_cordis-rpg-core-prototype.md)和[生成器](../../examples/rpg-core/generate.mjs)。下方 TTS / BGM 的日期和验收仍保留各自原范围。

核对日期：2026-10-24。源码已接通 Cordis 本地装载、TTS 与 BGM 服务；默认舞台已有两个播放器。本轮不重建便携发行包，不代表真实合成器、正式配乐或听感已经验收。

例如玩家读到角色的一句对白，支持语音的前端引用这段对白申请音频。宿主先核对玩家是否有权阅读、内容是否仍有效，再把该段文本交给 Cordis 插件注册的合成服务。语音失败可以继续无声阅读，不改变角色决策、记忆或世界事实。

例如玩家还停在平静对白时，即使后台已经发布争执，BGM 仍播放日常曲；等玩家读到争执段落，插件才选紧张曲，舞台淡出旧曲并循环播放新曲。可直接加载 [demo-bgm.mjs](../../examples/host-plugins/demo-bgm.mjs)试用；替换成自己的配乐与规则见[创作者插件制作指南](guides/host-plugin-authoring.md)。

## 在启动器启用

1. 打开全局设置的“插件”，点击“添加本地插件”。
2. 填写本地 `.mjs` / `.js` 文件的绝对路径。清单写了 `id` 时，插件 ID 会自动填上；没写就自己填一个不重复的，例如 `tts`。
3. 勾选“允许在本机执行此插件”，再勾选“启动游戏时加载此插件”，点击“应用”或“保存”，下次启动游戏生效。
4. 页面上方的“模块”分组列出角色调度、长期记忆、模型通道、角色决策和世界规则下次启动的预计组合；实际加载失败仍以启动后的提示为准。同一个模块启用了多个插件时，在这里选一个，其余的会被停用。

插件选择保存在数据根目录的 `launcher.json` 的 `preferences.hostPlugins`，不进入世界包、存档或故事分享。默认列表为空，新添加及旧记录缺省未允许执行；未允许或停用条目不会被导入。更改路径清除旧许可和加载选择；后端也核对保存前后路径。显式启用却没有许可的记录停止启动，避免静默换用默认实现。移除条目只移除设置，不删除插件文件。最多配置 16 项。

“阅读与声音”里的“启用语音朗读”是播放偏好，与插件加载开关独立。官方默认舞台已通过 Web Audio 播放授权对白；BGM 插件安装后，首次在舞台内点击解锁音频，按阅读进度播放。舞台的背景音乐开关只在当前页面有效，音量与静音沿用现有偏好。自定义模板使用 [Perspectra SDK](../../packages/frontend/src/client.ts)及既有阅读游标自行控制播放。

**只加载可信本地代码。** 插件与游戏宿主拥有相同的文件、网络和进程权限。独立的 Cordis Context 只隔离服务注册，不是安全沙箱；用户的启用选择不是游戏包自动授权。界面不接收插件凭证，插件自行从环境或自己的安全配置读取，不能把凭证放进世界包、前端或上述设置。

## 编写语音插件

装载器接受默认导出的 Cordis 函数、类或带 `apply` 的对象。推荐使用 `.mjs`；`.js` 的 ESM 解析沿用文件所在目录的 Node 包配置。首版不安装依赖、不接收远程模块地址、不提供热更新。插件的配置项由入口旁的 `.plugin.json` 清单声明，见下方“插件清单与配置”。

语音消费点是 `ctx.frontendServices.registerSpeech(synthesize)`，返回注销函数。插件通过 `ctx.effect()` 持有它，在 Cordis 释放插件时注销服务。参数和音频返回值沿用 [FrontendSpeechInput / FrontendSpeechAudio](../../packages/frontend/src/speech.ts)，不新增一套语音协议：

```js
export const hostApi = '2.0'

export default function speechPlugin(ctx, config) {
  const endpoint = new URL(config.endpoint);
  ctx.effect(() => ctx.frontendServices.registerSpeech(async (input, signal) => {
    const response = await fetch(endpoint, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error('TTS service failed');
    return { contentType: 'audio/wav', bytes: new Uint8Array(await response.arrayBuffer()) };
  }));
}
```

此例要求目标服务接收原样的授权段落 JSON 并返回 WAV。项目附带更完整的可选 [HTTP 语音插件](../../examples/host-plugins/http-speech.mjs)，支持 WAV / MP3 / OGG，并可使用密钥配置项 `apiKey` 作为 Bearer 凭证。它只是 HTTP 转接器，不附带合成模型，也不宣称兼容任意厂商的请求格式；供应商请求不同就替换插件内部的转换逻辑。

使用附带插件时，把 `examples/host-plugins/http-speech.mjs` 的绝对路径添加到启动器，设置页会按 [http-speech.plugin.json](../../examples/host-plugins/http-speech.plugin.json) 显示“语音服务地址”和“API Key”两项。地址保存在启动器设置里；Key 保存在 Windows 凭据管理器，只在启动游戏时交给插件。2026-10-26 之前靠 `PERSPECTRA_TTS_ENDPOINT` / `PERSPECTRA_TTS_API_KEY` 环境变量的写法已不再读取。HTTP 请求体是：

```json
{"seq":7,"segmentIndex":1,"text":"你好。","type":"speech","speakerId":"character:remote"}
```

`speakerId` 可缺省；`type` 沿用表达段落类型，可能是对白或叙述。插件决定旁白音色及角色音色。返回 HTTP 成功状态、`Content-Type: audio/wav`、`audio/mpeg` 或 `audio/ogg`，正文为音频字节。

## 装载、授权与退出

外置插件通过宿主共用 `@deepseek-ai/cordis@4.3.0`。使用旧 Cordis 接口的插件请参照[已有插件迁移说明](guides/host-plugin-authoring.md#已有插件迁移到-cordis-430)。

- [LauncherCore](../../apps/launcher/backend/core.ts)只保存和传递插件选择，不在启动器后端导入插件。每次启动用 `PERSPECTRA_HOST_PLUGINS` 覆盖传入当前保存的列表。
- [游戏入口](../../apps/host/src/runtime/web-entry.ts)在创建世界运行时之前调用 [loadHostPlugins](../../apps/host/src/host-plugins.ts)。装载器创建独立 Context，注册 `frontendServices`、按世界绑定的 `capabilities` 和只读的 `playerFeed`，再按列表顺序 `ctx.plugin()`。只提供有限角色请求回调，没有挂载世界内核或存储写入，也不提供原始 Context。
- 同时只允许一个合成服务与一个 BGM 服务，两者可以由同一个或不同插件注册。显式核心实现导入、版本、初始化或注册失败时停止启动；清单缺失时保守按必要实现处理。只有清单全部声明为 frontendServices／playerFeed／capabilities 的外围插件可以报告后跳过，再由包的必需能力检查决定能否打开世界。Cordis 撤销其 effect；宿主生成的错误不携带原生异常正文或 cause。导入／初始化默认期限为 10 秒，进程插件清理等待默认为 2 秒；同步可信代码仍不能被抢占。缺失必需能力沿用 MissingCapabilityError，不由默认填补掩盖。
- 服务通过已有 `FrontendHostServices` 交给 [HTTP 宿主](../../apps/host/src/runtime/http-server.ts)。模板声明的能力与实际安装服务共同决定是否授予 `speech`；合成前校验授权文本，合成后重验段落，候选替换后返回 409。未安装服务返回 404，合成失败返回 502。
- 前端请求断开或服务注销会触发 abort。插件应把信号传给实际请求；即使插件忽略取消，注销后晚到的音频也会被拒绝。关闭游戏时释放插件及其 `ctx.effect()`，不为未完成音频增加恢复机制。

## BGM 与其他扩展的范围

BGM 消费点是 `ctx.frontendServices.registerBgm({ tracks, selectTrack })`。曲库在注册时复制并校验，只提供明确发布的 WAV / MP3 / OGG 字节；选曲回调只收到与语音相同的授权阅读段落。当前最多 16 首、每首 32 MiB，全部驻留内存，不提供流媒体。`selectTrack` 返回注册曲目 ID，或 `null` 表示静音；应按输入独立决定，不依赖请求次数或顺序。

社区模板须声明 `bgm` 且宿主实际装有服务，才获得 `Perspectra.selectBgm(seq, segmentIndex, text)` 与 `Perspectra.getBgmAudio(id)`。前者走授权检查和候选替换重验，后者只读取插件已发布曲库，不接受文件路径，也不提供角色私有信息。默认舞台同曲不重启、循环播放、0.6 秒淡入淡出、音量及静音实时生效；过期异步结果被丢弃，页面退出时停止播放。

同一装载入口可以加载其他可信 Cordis 插件，但 Live2D 渲染、任意前端脚本注入、通用插件设置面板与口型同步仍未接通。Cordis 负责生命周期与服务依赖；创作者能扩展的功能还取决于 Perspectra 已开放的消费接口。现有独立宿主 Context 没有提供世界内核或 `ctx.tools`，其他宿主的插件不能直接假定这些服务存在。当前不引入通用前端插件框架或新的世界事件。

## 验证范围

自动化覆盖设置保存与恢复、非法配置拒绝、下次启动传递、停用不导入、真实模块装载、重复服务拒绝、失败清理、取消与晚到结果拒绝、HTTP 示例转接和原有授权边界；真实游戏入口的进程测试覆盖加载后授予能力及退出清理。

本机还将游戏入口打包为 ESM，随附现有前端静态资源后，验证构建产物可装载外部 `.mjs` 插件、授予语音能力并在退出时清理；过程中未调用角色模型。该检查不代表完成 Tauri 或便携发行包构建。

以上装载与 TTS 构建检查是 2026-10-18 的历史验证。本轮 BGM 自动化见 [frontend-bgm](../../tests/host/frontend-bgm.test.ts)、[bgm-playback](../../tests/host/bgm-playback.test.ts)和[舞台桥权限](../../tests/host/stage-controls.test.ts)，覆盖真实 Cordis 示例装载、HTTP 字节返回、授权拒绝、候选失效、插件清理、阅读游标同步、同曲不重启、淡出、静音竞态与过期结果丢弃。复现界面使用[无模型预览](../../tests/experiments/bgm-plugin-preview.ts)，不读取已有存档。

未调用真实语音供应商或角色模型，未验收正式配乐听感、长时间内存表现、Tauri WebView、Live2D 或便携发行包。浏览器结果与运行命令见[制作指南的验证范围](guides/host-plugin-authoring.md#验证范围)。
