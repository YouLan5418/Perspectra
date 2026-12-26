import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import { rmSync } from 'node:fs'
import { assembleRoleplay, officialRpgContent } from '../../apps/host/src/official-bundle.ts'
import { GameplayRuntime } from '../../apps/host/src/gameplay/gameplay-runtime.ts'
import type { CharacterId } from '@perspectra/sdk/contracts'
import { FrontendActions, projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { copyRpgFixture, openRpgWorld, openRpgFixture, type RpgFixture } from '../support/rpg-fixture.ts'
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

it('filters balances on a retired v3 battle even after its map stops spawning enemies', async () => {
  const { root, pack, data } = copyRpgFixture({
    places,
    config(raw) {
      raw.maps[0].scripted = []
      raw.stats[1].locations = ['location:ruin-2']
      raw.stats[1].label = '秘能'
      raw.characters[player].stats.mp = 1
    },
  })
  onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const open = (legacy: boolean) =>
    openRpgWorld(pack, data, {
      composition: assembleRoleplay({
        content: [
          {
            ...officialRpgContent,
            identity: { legacy },
            generate(value, book) {
              const raw = structuredClone(value) as Json
              if (legacy) delete raw.stats[1].locations
              else raw.maps[0].enemies = []
              return officialRpgContent.generate(raw, book)
            },
          },
        ],
      }),
    })
  const first = await open(true)
  let previous: ReturnType<typeof first.events>
  try {
    await first.runtime.submit('准备战斗。')
    const activity = projectPlayerView(await first.runtime.state()).activity!
    await first.runtime.activityAction({
      activityKey: 'rpg-map-ruin-1',
      activityId: activity.id!,
      revision: activity.revision!,
      operation: 'flee',
      parameters: {},
      requestId: 'legacy-flee',
    })
    previous = first.events()
    const prior = (previous.findLast(e => e.eventType === 'activity.updated')!.data as Json).state.game
    expect(prior.active).toBe(false)
    expect(prior.public.队伍).toContain('秘能 1')
  } finally {
    await first.close()
  }
  const reopened = await open(false)
  try {
    const view = projectPlayerView(await reopened.runtime.state())
    const ended = view.activities!.find(entry => entry.key === 'rpg-map-ruin-1')!
    expect(ended.active).toBe(false)
    const pub = ended.public as Json
    expect(pub.units.find((unit: Json) => unit.id === player).stats).not.toHaveProperty('mp')
    expect(pub.队伍).not.toContain('秘能')
    expect(rpgView(view)).toBeUndefined()
    expect(reopened.events()).toEqual(previous)
  } finally {
    await reopened.close()
  }
})

it.each([true, false])(
  'projects a pre-filter v3 battle at cold open without changing its committed facts (hidden HP=%s)',
  async hiddenHp => {
    const { root, pack, data } = copyRpgFixture({
      places,
      config(raw) {
        raw.maps[0].scripted = []
        if (hiddenHp) raw.stats[0].locations = ['location:ruin-2']
        raw.stats[1].locations = ['location:ruin-2']
        raw.stats[1].label = '秘能'
        raw.characters[player].stats.hp = 21
        raw.characters[player].stats.mp = 1
        raw.characters[companion].speed = 1
      },
    })
    onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
    // A data-v3 writer published all balances. Produce that layout through normal
    // gameplay without changing the package, store, or the reader under test.
    const first = await openRpgWorld(pack, data, {
      composition: assembleRoleplay({
        content: [
          {
            ...officialRpgContent,
            identity: { legacyBalances: true },
            generate(value, pack) {
              const raw = structuredClone(value) as Json
              for (const stat of raw.stats) delete stat.locations
              return officialRpgContent.generate(raw, pack)
            },
          },
        ],
      }),
    })
    let previous: ReturnType<typeof first.events>
    try {
      await first.runtime.submit('准备战斗。')
      previous = first.events()
      const prior = (previous.findLast(e => e.eventType === 'activity.updated')!.data as Json).state.game.public
      expect(prior.队伍).toContain('秘能 1')
      expect(prior.units.find((u: Json) => u.id === player)).toMatchObject({ hp: 21, stats: { mp: 1 } })
    } finally {
      await first.close()
    }
    // Capture the Host's live native projection service without replacing its behavior.
    const reading = vi.spyOn(GameplayRuntime.prototype, 'playerView')
    onTestFinished(() => reading.mockRestore())
    const reopened = await openRpgWorld(pack, data)
    try {
      const before = await reopened.runtime.state()
      const view = projectPlayerView(before)
      expect(view.activity?.active).toBe(true)
      const selected = view.activities!.find(row => row.active)!
      const native = reading.mock.contexts.at(-1)
      if (!(native instanceof GameplayRuntime)) throw new Error('native projection service was not called')
      const npc = native.projectContext(reopened.events(), companion as CharacterId, {}) as Json
      expect(npc.activity.game.private).not.toHaveProperty('unavailableSkills')
      expect(native.projectActivityView(selected.key, companion, npc.activity)).toEqual(npc.activity)
      for (const pub of [
        view.activity!.public,
        selected.public,
        (before.activity!.game as Json).public,
        npc.activity.game.public,
      ] as Json[]) {
        const own = pub.units.find((u: Json) => u.id === player)
        expect.soft(own.stats).not.toHaveProperty('mp')
        expect.soft(pub.队伍).not.toContain('秘能')
        if (hiddenHp) {
          expect.soft(own.hp).toBeNull()
          expect.soft(own.maxHp).toBeNull()
          expect.soft(own.standing).toBe(true)
          expect.soft(own.stats).not.toHaveProperty('hp')
          expect.soft(pub.队伍).not.toContain('21/')
        } else expect(own.hp).toBe(21)
        expect(pub.units.find((u: Json) => u.team === 'enemy').hp).toBeGreaterThan(0)
      }
      expect.soft(view.activity!.private).toMatchObject({ unavailableSkills: expect.arrayContaining(['fire']) })
      if (hiddenHp) expect.soft(rpgView(view)).toBeUndefined()
      else
        expect.soft(rpgView(view)?.skills.find(s => s.name === '火球术')).toMatchObject({ unavailable: '当前不可用' })
      expect(reopened.events()).toEqual(previous)
      expect(reopened.inputs).toHaveLength(0)
      const guard = view.actions.find(a => a.label.includes('防御'))!
      await new FrontendActions(reopened.runtime).perform({
        requestId: randomUUID(),
        actionId: randomUUID(),
        operation: 'perform',
        payload: { optionId: guard.id },
      })
      expect(
        reopened
          .events()
          .filter(e => e.eventType === 'status.updated')
          .flatMap(e => (e.data as Json).changes),
      ).toContainEqual({ holderId: player, key: 'rpg-hp', value: 17 })
      expect(reopened.events().slice(0, previous.length)).toEqual(previous)
    } finally {
      await reopened.close()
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
      id: 'fire',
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
