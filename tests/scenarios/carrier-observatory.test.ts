import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import {
  awakeSpeech,
  companion,
  rewardSpeech,
  sealSpeech,
  startCarrierObservatory,
} from '../../examples/unity-carrier-bridge/observatory-demo.ts'

const executable = process.env.PERSPECTRA_CARRIER_UNITY_EXE
const option = (inputId: string, label: string) => ({ op: 'option', inputId, label })
const complete = (inputId: string) => ({ op: 'result', inputId, state: 'complete', committed: true })
const history = (contains: string) => ({ op: 'wait', path: 'history', contains })
const start = [
  option('start', '开始 修复雾港航标'),
  complete('start'),
  { op: 'wait', path: 'activity.active', equals: true },
]

async function exercise(lab: Awaited<ReturnType<typeof startCarrierObservatory>>, steps: readonly object[]) {
  const player = await lab.launch(executable, steps)
  const code = await player.exit
  const trace = await readFile(player.trace, 'utf8').catch(() => '')
  expect(
    code,
    trace +
      '\n' +
      (await readFile(player.log, 'utf8')
        .then(text => text.slice(-2500))
        .catch(() => '')),
  ).toBe(0)
  expect(
    trace
      .trim()
      .split(/\r?\n/)
      .map(line => JSON.parse(line)),
  ).toEqual(steps.map((_step, index) => ({ step: index, result: 'ok' })))
}
it.skipIf(!executable)(
  'settles one native Unity observatory repair after Unity executes and loses its receipt connection',
  async () => {
    const lab = await startCarrierObservatory()
    try {
      await exercise(lab, [
        ...start,
        { op: 'device-config', dropAfterApply: 'seal', wake: true },
        option('align', '校准黄铜反光镜'),
        complete('align'),
        { op: 'device-wait', alignCount: 1, sealCount: 0, reservations: 1, receiptAcks: 1 },
        {
          op: 'input',
          inputId: 'ask',
          kind: 'speak',
          payload: { text: sealSpeech, scope: 'direct', addresseeIds: [companion] },
        },
        { op: 'device-wait', alignCount: 1, sealCount: 1, reservations: 2, receiptAcks: 1, disconnected: true },
        { op: 'reconnect' },
        { op: 'device-wait', alignCount: 1, sealCount: 1, reservations: 2, receiptAcks: 2 },
        history(awakeSpeech),
        { op: 'device-replay' },
        { op: 'query', inputId: 'align' },
        complete('align'),
        { op: 'wait', path: 'status', equals: 'ready' },
        { op: 'device-wait', alignCount: 1, sealCount: 1, reservations: 2, receiptAcks: 2 },
        { op: 'quit' },
      ])
      const view = await lab.playerView()
      const db = new DatabaseSync(lab.databasePath, { readOnly: true })
      try {
        const events = db
          .prepare('SELECT event_type, data_json FROM events')
          .all()
          .map(row => ({ type: row.event_type, data: JSON.parse(String(row.data_json)) }))
        expect(
          events.filter(
            row =>
              row.type === 'status.updated' &&
              row.data.changes.some(
                (change: { key: string; value: unknown }) => change.key === 'observatory-medals' && change.value === 1,
              ),
          ),
        ).toHaveLength(1)
        expect(
          events.filter(
            row =>
              row.type === 'activity.updated' &&
              row.data.operation === 'receipt:beacon-restored' &&
              row.data.description === rewardSpeech,
          ),
        ).toHaveLength(1)
        expect(
          events
            .filter(
              row =>
                row.type === 'observation.upsert' &&
                row.data.value?.content?.eventNotice?.includes('The relay is sealed.'),
            )
            .map(row => row.data.value.observerId),
        ).toEqual([companion])
      } finally {
        db.close()
      }
      expect(view.history.filter(line => line.text.includes(awakeSpeech))).toHaveLength(1)
      expect(view.history.some(line => line.text.includes('The relay is sealed.'))).toBe(false)
      expect(view.statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(1)
      expect(view.activity?.active ?? false).toBe(false)
      expect(lab.calls).toEqual({ wakes: 1, sealOffers: 1 })
    } finally {
      await lab.close()
    }
  },
  120_000,
)

it.skipIf(!executable)(
  'does not arm a Unity reservation when the connection drops before the queued result',
  async () => {
    const lab = await startCarrierObservatory()
    try {
      await exercise(lab, [
        ...start,
        { op: 'device-config', dropBeforeCheck: 'align' },
        option('align-not-committed', '校准黄铜反光镜'),
        { op: 'device-wait', alignCount: 0, sealCount: 0, reservations: 1, receiptAcks: 0, disconnected: true },
        { op: 'reconnect' },
        { op: 'query', inputId: 'align-not-committed' },
        { op: 'wait', path: 'status', equals: 'error' },
        { op: 'device-wait', alignCount: 0, sealCount: 0, reservations: 1, receiptAcks: 0, queueDenied: 1 },
        { op: 'quit' },
      ])
      const view = await lab.playerView()
      expect(view.statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(0)
      expect(view.activity?.active).toBe(true)
      expect(lab.calls).toEqual({ wakes: 0, sealOffers: 0 })
    } finally {
      await lab.close()
    }
  },
  120_000,
)
