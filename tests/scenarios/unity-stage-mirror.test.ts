import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import {
  openRpgStageMirror,
  projectRpgStageMirror,
  type StageMirrorFrame,
} from '../../apps/host/src/runtime/stage-mirror.ts'
import { startStageMirrorLab, type Draw, type MirrorGrant } from '../../examples/unity-stage-mirror/harness.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

const executable = process.env.PERSPECTRA_STAGE_MIRROR_PLAYER

function fetchStage(grant: MirrorGrant, tweaks: RequestInit = {}) {
  return fetch(grant.endpoint, {
    ...tweaks,
    headers: {
      authorization: 'Bearer ' + grant.token,
      'x-perspectra-stage-activity': grant.activityId,
      ...tweaks.headers,
    },
    signal: AbortSignal.timeout(7000),
  })
}

it('reduces the already-scoped RPG projection, without carrying arbitrary stage fields', () => {
  const payload = {
    kind: 'official-rpg-battle',
    activityId: 'activity:actual',
    revision: 7,
    round: 2,
    units: [{ name: 'Guard', team: 'enemy', hp: 21, maxHp: 30, private: 'fixture' }],
    hidden: { modelPrompt: 'fixture' },
  }
  const stage = {
    moduleId: 'official-rpg',
    renderer: 'official-rpg.battle',
    activityKey: 'rpg-map-ruin-1',
    activityId: 'activity:actual',
    revision: 7,
    payload: payload as WorldJsonObject,
  }
  expect(projectRpgStageMirror(stage)).toEqual({
    version: 1,
    activityId: 'activity:actual',
    revision: 7,
    round: 2,
    units: [{ name: 'Guard', team: 'enemy', hp: 21, maxHp: 30 }],
  })
  expect(projectRpgStageMirror({ ...stage, moduleId: 'pack-lookalike' })).toBeUndefined()
  expect(projectRpgStageMirror({ ...stage, revision: 8 })).toBeUndefined()
  expect(projectRpgStageMirror({ ...stage, activityId: 'activity:older' })).toBeUndefined()
})

it('rejects unbound callers, never accepts mutations, and retires the old activity even if it reappears', async () => {
  const original = {
    moduleId: 'official-rpg',
    renderer: 'official-rpg.battle',
    activityKey: 'rpg-map-ruin-1',
    activityId: 'activity:bound',
    revision: 7,
    payload: {
      kind: 'official-rpg-battle',
      activityId: 'activity:bound',
      revision: 7,
      round: 1,
      units: [{ name: 'Guard', team: 'enemy', hp: 8, maxHp: 10 }],
    },
  }
  let stage: typeof original | null = original
  const grant = await openRpgStageMirror(async () => stage)
  try {
    expect((await fetchStage(grant, { headers: { authorization: 'Bearer ' + '1'.repeat(64) } })).status).toBe(401)
    expect((await fetchStage(grant, { headers: { 'x-perspectra-stage-activity': 'activity:wrong' } })).status).toBe(403)
    expect((await fetchStage(grant, { method: 'POST' })).status).toBe(405)
    expect((await fetchStage(grant)).status).toBe(200)
    stage = { ...original, activityId: 'activity:next', payload: { ...original.payload, activityId: 'activity:next' } }
    expect(await fetchStage(grant).then(r => r.json())).toEqual({ error: 'stage-left' })
    stage = original
    expect((await fetchStage(grant)).status).toBe(410)
  } finally {
    await grant.close()
  }
})

it.skipIf(!executable)(
  'mirrors formal RPG play in the actual Unity Windows GUI and reconnects to only the current authorized stage',
  async () => {
    const lab = await startStageMirrorLab()
    try {
      // Opening a normal player Host alone has not opened any mirror route.
      expect((await lab.browser('/stage-mirror/v1/view')).status).toBe(404)
      expect((await lab.browserView()).activityStage).toBeDefined()
      const grant = await lab.grant()
      expect((await fetchStage(grant, { headers: { authorization: 'Bearer ' + lab.browserAuth } })).status).toBe(401)
      expect((await fetchStage(grant, { headers: { 'x-perspectra-stage-activity': 'activity:older' } })).status).toBe(
        403,
      )
      expect((await fetchStage(grant, { headers: { origin: 'http://127.0.0.1' } })).status).toBe(401)
      expect((await fetchStage(grant, { method: 'POST' })).status).toBe(405)
      const expected = async () => {
        const projected = projectRpgStageMirror((await lab.browserView()).activityStage)
        expect(projected).toBeDefined()
        return projected!
      }
      const initial = await expected()
      expect(await fetchStage(grant).then(r => r.json())).toEqual(initial)
      expect(Object.keys(initial).sort()).toEqual(['activityId', 'revision', 'round', 'units', 'version'])
      const eventually = <T>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 15000, interval: 100 })
      const displayed = (unity: ReturnType<typeof lab.launch>, view: StageMirrorFrame, outcome: Draw['outcome']) =>
        eventually(() => {
          expect(unity.draws().at(-1), unity.diagnostics()).toMatchObject({
            pid: unity.pid,
            outcome,
            activityId: view.activityId,
            revision: view.revision,
            round: view.round,
            units: view.units,
          })
        })
      const useSkill = async (skill: string) => {
        const view = await lab.browserView()
        const option = view.actions.find(
          option =>
            option.argumentSchema?.properties && 'skill' in (option.argumentSchema.properties as WorldJsonObject),
        )!
        expect(option).toBeDefined()
        const result = await lab.perform(option.id, { skill, target: '遗迹守卫' })
        expect(result.status).toBe(200)
        return result.data
      }
      const attack = async () => {
        await useSkill('普通攻击')
        return expected()
      }
      const hp = (frame: StageMirrorFrame) => frame.units.find(unit => unit.team === 'enemy')!.hp
      const first = lab.launch(grant, executable!)
      const initialModelCalls = lab.modelCalls()
      await displayed(first, initial, 'snapshot')
      expect(lab.modelCalls()).toBe(initialModelCalls)
      const one = await attack()
      expect(hp(one)).toBeLessThan(hp(initial))
      await displayed(first, one, 'updated')
      const two = await attack()
      expect(hp(two)).toBeLessThan(hp(one))
      await displayed(first, two, 'updated')
      await first.stop()

      // The browser still owns both moves while no Unity process is running.
      const missed = await attack()
      const latest = await attack()
      expect(hp(latest)).toBeLessThan(hp(missed))
      expect(latest.revision).toBeGreaterThan(missed.revision)
      const second = lab.launch(grant, executable!)
      expect(second.pid).not.toBe(first.pid)
      await displayed(second, latest, 'snapshot')
      await delay(550)
      expect(second.draws().filter(row => row.activityId)).toMatchObject([
        {
          activityId: latest.activityId,
          revision: latest.revision,
          outcome: 'snapshot',
        },
      ])

      const expiry = await lab.grant(50)
      await delay(90)
      expect(await fetchStage(expiry).then(r => r.json())).toEqual({ error: 'expired' })
      const manual = await lab.grant()
      manual.revoke()
      expect(await fetchStage(manual).then(r => r.json())).toEqual({ error: 'revoked' })
      expect((await fetchStage(grant)).status).toBe(200)

      const suspend = (await lab.browserView()).actions.find(option => option.label.startsWith('暂停'))!
      expect((await lab.perform(suspend.id)).status).toBe(200)
      await eventually(() =>
        expect(second.draws().at(-1)).toMatchObject({ outcome: 'cleared', activityId: '', units: [] }),
      )
      const continueAction = (await lab.browserView()).actions.find(option => option.label.startsWith('继续'))!
      expect((await lab.perform(continueAction.id)).status).toBe(200)
      expect((await fetchStage(grant)).status).toBe(410)
      const reauthorized = await lab.grant()
      expect(reauthorized.token).not.toBe(grant.token)
      const third = lab.launch(reauthorized, executable!)
      await displayed(third, await expected(), 'snapshot')
      await useSkill('火球术')
      expect((await useSkill('火球术')).activityStage).toBeNull()
      await eventually(() =>
        expect(third.draws().at(-1)).toMatchObject({ outcome: 'cleared', activityId: '', units: [] }),
      )
      expect((await lab.browserView()).activityStage).toBeNull()
      expect((await fetchStage(reauthorized)).status).toBe(410)
      console.log('Unity RPG mirror verified', {
        visibleRounds: [initial, one, two].map(frame => [frame.round, frame.revision, hp(frame)]),
        reconnect: [latest.round, latest.revision, hp(latest)],
        replayedIntermediateFrames: 0,
        clearedOnVictory: true,
      })
    } finally {
      await lab.close()
    }
  },
  120_000,
)
