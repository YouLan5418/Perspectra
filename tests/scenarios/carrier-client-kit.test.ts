import { spawnSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { launchGodot } from '../../examples/carrier-clients/run-godot-demo.ts'
import { startCarrierLab } from '../../examples/unity-carrier-bridge/run-demo.ts'
import { startCarrierObservatory } from '../../examples/unity-carrier-bridge/observatory-demo.ts'
import { carrierClient } from '../support/carrier-client.ts'

const exe = process.env.PERSPECTRA_GODOT_EXE
const label = '校准黄铜反光镜'
const move = (inputId: string, label: string) => ({ op: 'option', inputId, label })
const result = (inputId: string, frameType?: string) => ({
  op: 'result',
  inputId,
  state: 'complete',
  committed: true,
  ...(frameType ? { frameType } : {}),
})
const wait = (path: string, equals: unknown) => ({ op: 'wait', path, equals })
const speak = (inputId: string, text: string, scope?: string, targets?: string[]) => ({
  op: 'input',
  inputId,
  kind: 'speak',
  payload: { text, ...(scope ? { scope } : {}), ...(targets ? { addresseeIds: targets } : {}) },
})
const start = [move('start', '开始 修复雾港航标'), result('start'), wait('activity.active', true)]
const ack = (admission: string) => ({ op: 'device-menu-ack', admission })
const menu = (actor: string, revision: number, skills: string[]) => ({
  op: 'device-menu',
  key: 'battle-menu',
  characterId: actor,
  revision,
  value: { skills, secret: 'godot-private-fixture' },
})
const choose = (inputId: string, skill: string) => ({ ...move(inputId, label), arguments: { skill } })
const readyRoom = wait('scene.locationId', 'location:front-room')
const quit = { op: 'quit' }

function checkReservations(trace: Record<string, unknown>) {
  const expected = (attempts: number, outcome?: string) => ({
    reservation: 'queued',
    checked: 'A',
    attempts,
    receipts: outcome ? [0, 1].map(() => expect.objectContaining({ actionId: 'original', outcome })) : [],
  })
  const menus = (readView: boolean) =>
    [
      ['alpha', 7],
      ['alpha', 8],
      ['beta', 1],
    ].map(([contextGeneration, revision]) => ({
      type: 'capability.context',
      id: expect.any(String),
      capabilityId: 'mirror',
      version: '1',
      deviceScope: 'scope',
      key: 'skills',
      value: {},
      contextGeneration,
      revision,
      ...(readView ? { expectedActivityId: 'A' } : {}),
    }))
  expect(trace).toEqual({
    withView: menus(true),
    withoutView: menus(false),
    before: expected(0, 'not-executed'),
    during: expected(0, 'not-executed'),
    returned: expected(0, 'not-executed'),
    denied: expected(0),
    unknown: expected(1),
    applied: expected(1, 'applied'),
  })
}

it('reconciles Unity device reservations after activity changes without retrying effects', context => {
  // PowerShell 7 ships both the C# compiler and Newtonsoft.Json. No Unity editor or package restore needed.
  const run = spawnSync(
    'pwsh',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'
       $refs = @(Get-ChildItem -Path "$PSHOME/ref/*.dll" | Select-Object -ExpandProperty FullName)
       # PowerShell's bundled Newtonsoft.Json targets .NET 6 and is loaded on its newer runtime.
       Add-Type -Path ./unity/Runtime/CarrierDevice.cs,./ReservationFixture.cs -ReferencedAssemblies ($refs + "$PSHOME/Newtonsoft.Json.dll") -CompilerOptions '/nowarn:1701'
       [Perspectra.Carrier.CarrierClient]::ReservationTrace()`,
    ],
    { cwd: 'examples/carrier-clients', encoding: 'utf8', windowsHide: true, timeout: 20_000 },
  )
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') context.skip('PowerShell 7 unavailable')
  expect(run.status, run.stderr || run.error?.message).toBe(0)
  checkReservations(JSON.parse(run.stdout))
})

it.skipIf(!exe)('reconciles Godot device reservations after activity changes without retrying effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'carrier-reservations-'))
  try {
    await cp('examples/carrier-clients/godot', dir, {
      recursive: true,
      filter: path => !path.split(/[\\/]/).includes('.godot'),
    })
    const run = spawnSync(exe!, ['--headless', '--path', dir, '--script', 'res://reservation_fixture.gd'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20_000,
      env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir, XDG_DATA_HOME: dir },
    })
    expect(run.status, run.stderr || run.error?.message).toBe(0)
    const trace = run.stdout.split(/\r?\n/).find(line => line.startsWith('RESERVATIONS '))
    expect(trace, run.stdout + run.stderr).toBeDefined()
    checkReservations(JSON.parse(trace!.slice('RESERVATIONS '.length)))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function exercise(
  lab: Awaited<ReturnType<typeof startCarrierLab>>,
  steps: readonly object[],
  options: { observatory?: boolean; alternate?: Awaited<ReturnType<typeof startCarrierLab>> } = {},
) {
  const native = await launchGodot(exe!, lab, { steps, ...options })
  try {
    const code = await native.exit
    const log = await readFile(native.log, 'utf8').catch(() => '')
    const consoleLog = await readFile(native.consoleLog, 'utf8').catch(() => '')
    const evidence = log.slice(-3500) + '\n' + consoleLog.slice(-3500)
    expect(code, evidence).toBe(0)
    const trace = consoleLog || log
    const rows = trace
      .split(/\r?\n/)
      .filter(line => line.startsWith('CARRIER_STEP '))
      .map(line => JSON.parse(line.slice('CARRIER_STEP '.length)))
    expect(rows, evidence).not.toHaveLength(0)
    expect(rows.map(row => [row.step, row.result])).toEqual(steps.map((_, index) => [index, 'ok']))
    return rows.at(-1)
  } finally {
    await native.close()
  }
}

it.skipIf(!exe)(
  'uses actual Godot snapshots/patches and queries a lost result, but retires inputs on a fresh Host grant',
  async () => {
    const lab = await startCarrierLab(),
      alternate = await startCarrierLab()
    const literal = '/act move {"locationId":"location:back-room"}'
    try {
      const finished = await exercise(
        lab,
        [
          readyRoom,
          { op: 'drop-on-ack', inputId: 'lost' },
          speak('lost', literal),
          { op: 'disconnected' },
          { op: 'reconnect' },
          readyRoom,
          result('lost', 'player.status'),
          { op: 'wait', path: 'history', contains: literal },
          move('move1', '前往 后室'),
          result('move1'),
          wait('scene.locationId', 'location:back-room'),
          move('move2', '前往 前室'),
          result('move2'),
          readyRoom,
          { op: 'frames', snapshots: 2, patches: 2 },
          { op: 'stale-view-baseline' },
          speak('resync', '原生视图重新同步。'),
          result('resync'),
          { op: 'frames', snapshots: 3 },
          { op: 'wait', path: 'history', contains: '原生视图重新同步。' },
          { op: 'replace-grant' },
          { op: 'rejected-old-query', inputId: 'lost' },
          readyRoom,
          speak('fresh', '新的本机授权只说这一句。'),
          result('fresh'),
          quit,
        ],
        { alternate },
      )
      expect(finished.snapshots).toBeGreaterThanOrEqual(4)
      expect((await lab.playerView()).history.filter(line => line.text.includes(literal))).toHaveLength(1)
      expect((await alternate.playerView()).history.filter(line => line.text.includes(literal))).toHaveLength(0)
      expect(
        (await alternate.playerView()).history.filter(line => line.text.includes('新的本机授权只说这一句。')),
      ).toHaveLength(1)
    } finally {
      await alternate.close()
      await lab.close()
    }
  },
  130_000,
)

it.skipIf(!exe)(
  'accepts a near-limit legal Carrier snapshot in native Godot',
  async () => {
    const lab = await startCarrierLab()
    try {
      const node = await carrierClient(lab.grant, lab.carrierToken)
      for (let i = 0; i < 48; i++) {
        const id = 'seed-' + i
        node!.send({
          type: 'player.input',
          id: 'request-' + i,
          inputId: id,
          kind: 'speak',
          payload: { text: '公开容量测试 ' + i + ' ' + '景'.repeat(1850) },
        })
        const confirmed = await node!.wait('player.result', row => row.inputId === id)
        expect(confirmed.committed, JSON.stringify(confirmed)).toBe(true)
      }
      node!.socket.close()
      await node!.close
      const finished = await exercise(lab, [
        readyRoom,
        { op: 'frames', snapshots: 1, bytes: 205 * 1024 },
        { op: 'wait', path: 'history', contains: '公开容量测试 47' },
        quit,
      ])
      expect(finished.snapshotBytes).toBeGreaterThan(65535)
      expect(finished.snapshotBytes).toBeLessThanOrEqual(256 * 1024)
      console.log('Native Godot snapshot bytes:', finished.snapshotBytes)
    } finally {
      await lab.close()
    }
  },
  160_000,
)

it.skipIf(!exe)(
  'settles once after Godot executes and loses the terminal delivery connection',
  async () => {
    const lab = await startCarrierObservatory()
    try {
      const finished = await exercise(
        lab,
        [
          ...start,
          move('align', label),
          result('align'),
          { op: 'device-wait', queued: 1, alignCount: 1, receiptAcks: 1 },
          { op: 'device-config', dropAfterApply: true, wake: true },
          speak('seal', '请扣稳中继', 'direct', ['character:companion']),
          { op: 'device-wait', queued: 2, alignCount: 1, sealCount: 1 },
          { op: 'disconnected' },
          { op: 'reconnect' },
          { op: 'device-wait', alignCount: 1, sealCount: 1, receiptAcks: 2 },
          { op: 'device-replay' },
          { op: 'device-wait', duplicates: 1, alignCount: 1, sealCount: 1 },
          { op: 'wait', path: 'history', contains: '暮宁确认了中继已经锁稳。' },
          quit,
        ],
        { observatory: true },
      )
      expect(finished.queued).toBeGreaterThanOrEqual(2)
      expect((await lab.playerView()).statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(1)
      expect(lab.calls.wakes).toBe(1)
    } finally {
      await lab.close()
    }
  },
  130_000,
)

it.skipIf(!exe)(
  'does not run a Godot device action if the original request never formally queues',
  async () => {
    const lab = await startCarrierObservatory()
    try {
      const finished = await exercise(
        lab,
        [
          ...start,
          { op: 'device-config', dropBeforeCheck: 'align' },
          move('never-queued', label),
          { op: 'device-wait', reservations: 1, alignCount: 0, receiptAcks: 0 },
          { op: 'disconnected' },
          { op: 'reconnect' },
          wait('status', 'error'),
          { op: 'device-wait', queueDenied: 1, alignCount: 0, sealCount: 0, receiptAcks: 0 },
          quit,
        ],
        { observatory: true },
      )
      expect(finished.queued).toBe(0)
      expect(finished.terminal).toBe('')
      const view = await lab.playerView()
      expect(view.activity?.active).toBe(true)
      expect(view.statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(0)
      expect(lab.calls.wakes).toBe(0)
    } finally {
      await lab.close()
    }
  },
  130_000,
)

it.skipIf(!exe)(
  'consumes a valid Godot menu before the receipt and still settles it; menu data stays out of player view',
  async () => {
    const lab = await startCarrierObservatory({ menu: true })
    try {
      await exercise(
        lab,
        [
          ...start,
          menu('character:player', 1, ['align', 'seal']),
          ack('accepted'),
          { op: 'menu-choices', label, equals: ['align'] },
          menu('character:player', 2, ['reflect']),
          ack('accepted'),
          { op: 'menu-choices', label, equals: ['reflect'] },
          menu('character:player', 1, ['align']),
          ack('stale'),
          { op: 'device-config', consumeMenu: true },
          choose('align', 'reflect'),
          result('align'),
          { op: 'device-wait', queued: 1, alignCount: 1, receiptAcks: 1 },
          ack('accepted'),
          menu('character:companion', 1, ['seal']),
          ack('accepted'),
          { op: 'device-config', wake: true },
          speak('seal', '请扣稳中继', 'direct', ['character:companion']),
          { op: 'device-wait', queued: 2, alignCount: 1, sealCount: 1, receiptAcks: 2 },
          quit,
        ],
        { observatory: true },
      )
      const view = await lab.playerView()
      expect(view.statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(1)
      expect(JSON.stringify(view)).not.toContain('godot-private-fixture')
    } finally {
      await lab.close()
    }
  },
  130_000,
)

it.skipIf(!exe).each(['expired', 'old-connection'] as const)(
  'does not physically execute a formally queued Godot action with %s context evidence',
  async mode => {
    const lab = await startCarrierObservatory({ menu: true, menuTtlMs: 3000 })
    try {
      const beforeApply =
        mode === 'expired'
          ? [{ op: 'device-config', holdApplyMs: 3200 }]
          : [{ op: 'device-config', dropBeforeApply: true }]
      const recover =
        mode === 'old-connection'
          ? [
              { op: 'disconnected' },
              { op: 'reconnect' },
              wait('activity.active', true),
              menu('character:player', 1, ['align']),
              ack('accepted'),
            ]
          : []
      const completed = await exercise(
        lab,
        [
          ...start,
          menu('character:player', 1, ['align']),
          ack('accepted'),
          ...beforeApply,
          choose('align', 'align'),
          ...recover,
          { op: 'device-wait', queued: 1, alignCount: 0, receiptAcks: 1, outcome: 'not-executed' },
          quit,
        ],
        { observatory: true },
      )
      expect(completed.terminal).toBe('not-executed')
      const db = new DatabaseSync(lab.databasePath, { readOnly: true })
      try {
        const row = db
          .prepare(
            "SELECT dispatch, json_extract(terminal_json,'$.outcome') AS outcome FROM external_action_intents WHERE method='align'",
          )
          .get()
        expect(row).toEqual({ dispatch: 'terminal', outcome: 'not-executed' })
      } finally {
        db.close()
      }
      expect((await lab.playerView()).statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(0)
    } finally {
      await lab.close()
    }
  },
  130_000,
)
