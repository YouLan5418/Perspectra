import { expect, it } from 'vitest'
import { characterTurnCall } from '@perspectra/providers/chat'
import { prepareToolCall } from '../chat/character-turn-call.ts'

const mindPolicies = { activeHabits: [{ habitId: 'walk', version: 2, summary: '雨后散步' }] }
for (const prepare of [characterTurnCall, prepareToolCall]) {
  it(prepare.name + ' only offers retirement on unrestricted steps with active habits', () => {
    const base = { continuation: false, context: { character: { characterId: 'npc' } } }
    const normal = prepare(base)
    expect(JSON.stringify(normal)).not.toMatch(/retire_habit|habitId|mindPolicies/)
    const request = { ...base, decisionId: 'diagnostic', context: { ...base.context, mindPolicies } }
    for (const limited of [
      { ...request, expressionOnly: true },
      { ...request, context: { ...request.context, activity: {} } },
      { ...request, context: { ...request.context, mindPolicies: { activeHabits: [] } } },
    ]) {
      const call = prepare(limited)
      const baseline = prepare({ ...limited, context: { ...limited.context, mindPolicies: { activeHabits: [] } } })
      expect(call.schema).toEqual(baseline.schema)
      if ('activity' in limited.context) expect(call.catalog!.actions.move).toBeUndefined()
      else expect(call.schema).toEqual(normal.schema)
      expect(call.messages[0]).toEqual(normal.messages[0])
      expect(JSON.stringify(call)).not.toContain('retire_habit')
    }
    const call = prepare({ ...request, canPerform: false })
    expect(JSON.stringify(call.schema)).toContain('retire_habit')
    expect(JSON.stringify(call.schema)).not.toContain('雨后散步')
    const rendered = call.rendered!.input
    expect(rendered).not.toHaveProperty('decisionId')
    expect(rendered.context.mindPolicies).toEqual(mindPolicies)
  })
}
