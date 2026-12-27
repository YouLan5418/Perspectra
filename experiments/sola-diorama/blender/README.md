# 第二索拉箱庭 · Blender 母版

在 `experiments/sola-diorama/` 下运行下列 PowerShell 命令。脚本使用 Blender 自带的 Python 和 glTF 导出器。建筑脚本通过 `PATH` 调用 `node` 读取[场景坐标表](../src/world/zones.js)。室内还会执行本项目的[箱庭建模函数](../src/world/interiors.js)，请先在实验目录安装 `package.json` 中的 `three` 与 `esbuild`。本机已用 Blender 5.3.1 与 Node 24 验证，其他机器请按实际安装位置修改命令。

```powershell
$blender = 'D:\Blender\blender.exe'
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
& $blender -b --factory-startup --python-exit-code 1 -P blender/generate_tuanzi_template.py -- --character rover-m --out ./out/tuanzi --save-blend --export-glb
& $blender -b --factory-startup --python-exit-code 1 -P blender/generate_building_template.py -- --target bldg_home --out ./out/buildings --save-blend --export-glb
& $blender -b --factory-startup --python-exit-code 1 -P blender/generate_building_template.py -- --target interior_shop --out ./out/shop --save-blend --export-glb --chrome $chrome
& $blender -b --factory-startup --python-exit-code 1 -P blender/generate_building_template.py -- --target interiors --out ./out/interiors --save-blend --export-glb --chrome $chrome
& $blender -b --factory-startup --python-exit-code 1 -P blender/generate_building_template.py -- --target all --out ./out/templates --save-blend --export-glb
```

- 团子使用 [角色表](../assets/roster.json) 中的角色 ID，`--character all` 批量生成。
- 建筑使用 [资源清单](../assets/manifest.json) 中的槽位名。把 `--target bldg_home` 改为 `--target all` 可在一个输出目录中生成 16 个室外地标与 8 个室内母版，含 `prop_road`。两类信标另有独立槽位。
- `--save-blend` 与 `--export-glb` 可以单独使用。省略两项只在当前会话生成场景。输出同名文件会覆盖旧版，批量操作建议使用新的输出目录。
- 室外母版提供地基、占地、入口和基础色板。开放场地逐个放置支撑物。巴士站的 `TerrainShelter` 只标位置，候车亭由地形绘制。终点站按两排阻挡框布置 12 根立柱。
- `--target interiors` 只生成下表的 8 个室内。脚本展开 Three.js 实例，把变换烘入家具挂点下的网格，保留剖面、真实窗洞、断面收边、家具细部、法线、UV 和玻璃透明度。省略 `--chrome` 时通过 Node 生成同一几何，图案面使用底色色块。
- `--chrome` 指定本机 Chrome 程序路径，将窗景、地板木纹、桌面单据、板书、标签等程序绘制的静态贴图打包进文件。离线打包用临时目录和独立浏览器配置，无需启动服务器。中文字体取自运行机器，推荐安装微软雅黑和楷体。
- 批量输出的每份文件都有单独的场景。Blender 在工程内全局管理物体名称，脚本写出当前文件后才给旧场景的同名挂点加前缀。需要继续精修时，打开相应的独立 `.blend`。脚本用 `bpy.data.libraries.write` 只保存当前场景及其依赖。Blender 5.3.1 读入时可能打印 `Library file, loading empty scene`，可在大纲视图核对与槽位同名的场景和模型根节点。

## 槽位与审图重点

| 区域 | 目标槽位 | 重点 |
| --- | --- | --- |
| 学院 | `bldg_plaza`、`bldg_teaching`、`bldg_science`、`bldg_class` | 广场中枢两侧留通道，钟面、观测穹顶、书本徽记在斜俯视下仍能辨认 |
| 学院 | `bldg_outreach`、`bldg_club`、`bldg_shop`、`bldg_field` | 保留联络中心塔尖、社团斜顶与商店招牌，操场球门落在两侧窄框内 |
| 海滨小镇 | `bldg_restaurant`、`bldg_rehearsal`、`bldg_home`、`bldg_museum` | 区分红瓦餐厅、贝壳礼堂、白栅栏住宅与铜绿博物馆 |
| 海滨小镇 | `bldg_gate`、`bldg_stop`、`prop_road` | 紫藤下、太阳伞旁、长椅与栏杆之间都要留出通路 |
| 终点站 | `bldg_station` | 车体落在轨道框内，闸机靠侧边，通往大桥的站台中心保持通畅 |
| 室内 | `interior_home`、`interior_restaurant`、`interior_rehearsal`、`interior_class` | 共 15 个互动点。重点看沙发、火锅桌、三角钢琴和三排课桌 |
| 室内 | `interior_council`、`interior_club`、`interior_shop`、`interior_museum` | 共 14 个互动点。理事会室从教学楼进入，博物馆保留挑高书墙 |

地图素材中 `place-museum.webp` 对应理科楼，`place-town-museum.png` 对应小镇博物馆。

## 八间剖面与原图对照

本机只读参考根目录为 `D:\DeepSeek Harness\Wuwa-3.8-SolarSchool\Full-Archive\555me\UI\UIResources\`。下表的 `Bg/` 和 `CG/` 位于 `Common/Image/BgCgBig/Activity/Activity38/SolarSchool/`，文件名统一加前缀 `T_SolarSchool_` 与扩展名 `.png`。例如 `CG/217_a` 对应 `CG/T_SolarSchool_217_a.png`。行为图集按 `UiActivity/Spine/Activity38/SolarSchoolBehavior/BehaviorAnimation_{动作}_F/Textures/BehaviorAnimation_{动作}_F.png` 定位。商店另参照 `UiActivity/Image/Activity38/SolarSchool/IconForum/T_IconSolarSchoolForum4002.png`。

| 槽位与空物体 | 原图 | 高精替换时先核对的细节 |
| --- | --- | --- |
| `interior_shop`　`counter`、`bread`、`drinks` | `MindShop`、`CG/109_a`、论坛图 4002 | 图集左下是灰粉墙、街窗和热柜，右侧长柜旋转了 90°。按顾客视角从左往右摆猫罐、收银机、三罐红饮料与黄色零食盒。屏幕朝店员侧，纸箱藏在下层。两层零食罐和热柜归后墙，面包架与冰柜开面朝中间过道。 |
| `interior_rehearsal`　`piano`、`stand`、`drums`、`case` | `AssistDirection`、`CG/217_a`、`CG/106` | 参考左下剖面和分离的交叉撑谱架。琴盖绕长边掀起，支杆顶住盖底，琴键、踏板朝琴凳。弓与立式大提琴靠右后墙，留出鼓前站位。 |
| `interior_home`　`sofa`、`table`、`shelf`、`desk` | `Bg/MainBg002A`、`Bg/MainBg002B` | 对比日暮色温和窗帘透光。保留浅沙发、蓝黄抱枕、下垂格毯、双杯票根、相框和落地灯。 |
| `interior_restaurant`　`counter`、`hotpot`、`booth` | `Bg/bg_12_1`、`Bg/bg_12_2`、`CG/222`、`CG/222_a`、`CG/222_2`、`CG/222_5_a` | 木色双侧储物格和运河窗景围合餐台。近景核对双拼锅、铜烟囱、碗筷与四人卡座，花瓣灯不遮住锅面。当前归档未找到 `CG/222_1`，聚餐细节参照所列同组画面。 |
| `interior_class`　`board`、`left-desks`、`right-desks`、`plants` | `Bg/MainBg001A`、`Bg/MainBg001B` | 窗侧与走廊侧各三排双列课桌，课表、黑板、粉笔槽、幼苗记录分别可辨。中央过道与讲台前保留空地。 |
| `interior_council`　`desk`、`chess`、`coffee`、`files` | `Bg/bg_18_1`、`CG/223_a` | 转角玻璃窗和百叶下摆隔板桌、黄椅。茶歇桌保留残局、两层点心与杯壶，手冲台留滤杯、玻璃壶和细嘴壶。档案标签朝站位。 |
| `interior_club`　`board`、`table`、`boxes` | `DirectWork`、`CG/108` | 取竖纹墙、樱花窗、长桌协作布局、黑黄工具牌和粉色纸卷，保留招新海报、裁纸垫、半成品旗、彩笔与“轻放”纸箱。 |
| `interior_museum`　`model`、`photos`、`history`、`rail` | `Bg/bg_3_1` | 参考画面为挑高书库，取双层书墙、回廊、格窗、橙色窗座和绿植。沙盘运河、学院钟楼、列车、老照片、校徽和蓝印车票按本项目互动描述设计。 |

### 在 Blender 中替换单件家具

1. 打开对应的独立 `.blend`，保留槽位根节点、`Cutaway`、`DoorAnchor` 和表中各家具空物体。用相机视图先记下原轮廓，再在正视图或侧视图用 **Shift+A → 图像 → 参考** 加载原图。图集里家具、背景和动作分开摆放，先辨认方向，再对齐窗框分格、台高与地平线。参考图放在单独集合，交付前移除。原图无需进入模型包。
2. 一组内按颜色、玻璃或贴图合并网格。先复制备份，再在编辑模式悬停目标零件，按 **L** 选择连通部分、**P → 选中项** 分离。需要完整替换时，直接在同名空物体下新建网格并保持局部原点。调整子网格后应用旋转和缩放，保留空物体的位置。用 Blender 的俯视图和物体自定义属性检查每个零件的边界，扶手、抽屉把手、外倾椅背也要落在框内。
3. 对照日暮两幅图调整基础色与玻璃透光。粉笔字、练习注记、招新海报和展签是此模型自绘的装饰内容，可编辑贴图替换。不要把晴天投影或灯晕烘在地板上。程序模型根据窗格和家具轮廓生成晴日、暮色两套投影，雨天淡出直射光，灯晕随天气调节。GLB 整屋替换保留公共场景照明和出口箭头，程序模型的局部投影、窗光、灯晕不会跟随导出。
4. 只选中槽位根节点及其后代，导出 GLB 时开启 **Selected Objects** 和 **+Y Up**，保留空物体、UV、法线和材质，排除参考图、预览相机和灯光。按下文拖放热换后检查入口、所有互动站位、贴图方向与玻璃排序，恢复默认模型再对照一次。

## 坐标与节点

1 米对应 1 个 Three.js 单位。Blender 使用 Z 向上、正面朝 −Y。导出 glTF 时启用 **+Y Up**，Three.js 中为 +Y 向上、+Z 朝前，+X 朝右。模型保持原点居中、缩放为 1，由预览程序摆放世界坐标。请勿再补一次 90° 旋转。

| 节点 | 用途 |
| --- | --- |
| `Face` | 团子正面的表情网格，保留独立材质与 UV |
| `HeadTopSocket` | 团子最高点的空物体，供头顶提示定位 |
| `DoorAnchor` | 建筑入口的可站立点，或室内出口中心。室内在 Blender 中为 (0, −4.9, 0) |
| `Cutaway` | 剖面底座、后墙、左墙、窗景、壁架与固定陈设，原点在室内地面中心 |

团子原点放在底部中心，建筑原点放在占地中心的地面高度。室内为 16 × 11 米，打开前墙和右墙。导出时包含空物体，节点名称区分大小写，检查是否出现 `.001` 后缀。

模型根节点有 `slotId`、`glbUrl` 和 `footprint` 供 Blender 内核对。室内根节点的 `boundsXZ` 依次为左、右、后、前界，当前为 (−7.4, 7.4, −4.8, 4.8)，`spawnXZ` 为 (0, 3.7)。家具按互动点 ID 分组，空物体的 `footprint` 是宽度与进深，`aimXZ` 是 Three.js 中的可站立目标。以空物体为中心，子网格的本地 X、Y 绝对值应分别不大于宽度、进深的一半。出口中心比前界多 0.1 米，走到门内侧即可。把场景内的坐标转为 Blender 局部坐标时，先减去地标中心，再将平面坐标 `(x, z)` 写成 `(x, −z)`。保留门口和站位到出口的通道。碰撞、传送与互动仍以场景坐标表为准，移动美术模型不会同步移动这些坐标。

## 28° 透视与水彩材质

- 每份建筑母版含一台透视相机、一盏主光和一盏补光，画幅为 1600 × 1000。相机按**垂直视场角 28°** 设置，传感器纵向适配，高度 24 毫米，焦距约 48.1 毫米。初始方位角 23°、俯角 35.5°。先从相机视图检查正门、屋顶和剖面，再把俯角调到 45° 与接近垂直，核对路线和遮挡。构图过紧时沿视线拉远相机，保持视场角。
- 室内母版默认用 Cycles 预览晴日。餐厅和理事会室的主光从后窗进入，其余房间从左窗进入。`WindowView` 是窗洞外的景片，向相机显示图案，关闭阴影可见性。替换为新景片时请保留这项设置，让窗棂能在地面投影。用 `--chrome` 导出的窗景贴图还会为材质提供少量自发光。想对照暮色时可在 Blender 转动 `Preview-WarmKey`，降低太阳高度角并把光色调暖。
- 材质使用场景色板，sRGB 转为线性颜色后写入 Principled BSDF，粗糙度 0.86、金属度 0。檐口、窗框和台面有轻微倒角。上色时用大面积暖白和低饱和底色，屋面用同色系深浅两层，局部保留铜绿、靛蓝、珊瑚红。纸纹、淡色水痕和檐下遮蔽适合烘焙进 Base Color，玻璃优先使用带倒影的浅蓝色面。
- [资源加载器](../src/core/asset-loader.js) 按清单将建筑材质转换为 Lambert。Blender 程序节点、粗糙度和镜面高光在运行页不会原样呈现。把重要纹理烘焙到 UV，避免同深度叠面。相机与预览灯保存在 `.blend` 中，脚本导出 GLB 时排除两者。
- 站台、道路和地砖等大面积平面要检查远近两个视角。标线尽量画在同一张底图上，确需独立的贴花时沿法线留出间隙。窗光、灯束等透明层按需要拆开，避免同一位置堆叠多层玻璃。

## 建议预算与替换

按低视角、多模型同屏预览估算，单只团子建议 5 千至 1.5 万三角面，单栋建筑 1 万至 3 万，整间室内 3 万至 6 万。小物优先共用 512² 贴图，团子和建筑优先使用 1024² 图集，室内主图集可用 2048²。尽量合并同材质网格，把纹理嵌进单个 GLB。

1. **临时预览**　在预览页选中目标槽位，把对应的 `.glb` 拖入页面。共用同一槽位的实例会一起更新。检查正面、脚底、门前落点和镜头遮挡。拖放只影响当前会话。切换一次分区与全镇总览，确认远景颜色和门前落点，再恢复默认模型，检查家具互动与入口是否仍然可用。
2. **固定使用**　按资源清单的 `glbUrl` 放置文件。例如 `assets/models/tuanzi/rover-m.glb`、`assets/models/buildings/bldg_home.glb`、`assets/models/interiors/interior_home.glb`。道路与信标使用 `assets/models/props/`。通过 HTTP 预览时刷新页面加载，直接打开本地 HTML 可用拖放方式。
