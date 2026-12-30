import { afterEach, expect, it, vi } from 'vitest'
import { createSSRApp, effectScope, nextTick, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { editorChanges, selectEditorWorkspace } from './editor-api.ts'
import { watchOperationCatalogue } from './operation-catalogue.ts'
import OperationGrants from './OperationGrants.vue'
import type { OperationGrantBook } from '../../../host/src/editor/operation-grants.ts'

const id = 'daily:look'
const book: OperationGrantBook = {
  base: 'one',
  characters: [
    { id: 'a', name: '甲' },
    { id: 'b', name: '乙' },
  ],
  operationGrants: {
    default: { allow: [id] },
    groups: { visitors: { members: ['a'], deny: [id] } },
    characters: { b: { deny: ['old:missing'] } },
  },
  operations: [
    {
      id,
      version: 1,
      label: '查看',
      kind: 'interaction',
      availability: { scope: 'world', access: 'assigned' },
      modes: ['allow', 'bind'],
    },
  ],
}

afterEach(() => {
  vi.unstubAllGlobals()
  selectEditorWorkspace('')
})

it('读取当前角色的来源与旧引用，保存冲突不带走草稿或改写其他角色', async () => {
  selectEditorWorkspace('demo')
  const requests: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    requests.push(body)
    return body.operation === 'operation-grants'
      ? Response.json(book)
      : Response.json({ error: '版本已变更' }, { status: 409 })
  })
  async function render(scope: { actor: string } | { operation: string }) {
    const app = createSSRApp(OperationGrants, scope)
    app.mixin({
      async serverPrefetch() {
        const state = Reflect.get(this.$, 'setupState')
        await state.load()
        if ('operation' in scope || scope.actor === 'a') {
          const entry = state.visible.find(
            (item: { actor: string; row: { id: string } }) => item.actor === 'a' && item.row.id === id,
          )
          state.change(entry.actor, entry.row.id, { target: { value: 'allow' } })
          await expect(state.flush()).rejects.toMatchObject({ status: 409 })
          await expect(state.flush()).rejects.toThrow('版本已变更')
          expect(state.dirty).toBe(true)
          expect(state.draft.characters.a).toEqual({ allow: [id] })
        }
      },
    })
    return renderToString(app)
  }
  const first = await render({ actor: 'a' })
  expect(first).toContain('版本已变更')
  expect(first).toContain('默认允许 · 组 visitors 拒绝')
  expect(first).toContain('已拒绝')
  expect(first).not.toContain('old:missing')
  const second = await render({ actor: 'b' })
  expect(second).toContain('未解析操作')
  expect(second).toContain('old:missing')
  expect(second).not.toContain('visitors')
  const fromOperation = await render({ operation: id })
  expect(fromOperation).toContain('版本已变更')
  expect(fromOperation).toContain('授权未保存')
  expect(fromOperation).toContain('执行者 a')
  expect(fromOperation).toContain('执行者 b')
  expect(fromOperation).toContain('默认允许 · 组 visitors 拒绝')
  expect(fromOperation).toContain('已拒绝')
  const read = { workspace: 'demo', operation: 'operation-grants' }
  const save = {
    workspace: 'demo',
    operation: 'operation-grants-save',
    base: 'one',
    operationGrants: {
      ...book.operationGrants,
      characters: { ...book.operationGrants.characters, a: { allow: [id] } },
    },
  }
  expect(requests).toEqual([read, save, read, read, save])
})

it('只刷新活跃的活动目录，迟到的旧响应不能覆盖后一次保存后的操作', async () => {
  const old = Promise.withResolvers<Response>()
  const fetch = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(Response.json(book))
  vi.stubGlobal('fetch', fetch)
  const active = ref(true)
  const scope = effectScope()
  try {
    const { catalogue } = scope.run(() => watchOperationCatalogue(() => active.value))!
    expect(fetch).toHaveBeenCalledOnce()
    editorChanges.dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(catalogue.value.operations).toEqual(book.operations))
    old.resolve(Response.json({ ...book, operations: [] }))
    await old.promise
    await nextTick()
    expect(catalogue.value.operations).toEqual(book.operations)
    active.value = false
    await nextTick()
    editorChanges.dispatchEvent(new Event('change'))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(catalogue.value.operations).toEqual([])
  } finally {
    scope.stop()
  }
})
