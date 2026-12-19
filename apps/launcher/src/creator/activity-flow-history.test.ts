import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import { newFlow, removeNode } from './activity-flow-model.ts'
import { useFlowHistory } from './activity-flow-history.ts'

function open() {
  const flow = ref(newFlow('station'))
  return { flow, history: useFlowHistory(flow) }
}

describe('activity canvas undo', () => {
  it('restores deleted content, layout and connected edges in one step', async () => {
    const { flow, history } = open()
    const original = newFlow('station')
    removeNode(flow.value, 'finish')
    await nextTick()
    expect(flow.value.edges).toHaveLength(0)
    expect(history.replay(false)).toBe(true)
    await nextTick()
    expect(flow.value).toEqual(original)
    expect(history.canUndo.value).toBe(false)
    expect(history.replay(true)).toBe(true)
    await nextTick()
    expect(flow.value.nodes).toHaveLength(1)
    expect(flow.value.edges).toHaveLength(0)
    expect(history.canRedo.value).toBe(false)
  })

  it('groups typing, retains history on save, and cuts off redo after another edit', async () => {
    const { flow, history } = open()
    history.textFocus(true)
    flow.value.title = '站'
    await nextTick()
    flow.value.title = '站台'
    await nextTick()
    history.textFocus(false)
    flow.value = JSON.parse(history.snapshot.value)
    await nextTick()
    history.replay(false)
    await nextTick()
    expect(flow.value.title).toBe(newFlow('station').title)
    expect(history.canUndo.value).toBe(false)
    expect(history.canRedo.value).toBe(true)
    flow.value.title = '候车厅'
    await nextTick()
    expect(history.canRedo.value).toBe(false)
  })

  it('limits memory, clears on externally reloaded data or a different graph', async () => {
    const { flow, history } = open()
    for (let i = 1; i <= 40; i++) {
      flow.value.title = String(i)
      await nextTick()
    }
    while (history.replay(false)) await nextTick()
    expect(flow.value.title).toBe('8')
    history.clear()
    expect(history.canRedo.value).toBe(false)
    flow.value.title = '新标题'
    await nextTick()
    flow.value = newFlow('platform')
    await nextTick()
    expect(history.replay(false)).toBe(false)
    expect(flow.value.key).toBe('platform')
  })
})
