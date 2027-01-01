import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  awakeSpeech,
  companion,
  sealSpeech,
  startCarrierObservatory,
} from '../unity-carrier-bridge/observatory-demo.ts'
import { startLabModel, type LiveBudget } from './lab-model.ts'

const after = '中继已经能用了么？等一下，先告诉我下一步该查哪里。'
const risk = 'carrier-lab-private-menu-marker'
const text = (value: unknown) => JSON.stringify(value) ?? ''
const context = (input: WorldJsonObject) => (input.context ?? {}) as WorldJsonObject
const actor = (input: WorldJsonObject) => (context(input).character as WorldJsonObject | undefined)?.characterId
const wake = (input: WorldJsonObject) =>
  text(context(input).stimulus).includes('The relay is sealed.') &&
  text(context(input).history).includes('The relay is sealed.')
const finish = (id: string) => ({ op: 'result', inputId: id, state: 'complete', committed: true })
const speak = (id: string, value: string) => ({
  op: 'input',
  inputId: id,
  kind: 'speak',
  payload: { text: value, scope: 'direct', addresseeIds: [companion] },
})
export async function runCarrierDemo(executable: string, live?: LiveBudget) {
  let issued = 0
  const model = await startLabModel({
    ...(live ? { live } : {}),
    selectedLive(kind, input) {
      if (kind !== 'decision' || actor(input) !== companion || input.continuation === true) return
      if (wake(input)) return 'A:after-receipt'
      if (text(context(input).stimulus).includes(after)) return 'A:continued-turn'
    },
    decision(input) {
      if (actor(input) !== companion || input.continuation === true) return { decision: 'abstain' }
      if (wake(input)) return { decision: 'publish', segments: [{ type: 'speech', text: awakeSpeech }] }
      if (text(context(input).stimulus).includes(after))
        return { decision: 'publish', segments: [{ type: 'speech', text: '先看面板信号稳不稳。' }] }
      if (issued === 0 && input.canPerform === true && text(context(input).stimulus).includes(sealSpeech)) {
        const offered = (
          context(input).affordances as
            | {
                interactions?: {
                  definitionRef: { id: string; version: number }
                  targetRef: WorldJsonObject
                  bindingId: string
                  arguments: WorldJsonObject
                }[]
              }[]
            | undefined
        )
          ?.flatMap(row => row.interactions ?? [])
          .find(operation => operation.definitionRef.id === 'status:observatory-seal')
        assert(offered, 'NPC must have a real currently allowed skill')
        issued++
        return {
          decision: 'perform',
          actionType: 'interact',
          parameters: {
            targetRef: offered.targetRef,
            definitionRef: offered.definitionRef,
            bindingId: offered.bindingId,
            arguments: { ...offered.arguments, skill: 'seal' },
          },
        }
      }
      return { decision: 'abstain' }
    },
  })
  try {
    const lab = await startCarrierObservatory({
      menu: true,
      menuTtlMs: 60_000,
      model: {
        models: model.models,
        close: model.close,
        decide: () => ({ decision: 'abstain' }),
      },
    })
    try {
      const menu = (characterId: string, revision: number, skill: string) => ({
        op: 'device-menu',
        key: 'battle-menu',
        characterId,
        revision,
        value: { skills: [skill], secret: risk },
      })
      const admitted = (admission: string) => ({ op: 'device-menu-ack', admission })
      const steps = [
        { op: 'option', inputId: 'start', label: '开始 修复雾港航标' },
        finish('start'),
        { op: 'wait', path: 'activity.active', equals: true },
        menu('character:player', 1, 'align'),
        admitted('accepted'),
        menu('character:player', 2, 'reflect'),
        admitted('accepted'),
        menu('character:player', 1, 'align'),
        admitted('stale'),
        { op: 'option', inputId: 'mirror', label: '校准黄铜反光镜', arguments: { skill: 'reflect' } },
        finish('mirror'),
        { op: 'device-wait', alignCount: 1, sealCount: 0, receiptAcks: 1 },
        menu(companion, 1, 'seal'),
        admitted('accepted'),
        { op: 'device-config', dropAfterApply: 'seal', wake: true },
        speak('seal', sealSpeech),
        { op: 'device-wait', alignCount: 1, sealCount: 1, receiptAcks: 1, disconnected: true },
        { op: 'reconnect' },
        { op: 'device-wait', alignCount: 1, sealCount: 1, receiptAcks: 2 },
        ...(live
          ? []
          : [{ op: 'wait', path: 'history', contains: awakeSpeech }, speak('follow-up', after), finish('follow-up')]),
        { op: 'device-replay' },
        { op: 'device-wait', alignCount: 1, sealCount: 1, receiptAcks: 2 },
        { op: 'quit' },
      ]
      const player = await lab.launch(executable, steps)
      const code = await player.exit
      const trace = await readFile(player.trace, 'utf8').catch(() => '')
      if (code !== 0) {
        const mirror = await lab.carrierInputDiagnostic('mirror')
        throw new Error(
          'Unity did not complete: ' +
            trace.trim().split('\n').at(-1) +
            '; mirror ' +
            JSON.stringify({ state: mirror.state, committed: mirror.committed }),
        )
      }
      assert.deepEqual(
        trace
          .trim()
          .split(/\r?\n/)
          .map(line => JSON.parse(line)),
        steps.map((_, step) => ({ step, result: 'ok' })),
      )
      if (live) {
        // The native operator has already left; let the opted-in wake complete before a new formal player turn.
        const stop = Date.now() + 56_000
        while (Date.now() < stop && !live.calls.some(row => row.label === 'A:after-receipt' && row.ms > 0))
          await delay(75)
        assert(
          live.calls.some(row => row.label === 'A:after-receipt'),
          'real wake was not sampled',
        )
        await lab.speakThroughHost('carrier-live-follow-up', after, companion)
      }
      const view = await lab.playerView()
      assert.equal(view.statusBar?.find(row => row.key === 'observatory-medals')?.value, 1)
      assert(!text(view).includes(risk) && !text(model.seen).includes(risk))
      assert.equal(issued, 1)
      const recognized = model.seen.filter(
        row => row.kind === 'decision' && actor(row.input) === companion && wake(row.input),
      )
      assert.equal(recognized.length, 1)
      const db = new DatabaseSync(lab.databasePath, { readOnly: true })
      try {
        const rows = db
          .prepare('SELECT method,attempt,dispatch,settlement FROM external_action_intents ORDER BY method')
          .all()
        assert.deepEqual(
          rows.map(row => ({ ...row })),
          ['align', 'seal'].map(method => ({ method, attempt: 1, dispatch: 'terminal', settlement: 'settled' })),
        )
      } finally {
        db.close()
      }
      return {
        nativeSteps: steps.length,
        staleMenuRejected: true,
        sealDispatches: issued,
        wakeCount: recognized.length,
        medals: 1,
        reconnected: true,
        followUpCommitted: true,
        followUpEntry: live ? 'HostFrontend' : 'NativeUnity',
        oldModelSkillAttempt: 'not elicited',
        ...(live
          ? {
              remarks: view.history
                .filter(line => !line.player && line.speaker === '暮宁')
                .slice(-4)
                .map(line => ({ speaker: line.speaker, text: line.text.slice(0, 180) })),
            }
          : {}),
      }
    } finally {
      await lab.close()
    }
  } finally {
    await model.close()
  }
}
