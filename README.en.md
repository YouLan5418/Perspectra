# Perspectra

**Languages: [English](README.en.md) | [简体中文](README.md)**

**A character-centered, AI-native game engine.**

You share a persistent world with a cast of AI characters. Each character is played independently by a model, knows only what it has seen and heard, and decides for itself what to say and do. Who holds the keys, who walked into which room, and how tracked state changes are adjudicated and recorded by rules in code—not left for the model to remember. Creators author people, places, knowledge boundaries, rules, activities, and stages as a **World Pack v5** (or visually in the built-in **Perspectra Studio** workbench), bringing visual novel (Galgame) character interaction, RPG rules and exploration, and life-simulation (SLG) daily routines into one continuous semi-open world.

> **Let models play the characters, let the system maintain the world, let players participate in the game, and let creators define what is possible.**

[Product vision](docs/current/vision.en.md) · [Engine map](docs/current/engine-map.md) (Chinese) · [Quick start](#quick-start) · [Create your own world](#create-your-own-world) · [Docs index](docs/README.en.md) · [Feature map](FEATURE_MAP.md) (Chinese)

Core capabilities, the full-pack authoring workbench, and the composable plugin architecture are largely complete. The project is now in its **stabilization, refinement, and optimization stage (public beta)**—suitable for playtesting, world-pack authoring, plugin extension, and external integration experiments, though not yet recommended for large commercial deployments requiring long-term SLA. Previously named Cordis World; some code and historical docs still retain the old name.

---

## How is it different from ordinary AI roleplay?

Suppose the player asks in the living room, "Has anyone seen my keys?" A and B in the living room hear it; C in the kitchen does not—and C just slipped the keys into a pocket.

![One question, two ways: common AI roleplay puts everything into one shared chat log; Perspectra records facts in the world and gives each character only what it can see](docs/current/assets/readme/keys.en.svg)

In Perspectra, A may guess "on the table" and C may play dumb, but who actually holds the keys will not change just because someone misspoke or lied. Three core differences set it apart:

- **Knowledge isolation**: Each character perceives only the events, messages, and lore they are authorized to know; characters can misunderstand, conceal secrets, or be deceived.
- **Facts separate from narration**: The `World Event Log` is the single source of authoritative truth. Controlled state—item ownership, locations, variables, activity progress—is adjudicated by rules and committed atomically via short SQLite transactions, while dialogue, tone, expressions, and everyday narration remain free-form.
- **Character agency**: In a shared scene, a character addressed by name gets priority to respond and decides for themselves whether to speak, act, or stay silent. Schedulers, story pacing, and attention only supply opportunities or stimuli—never preset lines or strategies. Private habits are advisory by default; when [automatic execution](docs/current/guides/story-pacing.md) is explicitly enabled, only authorized revisions run, and automatic movement yields when a character just rerouted by choice or is addressed in person.

Each round flows through action proposal, rule adjudication, location-scoped delivery, and per-character decisions:

![What happens in a round: the player acts, rules check and record it, it reaches those present, each character decides, their actions are checked again, the round ends](docs/current/assets/readme/round.en.svg)

---

## Core capabilities

### For players: free interaction, independent memory & long-session play

- **Free dialogue alongside rule-checked actions**: The input box combines free speech and visible action/expression cues with selectable audience scopes (public, directed, private, self-only); moving, taking, giving items, and custom interactions go through adjudicated options with step-by-step receipts. The official UI supports switching between the **Galgame stage** and **chat view**, light/dark themes, portraits with expression sprites, and pluggable TTS/BGM services. [Interactions](docs/current/architecture/interaction.md) · [Default stage](docs/current/frontend-stage.md) (Chinese)
- **Independent cognition, Node long-term memory & initial attention**: Long-term memory runs by default in Node.js (`packages/memory-core`, no Python required), preferring local Ollama `embeddinggemma-2:latest` with offline fallback to bundled E5, plus optional OpenAI-compatible embedding endpoints or a lightweight no-memory mode. Background consolidation preserves provenance and timestamps and supports reflections, goals, and starter [initial attention](docs/current/guides/creator-fields-world.md) (local lexical matching by default, optional review model). [Knowledge and memory](docs/current/architecture/cognition-memory.md) · [Embedding settings](docs/current/guides/player-playtest.md#嵌入模型) (Chinese)
- **Composable activities, autonomy & story pacing**: Organize dinners, dates, investigations, Werewolf, card tables, tabletop RPGs, or turn-based battles as phase-driven activities with private views and settlement before returning to daily life. Supports cross-scene private messaging, non-conflicting concurrent actions (competing resource claims resolve in dispatch order), calendar world events, encounter tables, and toggleable story pacing beats. [Activities and state](docs/current/guides/activity-and-variables.md) · [Creator runtime](docs/current/architecture/creator-runtime.md) · [Story pacing](docs/current/guides/story-pacing.md) (Chinese)
- **Storyline branching, tail regeneration & multi-model routing**: The desktop launcher supports v5 source directory and ZIP import, isolated profiles, visual timeline branching from saved checkpoints, single-node sharing and full save-tree backup/restore, tail-round regeneration (compressing [round snapshots](docs/current/tail-round-regeneration.md) and reclaiming superseded copies), and story excerpt export. Supports **OpenAI-compatible Chat Completions, OpenAI Responses, Anthropic Messages, and Google Gemini**, with per-character model selection, four-level thinking effort, model presets, and dedicated memory-consolidation models. [Storylines](docs/current/storylines.md) · [Model presets](docs/current/model-presets.md) · [Model protocols](docs/current/model-protocols.md) (Chinese)
- **Native multi-tool calling & prompt-cache reuse**: Character turns try native tool calls first. If the endpoint explicitly rejects the tool format and the call budget permits, automatic mode tries a single tool. Pin a format under Advanced settings in the Launcher connection editor. With native tools on all four built-in protocols, subsequent wake-ups attempt to reuse each character's message prefix by appending confirmed actions and new observations when permissions and presets still allow it. Select passive cache mode to opt out. [Frozen context](docs/current/creator-debug-api.md#角色心智) appends authorized observations for each character. Movement uses location IDs by default and interactions use current choice numbers. An explicit numbered menu also uses numbers for movement. Public tool definitions stay stable across activity transitions. The host checks each call against current permissions and choices. Each activity step accepts one expression, one action or silence. [Character prompt caching](docs/current/model-protocols.md#角色缓存适配与观测) (Chinese)

### For creators: Perspectra Studio workbench & verification loop

- **Built-in visual authoring workbench**: Accessible from **Perspectra Studio** in the Launcher (or `worldpack editor serve`), organized into **Opening / Space / Characters / Rules / Stage / Debug / Settings**. Includes `Ctrl+K` quick jump, spatial map editing, a **Cognition Isolation Matrix**, a **Unified State Hub**, cross-page pinned inspector comparisons, a full-pack flow map, an activity graph canvas, and per-activity stage pages. [World workbench](docs/current/guides/world-workbench.md) (Chinese)
- **Unified operations, shared state & registry-driven plugin configs**: Define an operation once in daily interactions, grant it per character, and reuse it inside activities. Explicit `native` operations can appear as named tools while permission lasts. With frozen context, `auto` operations use `interact` and the current choice number. Track shared-state reads, writes, triggers, and rename impact across rules. Inspect built-in and third-party capabilities by source, version, and dependencies under **Settings → Project capabilities / Plugin configuration**, edit via dedicated panels, shared forms, or full JSON, and run coverage and upgrade-compatibility checks. [Shared state](docs/current/guides/shared-state.md) · [Unified operations](docs/current/guides/unified-operations.md) · [Registry authoring](docs/current/guides/registry-authoring.md) (Chinese)
- **World frame debugger, actor trees & automated acceptance**: Inspect real commits, pre/post-decision character requests, assertions, and activity player menus frame by frame on an isolated host (with `#` record search). The workbench and external agents can share the same isolated session to record and replay standard test cases, exporting player packs and acceptance suites separately. Also includes optional character behavior trees (`official-actor-tree`), headless CLI simulation, and the `skills/perspectra-creator` skill (including static extraction/migration from SillyTavern PNG/JSON cards). [World frame debugger](docs/current/guides/creator-playtest.md#世界帧调试与外部协作) · [Editor coverage and limits](docs/current/guides/creator-editor-coverage.md) (Chinese)

### For developers & ecosystem: composable plugins, external engines & evaluation

These extensions are merged into `main` while the core continues to enforce authoritative facts, knowledge isolation, and atomic commits; external bridges and evaluation services remain opt-in with explicit boundaries:

- **Cordis swappable mechanisms (18 host services) & optional gameplay packs**: Built on `@perspectra/sdk` and Cordis 4.3.0, scheduling, memory, knowledge, character loop, rules, status, activities, pacing, and model transport can be swapped via plugins with Fiber-scoped cleanup. Ships optional gameplay packs for **RPG exploration/combat, TRPG, extensible card tables (four-color solitaire, identity battle, sealed auction), and controlled dice**, alongside pack-wide custom web UIs and sandboxed per-activity stages. [Plugin seams](docs/current/guides/plugin-seams.md) · [Core and plugin standard](docs/current/architecture/plugin-standard.md) · [RPG](docs/current/guides/rpg.md) · [TRPG](docs/current/guides/trpg.md) · [Cards](docs/current/guides/cards.md) · [Activity stages](docs/current/guides/activity-stages.md) (Chinese)
- **External capability V2 & Carrier Bridge v1 (external game engines)**: Pair local host native plugins (`.mjs`) with world-pack modules for persistent external action ledgers, async final receipts, circuit-breaker reconciliation, `onReceipt`, bounded idle wakeups, and independent read-only operator diagnostics. **Carrier Bridge v1** lets native engines such as **Unity and Godot** (with the `Carrier Client Kit` thin client templates) act simultaneously as player frontend, device executor, and live activity menu source over a single local WebSocket; the repo also includes RPG Maker and TCP receipt labs. [External capability V2](docs/current/guides/external-capability-v2.md) · [Carrier Bridge v1](docs/current/guides/carrier-engine-integration.md) · [Carrier Client Kit](docs/current/guides/carrier-client-kit.md) · [Dual plugin entry points](docs/current/guides/dual-plugin-entrypoints.md) (Chinese)
- **Local stdio MCP capability bridge & external agent interface**: Opt-in policy-governed local stdio **MCP client bridge** (mapping operator-allowlisted MCP tools into adjudicated world-pack actions, disabled by default) and the local external agent character-control interface V1. [MCP capability bridge](docs/current/guides/mcp-capability-bridge.md) · [Local external agent interface](docs/current/guides/local-external-interface.md) (Chinese)
- **Environment mode for external policy evaluation (`worldpack env`, experimental)**: Run or fork multiple isolated local instances from a frozen pack publication and shared snapshots, with deterministic RNG, cross-process snapshot restore, per-character authorized views, and sealed-round streams for comparing external policies. [Environment mode guide](docs/current/guides/environment-mode.md) (Chinese)

> **Playtest status & trade-offs**
>
> Small-sample real-model playtests have validated daily cohabitation, dinner parties, Who Is the Undercover, Werewolf, date invitations, and multi-character item contests, while long-session real-model stability is not yet verified. External engine bridges, MCP capability bridging, and environment mode are verified primarily through local loopback runs, stub-model automation, and limited live-model checks rather than general-purpose commercial SDKs. Because each character calls the model independently, each round issues multiple requests—latency (often 5–47 seconds per round in earlier runs) and token usage are substantially higher than single-turn chat generation, and live models may still occasionally produce formatting slips, ungrounded narration, or announce actions without executing them. See the [historical status snapshot (2026-10)](docs/archive/snapshots/PROJECT-STATE.en.md) for earlier records.

---

## Quick start

No up-to-date prebuilt binary is published right now—please run from source.

- **Requirements**: Node.js 22.19+ or 24+, and the repo-pinned `pnpm@11.7.0`.
- **Desktop & offline memory requirements**: Native desktop builds also need Rust / Cargo and Windows build tools. Run `node scripts/setup-memory-assets.mjs` once to fetch the pinned E5 assets for default long-term memory (no Python required; see [local Core memory setup](packages/memory-core/README.md) (Chinese)).

### Option 1: Launch the desktop Launcher (recommended)

The desktop Launcher manages your game library, isolated save profiles, model connections, per-character model routing, storyline branching, and **Perspectra Studio**.

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
node scripts/setup-memory-assets.mjs
corepack pnpm@11.7.0 launcher:desktop
```

- **First run**: Import a v5 source directory or ZIP (for example, the bundled `examples/public-world`), save a model connection, click **Use for current profile**, and start the game. If local E5 assets are unavailable, enable lightweight mode under **Settings → Reading, Audio & Memory** (applies on next launch).
- **Progress & saves**: **Resume** continues the current timeline; **Progress and Saves** branches a new timeline from any saved checkpoint while keeping original progress; **Profiles → New Profile** starts fresh. Use the lower-left library to search games or toggle compact view.
- **Embeddings & live debugging**: Configure long-term memory and attention embedding services separately under **Global settings → [Embedding models](docs/current/guides/player-playtest.md#嵌入模型)** (remote endpoints receive the relevant text). While playing, open **Perspectra Studio → Runtime debugging** to inspect per-character observations, source events, private policies, attention counts, and latest decision usage side by side.

### Option 2: Run the local web entry only (no Rust required)

Start your model endpoint first, configure its URL and model ID, and launch the bundled starter world:

```powershell
$env:PERSPECTRA_MODEL_ENDPOINT = "http://127.0.0.1:8046/v1/chat/completions"
$env:PERSPECTRA_MODEL = "gemini-3.7-flash"
corepack pnpm@11.7.0 experience:web `
  --pack examples/public-world `
  --data-dir .tmp/my-playtest
```

The default protocol is OpenAI-compatible Chat Completions. To use OpenAI Responses, set `PERSPECTRA_MODEL_PROTOCOL` to `openai-responses` and point `PERSPECTRA_MODEL_ENDPOINT` at `/v1/responses`. Anthropic Messages and Google Gemini are also supported; see [model protocols](docs/current/model-protocols.md) (Chinese). Pass API keys via `PERSPECTRA_MODEL_API_KEY`—never commit keys to packs or scripts, and never share the local URL with its access token printed in the terminal. Append `--memory-none` for offline debugging without local E5 memory assets.

See also: [Player guide](docs/current/guides/player-playtest.md) · [Model protocols](docs/current/model-protocols.md) · [Launcher README](apps/launcher/README.md) · [Creator playtest guide](docs/current/guides/creator-playtest.md) (Chinese)

---

## Create your own world

### 1. Author full packs in Perspectra Studio

Use **World Pack v5** to define characters, locations, initial cognition, rules, activities, and the stage. Choose **Perspectra Studio** in the upper right of the Launcher to create or open a project, or run `corepack pnpm@11.7.0 worldpack editor serve`:

- **Seven-domain workspace & live inspection**: Organized into **Opening / Space / Characters / Rules / Stage / Debug / Settings**, with `Ctrl+K` quick jump, spatial map layout, **Cognition Isolation Matrix** (`Characters`), **Unified State Hub** (`Rules`), and pinned cross-page inspector references.
- **Places and items**. Set one-way exits, opening custody, nested containers and transparency under **Space**, or create and apply item templates. Agents can preview changes with the [`worldpack editor` commands](docs/current/guides/world-workbench.md#用-cli-编辑物品与检查玩法) `location-exits` and `item-placement`, then save the returned request with `record-save`.
- **Gameplay and saves**. Use `operation-tool-guidance` to check tool names and `capabilities <pack> --include-gameplay` to inspect component scopes, physical permissions and time hooks. Use `state-references` to find matching objects and places, and `upgrade-check` to check compatibility on a temporary copy of a saved game.
- **Activities, unified operations & registry-driven plugins**: Author activity graphs, participant/audience rules, and [per-activity stages](docs/current/guides/activity-stages.md); define [unified operations](docs/current/guides/unified-operations.md) once and grant them per role; inspect built-in and third-party capabilities under **Settings → [Project capabilities](docs/current/guides/world-workbench.md#查询工程能力)** and edit selected plugins via dedicated panels, shared forms, or JSON under **Settings → [Plugin configuration](docs/current/guides/world-workbench.md#编辑已选插件的配置)** with [coverage and compatibility reports](docs/current/guides/world-workbench.md#核对覆盖和升级兼容性).
- **One-click launch**: Choosing **Launch** saves edits and hands the source directory to the Launcher using its regular profile and model selection (opening model setup first if none is configured).

### 2. World frame debugging, external assistants & policy evaluation

- **World frame debugger**: Open **Debug → World frame debugger** (or `worldpack debug`) to inspect committed frames, pre/post-decision character requests, assertions, and activity player menus, jump through history with `#<record>`, collaborate with external agents on the same isolated session, and export player packs and acceptance suites separately. [World frame debugger guide](docs/current/guides/creator-playtest.md#世界帧调试与外部协作) (Chinese)
- **Model-free assistant queries & upgrade checks**: External coding assistants can query compact JSON via `worldpack editor assistant-capabilities <source-dir> --query <keyword>` (optionally `--activity <key>`) or inspect full capabilities with `worldpack editor capabilities <source-dir>`. Check built-in declarations and upgrade continuity with `worldpack catalog coverage` / `check` and `corepack pnpm@11.7.0 test:creator-coverage`. [Assistant CLI queries](docs/current/guides/world-workbench.md#让外部助手从命令行查询) · [Editor coverage and limits](docs/current/guides/creator-editor-coverage.md) (Chinese)
- **Environment mode (experimental)**: Compare external policies from the same starting point with `worldpack env`, supporting isolated instance creation, quiescent-point forks, and snapshot restores. [Environment mode guide](docs/current/guides/environment-mode.md) (Chinese)

### 3. Bundled starter pack & additional examples

- **Included in this repository**: The [Porch Note starter pack](examples/public-world/README.md) (`examples/public-world`) runs out of the box with two offline scenarios; the repo also includes runnable guides/examples for [shared state (campus fair)](docs/current/guides/shared-state.md), [unified operations (field study)](docs/current/guides/unified-operations.md), external engine bridges, and MCP labs under `examples/`. In the field study, choose **收回勘查簿** (Take back the logbook) to resume your turn without losing progress if Cheng does not complete a search.
- **Separately distributed local packs**: If you have the optional local world-pack directories alongside this checkout, they cover `model-girls-official` (prologue and daily routines), `model-girls-sweet-days` (*Sweet Days Under One Roof*, with Who Is the Undercover), `model-girls-dinner` (*Apology Dinner*), `model-girls-werewolf` (7-player Werewolf), `card-table` (*Lantern Card Table*), and `prototype-g1` (minimal two-room tutorial).

### 4. Authoring Skill & CLI validation

The repository includes [skills/perspectra-creator](skills/perspectra-creator/SKILL.md) (covering original world-pack authoring, static extraction/migration from SillyTavern PNG/JSON character cards, and native model preset creation). Copy it into your AI coding tool's skill directory, then validate packs from the repo root:

```powershell
corepack pnpm@11.7.0 worldpack validate 'D:\MyGame'
corepack pnpm@11.7.0 worldpack test 'D:\MyGame'
corepack pnpm@11.7.0 worldpack preset validate 'D:\MyGame\model-preset.json' --pack
```

> `worldpack test` checks compilation and static adaptation only (`assertionsExecuted: 0`). Run `worldpack simulate` / `accept` for gameplay assertions, and always playtest a fresh instance in the Launcher with live models afterwards.

See also: [World workbench](docs/current/guides/world-workbench.md) · [Activity editor](docs/current/guides/activity-editor.md) · [World Pack v5 authoring guide](docs/current/guides/world-pack-authoring.md) · [Activities and state](docs/current/guides/activity-and-variables.md) · [Story pacing](docs/current/guides/story-pacing.md) · [Web UI](docs/current/guides/web-ui.md) · [Plugin seams](docs/current/guides/plugin-seams.md) (Chinese)

---

## Development, docs & feedback

Run automated checks and Launcher tests (these verify mechanism, boundaries, and types—not live-model playability):

```powershell
corepack pnpm@11.7.0 check
corepack pnpm@11.7.0 launcher:check
node scripts/docs/check-links.mjs
```

<details>
<summary>View architecture layers</summary>

![Code layers: world pack, replaceable mechanisms, host, core; plus launcher and Studio, stage, model service and Node long-term memory running in separate processes](docs/current/assets/readme/layers.en.svg)

Read the source top-down: world-pack declarations and scripts are parsed and evaluated by `packages/world-pack`, `packages/providers`, and `packages/plugins`; `apps/host/src/runtime` binds results to actual characters via Cordis composition; and `packages/core/src/application` + `packages/core/src/store` commit state atomically. See the [Module map](docs/current/architecture/modules.md) (Chinese) for package responsibilities.

</details>

| Topic | Entry |
| --- | --- |
| Player, creator & developer overview | [Engine map](docs/current/engine-map.md) (Chinese) |
| Product vision & design trade-offs | [Product vision and core design principles](docs/current/vision.en.md) |
| Docs index & historical snapshot | [Docs index](docs/README.en.md) · [Historical snapshot (2026-10)](docs/archive/snapshots/PROJECT-STATE.en.md) |
| Code architecture & source navigation | [Architecture docs](docs/current/architecture/README.md) · [Feature map](FEATURE_MAP.md) (Chinese) |
| Playtest, authoring, plugins & bridges | [Current guides index](docs/current/guides/README.md) (Chinese) |
| Portable builds & release workflow | [Build guide](scripts/release/BUILD.md) (Chinese) |
| Debug API & development rules | [Creator debug API](docs/current/creator-debug-api.md) (Chinese) · [AGENTS.md](AGENTS.md) |

Bug reports and playtest feedback are welcome on [GitHub Issues](https://github.com/YouLan5418/Perspectra/issues) (see [feedback template](scripts/release/feedback-template.zh-CN.md) (Chinese)). **Never publish API keys, raw model requests, full databases, or private character logs.**

## License

Unless otherwise noted, original source code in this project is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE) (version 3 only). Third-party code, dependencies, and art assets follow their respective licenses or terms.
