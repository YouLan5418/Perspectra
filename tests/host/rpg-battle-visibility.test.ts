import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgFixture, type RpgFixture } from '../support/rpg-fixture.ts'
import { rpgView } from '../support/rpg-stage-view.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

type Json = Record<string, any>
const player = 'character:player'
const companion = 'character:cheng'
const places = { [player]: 'location:ruin-1', [companion]: 'location:ruin-1' }
const updates = (f: RpgFixture) =>
  f
    .events()
    .filter(e => e.eventType === 'activity.updated')
    .map(e => (e.data as Json).state.game.public as Json)
const changes = (f: RpgFixture) =>
  f
    .events()
    .filter(e => e.eventType === 'status.updated')
    .flatMap(e => (e.data as Json).changes)

it.each([false, true])(
  'keeps real costs in adjudication and only publishes locally visible stats (visible=%s)',
  async visible => {
    const f = await openRpgFixture({
      places,
      config(raw) {
        raw.maps[0].scripted = []
        raw.stats[1].locations = [visible ? 'location:ruin-1' : 'location:ruin-2']
        raw.stats[1].label = '秘能'
      },
    })
    try {
      await f.runtime.submit('准备战斗。')
      const before = projectPlayerView(await f.runtime.state())
      const skill = rpgView(before)!.skills.find(skill => skill.name === '火球术')!
      expect(skill.unavailable).toBeUndefined()
      if (visible) expect(skill.costs).toEqual([{ label: '秘能', amount: 3 }])
      else expect(skill.costs).toBeUndefined()
      const option = before.actions.find(a => (a.argumentSchema?.properties as WorldJsonObject | undefined)?.skill)!
      await new FrontendActions(f.runtime).perform({
        requestId: randomUUID(),
        actionId: randomUUID(),
        operation: 'perform',
        payload: { optionId: option.id, arguments: { skill: skill.name, target: '遗迹守卫' } },
      })
      expect(changes(f)).toContainEqual({ holderId: player, key: 'rpg-mp', value: 5 })
      const states = updates(f)
      expect(states.length).toBeGreaterThanOrEqual(2)
      const contexts = f.inputs.flatMap(input => (input.context as Json).activity?.game?.public ?? [])
      expect(contexts.length).toBeGreaterThan(0)
      if (visible) {
        expect(states[0]!.队伍).toContain('秘能 8')
        expect(states.at(-1)!.队伍).toContain('秘能 5')
        expect(contexts[0].units.find((u: Json) => u.id === player).stats.mp).toBe(5)
      } else {
        for (const pub of [...states, ...contexts]) {
          expect.soft(pub.队伍).not.toContain('秘能')
          expect.soft(pub.units.filter((u: Json) => u.team === 'party').some((u: Json) => 'mp' in u.stats)).toBe(false)
        }
      }
    } finally {
      await f.close()
    }
  },
)

it('retains a generic unavailable hint when hidden funds run out', async () => {
  const f = await openRpgFixture({
    places,
    config(raw) {
      raw.maps[0].scripted = []
      raw.stats[1].locations = ['location:ruin-2']
      raw.characters[player].stats.mp = 1
    },
  })
  try {
    await f.runtime.submit('准备战斗。')
    const view = rpgView(projectPlayerView(await f.runtime.state()))!
    expect(view.skills.find(skill => skill.name === '火球术')).toEqual({
      name: '火球术',
      targets: ['遗迹守卫'],
      unavailable: '当前不可用',
    })
    expect(view.skills.find(skill => skill.name === '普通攻击')?.unavailable).toBeUndefined()
    expect(updates(f)[0]!.units[0].stats).not.toHaveProperty('mp')
  } finally {
    await f.close()
  }
})

it('does not name a hidden resource in the public failure of a scripted cast', async () => {
  const f = await openRpgFixture({
    places,
    config(raw) {
      raw.stats[1].locations = ['location:ruin-2']
      raw.stats[1].label = '秘能'
      raw.characters[companion].stats.mp = 1
    },
  })
  try {
    await f.runtime.submit('准备战斗。')
    const history = updates(f)
      .map(pub => pub.lastResult)
      .join(' ')
    expect(history).toContain('写死的技能不可用')
    expect(history).not.toContain('秘能')
    expect(changes(f)).not.toContainEqual({ holderId: companion, key: 'rpg-mp', value: -2 })
  } finally {
    await f.close()
  }
})

it('keeps hidden party HP out of the activity and hit descriptions while settling damage', async () => {
  const f = await openRpgFixture({
    places,
    config(raw) {
      raw.stats[0].locations = ['location:ruin-2']
      raw.maps[0].scripted = []
      raw.characters[player].stats.hp = 21
      raw.characters[companion].speed = 1
    },
  })
  try {
    await f.runtime.submit('准备战斗。')
    const before = projectPlayerView(await f.runtime.state())
    expect(rpgView(before)).toBeUndefined()
    const guard = before.actions.find(a => a.label.includes('防御'))!
    await new FrontendActions(f.runtime).perform({
      requestId: randomUUID(),
      actionId: randomUUID(),
      operation: 'perform',
      payload: { optionId: guard.id },
    })
    expect(changes(f)).toContainEqual({ holderId: player, key: 'rpg-hp', value: 17 })
    for (const pub of updates(f)) {
      const unit = pub.units.find((u: Json) => u.id === player)
      expect.soft(unit.hp).toBeNull()
      expect.soft(unit.maxHp).toBeNull()
      expect.soft(unit.stats).not.toHaveProperty('hp')
      expect.soft(pub.队伍).not.toContain('21')
      expect.soft(pub.lastResult).not.toContain('21 → 17')
    }
  } finally {
    await f.close()
  }
})
