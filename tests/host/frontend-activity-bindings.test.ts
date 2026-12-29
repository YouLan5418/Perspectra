import { runInNewContext } from 'node:vm'
import { it, expect } from 'vitest'
import { DEFAULT_SCRIPT } from '../../packages/frontend/src/default-template.ts'

class Pane {
  dataset: Record<string, string> = {}
  hidden = false
  textContent = ''
  children: Pane[] = []
  append(...rows: Pane[]) {
    this.children.push(...rows)
  }
  replaceChildren() {
    this.children = []
  }
}
const local = { kind: 'activity', target: { kind: 'activity', id: 'ferry' }, id: 'stamp', label: '盖章' }
const bound = {
  kind: 'interact',
  activityBinding: { key: 'ferry', id: 'chart' },
  target: { kind: 'character', id: 'character:crew', name: '船工' },
  label: '确认航线',
  id: 'opaque',
  action: { parameters: { bindingId: 'source', arguments: { fixed: 5 } } },
  argumentSchema: { type: 'object', properties: { count: { type: 'integer' } } },
}
function stage() {
  const nodes = new Map<string, Pane>()
  function node(id: string) {
    if (!nodes.has(id)) nodes.set(id, new Pane())
    return nodes.get(id)!
  }
  const offers: Array<typeof bound> = []
  const code = DEFAULT_SCRIPT.slice(
    DEFAULT_SCRIPT.indexOf(' function renderActivity(view)'),
    DEFAULT_SCRIPT.indexOf(" node('activity-heading').onclick"),
  )
  const render = runInNewContext(code + '\nrenderActivity', {
    document: { querySelector: node, createElement: () => new Pane() },
    node,
    auto: false,
    openingHalted: false,
    PHASES: {},
    displayedScene: { recipients: [] },
    activityRows: () => [],
    activityKey: '',
    playback: { pending: () => false },
    publicText: (s: string) => (s?.startsWith('character:') ? '' : (s ?? '')),
    isMessage: (o: typeof bound) => o.action?.parameters.bindingId === 'experiment:message',
    appendAction: (box: Pane, offer: typeof bound) => {
      offers.push(offer)
      const child = new Pane()
      child.textContent = offer.label
      box.append(child)
    },
  }) as (view: unknown) => void
  return {
    show: (actions: unknown[], key = 'ferry') => {
      render({ status: 'ready', activity: { active: true, key, phase: 'first', title: '渡船' }, actions })
      return node('activity-options').children.map(e => e.textContent)
    },
    offers,
  }
}
it('uses current ordinary offers with matching activity bindings, keeping targets and the exact authorized submission', () => {
  const { show, offers } = stage()
  const other = { ...bound, id: 'second', target: { ...bound.target, name: '医生', id: 'character:doctor' } }
  expect(show([local, bound, other])).toEqual(['盖章', '确认航线 · 船工', '确认航线 · 医生'])
  expect(offers[0]).toEqual({ ...bound, label: '确认航线 · 船工' })
  expect(show([bound])).toEqual(['确认航线 · 船工'])
  expect(show([])).toEqual(['当前没有可执行的活动操作。'])
  expect(show([bound])).toEqual(['确认航线 · 船工'])
  expect(show([bound], 'new')).toEqual(['当前没有可执行的活动操作。'])
})
it('never invents an activity button from another binding, an ordinary operation, opaque name or message', () => {
  const { show } = stage()
  const untouched = [
    { ...bound, activityBinding: undefined },
    { ...bound, activityBinding: { key: 'elsewhere', id: 'chart' } },
    { ...bound, messageAttachment: true },
    { ...bound, action: { parameters: { bindingId: 'experiment:message' } } },
  ]
  expect(show(untouched)).toEqual(['当前没有可执行的活动操作。'])
  expect(show([...untouched, { ...bound, target: { ...bound.target, name: bound.target.id } }])).toEqual(['确认航线'])
})
it('puts a bound operation next to local activity actions in the action index, leaving its ordinary twin unchanged', () => {
  const code = DEFAULT_SCRIPT.slice(
    DEFAULT_SCRIPT.indexOf(' function indexCategory(option)'),
    DEFAULT_SCRIPT.indexOf(' function describeIndexInputs('),
  )
  const category = runInNewContext(code + '\nindexCategory', { isMessage: () => false }) as (o: unknown) => string
  expect(category(bound)).toBe('activity')
  expect(category({ ...bound, activityBinding: undefined })).toBe('character')
  expect(category({ ...bound, messageAttachment: true })).toBe('character')
  expect(category(local)).toBe('activity')
})
