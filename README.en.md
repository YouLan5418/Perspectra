# Perspectra

**Languages: [English](README.en.md) | [简体中文](README.md)**

**Multi-Agent Harness for Virtual Worlds & AI-Native Game Engine.**

> The world does not depend on an agent's description to exist; agents depend on their perception of the world to act.

[Why Perspectra](#why-perspectra) · [Core design principles](#core-design-principles) · [Capabilities at a glance](#capabilities-at-a-glance) · [Quick start](#quick-start) · [Documentation](#documentation) · [Feature map](FEATURE_MAP.md) (Chinese)

---

Perspectra explores a **world-centered** multi-agent runtime architecture—centered on the world itself rather than a single model or task.

Here, the world holds independent state, time, rules, and events; agents hold their own perception, memory, goals, and capabilities. Rather than coordinating around one shared task, agents exist as independent individuals who live, communicate, cooperate, compete, and jointly shape how the world unfolds.

By combining **deterministic world rules** with **non-deterministic agent decisions**, Perspectra provides an extensible runtime foundation for AI-native games, virtual character interaction, social simulation, and other virtual-world applications.

---

## Why Perspectra?

Perspectra started from reflections on AI roleplay (AI RP).

In conventional chat-based AI RP, a single model is asked to handle character acting, world simulation, plot progression, state tracking, and rule adjudication all at once. As a result, the world depends heavily on the current chat window and player prompting—leading to passive characters, stalled stories, knowledge leakage, unstable rules, and limited creator control.

As the project evolved, it became clear that these challenges extend well beyond AI RP. Whenever multiple agents inhabit a shared virtual world, we must answer a set of fundamental architectural questions:

- How does the world exist and evolve independently of its agents?
- How do agents perceive the world and form distinct, bounded beliefs?
- How do agents act upon the world without directly dictating authoritative facts?
- How do persistent interactions and causality emerge among multiple agents?
- How can developers preserve agent autonomy while keeping world rules and runtime behavior under control?

Perspectra is built to answer these questions at the architecture level.

---

## Core design principles

### World-centered

The world maintains objective state outside any model context. Agent actions are adjudicated by rules, mutate world state atomically, and emit authoritative world events (`World Event Log`). Events connect modules across the engine and drive each agent's subsequent perception, memory, and decisions.

Models no longer have to hold the entire world together through narration.

![One question, two ways: common AI roleplay puts everything into one shared chat log; Perspectra records facts in the world and gives each character only what it can see](docs/current/assets/readme/keys.en.svg)

### Agent-autonomous

Each agent runs as an independent individual with its own context, visibility scope, history, memory, and decision policy. An agent understands the world only through information it is authorized to receive, and affects the world only through permitted actions.

Different agents can run on different models—or even different decision mechanisms (LLMs, behavior trees, or external policies). **An LLM is one decision implementation for an agent, not the runtime core of the world.**

### Rule-adjudicated actions

Agents decide what they want to do; the system adjudicates what actually happens.

World rules do not rely purely on prompts. Structured state, components, permissions, activities, and gameplay mechanisms directly adjudicate actions and commit facts atomically—preserving both agent autonomy and world consistency.

### Event-driven world loop

Changes in the world become the basis for agent perception, memory formation, and autonomous action, while agent actions reshape the world in turn:

**World change → Individual perception → Autonomous decision → Rule adjudication → World change**

World progression no longer depends solely on the player or a single omniscient narrator agent.

![What happens in a round: the player acts, rules check and record it, it reaches those present, each character decides, their actions are checked again, the round ends](docs/current/assets/readme/round.en.svg)

### Plugin-composable for diverse virtual worlds

Built on a Cordis plugin architecture, Perspectra separates general runtime mechanics from specific gameplay, world content, and presentation. Developers can extend or swap rules, scheduling, memory, decision policies, and external capabilities; creators compose existing mechanics to author distinct worlds.

Perspectra does not prescribe what kind of world agents must live in—it aims to provide the shared runtime foundation for them.

---

## Capabilities at a glance

Perspectra already ships a complete engine core, authoring workbench, and open integration layer (see [Engine map](docs/current/engine-map.md) and [Feature map](FEATURE_MAP.md), in Chinese):

| Area | Key mechanisms & capabilities |
| --- | --- |
| **Authoritative world & branching saves** | SQLite authoritative event log with short atomic transactions, branch writer leases, cross-DB Outbox delivery, per-character authorized views & knowledge isolation, **storyline branching & full-tree backup**, **tail-round regeneration & candidate switching** |
| **Agent cognition & multi-protocol LLMs** | Monotonic character loop, **native multi-tool protocols** across OpenAI (Chat/Responses), Anthropic, and Google Gemini, per-character model routing & thinking effort, **immutable frozen context & prompt prefix caching**, Node long-term memory (Ollama / offline E5), reflection/attention/habits, and **actor behavior trees** |
| **World packs & unified gameplay layer** | **World Pack v5** (dynamic entities, nested containers, component storage, layered extension packs & immutable revision cold upgrades), **Unified Operation Registry**, **Shared State Bindings**, phase-driven activities with private progress, messaging, autonomy, story pacing, and world events |
| **Composable plugins & official gameplay** | `@perspectra/sdk` + Cordis swappable service seams (scheduler, memory, rules, LLM transport, etc.), with optional built-in **RPG (exploration/combat), TRPG (investigation/dice), and extensible card table** plugins |
| **Stages, desktop launcher & authoring studio** | Self-contained default stage (Galgame / chat dual view), custom iframe frontend SDK & content-bound trusted authorization, **Tauri desktop Launcher**, **Perspectra Studio** visual workbench (Unified Capability Registry, activity canvas, spatial map, **World Frame Debugger**), and `worldpack` CLI |
| **External bridges & policy evaluation** | External Capability V2 (persistent action ledger, async receipts, resource conflict isolation), **Carrier Bridge v1** (Unity / Godot / RPG Maker examples), local stdio **MCP client capability bridge**, local external agent control API, and **`worldpack env`** isolated evaluation harness |

<details>
<summary>Expand system & architecture-level submodule navigation</summary>

1. **Authoritative Core & Event Storage (`packages/core` / `apps/host/src/runtime`)**
   - **Input intake & round coordination**: Player action groups & idempotent inbox (`action-groups` / `round-inbox`), durable FIFO player input jobs & intent parsing (`player-input-jobs` / `player-intent-worker`), round & branch operation coordinators (`round-coordinator` / `branch-operation-coordinator`), immediate action drafts & provisional state guards (`immediate-action` / `player-provisional`).
   - **Unified execution & settlement pipeline (V2 M1/M2)**: World execution engine & cycle budgets (`execution-engine` / `decision-budget`), unified action effect & observation settlement (`action-settlement` / `action-observations` / `character-action-effects` / `move-effects` / `item-effects`), action footprints & logical ordering (`action-footprint` / `logical-order`), deferred work & due wake delivery (`deferred-work` / `deferred-state` / `periodic-window`).
   - **Fact index, component store & authorized views**: World fact index & four-way perception queries (`world-fact-index` / `world-read-queries`), object & location component index (`component-index`), per-character authorized view builder & visible state rebuilder (`character-view` / `visible-state` / `character-visible-items` / `projection`), cognition projection rebuilder (`cognition-projection`), prefix-scoped event read cache (`event-read-scope`).
   - **Authoritative store, cross-DB delivery & branch ops**: Authoritative SQLite event store & atomic commits (`world-store` / `world-schema` / `sqlite`), branch writer lease (`writer-lease`), cross-DB Session Outbox worker & compaction (`outbox-worker` / `session-delivery` / `session-compaction`), immutable manifest revisions & atomic upgrades (`manifest-revisions` / `revision-store`), branch administration, snapshots, archives & quarantine recovery (`branch-administration` / `snapshot-store` / `archive-service` / `quarantine` / `operational-audit`).
   - **Tail regeneration & storyline saves**: Tail runtime & environment identity (`tail-runtime` / `tail-environment-identity` / `tail-storage`), storyline checkpoints, reachability checks & isolated directory forks (`story-nodes` / `story-position`), single-node allowlist sharing (`story-share`), content-addressed full-tree backup & restore (`story-backup`), story excerpt export (`story-excerpt` / `story-excerpt-export`), first-open & accepted-work recovery (`world-recovery` / `save-preflight`).
2. **Gameplay Platform & Unified Registries (`apps/host/src/gameplay` / `packages/plugins`)**
   - **Unified Operations**: Operation descriptors (`operation-descriptor`), **Unified Operation Registry** (`operation-registry`), per-character grants (`operation-grants`), per-turn candidate offers & options (`operation-offers` / `operation-options`), admission checks & binding policies (`operation-admission` / `operation-binding-policy` / `operation-binding-recovery`), structured refusals (`refusal`).
   - **Shared State & Components**: **Shared State Bindings** (`state-bindings` with `truth`/`known` separation and cross-module write conflict rejection), status runtime/windows/triggers (`status-runtime` / `status-state` / `status-operations` / `status-trigger` / `status-window`), dynamic component runtime & world-view projection (`component-state` / `pack-components` / `world-view`).
   - **Activities & Controlled Interaction Rules**: Activity lifecycle & private progress runtime (`activities-runtime` / `activity-runtime` / `activity-lifecycle` / `activity-state`), activity bindings, projection & settlement (`activity-bindings` / `activity-projection` / `activity-settlement` / `activity-round`), controlled interaction kernel & layered rulebooks (`interactions` / `frozen-interactions` / `rulebook-registry` / `rule-layers`), gameplay preflight, required services & cold-upgrade orchestration (`gameplay-preflight` / `required-services` / `pack-upgrade` / `plugin-set`).
   - **World Drivers, Messaging & Official Plugins**: Autonomy runtime & rounds (`autonomy-runtime` / `autonomy-state` / `autonomy-round` / `scheduler-round`), pacing history index & beat selector (`pacing-runtime` / `pacing-state` / `pacing-preference`), standalone world event registry & witnessed consumers (`world-events` / `world-event-wake` / `world-event-registry`), multi-channel messaging & mailboxes (`communication-runtime` / `communication-state`), weighted encounter tables (`encounter-tables` / `table-source`), official RPG / TRPG / Cards / Controlled Dice / Notice Board (experimental).
3. **Agent Cognition, Multi-Protocol Tools & Memory (`packages/providers` / `packages/memory-core`)**
   - **Character loop & tool protocols**: Monotonic character loop (`character-turn` / `character-loop`), actor behavior trees (`actor-tree`), **Tool Catalog & Choice Sequencer** (`tool-catalog`: `ToolCatalog` / `ChoiceSequence`), multi-protocol encoding & turn sessions (`tool-encoding` / `turn-proposal` / `wire`: `native_multi` / `batch_single` / `legacy_single`), four-provider transport & thinking effort mapping (`provider` / `pi-model` / `protocol` / `thinking`).
   - **Context orchestration & prefix caching**: Decision context pipeline (`contexts/index` / `contexts/dialogue` / `contexts/gameplay-text`), immutable frozen context (`contexts/frozen`, S0–S4 segments), multi-vendor prompt prefix caching (`prompt-cache`), request inspector & tool evidence verification (`request-inspector` / `tool-evidence` / `inspection-response`), model connection routing & character preset engine (`model-connections` / `model-presets` / `preset-runtime` / `preset-macros` / `preset-regex`).
   - **Recall, long-term memory & mind mechanisms**: Explicit recall & read-only world queries (`character-recall-queries` / `character-world-queries`), core memory adapter & authorized source store (`core-memory` / `authorized-sources`), embedding router (Ollama / OpenAI-compatible / offline E5 fallback) & dedicated attention encoder (`embedding` / `attention-embedding`), initial attention, private sentinels & mind policy (`attention` / `initial-attention` / `mind-policy`), reflections, goals & habits (`character-reflection` / `habit-execution`), offscene inference (`offscene-inference`), and Jev shadow audit (`packages/jev-audit`).
4. **External Capabilities, Ledger & Cross-Engine Bridges**
   - **External Capability V2 & ledger**: Native capability sessions & pack module bindings (`host-capabilities` / `pack-modules`), **External Action Ledger** (`external-action-ledger`), async receipts & coordinated checkpoints (`external-action-receipts` / `external-action-reference`), private external observation injection & wakeups (`submitExternalObservation` / `world-event-wake`).
   - **Carrier Bridge & MCP**: Carrier player gateway (`carrier-gateway`), Carrier device capability bridge (`carrier-capabilities`), short-lived live activity skill menus (`carrier-context`), read-only RPG battle stage mirror (`stage-mirror`), local external agent control & read-only diagnostics (`external-interface` / `external-character-control` / `external-diagnostics`), local stdio MCP client bridge (`examples/host-plugins/mcp-bridge`).
5. **Creator Studio, Capability Registry & Debug / Simulation (`apps/host/src/editor` / `simulation`)**
   - **Unified Capability Registry & compilation**: **Unified Capability Registry** (`authoring-registry` / `authoring-builtins` / `authoring-catalog` / `authoring-report`), project capability assembly & queries (`editor/capability-content` / `editor/capabilities`), assistant capability discovery & guarded edits (`editor/assistant` / `editor/assistant-capabilities`), World Pack v5 deterministic compiler & layered composition (`world-pack/compiler` / `layer-composition` / `composition` / `asset-hash`).
   - **Studio editor modules**: World records, opening setup & edit conflict guards (`editor/world-records` / `editor/world-setup` / `editor/edit-conflict`), interaction compiler & state reference impact checks (`editor/interaction-compiler` / `editor/state-references`), item templates, placement previews & one-way exits (`editor/item-template` / `editor/item-placement` / `editor/location-exits`), activity flow graph compiler & effective pack flow scanner (`editor/activity-graph` / `editor/pack-flow` / `editor/flow-definitions`), activity page bindings & preview (`editor/activity-pages` / `editor/activity-page-preview` / `activity-page-catalog`), adjudications, rules, knowledge, plugin configs & read-only save upgrade preflight (`editor/adjudication` / `editor/rules` / `editor/knowledge` / `editor/plugin-config` / `editor/upgrade-check`).
   - **Debug, simulation & environment mode**: Creator read-only debug API & runtime catalog (`creator-inspection` / `creator-capabilities` / `creator-records` / `creator-history`), **World Frame Debugger** (`simulation/debug/service` / `session` + `FrameLab` / `FrameHistory` / `FrameTimeline`), **Environment Mode / external policy API** (`simulation/environment/*` / `worldpack env`), headless scenario simulation & acceptance (`simulation/scenario` / `simulation` / `acceptance`).
6. **Frontend Stage & Desktop Host (`packages/frontend` / `apps/launcher`)**
   - **Frontend stage & secure bridge**: Browser `window.Perspectra` SDK (`packages/frontend/src/client.ts`, iframe + MessagePort handshake & idempotent receipts), player view projection & incremental readout (`frontend-adapter` / `player-readout` / `player-transcript`), self-contained default stage with Galgame/chat views (`default-template` / `chat-view` / `reading-playback`), stage components, gameplay widgets & dedicated activity stages (`stage-components` / `gameplay-widgets` / `activity-stage` / `activity-page-runtime`), custom frontend sandbox & content-digest trusted authorization (`pack-frontend` / `frontend-server` / `frontend-authorization`), TTS, BGM & Player Feed (`bgm` / `player-feed`).
   - **Desktop Launcher (Tauri 2 + Vue 3 + Node)**: LauncherCore process orchestration & local IPC bridge (`apps/launcher/backend/core.ts` / `src-tauri`), managed pack import, streaming ZIP extraction & revision management (`managed-import` / `zip-pack` / `pack-config`), Cordis host plugin loader & manifest checks (`host-plugins` / `host-plugin-manifest` / `official-bundle`), Windows Credential Manager secret storage & offline portable release builder/verifier (`build-portable` / `verify-portable`).

</details>

---

## From AI RP to AI-native games

AI RP is where Perspectra began and remains a primary application.

With independent world state, bounded character cognition, long-term memory, autonomous action, and structured activities, creators can transition seamlessly between **free-form character interaction, deterministic gameplay mechanics, and authored narrative sequences**.

**Author control and character autonomy are not at odds.**

Authors define what is possible in the world, characters decide how to face those possibilities, and the engine ensures those possibilities become authoritative facts according to world rules.

This architecture extends beyond traditional AI RP to Galgame, RPG, SLG, life/management simulation, social simulation, and new forms of AI-native interactive media.

---

## Quick start

Perspectra is currently in **public beta & stabilization**. Please run from source (requires Node.js `22.19+` or `24+` and `pnpm@11.7.0`; the desktop app also requires Rust / Cargo).

### Option 1: Desktop Launcher & Perspectra Studio (recommended)

The desktop Launcher manages world-pack imports, save profiles, model connections, storyline branching, and the built-in **Perspectra Studio** workbench:

```powershell
corepack pnpm@11.7.0 install --frozen-lockfile
node scripts/setup-memory-assets.mjs   # prepare offline E5 memory assets (optional)
corepack pnpm@11.7.0 launcher:desktop
```

Import the bundled starter pack `examples/public-world`, configure a model connection, and start playing—or open **Perspectra Studio** from the top-right corner.

### Option 2: Local web stage only (no Rust required)

```powershell
$env:PERSPECTRA_MODEL_ENDPOINT = "http://127.0.0.1:8046/v1/chat/completions"
$env:PERSPECTRA_MODEL = "your-model-name"
# Pass API keys via $env:PERSPECTRA_MODEL_API_KEY if needed
corepack pnpm@11.7.0 experience:web --pack examples/public-world --data-dir .tmp/my-playtest
```

See also: [Player playtest guide](docs/current/guides/player-playtest.md) · [Model protocols](docs/current/model-protocols.md) · [World workbench](docs/current/guides/world-workbench.md) · [Perspectra Creator Skill](skills/perspectra-creator/SKILL.md) (Chinese)

> **Current status & known trade-offs**
>
> **This project is still immature and in active public beta**, and is not yet recommended for long-term commercial SLA deployments. While the core mechanics, authoring workbench, and plugin architecture are largely wired up—suitable for playtesting, world-pack authoring, plugin development, and external integration experiments—**the optimization and overall UX of the creator editor (Perspectra Studio) still need further polish**. In addition, because each character invokes models independently, a single round issues multiple requests with higher latency and token cost than single-turn chat; external engine bridges, MCP, and `worldpack env` currently focus on local integration and automated verification.

---

## Vision

I hope Perspectra will ultimately serve as a general-purpose runtime layer between agents and virtual worlds.

Whether a world is rendered as text, a 2D scene, a 3D space, or an external simulation—and whether an agent is driven by an LLM, classical game AI, or an external policy—both sides can perceive, act, and co-create the world through one unified, rule-governed runtime.

**Let AI stop merely describing a world, and truly become a participant within it.**

---

## Documentation

<details>
<summary>Layer architecture diagram & development checks</summary>

![Architecture layers: world packs, swappable mechanisms, host, core; Launcher and Studio, stage, model endpoints, and Node long-term memory run in separate processes](docs/current/assets/readme/layers.en.svg)

```powershell
corepack pnpm@11.7.0 check
corepack pnpm@11.7.0 launcher:check
node scripts/docs/check-links.mjs
```

</details>

| What you want to know | Entry point |
| --- | --- |
| Player, creator, and developer overview | [Engine map](docs/current/engine-map.md) (Chinese) |
| Architecture & module map | [Architecture docs](docs/current/architecture/README.md) · [Module map](docs/current/architecture/modules.md) (Chinese) |
| Feature-to-source index | [Feature map](FEATURE_MAP.md) (Chinese) |
| Playtest, authoring, plugin & bridge guides | [Guides index](docs/current/guides/README.md) · [Docs index](docs/README.en.md) |
| Portable build & development rules | [Build guide](scripts/release/BUILD.md) · [AGENTS.md](AGENTS.md) (Chinese) |

Bug reports and playtest feedback are welcome via [GitHub Issues](https://github.com/YouLan5418/Perspectra/issues) (please do not share API keys, raw model requests, or full save databases).

## License

Unless otherwise noted, original source code in this repository is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE). Third-party code, dependencies, and artwork remain subject to their respective licenses or notices.
