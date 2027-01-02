# Perspectra

**Languages: [English](README.en.md) | [简体中文](README.md)**

**A character-centered, AI-native game engine.**

You share a persistent world with a cast of AI characters. Each character is played independently by a model, knows only what it has seen and heard, and decides for itself what to say and do. Who holds the keys and who walked into which room is tracked by rules in code, not left for the model to remember. Creators write people, places, rules, activities, and UI as a **world pack** without modifying engine code—bringing visual novel (Galgame) character interaction, RPG rules and exploration, and life-simulation (SLG) daily routines into one continuous world.

> **Let models play the characters, let the system maintain the world, let players participate in the game, and let creators define what is possible.**

[Product vision](docs/current/vision.en.md) · [Quick start](#quick-start) · [Create your own world](#create-your-own-world) · [Docs index](docs/README.en.md) · [Architecture docs](docs/current/architecture/README.md) (Chinese)

Core features are largely complete and the project is now in its **stabilization and optimization stage (public beta)**—suitable for playtesting, world-pack authoring, and plugin extension, though not yet recommended for large commercial deployments requiring long-term SLA. Previously named Cordis World; some code, commands, and historical docs still use the old name.

The desktop launcher accepts v5 source directories and ZIP files. On first import, save a connection, choose a model for the current profile, then start the game. Enable lightweight mode in Settings if local memory assets are unavailable. Resume continues your current timeline. Open Progress and Saves to branch from a save point while keeping your original progress. Choose Profiles → New Profile to start over independently. See the [player guide](docs/current/guides/player-playtest.md).

Character turns try native tool calls first. If the endpoint explicitly rejects the tool format and the call budget permits, automatic mode tries a single tool. Pin a format under Advanced settings in the Launcher connection editor. See [model protocols](docs/current/model-protocols.md) (Chinese).

For OpenAI-compatible Chat with native tools, the built-in provider tries to reuse each character’s previous messages across wake-ups. It appends confirmed actions and new observations when the current permissions and preset still allow it. Select the passive cache setting to opt out. See [character prompt caching](docs/current/model-protocols.md#角色缓存适配与观测) (Chinese).

## How is it different from ordinary AI roleplay?

Suppose the player asks in the living room, "Has anyone seen my keys?" A and B in the living room hear it; C in the kitchen does not—and C just slipped the keys into a pocket.

![One question, two ways: common AI roleplay puts everything into one shared chat log; Perspectra records facts in the world and gives each character only what it can see](docs/current/assets/readme/keys.en.svg)

In Perspectra, A may guess "on the table" and C may play dumb, but who actually holds the keys will not change just because someone misspoke or lied. Three core differences set it apart:

- **Knowledge isolation**: Each character sees and hears only what they are authorized to perceive; characters can misunderstand, conceal secrets, or be deceived.
- **Facts separate from narration**: Controlled state such as item ownership and character location is adjudicated and recorded by rules; saying "the keys are in my hand" never grants the keys by itself, while dialogue, tone, and expressions remain free-form.
- **Character autonomy** · In a shared scene, a character addressed by name gets priority to respond. They decide whether to speak, act, or stay silent. Private habits are advisory by default. When enabled, [automatic execution](docs/current/guides/story-pacing.md) applies only to authorized revisions. Automatic movement waits when the character has just moved by choice or someone addresses them in person.

Each round flows through action proposal, rule adjudication, location-scoped delivery, and per-character decisions:

![What happens in a round: the player acts, rules check and record it, it reaches those present, each character decides, their actions are checked again, the round ends](docs/current/assets/readme/round.en.svg)

## What can you play today?

- **Free dialogue alongside rule-checked actions**: Text typed into the input box is always treated as speech or self-expression; moving, taking, or handing over items goes through adjudicated action options. [Interactions](docs/current/architecture/interaction.md) (Chinese)
- **Independent cognition and long-term memory**. Characters can revise their understanding of themselves and others based on experiences available to them. Core uses the memory model in the background and preserves the sources and when the character learned about them. [Knowledge and memory](docs/current/architecture/cognition-memory.md) (Chinese)
- **Composable activities**: Creators can organize a dinner, date, cooking contest, Werewolf game, card table, or turn-based battle into an activity with phases, temporary rules, private views, and resolution, then return to normal daily play. [Activities and state](docs/current/guides/activity-and-variables.md) (Chinese)
- **What characters notice** Authors can give an NPC a private interest at the start of a new save, such as a missing musician at rehearsal. The NPC can respond to a relevant observation or keep working. Matching runs locally by default. A separate review model is optional. [Example](docs/current/guides/creator-fields-world.md)
- **Autonomous actions, cross-scene messaging & story pacing** Witnesses observe the player arriving or leaving without automatically taking a turn. Attention matches and story triggers can still prompt a response. When the two actions are independent, a character can pick up a key before someone in another room finishes thinking. The engine resolves competing claims in dispatch order. Characters can send private messages through their contacts. Creators can configure event frequency, calendar events and story beats that players can switch off. [Creator runtime](docs/current/architecture/creator-runtime.md) · [Story pacing](docs/current/guides/story-pacing.md) (Chinese)
- **Storylines, excerpt export & multi-model routing** Branch saves, regenerate the most recent round, export story excerpts from committed player history, and assign different models or presets per character. The engine compresses [round snapshots](docs/current/tail-round-regeneration.md) and reclaims superseded copies while keeping manual saves. [Storylines](docs/current/storylines.md) · [Model presets](docs/current/model-presets.md) (Chinese)

> **Playtest status & trade-offs**
>
> Short real-model playtests have covered daily cohabitation, dinner parties, Who Is the Undercover, Werewolf, date invitations, and multi-character item contests; long-run stability is not yet verified. Because each character calls the model separately, each round issues multiple requests—latency (often 5–47 seconds per round in earlier runs) and token usage are noticeably higher than single-turn chat generation, and live models may still occasionally produce formatting errors, ungrounded claims, or announce actions without executing them. For earlier small-sample validation records, see the [historical status snapshot (2026-10)](docs/archive/snapshots/PROJECT-STATE.en.md).

[Frozen context](docs/current/creator-debug-api.md#角色心智) appends authorized observations and list entries such as forum posts for each character. Native Chat uses location IDs for movement and current choice numbers for interactions by default. An explicit numbered menu also uses numbers for movement. Public tool definitions stay stable across activity transitions. The host checks each call against the current permissions and choices. Each activity step accepts one expression, one action or silence. In ordinary turns that allow further action after speech, characters can also choose to end their turn as they speak. Compare the first request, subsequent requests and total uncached input across a session.

## External program integration & runtime extensibility (experimental)

The core strictly guards world facts, knowledge isolation, and atomic commits; on top of it, Perspectra is expanding external program integration and runtime extensibility. These capabilities are now merged into `main`, though still experimental—APIs, boundaries, and live-model experience are actively evolving:

### External program integration

- **Bidirectional bridges to standalone processes, devices & external games**: Through local host native plugins (`.mjs`) paired with world-pack modules, the host can connect to standalone processes, TCP devices, or external programs—including a **Unity 6.6 Windows bidirectional bridge lab**, a standalone TCP receipt lab, and an RPG Maker bridge in the repo. External systems return seat-scoped private results per actor, passing back through world-pack rule adjudication, atomic commits, and character memory. [Dual plugin entry points](docs/current/guides/dual-plugin-entrypoints.md) · [Unity bridge lab](examples/unity-bridge-lab/README.md) (Chinese)
- **Async receipts, external observations & controlled wakeups**: Supports async final receipts for queued actions, scoped external observation injection, directed character wakeups within permission and budget bounds, and recovery from external rejections or timeouts (currently verified mainly via local loopback runs and stub-model automation, not a general-purpose Unity SDK).

### Runtime extensibility

- **Swappable runtime mechanisms**: Scheduling, long-term memory, character loop, story pacing, and model transport can each be swapped for custom plugins without modifying engine core. [Plugin seams](docs/current/guides/plugin-seams.md) (Chinese)
- **Composable gameplay plugins**: Compose **RPG exploration/combat, TRPG, extensible card tables (four-color solitaire, identity battle, sealed auction), and dice checks** into a world pack on demand (currently verified mainly via automated or small-sample runs). [Core and plugin standard](docs/current/architecture/plugin-standard.md) · [RPG](docs/current/guides/rpg.md) · [TRPG](docs/current/guides/trpg.md) · [Cards](docs/current/guides/cards.md) (Chinese)
- **Per-activity stages & custom UI**: Beyond pack-wide custom web UIs, creators can bind sandboxed HTML/CSS/JS pages to individual activities (such as maps, notes, or battle panels) to subscribe to authorized views, submit legal actions, or embed scene chat and SMS overlays. [Activity stages](docs/current/guides/activity-stages.md) · [Web UI guide](docs/current/guides/web-ui.md) (Chinese)

## Quick start

No up-to-date prebuilt binary is published right now—please run from source.

- **Requirements**: Node.js 22.19+ or 24+, and the repo-pinned `pnpm@11.7.0`.
- **Extra requirements for native desktop**: Rust / Cargo, Windows build tools, and the [local Core memory setup](packages/memory-core/README.md) (Chinese).

### Option 1: Launch the desktop Launcher (recommended)

The desktop Launcher manages world packs, isolated save instances, multiple model connections and per-character model selection. Use the library in the lower left to find a game or the eye icon to hide the sidebar. The menu next to the play button keeps the current game’s settings within reach in either mode. While playing, choose **Perspectra Studio → Runtime debugging** in the Launcher to compare a character’s observations with the conversation, locate the source event, or inspect private policies, attention counts and model usage for the latest decision.

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
corepack pnpm@11.7.0 launcher:desktop
```

### Option 2: Run the local web entry only (no Rust required)

Start your model endpoint first, configure the endpoint URL and model ID, and launch an example pack:

```powershell
$env:PERSPECTRA_MODEL_ENDPOINT = "http://127.0.0.1:8046/v1/chat/completions"
$env:PERSPECTRA_MODEL = "gemini-3.7-flash"
corepack pnpm@11.7.0 experience:web `
  --pack examples/public-world `
  --data-dir .tmp/my-playtest
```

The default protocol is OpenAI-compatible Chat Completions. To use the OpenAI Responses API, set `PERSPECTRA_MODEL_PROTOCOL` to `openai-responses` and point `PERSPECTRA_MODEL_ENDPOINT` at `/v1/responses`. Anthropic Messages and Google Gemini are also supported. See [model protocols](docs/current/model-protocols.md). Pass API keys via `PERSPECTRA_MODEL_API_KEY`—never commit keys to packs or scripts, and never share the local URL with its access token printed in the terminal. For offline debugging without local E5 memory assets, append `--memory-none`.

In the Launcher, open **Global settings → Embedding models** to choose separate providers and advanced settings for long-term memory and attention. Memory tries the installed `embeddinggemma-2:latest` via local Ollama and falls back to bundled E5. Attention defaults to local term matching. Both can use an OpenAI-compatible embedding endpoint. Selecting a remote service sends the relevant text to that service. See the [player guide](docs/current/guides/player-playtest.md#嵌入模型).

See also: [Model protocols](docs/current/model-protocols.md) · [Launcher README](apps/launcher/README.md) · [Creator playtest guide](docs/current/guides/creator-playtest.md) (Chinese)

## Create your own world

Use **World Pack v5** to define characters, locations, initial knowledge, rules, activities, and the stage. In the upper right of the Launcher, choose **Perspectra Studio** to create a project, open an existing one, or edit the selected pack. Press `Ctrl+K` to find objects, place characters on the map, choose who participates in an activity and sees each result, and turn walkthroughs into test cases. Choose Launch to save your edits and start the game through the Launcher using its regular save and model selection. If the save has no model, the Launcher opens model setup first. You can also run `corepack pnpm@11.7.0 worldpack editor serve`.

Run `worldpack catalog coverage` to check the built-in inventory. The [project report](docs/current/guides/world-workbench.md#核对覆盖和升级兼容性) lists missing declarations and supports snapshot comparisons across upgrades. The live world inspector shows mounted providers and the most recent player offers.

Use the [world frame debugger](docs/current/guides/creator-playtest.md#世界帧调试与外部协作) to review the order of commits, decisions and diagnostics for each turn. Search the current history by entering `#` followed by a record number, or select a character to check deliveries by step and source. Expand the player menu on an activity commit to compare the choices the player saw before and after it. The editor and an external agent can share a single isolated Host session and replay the same standard test file.

To compare external policies from the same starting point, use `worldpack env` to fork isolated local sessions or restore a snapshot. The [environment mode guide](docs/current/guides/environment-mode.md) (Chinese) shows how to read each character’s authorized inputs and check committed outcomes. This experimental entry point was checked against source on 2027-01-01.

After an upgrade, reopen a saved project, export to a fresh directory and compare unchanged assets and actual turn outcomes. In a development checkout, run `corepack pnpm@11.7.0 test:creator-coverage` to check built-in declarations and historical editor fixtures.

Open **Rules and Gameplay → [Project capabilities](docs/current/guides/world-workbench.md#查询工程能力)** to find activities, operations and states by source. Select an entry to inspect versions and direct dependencies or open its configuration page. Run `worldpack editor capabilities <source-directory>` to query the same catalog. The runtime still checks each action against the actor and current world state.

Developers can use [plugin declarations](docs/current/guides/registry-authoring.md) to supply configuration fields, state references and test arguments. Creators can inspect the same declarations from the workbench and the CLI, then verify the exported pack in a real host.

In the [campus fair example](docs/current/guides/shared-state.md) (Chinese), one opening sign controls ordinary actions, activity choices and opportunities for characters who saw it change. Check the references before renaming a state.

Define a search once, grant it to a specific character and let an activity record successful searches. An explicit `native` operation can appear as a named tool in exploration and activities while permission lasts. With frozen context, `auto` operations use `interact` and the current choice number. The [field study guide](docs/current/guides/unified-operations.md) includes a runnable example, role assignments and a way to inspect the tools sent to the model.

External assistants can run `worldpack editor assistant-capabilities <source-directory> --query <keyword>` and optionally restrict the search with `--activity <key>`. This read-only command returns compact JSON without starting a model.

Open **Rules and Gameplay → [Plugin configuration](docs/current/guides/world-workbench.md#编辑已选插件的配置)** to edit the selected pack. For example, you can pick card players, change how they make decisions, and set auction rewards. Plugins with a configuration schema can use the shared form or the full JSON editor.

The [Porch Note starter pack](examples/public-world/README.md) ships with the source and includes two offline scenarios. The following additional examples are distributed separately.

- `examples/world-packs/model-girls-official`: Official prologue plus dinner, private chats, and cross-day follow-ups.
- `examples/world-packs/model-girls-sweet-days`: *Sweet Days Under One Roof*, cohabitation romance and scheduling with replayable activities such as Who Is the Undercover.
- `examples/world-packs/model-girls-dinner`: *Apology Dinner*, a four-person dinner with no prologue and no fixed ending.
- `examples/world-packs/model-girls-werewolf`: 7-player Werewolf experiment validating role isolation and cross-game memory.
- `examples/world-packs/card-table`: *Lantern Card Table*, showcasing four-color solitaire, identity battle, and sealed auction with private hands and save branching.
- `examples/world-packs/prototype-g1`: Minimal two-room starter pack demonstrating characters and basic item interactions.

### Authoring Skill & CLI validation

The repository includes `skills/perspectra-creator` (combining original world-pack creation, static extraction/migration from SillyTavern PNG/JSON character cards, and native model preset authoring). Copy the folder into your AI coding tool's skill directory, then validate your pack from the repo root:

```powershell
corepack pnpm@11.7.0 worldpack validate 'D:\MyGame'
corepack pnpm@11.7.0 worldpack test 'D:\MyGame'
corepack pnpm@11.7.0 worldpack preset validate 'D:\MyGame\model-preset.json' --pack
```

> `worldpack test` checks compilation and static adaptation only (`assertionsExecuted: 0`). Always create a fresh instance in the Launcher and playtest with real models afterwards.

See also: [World workbench](docs/current/guides/world-workbench.md) · [Editor coverage and limits](docs/current/guides/creator-editor-coverage.md) · [Activity editor](docs/current/guides/activity-editor.md) · [World Pack v5 authoring guide](docs/current/guides/world-pack-authoring.md) · [Activities and state](docs/current/guides/activity-and-variables.md) · [Story pacing](docs/current/guides/story-pacing.md) · [Web UI](docs/current/guides/web-ui.md) · [Plugin seams](docs/current/guides/plugin-seams.md) (Chinese)

## Development, docs & feedback

Run automated checks and Launcher tests (these verify mechanism and type boundaries, not real-model gameplay):

```powershell
corepack pnpm@11.7.0 check
corepack pnpm@11.7.0 launcher:check
```

<details>
<summary>View architecture layers</summary>

![Code layers: world pack, replaceable mechanisms, host, core; plus launcher, stage, model service and long-term memory running in separate processes](docs/current/assets/readme/layers.en.svg)

Read the source top-down: world-pack scripts are interpreted by `packages/providers` · `plugins`, `apps/host/src/runtime` binds results to actual characters, and `packages/core/src/application` + `packages/core/src/store` commit state atomically. See the [Module map](docs/current/architecture/modules.md) (Chinese) for package responsibilities.

</details>

| Topic | Entry |
| --- | --- |
| Product vision & design trade-offs | [Product vision and core design principles](docs/current/vision.en.md) |
| Docs index & historical snapshot | [Docs index](docs/README.en.md) · [Historical snapshot (2026-10)](docs/archive/snapshots/PROJECT-STATE.en.md) |
| Code architecture & core mechanisms | [Architecture docs](docs/current/architecture/README.md) (Chinese) |
| Playtest, authoring & scripting guides | [Current guides index](docs/current/guides/README.md) (Chinese) |
| Portable builds & release workflow | [Build guide](scripts/release/BUILD.md) (Chinese) |
| Debug API & development rules | [Creator debug API](docs/current/creator-debug-api.md) (Chinese) · [AGENTS.md](AGENTS.md) |

Bug reports and playtest feedback are welcome on [GitHub Issues](https://github.com/YouLan5418/Perspectra/issues) (see [feedback template](scripts/release/feedback-template.zh-CN.md) (Chinese)). **Never publish API keys, raw model requests, full databases, or private character logs.**

## License

Unless otherwise noted, original source code in this project is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE) (version 3 only). Third-party code, dependencies, and art assets follow their respective licenses or terms.
