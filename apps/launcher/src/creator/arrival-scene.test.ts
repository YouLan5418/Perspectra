import { expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { WorldRecord } from '@perspectra/world-pack/editor-fields'
import LocationOpening from './LocationOpening.vue'

const locationId = 'location:hall'
const room = (id: string, lifecycle: string, place = locationId): WorldRecord => ({
  kind: 'scene',
  id: 'scene:' + id,
  name: '书库',
  file: 'scenes.json',
  values: { locationId: place, lifecycle, participantIds: lifecycle === 'active' ? ['character:keeper'] : [] },
})
async function show(...records: WorldRecord[]) {
  const before = structuredClone(records)
  const html = await renderToString(
    createSSRApp(LocationOpening, {
      locationId,
      records,
      refresh: async () => {
        throw Error('view must have no writes')
      },
    }),
  )
  expect(records).toEqual(before)
  return html
}
it('区分未绑定、待到达和已有场景，同地本身不保证互见', async () => {
  const unavailable = await show(room('closed', 'closed'), room('there', 'active', 'location:away'))
  expect(unavailable).toContain('启用到达场景')
  expect(unavailable).toContain('同地')
  expect(unavailable).not.toContain('查看场景配置')
  const arriving = await show(room('created', 'created'))
  expect(arriving).toContain('移动')
  expect(arriving).toContain('查看场景配置')
  expect(arriving).not.toContain('启用到达场景')
  const open = await show(room('open', 'active'))
  expect(open).toContain('开局启用')
  expect(open).toContain('查看场景配置')
  expect(open).not.toContain('启用到达场景')
})
it('地点已有多个未关闭场景时不替作者选定其一', async () => {
  const ambiguous = await show(room('first', 'active'), room('second', 'created'))
  expect(ambiguous).not.toContain('查看场景配置')
  expect(ambiguous).not.toContain('启用到达场景')
})
