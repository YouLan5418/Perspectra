import { expect, it } from 'vitest'
import { itemIndex } from '@perspectra/host/editor/item-placement'
import { initialValues, type WorldRecord } from '@perspectra/world-pack/editor-fields'
import { cognitionRows } from './cognition-matrix.ts'

function item(id: string, containerId = '', access = ''): WorldRecord {
  return {
    kind: 'item',
    id,
    name: id,
    file: 'entities.json',
    values: { ...initialValues('item'), locationId: 'hall', access, containerId },
  }
}
const actor = (id: string, initialLocationId: string): WorldRecord => ({
  id,
  name: id,
  values: { initialLocationId },
  kind: 'character',
  file: 'actors.json',
})
const box = (id: string, parent?: string) => item(id, parent, 'open-opaque')

it('tracks custody through nested containers with independent visibility gates', () => {
  const outer = item('柜', '', 'closed-opaque')
  const rows = [
    actor('甲', 'hall'),
    actor('乙', 'hall'),
    actor('丙', 'elsewhere'),
    outer,
    item('盒', '柜', 'closed-transparent'),
    item('信', '盒'),
  ]
  const evidence = () => cognitionRows(rows, [], {}, []).map(row => row.cells.items.find(i => i.label === '信'))
  expect(evidence()[0]).toMatchObject({ status: 'isolated', reason: expect.stringContaining('柜关闭且不透明') })
  outer.values.access = 'open-opaque'
  outer.values.holderId = '甲'
  expect(evidence()).toMatchObject([
    { status: 'carried', reason: expect.stringContaining('盒关闭且透明') },
    { status: 'isolated' },
    undefined,
  ])
  const index = itemIndex(rows)
  const moved = index.place(outer.values, 'character:丙')
  expect(moved).toMatchObject({ holderId: '丙', containerId: '', locationId: 'elsewhere' })
  expect(index.place(moved, '')).toMatchObject({ holderId: '', containerId: '', locationId: 'elsewhere' })
  expect(index.place(moved, 'item:盒')).toMatchObject({ holderId: '', containerId: '盒', locationId: 'hall' })
})

it('excludes self, descendants, deep subtrees and full containers while retaining the current parent', () => {
  const full = Array.from({ length: 64 }, (_, i) => item('k' + i, 'd'))
  const index = itemIndex([box('a'), box('b', 'a'), box('c', 'b'), box('d', 'c'), box('x'), box('y', 'x'), ...full])
  const candidates = (r: WorldRecord) => index.containers(r.id, r.values).map(c => c.id)
  expect(candidates(box('x'))).toEqual(['a', 'b'])
  expect(candidates(box('a'))).toEqual([])
  expect(candidates(item('new'))).not.toContain('d')
  expect(candidates(full[0]!)).toContain('d')
  expect(candidates(box('k0'))).not.toContain('d')
})
