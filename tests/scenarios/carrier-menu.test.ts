import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { startCarrierMenu } from '../../examples/unity-carrier-bridge/menu-demo.ts'

const exe = process.env.PERSPECTRA_CARRIER_UNITY_EXE
const label = '校准黄铜反光镜'
const menu = (characterId: string, revision: number, skills: string[], secret: string) => ({
  op: 'device-menu',
  key: 'battle-menu',
  characterId,
  revision,
  value: { skills, secret },
})
const ack = (admission: string) => ({ op: 'device-menu-ack', admission })
const choices = (expected: string[]) => ({
  op: 'wait',
  path: "actions[?(@.label == '校准黄铜反光镜')].argumentSchema.properties.skill.enum",
  equals: expected,
})

it.skipIf(!exe)(
  'renders only the player menu and settles a real Unity effect after menu consumption',
  async () => {
    const lab = await startCarrierMenu()
    try {
      const steps = [
        { op: 'option', inputId: 'start', label: '开始 修复雾港航标' },
        { op: 'result', inputId: 'start', state: 'complete', committed: true },
        { op: 'wait', path: 'activity.active', equals: true },
        menu('character:companion', 1, ['seal'], 'private-companion-menu'),
        ack('accepted'),
        menu('character:player', 1, ['align', 'seal'], 'private-player-menu'),
        ack('accepted'),
        choices(['align']),
        menu('character:player', 2, ['reflect'], 'private-player-menu'),
        ack('accepted'),
        choices(['reflect']),
        menu('character:player', 1, ['align', 'seal'], 'private-player-menu'),
        ack('stale'),
        choices(['reflect']),
        { op: 'device-config', consumeMenu: true },
        { op: 'option', inputId: 'reflect', label, arguments: { skill: 'reflect' } },
        { op: 'result', inputId: 'reflect', state: 'complete', committed: true },
        { op: 'device-wait', alignCount: 1, sealCount: 0, reservations: 1, receiptAcks: 1 },
        ack('accepted'),
        { op: 'device-config', wake: true },
        {
          op: 'input',
          inputId: 'ask-seal',
          kind: 'speak',
          payload: {
            text: '请扣稳中继',
            scope: 'direct',
            addresseeIds: ['character:companion'],
          },
        },
        { op: 'device-wait', alignCount: 1, sealCount: 1, reservations: 2, receiptAcks: 2 },
        { op: 'wait', path: 'history', contains: '暮宁确认了中继已经锁稳。' },
        { op: 'quit' },
      ]
      const player = await lab.launch(exe, steps)
      const code = await player.exit
      if (code !== 0) console.log('Test input diagnostic:', await lab.carrierInputDiagnostic('reflect'))
      const trace = await readFile(player.trace, 'utf8').catch(() => '')
      expect(
        code,
        trace +
          '\n' +
          (await readFile(player.log, 'utf8')
            .then(s => s.slice(-2000))
            .catch(() => '')),
      ).toBe(0)
      expect(
        trace
          .trim()
          .split(/\r?\n/)
          .map(line => JSON.parse(line)),
      ).toEqual(steps.map((_, step) => ({ step, result: 'ok' })))
      const view = await lab.playerView()
      expect(view.actions.some(option => option.label === label)).toBe(false)
      expect(view.statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(1)
      expect(view.history.filter(line => line.text.includes('暮宁确认了中继已经锁稳。'))).toHaveLength(1)
      expect(lab.calls).toEqual({ wakes: 1, sealOffers: 1 })
      expect(JSON.stringify(view)).not.toMatch(/private-companion-menu|private-player-menu/)
      const db = new DatabaseSync(lab.databasePath, { readOnly: true })
      try {
        expect(
          db.prepare('SELECT method, dispatch, settlement, attempt FROM external_action_intents ORDER BY method').all(),
        ).toEqual([
          { method: 'align', dispatch: 'terminal', settlement: 'settled', attempt: 1 },
          { method: 'seal', dispatch: 'terminal', settlement: 'settled', attempt: 1 },
        ])
        expect(JSON.stringify(db.prepare('SELECT data_json FROM events').all())).not.toMatch(
          /private-companion-menu|private-player-menu/,
        )
      } finally {
        db.close()
      }
    } finally {
      await lab.close()
    }
  },
  120_000,
)
