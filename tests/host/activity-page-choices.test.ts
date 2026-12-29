import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { ACTIVITY_PAGE_CLIENT } from '../../apps/host/src/runtime/activity-page-client.ts'
import { ACTIVITY_PAGE_RUNTIME } from '../../apps/host/src/runtime/activity-page-runtime.ts'

function project() {
  const offer = (id: string, name: string, recipientId: string, key?: string) => ({
    id,
    label: '转赠',
    kind: 'interact',
    activityBinding: { key: 'library', id: 'share' },
    target: { kind: 'item', id: 'entity:' + name, name },
    action: {
      parameters: { arguments: { recipientId, privateRoute: 'host-only' }, definitionRef: { id: 'base:give' } },
    },
    ...(key ? { argumentSchema: { properties: { [key]: { type: 'string' } }, required: [key] } } : {}),
  })
  const postMessage = vi.fn()
  runInNewContext(
    ACTIVITY_PAGE_CLIENT +
      `
 pagePort=channel
 pageEntry=JSON.stringify(['library','one','page.html'])
 updatePage()
 `,
    {
      window: { addEventListener() {} },
      channel: { postMessage },
      stageOpen: true,
      stageFailed: null,
      stageSession: 'one',
      init: {
        activityPages: { library: { html: 'page.html', elements: [{ id: 'give', operation: 'activity:share' }] } },
        capabilities: ['perform'],
      },
      playerView: {
        status: 'ready',
        activity: { key: 'library', id: 'one', active: true, revision: 1 },
        scene: {
          recipients: [
            { id: 'character:a', name: '小羽' },
            { id: 'character:b', name: '阿宁' },
          ],
        },
        actions: [
          offer('first', '笔记本', 'character:a', 'note'),
          offer('second', '笔记本', 'character:b', 'message'),
          offer('third', '钢笔', 'character:b'),
        ],
      },
    },
  )
  return postMessage.mock.calls[0]![0].view
}

class Element {
  children: Element[] = []
  classList: string[] = []
  style = { getPropertyValue: () => '', getPropertyPriority: () => '' }
  textContent = ''
  value = ''
  name = ''
  disabled = false
  form?: Element
  onclick = (_event: { preventDefault(): void }) => {}
  onchange = () => {}
  constructor(readonly tagName: string) {}
  append(...nodes: Element[]) {
    this.children.push(...nodes)
  }
  replaceChildren(...nodes: Element[]) {
    this.children = nodes
  }
  before(el: Element) {
    this.form = el
    el.remove = () => {
      delete this.form
    }
  }
  remove() {}
  setAttribute() {}
  getAttribute(key: string) {
    return key === 'data-activity-operation' ? 'activity:share' : null
  }
  reportValidity() {
    return this.value !== ''
  }
  click() {
    this.onclick({ preventDefault() {} })
  }
  find(tag: string): Element | undefined {
    return this.tagName === tag ? this : this.children.map(c => c.find(tag)).find(Boolean)
  }
}

function frame() {
  const button = new Element('BUTTON'),
    manual = new Element('BUTTON'),
    group = new Element('DIV')
  const port = { postMessage: vi.fn(), onmessage: undefined as undefined | ((event: unknown) => Promise<void>) }
  runInNewContext(ACTIVITY_PAGE_RUNTIME, {
    crypto,
    URL,
    location: { hash: '#test' },
    window: {},
    parent: { postMessage() {} },
    MessageChannel: class {
      port1 = port
    },
    document: {
      URL: 'https://example.test/page.html',
      addEventListener(name: string, run: () => void) {
        if (name === 'DOMContentLoaded') run()
      },
      createElement(tag: string) {
        return new Element(tag.toUpperCase())
      },
      getElementById(id: string) {
        return id === 'give' ? button : undefined
      },
      querySelectorAll(selector: string) {
        return selector === '[data-activity-actions]'
          ? [group]
          : selector === 'button[data-activity-operation]'
            ? [button, manual]
            : []
      },
    },
  })
  const show = (view: unknown) => port.onmessage!({ data: { type: 'view', view } })
  const submitted = () => port.postMessage.mock.calls.map(([event]) => event).filter(event => event.type === 'perform')
  return { button, manual, group, show, submitted }
}

it('requires a deliberate choice on an editor-bound button and submits only the current option and its free inputs', async () => {
  const view = project()
  expect(JSON.stringify(view.actions)).not.toMatch(/privateRoute|host-only|recipientId|character:[ab]/u)
  const { button, manual, group, show, submitted } = frame()
  await show(view)
  expect(manual.disabled).toBe(true)
  expect(manual.form).toBeUndefined()
  expect(button.disabled).toBe(true)
  button.click()
  expect(submitted()).toEqual([])
  const picker = button.form?.find('SELECT')
  expect(picker).toBeDefined()
  expect(picker!.value).toBe('')
  const labels = picker!.children.slice(1).map(e => e.textContent)
  expect(labels).toEqual([
    expect.stringMatching(/转赠.*笔记本.*小羽/u),
    expect.stringMatching(/转赠.*笔记本.*阿宁/u),
    expect.stringMatching(/转赠.*钢笔.*阿宁/u),
  ])
  const choose = (index: number) => {
    picker!.value = picker!.children[index]!.value
    picker!.onchange()
  }
  choose(1)
  expect(button.form!.find('INPUT')?.name).toBe('note')
  button.form!.find('INPUT')!.value = '旧输入'
  choose(2)
  const input = button.form!.find('INPUT')!
  expect(input.name).toBe('message')
  expect(input.value).toBe('')
  button.click()
  expect(submitted()).toEqual([])
  input.value = '给你'
  button.click()
  expect(submitted()).toMatchObject([{ optionId: 'second', args: { message: '给你' } }])
  expect(Object.keys(submitted()[0].args)).toEqual(['message'])
  choose(3)
  expect(button.form!.find('INPUT')).toBeUndefined()
  choose(0)
  expect(button.disabled).toBe(true)
  const dynamic = group.children.map(row => row.find('BUTTON')!)
  expect(dynamic.map(el => el.textContent)).toEqual(labels)
  dynamic[2]!.click()
  expect(submitted()[1]).toMatchObject({ optionId: 'third', args: {} })
})

it('resets a selected choice on a new snapshot and retains the single-option hand-written shortcut', async () => {
  const { button, manual, show, submitted } = frame()
  const view = project()
  await show(view)
  const picker = button.form?.find('SELECT')
  expect(picker).toBeDefined()
  picker!.value = picker!.children[1]!.value
  picker!.onchange()
  await show({ ...view, identity: 'next', actions: view.actions.slice(1) })
  expect(button.form?.find('SELECT')?.value).toBe('')
  expect(button.disabled).toBe(true)
  await show({ ...view, identity: 'last', actions: view.actions.slice(2) })
  expect(button.form).toBeUndefined()
  expect(manual.disabled).toBe(false)
  manual.click()
  expect(submitted()).toMatchObject([{ optionId: 'third', identity: 'last' }])
})
