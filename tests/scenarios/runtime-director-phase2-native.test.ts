import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { startDirectorPhase2Lab } from '../../examples/runtime-creation/phase2-demo.ts'
import { launchDirectorUnity } from '../../examples/runtime-creation/director-native.ts'
import { launchGodot } from '../../examples/carrier-clients/run-godot-demo.ts'
import { greenhousePhase2Batch, greenhouseRetirement } from '../../examples/runtime-creation/greenhouse.ts'

const engine = [
  { name: 'Unity', exe: process.env.PERSPECTRA_DIRECTOR_UNITY_EXE },
  { name: 'Godot', exe: process.env.PERSPECTRA_GODOT_EXE },
]
const option = (inputId: string, label: string) => ({ op: 'option', inputId, label })
const wait = (path: string, equals: string | boolean) => ({ op: 'wait', path, equals })
const model = (count: number, fallback: number) => ({ op: 'presentation', count, fallback })
const done = (inputId: string) => ({ op: 'result', inputId, state: 'complete', committed: true })
const lines = (text: string, name: string) =>
  name === 'Unity'
    ? text
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map(s => JSON.parse(s))
    : text
        .split(/\r?\n/u)
        .filter(s => s.startsWith('CARRIER_STEP '))
        .map(s => JSON.parse(s.slice('CARRIER_STEP '.length)))

for (const { name, exe } of engine) {
  it.skipIf(!exe)(
    'lets the native ' + name + ' carrier use placeholders, re-pair after publication without replay, and settle once',
    async () => {
      const lab = await startDirectorPhase2Lab()
      let native: { trace: string; log: string; exit: Promise<number | null>; close(): Promise<void> } | undefined
      try {
        const steps = [
          wait('scene.locationId', 'location:front-room'),
          model(0, 0),
          { op: 'disconnected' },
          { op: 'reconnect', afterPublication: true },
          wait('scene.locationId', 'location:front-room'),
          model(0, 0),
          option('greenhouse', '前往 旧温室'),
          done('greenhouse'),
          wait('scene.locationName', '旧温室'),
          model(2, 1),
          option('calendar', '快进到两天后的深夜'),
          done('calendar'),
          option('back', '前往 后室'),
          done('back'),
          model(0, 0),
          option('key', '找出水阀钥匙'),
          done('key'),
          option('return', '前往 旧温室'),
          done('return'),
          model(2, 1),
          option('start', '开始 温室委托'),
          done('start'),
          wait('activity.active', true),
          option('draw', '抽取候选'),
          done('draw'),
          option('accept', '接受委托'),
          done('accept'),
          option('claim', '交付委托'),
          done('claim'),
          option('leave', '离开'),
          done('leave'),
          { op: 'reconnect' },
          model(2, 1),
          { op: 'quit' },
        ]
        if (name === 'Unity') native = await launchDirectorUnity(exe!, lab, steps)
        else {
          const godot = await launchGodot(exe!, lab, { steps, directorPresentation: true })
          native = { ...godot, trace: godot.consoleLog }
        }
        const player = native
        const trace = async () => readFile(player.trace, 'utf8').catch(() => '')
        await vi.waitFor(
          async () =>
            expect(lines(await trace(), name)).toContainEqual(expect.objectContaining({ step: 1, result: 'ok' })),
          { timeout: 20_000 },
        )
        const draft = lab.runtime.director.prepare(greenhousePhase2Batch)
        lab.runtime.director.propose(draft.ticket!)
        expect(await lab.runtime.confirmDirector(draft.ticket!)).toMatchObject({ status: 'loaded' })
        // The old connection can close before the new generation accepts upgrades.
        await writeFile(join(dirname(player.trace), 'director-publication.ready'), '')
        const status = await player.exit
        expect(
          status,
          (await trace()).slice(-4200) + '\n' + (await readFile(player.log, 'utf8').catch(() => '')).slice(-1600),
        ).toBe(0)
        expect(lines(await trace(), name).map(row => [row.step, row.result])).toEqual(steps.map((_, i) => [i, 'ok']))
        const last = await lab.frontend.view()
        expect(last.statusBar?.find(s => s.key === 'garden-stamps')?.value).toBe(1)
        expect(last.history.filter(row => row.text.includes('温室开放了，找到水阀钥匙'))).toHaveLength(1)
        expect(lab.runtime.director.prepare(greenhouseRetirement).ticket).toBeTypeOf('string')
      } finally {
        await native?.close()
        await lab.close()
      }
    },
    120_000,
  )
}
