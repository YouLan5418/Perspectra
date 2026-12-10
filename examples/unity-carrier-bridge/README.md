# Unity Carrier Bridge (2A)

This small Windows-native frontend renders the authorized player projection and sends structured
input through the Host, not through SQLite or the browser. It is a demonstration shell, not a
replacement for the standard frontend: its GUI buttons handle parameter-free options; the
exercise script can also fill arguments and participant selections. Host management options are
not exposed.

## Build

```powershell
./examples/unity-carrier-bridge/build.ps1 -Editor 'C:\path\to\Unity.exe'
```

The script builds Windows x64 with the locally installed Unity 6.6 Editor, using the compatible
Newtonsoft.Json binary distributed with the Editor. It does not vendor the binary or download
packages for the JSON dependency. The result is
`$env:TEMP\PerspectraUnityCarrierBridge\UnityCarrierBridge.exe`.

## Play the integrated demo

From the repository root: `node --import tsx examples/unity-carrier-bridge/run-demo.ts` (optionally append the built Player path).
It pairs the native Player with a formal Host, ships no external model credentials, and uses a fresh
temporary save and local model stub. See the [Carrier 2A guide](../../docs/current/guides/carrier-bridge-v1.md)
for protocol and current limitations.

## Unity Observatory (2B)

Run the public, isolated observatory sample with:

```powershell
node --import tsx examples/unity-carrier-bridge/observatory-demo.ts
```

The same native connection carries play, actuator requests, and terminal receipts. The local model
stub takes the companion’s seal turn when told “请扣稳中继”. Use the optional wake checkbox before
sealing. The [2B guide](../../docs/current/guides/carrier-devices-v1.md) explains operator scope,
confirmed queue requirements, and what can be recovered when a connection drops.

## Activity menus (2C)

Start the sample with `node --import tsx examples/unity-carrier-bridge/menu-demo.ts`. Begin the activity,
publish the player's menu, and choose a currently offered bounded skill in the native window. The
normal demo uses a local model stub. See the [2C guide](../../docs/current/guides/carrier-context-v1.md)
for independent grants, scope, expiry, and the optional bounded live-model probe.

## Connect

Launch the Player from trusted local tooling that already has the Host's transient connection
details. Supply them using child-process environment variables, not URL parameters, command
arguments, or logs:

- `PERSPECTRA_CARRIER_URL`: `ws://127.0.0.1:<port>/carrier/v1`
- `PERSPECTRA_CARRIER_TOKEN`: the separate operator-issued carrier token
- `PERSPECTRA_CARRIER_INSTANCE`, `_WORLD`, `_BRANCH`, `_PLAYER`: exact authorized selectors
  (each prefixed with `PERSPECTRA_CARRIER`)

Reconnect discards the stale picture until a fresh authorized snapshot arrives; it does not
replay old dialogue as an effect. If an input result is lost, reconnect to the same running
Host and check the last input. A missing result does not justify automatic replay. Read-only
authorization leaves input controls unavailable.

For a deterministic native smoke test, the harness may set `PERSPECTRA_CARRIER_SCRIPT` and
`PERSPECTRA_CARRIER_TRACE` to isolated local paths. The script is a JSON object with a `steps`
array; commands are `wait` (view `path` with `equals` or `contains`), `input` (typed `kind`,
`inputId`, `payload`), `option` (visible `label`, `inputId`, optional `arguments`/`npcIds`),
`query`, `result` (`inputId`, `state`, optional `committed`), `reconnect`, and `quit`.
Calls use the same transport and reducer as the GUI; the trace contains only step outcomes.
