# Perspectra V2 世界与运行时架构规格

**状态：M1–M4 已全部合入 `feat/v2-world-architecture`。** 2027-01-02 基于 `refactor/static-activity-tools`（`5a2c4adb`）基线分叉至 `feat/v2-world-architecture`，并结合 Minecraft / 星露谷两项隔离接入实验与多轮架构评审收敛定稿。现行代码行为仍以[当前架构文档](architecture/README.md)和[功能源码导航](../../FEATURE_MAP.md)为准；M1–M4 全程保持 P0 公开导出契约不变。

与 `refactor/static-activity-tools` 静态工具与 `CharacterLoop` 改造的配合关系：前置基线已完成静态工具声明（`ToolCatalog` + `ChoiceSequence`）、`FrozenContext` S0–S4 分段与 `unchangedScene` 前缀复用及单调 `CharacterTurn`；本规格收敛**权威世界模型、行动结算管线、感知投影、可演进存档与外部游戏接入**，二者在 `TurnProposal`、`CharacterTurn`、只读 `readStep` 与 `FrozenContext` 缓存边界上直接衔接，不互相重叠。

---

## 1. 设计目标与贯穿场景

Perspectra 当前已经具备高水准的认知隔离、权威事件日志、长期记忆与故事线分叉能力，但“世界本体”仍停留在**编译期冻结的静态实体与平铺房间 + `public/character` 标量状态 + 单一包哈希锁死存档**。这使复杂原生 RPG / SLG 难以表达空间纵深、物件属性与动态生长，也让 Minecraft、星露谷等外部复杂游戏难以自然融入原生认知边界。

V2 不在旧壳上叠补丁，而是以**“保留既有功能可运行，对内部架构彻底收口”**为原则，确立一条核心架构宪章：

> **一条权威事件流、一套对象与组件事实、一套效果提交规则、多种领域行为、按主体隔离的读取视图。**

冻结与放开的根本界线变更为：
- **永远冻结历史与安全边界**：已提交事件哈希链、每次行动生效的规则修订、读写授权边界、受信任前端的内容摘要授权。
- **放开未来世界演进**：运行包组合修订与冷升级、模板化动态对象、嵌套容器、对象与地点组件、有限空间拓扑。

### 贯穿验收场景（验证全链路闭环）

> 一份旧存档的房间里原本只有一只上锁的柜子。作者升级世界包，新增“透明木盒”模板、“信件封装状态”组件与开锁规则，旧档通过冷升级加载新修订。玩家用钥匙打开柜子；同行 NPC 看到柜中的透明木盒后，通过不消耗行动回合的只读 `readStep` 展开盒内可见物，读到盒子里有一封完好的信，但无法隔着未打开的盒盖直接取信。随后外部游戏确认送达一份礼物，经模板规则幂等生成对应对象，重复回执不会造出第二份。最后玩家回到升级前的故事节点分叉，该分支仍只按旧修订解释，只看得到原来的柜子。

---

## 2. 总体架构与分层关系

```mermaid
flowchart TB
    subgraph Peripheral["外围交付与生态层"]
        Launcher["Launcher & 故事线管理"]
        Studio["Studio 工作台 & Worldpack CLI"]
        Frontend["默认舞台 / 自定义前端"]
        External["外部游戏桥接 (MC / 星露谷 / Unity / Godot)"]
    end

    subgraph Mind["认知与模型层 (packages/providers & memory-core)"]
        Loop["CharacterLoop & 调度策略"]
        Context["FrozenContext & 分段缓存"]
        LLM["多协议 LLM / 工具提案"]
        Memory["长期记忆 (Ollama / E5)"]
    end

    subgraph Host["Host 装配与领域裁定层 (apps/host & plugins)"]
        Composer["Cordis 装配 & 修订冷升级编排"]
        Gameplay["领域玩法裁定 (操作 / 锁 / 配方 / 活动 / RPG / TRPG / Cards)"]
        V5Adapter["worldpack/v5 运行时兼容适配层"]
        ViewAdapter["PlayerView / 调试 / Carrier / HTTP 投影"]
    end

    subgraph Core["V2 Core 权威内核 (packages/core)"]
        WorldFact["权威对象与组件索引 (World / Zone / Actor / Object)"]
        StateMachine["独立领域状态 (Scene / Activity 实例 / Cognition)"]
        Perception["权威感知与授权投影 (可见 / 可达 / 保管 / readStep)"]
        Pipeline["统一结算与写权校验 (6 类领域效果)"]
        Store["SQLite 短事务 / 写租约 / 多修订事件流 / 分支分叉"]
    end

    Launcher --> Composer
    Studio --> Composer
    Frontend <--> ViewAdapter
    External <--> Composer

    Composer --> Gameplay
    V5Adapter --> Gameplay
    Gameplay -->|"类型化领域效果 (Effect)"| Pipeline
    Pipeline --> WorldFact
    Pipeline --> StateMachine
    Pipeline --> Store

    WorldFact --> Perception
    StateMachine --> Perception
    Store --> WorldFact

    Perception -->|"授权视图 / readStep 物理观察"| Host
    Perception -->|"authorizedSources"| Memory
    Host -->|"授权上下文 + 候选菜单"| Context
    Memory --> Context
    Context --> LLM
    LLM -->|"表达 / readStep / 行动提案"| Loop
    Loop -->|"准入与裁定请求"| Gameplay
    Perception --> ViewAdapter
```

依赖方向继续严格遵守 [scripts/check-host-boundaries.mjs](../../scripts/check-host-boundaries.mjs)：
- `packages/sdk` 只含契约与类型，不依赖实现；
- `packages/core` 不导入 `apps/host`、`packages/providers`、`packages/plugins` 或任何具体玩法；
- `packages/providers` 与 `packages/plugins` 通过 SDK 契约协作；
- 世界包作者脚本不接触 `@perspectra/sdk` 或 Cordis。

---

## 3. 新的 Core 负责什么（与明确不负责什么）

V2 的 Core 收口为**客观世界事实、空间/容器物理法则、统一效果结算、授权感知查询与不可变历史存储**的唯一权威。

### 3.1 权威对象与组件事实（替代原静态 `manifest` 扫描）

Core 从精确分支事件前缀增量折叠出 4 类客观世界节点（沿用 [event-read-scope.ts](../../packages/core/src/store/event-read-scope.ts) 不可变前缀缓存，消除当前 `world-view.ts` 与 `activity-runtime.ts` 的 `O(N×H)` 逐实体回放）：

| 节点类型 | Core 维护的权威事实 | 明确排除（绝不放进 Core 对象图） |
| --- | --- | --- |
| `World` | 永久 `worldId`、逻辑时间、全局组件结构索引 | 各玩法插件的私有运行时缓存 |
| `Zone` | 地点存活、层级归属、已声明出口、空间组件索引 | 寻路算法、连续 3D 物理引擎、具体地图玩法 |
| `Actor` | 角色身份、所在 `Zone`、生命周期状态、直接持有关系 | 主观信念、情绪、目标、习惯、长期记忆 |
| `Object` | 实例 ID、不可变 `templateId`、外观 `kind`、父节点 `parent`、容器访问几何 `{ open, transparent }`、存活/墓碑、对象组件索引 | 自动派生自主角色大脑 |

**物理结构硬不变量（全部由 Core 在提交前强制校验）：**
1. **统一父指针与树约束**：每个存活 `Object` 恰有一个直接父节点 `parent: { kind: 'location' | 'character' | 'entity', id }`（首版不引入 `slot`，避免过早耦合装备排他与容量竞态）；严禁自引用、成环、悬空引用与超过最大嵌套深度（默认实验值 4 层）。
2. **容器移动 = 子树随行**：只提交根对象父指针变更，不向子对象生成冗余转移事件。
3. **几何属性归容器自身**：`open` 与 `transparent`（首版可先静态绑定于模板）归容器实体本身，**“锁、钥匙、撬锁、破坏”全部留在 Gameplay**；Core 通过**效果写权校验**保证只有声明过写权的模块能合法改变指定容器的 `open`。
4. **模板身份与外观解耦**：`templateId` 创建后不可变，不复用可被修改的外观 `kind` 来决定交互资格或权限。
5. **墓碑与空容器销毁**：销毁实体写入墓碑且 ID 永不复用；普通销毁只允许空容器，禁止默认静默级联销毁。
6. **对象组件（结构归 Core，内容归 Gameplay）**：对象与地点组件采用显式带对象类型的稀疏地址（不混入旧 `character` 裸键字典）。Core 校验对象存活、模板适用性、写入模块所有权、揭示接收者合法性，以及与同批物理移动/销毁无冲突；组件 Schema、数值范围与业务含义留在 Gameplay。

### 3.2 明确与对象图分离的 3 类独立语义

为防止“大一统对象图”退化成语义混乱的通用图数据库，以下三类事实**继续保留独立一等语义**，通过 ID 引用物理对象并共享同一提交管线：
- **Scene（场景）**：维护成员、活跃/关闭生命周期与可见性覆盖（[scene-decision.ts](../../packages/core/src/application/scene-decision.ts)），不与空间层级混为一谈。
- **Activity（活动实例）**：保留独立实例 ID、修订号、阶段、轮次、`public / private / internal` 分区与父子暂停/恢复关系（[activity.ts](../../packages/sdk/src/contracts/activity.ts)）。空间嵌套不承担活动生命周期。
- **Cognition（主观认知）**：角色的主张、目标、关系态度、情绪、反思与习惯必须允许与客观物理事实**同时存在且互相矛盾**，严禁通用对象查询遍历到角色大脑（[character-view.ts](../../packages/core/src/store/character-view.ts)、[mind-policy.ts](../../packages/core/src/application/mind-policy.ts)）。

### 3.3 统一结算与效果提交管线

取代当前分散在 [immediate-action.ts](../../packages/core/src/application/immediate-action.ts)、[character-action-effects.ts](../../packages/core/src/application/character-action-effects.ts)、[round-coordinator.ts](../../packages/core/src/application/round-coordinator.ts) 与 [world-round-execution.ts](../../packages/core/src/application/world-round-execution.ts) 的多套重复物理校验与观察拼装。

放弃无约束的“全能图补丁”，Core 唯一结算口只接收 6 种受限类型化领域效果：

```ts
type DomainEffect =
  | ObjectEffect        // create / reparent / setAccess / setKind / remove
  | ComponentEffect     // update / reveal（带显式对象作用域与写权来源）
  | MovementEffect      // character move（含出口与场景联动）
  | ActivityEffect      // activity lifecycle / step / settlement
  | ExpressionEffect    // character speech / publication
  | ObservationProposal // 受权观察提议（最终受众由 Core 裁定）
```

每笔效果由执行器绑定真实来源模块（作者脚本不能伪造来源），在**精确中间候选状态**上按顺序校验（例如同一操作内“开箱 → 取物 → 关箱”逐步验证），统一生成场景迁移、逐主体观察、Outbox 投递与认知任务，再通过 SQLite 短事务与写租约原子落盘。

同时先拆掉现行代码里对 `status.updated` 的两处历史隐式依赖：
- [external-action-ledger.ts](../../packages/core/src/store/external-action-ledger.ts#L275-L323) 的外部入账确认归还给正式事件 `external-action.recorded`（读取端兼容旧档 `status.updated` 印章）；
- [world-runtime.ts](../../apps/host/src/runtime/world-runtime.ts#L1948-L1981) 用空状态变化标记复合玩家回合的逻辑归还给正式事件 `player-turn.recorded`（读取端兼容旧档 `status.updated` 回合标记）。

### 3.4 权威感知内核（四分查询 + 只读 `readStep`）

Core 将原先分散在多处且语义微妙不一致的判断（[item-effects.ts](../../packages/core/src/application/item-effects.ts)、[character-visible-items.ts](../../packages/core/src/application/character-visible-items.ts)、[frozen-interactions.ts](../../packages/core/src/kernel/frozen-interactions.ts)）统一为 4 个独立查询：

| 查询 | 含义 | 关键区别示例 |
| --- | --- | --- |
| **直接归属** | 直接父节点是谁（旧 `holderId` 保持此语义） | 背包里的钥匙直接归属背包，**不**自动视作被主人直接持有 |
| **有效归属与有效地点** | 沿父链追溯到根 `Actor` 与 `Zone` | 主人背着关闭的背包，钥匙有效保管归主人、有效地点随主人移动 |
| **当前可见（Visible）** | 处于同场景/自身持有，且所有祖先容器均开启或透明 | 透明锁柜里的钥匙可见；关闭不透明箱里的钥匙不可见 |
| **物理可达（Reachable）** | 当前可见且所有祖先容器均开启，并符合交互授权 | 透明锁柜里的钥匙可见但**不可达**；他人随身物默认不可达 |

- **历史认知降级**：当对象因祖先关箱或离开视野而失去当前可见性时，**立刻降级为“上次所见”**（保存当时的授权快照，不回查最新状态），绝不在失权后再借隐藏变更翻转 `current` 充当侧信道信号。
- **Core 受控只读 `readStep`**：提供物理观察查询，只接受角色当前可见的对象引用，返回受限深度的容器内可见项或已获知组件详情，绑定角色、分支与前缀，不伪造 `observation.upsert`。

### 3.5 多修订事件流与分支存储

- 永久 `worldId` 与 `genesisHash` 与运行包内容解耦；
- [world-schema.ts](../../packages/core/src/store/world-schema.ts#L87-L101) 的 `world_manifests` 保存多个不可变运行清单，由创世记录和分支前缀内的 `pack.upgraded` 事件决定任意 `seq` 时刻的生效修订；
- Core 提供专用短事务升级入口（严格校验旧修订、目标修订、迁移计划与头序号；首次从旧清单升级由 Core 专用转换规则承接，绝不给普通提交开后门）；
- 分叉在 `forkSeq` 精确继承当时生效修订；父分支后续升级不影响既有子分支。

---

## 4. 新的 Host 负责什么（以及要删掉哪些历史债）

V2 的 Host（`apps/host`）退回它本来最干净的定位：**进程与插件装配层、领域玩法裁定层、调度编排层、端侧投影层**，不再充当第二套世界状态数据库。

### 4.1 四项核心职责

1. **装配、Mod 组合与冷升级编排**
   - 托管 Cordis 插件生命周期与服务槽位；
   - 启动前将作者选定的基础包与多个玩法 Mod / 扩展包做**确定性组合编译**（检查 ID 冲突、写权冲突、模板引用与数据兼容），产出**唯一一份不可变运行清单**交给 Core（运行时不动态遍历多份 Mod 算优先级覆盖）；
   - 维护按内容哈希索引的**本地修订资源库**，编排冷升级（排空在途输入/模型/回执 → 预检兼容 → 调用 Core 升级事务 → 重建运行缓存）。
2. **领域玩法裁定与内容校验**
   - 运行操作（`OperationDefinition`）、活动规则、锁/钥匙/耐久/配方/经济/战斗等玩法逻辑；
   - 校验组件值的 Schema、数值边界、业务合并与揭示条件；
   - 只产出类型化的 `DomainEffect` 草案交给 Core 统一校验与提交，**不再自己另做一套物理真相缓存或跳过 Core 直接判裁**。
3. **运行调度、外部游戏接入与兼容性**
   - 编排玩家输入、自主机会、到期领域结算（如作物/日程按经过时间结算，不盲目泛化 `CausalLOD`）；
   - 托管外部能力 / Reality Bridge 连接、账本对账与协同检查点停写排空；
   - 提供 **`worldpack/v5` 运行时兼容适配层**（把旧 `scripts/status.js`、旧活动脚本、旧交互目录的运行钩子适配进新管线，保证现有包和官方玩法全部照常运行）。
4. **投影与对外端点**
   - 将 Core 的主体授权视图转化为浏览器 `PlayerView`、SSE 补丁、Carrier 视图与只读创作者调试视图；
   - 保留作者明确选择给玩家的 `playerTruth`（严格隔离在角色上下文之外）。

### 4.2 V2 明确要砍掉/合并的 Host 历史债

- 删除 [world-adapters.ts](../../apps/host/src/runtime/world-adapters.ts#L47-L70) 中层层包裹 Rulebook 的路由和 Legacy/Native 双算再合并可知状态的逻辑；
- 删除 [gameplay-runtime.ts](../../apps/host/src/gameplay/gameplay-runtime.ts#L197-L213) 按模块反复过滤、复制全量状态历史数组的热路径；
- 合并分散在 Host `gameplay-runtime.ts` 与 Core 多处的物理候选校验和观察组装；
- 保留 `FrozenInteractionWorld` 的定义解析与裁定核心，移除它独立承担的重复调度与提交编排。

---

## 5. Core、Host 与 LLM（Providers / Memory / CharacterLoop）的三方关系

三者形成严格的**单向控制闭环**，每层只碰自己该碰的边界：

```mermaid
sequenceDiagram
    participant C as V2 Core (事实与感知)
    participant H as Host (装配与裁定)
    participant M as Memory (长期记忆)
    participant P as Providers / LLM (角色大脑)

    Note over H: 调度器决定给某角色一次机会
    H->>C: 请求该角色授权视角 (浅层环境概要 + 已知组件 + 场景状态)
    H->>M: 基于 authorizedSources 召回相关长期经历
    H->>H: 玩法层计算当前合法候选菜单 (Offer)
    H->>P: 组装分段上下文 (FrozenContext) + 稳定工具签名
    P-->>H: 选项 A：调用只读 readStep (如展开已开箱子 / 查组件详情 / 回忆)
    H->>C: 校验当前可见性与前缀，返回受限一页只读结果
    H->>H: 下一步 prepare() 重算可执行菜单 (刚看见的物品获得 choice)
    H->>P: 续步调用模型 (不消耗 perform 次数，计入模型调用预算)
    P-->>H: 选项 B：自由表达 + 提出行动提案 (TurnProposal)
    H->>H: 玩法规则裁定提案 -> 生成类型化 DomainEffect 草案
    H->>C: 顺序复核写权、父链无环、遮挡可达与前缀 -> SQLite 原子提交
    C-->>H: 返回已提交事件与逐主体授权观察
    H-->>C: 投递 Session Outbox -> 更新各角色 authorizedSources
```

### 四个必须守死的协同规则

1. **模型只提议，永远不写事实**：LLM 只能输出自由表达、只读 `readStep` 查询或行动提案；任何对象创建、容器开合、移动或组件变化都必须经过 Host 玩法裁定 + Core 物理与写权终审。
2. **两级增量缓存，防止 Prompt Cache 雪崩**：
   - 第一级（Core 世界索引）：按不可变事件前缀增量更新对象父子与组件索引；
   - 第二级（主体投影缓存）：按观察者位置、祖先容器链、相关组件与观察撤销记录局部失效——**远方农田成长一次，城镇里所有 NPC 的 Prompt Cache 保持命中，绝不集体失效**。
3. **动态世界绝不污染静态工具契约**：
   - 动态实体 ID、容器内物品列表和易变组件值**禁止**写入静态工具定义（保持 S0 工具名与参数 Schema 稳定，动态目标通过 S4 `ChoiceSequence` 编号绑定，避免触发 Prompt Cache 重建）；
   - 默认上下文只放浅层环境概要与近期显著变化，并为动态物品/菜单设定独立预算；超出软上限时**先裁剪物品列表，再考虑历史经历**，避免几百件物品挤掉角色长期记忆。
4. **`readStep` 与 `perform` 严格划线**：
   - **走 `readStep`（不耗行动回合）**：展开已打开箱子里的可见物、查看透明未开箱子里的可见物（可看不可拿）、查看已获知组件的详细值、以及既有历史回忆 `recall`。续步前 Core 必须复核容器未被他人关闭。
   - **走 `perform`（受控行动）**：开箱、开锁、翻找、鉴定、拿取、移动、或任何获取新增授权信息的行为。

### 5.1 与 `refactor/static-activity-tools` 基线的 3 条衔接契约

1. **物理只读 `readStep` 授权放行（[character-turn.ts](../../packages/core/src/application/character-turn.ts)）**：M2 引入容器展开/组件检视 `readStep` 时，对 Core 受控物理观察查询以“当前精确前缀 + 物理可见性证明”作为合法授权依据，不强行伪造历史 `observation.upsert`。
2. **`unchangedScene` 前缀等价判定（[frozen.ts](../../packages/providers/src/contexts/frozen.ts)）**：M2 引入容器开合与对象/地点组件后，`unchangedScene` 签名必须包含局部主体物理投影（观察者位置、可见祖先容器开闭、可见对象与已获知组件变更），防止箱子开闭后误复用旧前缀。
3. **`readStep` 续步仅刷新 S4 编号绑定**：展开容器看到新物体后，下一轮 `prepare()` 刷新 S4 `ChoiceSequence` 候选，S0 静态工具目录保持零变更。

---

## 6. 外围系统的相应变化

| 外围模块 | 核心变化 | 刻意不改 / 守住的边界 |
| --- | --- | --- |
| **World Pack & SDK** (`packages/world-pack`, `packages/sdk`) | 新增可选声明：实体模板（Archetype）、容器几何属性、带对象作用域的组件定义、有限出口、多包组合清单；新增 6 类效果与修订元数据契约。 | 旧 `worldpack/v5` 保持原编译哈希与语义；未启用新能力的旧包零变动；作者脚本仍不导入 SDK/Cordis。 |
| **Studio 工作台 & CLI** (`apps/launcher/src/creator`, `apps/host/src/editor`) | 状态中心（`state-hub`）与引用分析支持 `entity` / `location` 作用域；认知矩阵（`cognition-matrix`）支持容器遮挡可视化；新增模板、出口与冷升级预检 CLI；调试器展示对象祖先链历史与 NPC 未决外部账本。 | [managed/interactions.ts](../../apps/host/src/managed/interactions.ts) 旧托管脚本保持原字节指纹，不把旧作者工程误判成手写脚本。 |
| **Launcher & 故事线** (`apps/launcher/backend`, `apps/host/src/story-*`) | [core.ts](../../apps/launcher/backend/core.ts#L1410-L1429) 从“整包哈希相等”改为“按节点所需修订解析”；[story-nodes.ts](../../apps/host/src/story-nodes.ts) 与 [story-backup.ts](../../apps/host/src/story-backup.ts) 逐节点记录与校验修订；增加按内容哈希存储的本地修订库；升级后使旧尾轮候选失效。 | 不推翻现有实例/故事线 UI 与 SQLite 节点快照机制；[frontend-authorization.ts](../../apps/host/src/frontend-authorization.ts) 的受信任前端摘要安全锁**保持严格不变**（前端变动需重授权，默认退回沙箱）。 |
| **前端舞台与 `PlayerView`** (`packages/frontend`, `apps/host/src/runtime/gameplay-projection.ts`) | [player-view.ts](../../packages/frontend/src/player-view.ts) 扩展容器层级树、授权对象/地点组件与世界时钟投影；[status-playback.ts](../../packages/frontend/src/status-playback.ts) 状态保留键加入作用域类型防止与角色冲突；逐步提供数据驱动的背包/容器/地图热点通用组件。 | 全部授权裁剪必须在 Host 生成 `PlayerView` 之前完成，前端不拿全量真值自行隐藏。 |
| **官方玩法插件** (`packages/plugins`：RPG / TRPG / Cards) | M1–M2 先经适配层保持全部功能与回归常绿；随后可逐步迁到原生出口（替代 `rpg` 手写锁门 restriction）、原生容器与对象组件（替代装备/背包大 JSON）。 | 玩法规则永不下沉回 Core；不破坏现有牌桌隐私与受控骰子重放。 |
| **外部游戏桥接** (Minecraft / 星露谷 / Unity / Godot) | 补齐 4 项通用能力：① 绑定主体的私有观察+原子唤醒；② 账本按提供者声明的**冲突资源集**互斥隔离（移动与聊天并行，共享背包动作互斥）；③ 外部语义事件经包规则映射为受控模板对象/组件/移动（先补齐 `prepareReceiptPoint` 场景迁移与 `actorId` 绑定）；④ 停写排空式协同检查点。 | 绝不做外部全图镜像；绝不把外部游戏与本地 SQLite 当跨系统原子事务；未实现协同检查点的外部设备继续保持历史恢复禁用（[external-history.ts](../../apps/host/src/external-history.ts)）。 |

### 6.1 创作者渐进复杂度原则（简单作者零额外负担）

V2 新增的底层能力（容器、对象/地点组件、动态模板、出口图、多包组合）**全部为可选声明（Opt-in）**，由编译器与运行时在底层自动补全默认语义，绝不把内核抽象变成创作者的必填表单：

| 创作档位 | 典型作品 | 作者需要填什么 | 底层自动补全的默认行为 |
| --- | --- | --- | --- |
| **L0 纯对话 / Galgame** | 人物对话、恋爱剧情、短剧 | 角色、地点、开场白 | 无变量、无容器、无模板，房间默认全连通 |
| **L1 轻规则 / 日常互动（当前形态）** | 校园日常、轻调查、简单商店 | 沿用现有世界/角色变量、静态物品、日常操作与活动 | 自动映射到 `World` / `Actor` 组件与单层归属；现有 `worldpack/v5` 一字不改即可运行 |
| **L2 深场景 / 探索经营** | 藏匿搜证、带耐久装备、多房间锁门 | 仅为需要的个别物品勾选「作为容器」或添加属性，仅为需要的地点配置出口 | 其余未勾选物品与地点继续保持 L1 零配置语义 |
| **L3 复杂沙盒 / 外部联动** | 合成掉落、程序化地牢、多 Mod 叠装、MC/星露谷接入 | 声明实体模板（Archetype）、运行时创建规则、组合修订或外部映射 | 完整启用动态生命周期、组合修订与外部回执结算 |

- **Studio 界面铁律**：高级字段默认折叠、按需勾选（如物品编辑页默认只显示名称、外观与放置位置，展开「容器 / 属性」才出现进阶项），严禁把 ECS / 图论术语直接堆到普通作者首页。
- **对轻度作者的正向减负**：放开世界包哈希锁定（M3）后，轻度作者修改人设文案、补充活动或加一间新房时，不必再因为包哈希变化被迫丢弃旧试玩档重开。

---

## 7. 关键安全防线、初始护栏与明确不做清单

### 7.1 必须守住的 7 条认知隔离防线

1. **容器转移零子项泄露**：转移根容器不发子项转移事件；同步清理 [player-provisional.ts](../../packages/core/src/application/player-provisional.ts#L104-L133) 临时反应视图中的隐藏子项暴露。
2. **祖先失权即降级**：关闭祖先容器或离开现场后，原可见对象立即转入“上次所见”，不借隐藏修改翻转 `current` 传递侧信道信号。
3. **旧 `holds` 不递归**：[world-events.ts](../../apps/host/src/runtime/world-events.ts#L80-L95) 的持有见证继续仅限直接保管，防止塞进箱子的私密物把秘密世界事件送给收箱人。
4. **跨模块组件读写不越界**：跨模块引用对象组件只能读写当前操作已绑定的合法目标及行动者所在地点，禁止通配遍历全图。
5. **动态 ID 无指纹**：实例 ID 由 Core 基于创建源和局部序位确定性生成，不含秘密模板名、全局递增计数或隐藏角色名。
6. **授权裁剪先于数量裁剪**：隐藏物品绝不能通过排序、截断或计数影响公开菜单与展示数量。
7. **局部并发安全退回**：[scene-access.ts](../../packages/core/src/application/scene-access.ts) 遇到涉及祖先容器或共享对象组件的操作时，在未建立完整资源冲突证明前自动退回串行排序。

### 7.2 建议初始容量护栏（待实测基准校准）

| 资源维度 | 初始实验上限 | 说明 |
| --- | ---: | --- |
| 容器最大嵌套深度 | 4 层 | 保证父链解析为常数时间 |
| 单容器直接子项 | 64 | 防止单点展开撑爆投影 |
| 单次普通操作创建实体 | 8 | 另需限制单局累计创建与墓碑膨胀 |
| 首版总存活实体规模 | 512 | 与既有编译期上限同量级，后续按基准调优 |
| 单实体声明组件数 | 16 | 鼓励原子小键，限制单组件值与总字节 |
| 角色上下文默认展开物品 | 32 | 其余已授权项通过 `readStep` 按需查看 |
| 单次唤醒 `readStep` 上限 | 2 次 | 复用模型总调用预算，不突破硬限额 |

### 7.3 明确暂缓（本轮不做清单）

- 动态创建完整认知角色（先由预声明 + 生命周期登场覆盖，路人/怪物用带组件动态实体）；
- 运行时动态注册新的组件 Schema、交互定义或执行代码；
- 通用图数据库语义、任意深度容器、多父节点或默认非空级联销毁；
- 装备槽位 `slot` 物理排他模型；
- 运行时自由热插拔 / 隐式覆盖式 Mod；
- 泛化 `CausalLOD` 承担存在跨主体交互的离线世界推演；
- 外部游戏全图镜像、自动迁移历史旧档为新事件类型。

---

## 8. 演进式重构里程碑（Strangler Fig）

每一步遵循 **“旧入口继续运行 → 新实现并行只读比对（复用同一次骰子/外部/模型记录，不双跑）→ 分入口切换 → 删除旧代码”**，全程保持主干可玩与旧回归常绿。

| 里程碑 | 交付内容 | 切流与删旧验收标准 |
| --- | --- | --- |
| **M1：统一读取与结算底座** | 建立 Core 统一对象/组件索引、四分感知查询、统一 6 类效果验证与观察生成；拆出 `status.updated` 两处隐式依赖（不改旧包格式）。 | 新旧路径对相同输入产出等价事件、个人观察、拒绝与投递；现有全套回归（含 [immediate-observation-parity.test.ts](../../tests/host/immediate-observation-parity.test.ts)、[state-bindings.test.ts](../../tests/host/gameplay/state-bindings.test.ts)、[cards-privacy.test.ts](../../tests/host/cards-privacy.test.ts)、[frozen-context.test.ts](../../tests/host/frozen-context.test.ts)、[external-capability-crash.test.ts](../../tests/scenarios/external-capability-crash.test.ts)）全部通过；删除 `world-adapters` 冗余套壳与三套重复观察组装。 |
| **M2：可交互动态世界** | 上线模板化动态实体（`created`/`removed`）、嵌套容器树（`open/transparent` + 来源写权校验）、对象与地点组件、有限出口、Core 只读 `readStep` 按需检视；旧状态与活动完成接入。 | 跑通“柜子 → 透明盒 → 私密信件 → 转移/藏匿 → 动态生成与销毁”端到端回归与真实模型试玩；官方 RPG / TRPG / Cards 全部保持可运行；实测 100 / 500 实体冷热折叠与 Prompt Cache 命中基线。 |
| **M3：可演进存档与修订** | 落地永久 `worldId`、多包组合为不可变修订、本地修订资源库、`pack.upgraded` 冷升级、跨修订故事节点/分叉/分享与尾轮失效策略。 | 旧节点恢复原规则，新故事线无缝冷升级追加模板与组件，失败保留原档，旧尾轮候选不可误用；历史包与旧档重开零退化。 |
| **M4：原生到期结算与外部深度接入** | 上线按经过时间计算的领域到期结算；Reality Bridge 补齐绑定主体私有感知唤醒、冲突资源集互斥账本、模板化语义对象映射与停写排空式协同检查点。 | Minecraft 与星露谷实机验证动作、重复回执、断线重连与未知结果；仅支持协同检查点的外部设备开放故事节点恢复。 |
