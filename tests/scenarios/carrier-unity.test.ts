import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { startCarrierLab } from '../../examples/unity-carrier-bridge/run-demo.ts'

const executable = process.env.PERSPECTRA_CARRIER_UNITY_EXE

it.skipIf(!executable)(
  'runs the native Unity player through the formal Host, reconnects, and completes a real activity',
  async () => {
    const lab = await startCarrierLab()
    try {
      const speech = '/act move {"locationId":"location:back-room"}'
      const input = { op: 'input', inputId: 'literal', kind: 'speak', payload: { text: speech } }
      const complete = (inputId: string) => ({ op: 'result', inputId, state: 'complete', committed: true })
      const wait = (path: string, equals: string | boolean) => ({ op: 'wait', path, equals })
      const select = (inputId: string, label: string) => ({ op: 'option', inputId, label })
      const steps = [
        wait('scene.locationId', 'location:front-room'),
        input,
        complete('literal'),
        { op: 'wait', path: 'history', contains: speech },
        wait('scene.locationId', 'location:front-room'),
        select('move-out', '前往 后室'),
        complete('move-out'),
        wait('scene.locationId', 'location:back-room'),
        { op: 'reconnect' },
        wait('scene.locationId', 'location:back-room'),
        { op: 'query', inputId: 'literal' },
        complete('literal'),
        input,
        complete('literal'),
        select('move-back', '前往 前室'),
        complete('move-back'),
        wait('scene.locationId', 'location:front-room'),
        select('start-weekend', '开始 讨论周末计划'),
        complete('start-weekend'),
        wait('activity.active', true),
        select('finish-weekend', '结束讨论'),
        complete('finish-weekend'),
        { op: 'wait', path: 'history', contains: '这次周末计划讨论结束' },
        { op: 'quit' },
      ]
      const player = await lab.launch(executable, steps)
      const code = await player.exit
      const trace = await readFile(player.trace, 'utf8').catch(() => '')
      expect(
        code,
        trace +
          '\n' +
          (await readFile(player.log, 'utf8')
            .then(text => text.slice(-1600))
            .catch(() => '')),
      ).toBe(0)
      expect(
        trace
          .trim()
          .split(/\r?\n/)
          .map(line => JSON.parse(line)),
      ).toEqual(steps.map((_step, index) => ({ step: index, result: 'ok' })))
      const last = await lab.playerView()
      expect(last.history.filter(line => line.player && line.text.includes(speech))).toHaveLength(1)
      expect(last.history.filter(line => line.text.includes('这次周末计划讨论结束'))).toHaveLength(1)
      expect(last.activity?.active ?? false).toBe(false)
    } finally {
      await lab.close()
    }
  },
  145_000,
)
