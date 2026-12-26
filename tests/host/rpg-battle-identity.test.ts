import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgFixture } from '../support/rpg-fixture.ts'
import { rpgView } from '../support/rpg-stage-view.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

const player = 'character:player'
const companion = 'character:cheng'
const places = { [player]: 'location:ruin-1', [companion]: 'location:ruin-1' }
const decide = ({ context, continuation }: WorldJsonObject) => {
  const activity = (context as WorldJsonObject).activity as WorldJsonObject | undefined
  const game = activity?.game as WorldJsonObject | undefined
  return activity && game?.turn === companion && !continuation
    ? {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: companion },
          bindingId: activity.id,
          definitionRef: { id: 'activity:guard', version: 1 },
          arguments: { activityId: activity.id, revision: activity.revision },
        },
      }
    : { decision: 'abstain' }
}

it.each([false, true])(
  'submits the paid namesake from the stage regardless of skill order (reverse=%s)',
  async reverse => {
    const f = await openRpgFixture({
      places,
      decide,
      config(raw) {
        raw.maps[0].scripted = []
        raw.skills[1].name = raw.skills[0].name
        if (reverse) raw.skills.reverse()
      },
    })
    try {
      await f.runtime.submit('准备战斗。')
      const before = projectPlayerView(await f.runtime.state())
      const skills = rpgView(before)!.skills
      const paid = skills.find(s => s.costs?.some(cost => cost.amount === 3) && s.targets.includes('遗迹守卫'))!
      const free = skills.find(s => s.costs?.length === 0)!
      const option = before.actions.find(a => (a.argumentSchema?.properties as WorldJsonObject | undefined)?.skill)!
      const choices = (option.argumentSchema!.properties as WorldJsonObject).skill as WorldJsonObject
      expect.soft(choices.enum).toContain(paid.name)
      expect.soft(choices.enum).toContain(free.name)
      expect.soft(paid.name).not.toBe(free.name)
      expect.soft(paid.id).toBe('fire')
      expect.soft(free.id).toBe('strike')
      const after = await new FrontendActions(f.runtime).perform({
        requestId: randomUUID(),
        actionId: randomUUID(),
        operation: 'perform',
        payload: { optionId: option.id, arguments: { skill: paid.name, target: '遗迹守卫' } },
      })
      expect.soft(rpgView(after)!.units.find(u => u.team === 'enemy')!.hp).toBe(34)
      const game = (await f.runtime.state()).activity!.game as WorldJsonObject
      const units = (game.public as WorldJsonObject).units as WorldJsonObject[]
      expect(units.find(u => u.id === player)!.stats).toMatchObject({ mp: 5 })
    } finally {
      await f.close()
    }
  },
)

it.each(['golem-2', player])(
  'reserves existing unit IDs when spawning a duplicate golem alongside %s',
  async collision => {
    const f = await openRpgFixture({
      places,
      decide,
      config(raw) {
        raw.maps[0].scripted = []
        raw.enemies[collision] = { ...raw.enemies.golem, name: '哨兵', skills: [] }
        raw.maps[0].enemies = ['golem', 'golem', collision]
      },
    })
    try {
      await f.runtime.submit('准备战斗。')
      const before = projectPlayerView(await f.runtime.state())
      const units = rpgView(before)!.units
      expect.soft(new Set(units.map(u => u.id)).size).toBe(5)
      expect.soft(units.filter(u => u.id === collision)).toHaveLength(1)
      const option = before.actions.find(a => a.label.includes('防御'))!
      const after = await new FrontendActions(f.runtime).perform({
        requestId: randomUUID(),
        actionId: randomUUID(),
        operation: 'perform',
        payload: { optionId: option.id },
      })
      const battle = rpgView(after)!
      expect(battle.round).toBe(2)
      expect(battle.lastResult.match(/遗迹守卫2?使用普通攻击/gu)).toHaveLength(2)
      expect(battle.lastResult.match(/哨兵采取防御/gu)).toHaveLength(1)
    } finally {
      await f.close()
    }
  },
)
