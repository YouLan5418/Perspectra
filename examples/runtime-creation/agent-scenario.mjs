// Only used by the synthetic comparison and the disposable playback, never by the MCP server.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'

export const publicChange = '刚发布的校园通知：今天午后阅览室更换桌椅，桌面须提前清空。学生活动中心照常开放。'

// Only the locally reviewed sample may form the initial prefix of this comparison.
// The model under test receives the same inspect shape and instruction in both runs.
export async function playReviewedNotebook(host, client, tag) {
  assert(['returned', 'delivered'].includes(tag))
  assert.deepEqual(host.director.inspect().savedRequests, [])
  const sample = JSON.parse(readFileSync(new URL('./notebook-sample.json', import.meta.url), 'utf8'))
  assert.equal(sample.pack, host.director.inspect().authoredPack)
  const { snapshot } = await client.call('director_inspect')
  const ready = await client.call('director_prepare', { snapshot, operations: sample.steps[0].operations })
  assert.equal(ready.status, 'prepared')
  assert.equal((await client.call('director_propose', { draft: ready.draft })).status, 'awaiting-owner')
  assert.equal((await host.confirmDirector(host.directorReview().pending[0].ticket)).status, 'loaded')
  const front = new FrontendActions(host)
  const route = [
    '前往 阅览室',
    '拿起记事本',
    ...(tag === 'delivered' ? ['前往 学生活动中心', '放到学生活动中心服务台'] : ['放回阅览室桌上']),
  ]
  for (const label of route) {
    const option = (await front.view()).actions.find(o => o.label === label)
    assert(option)
    await front.perform({
      operation: 'perform',
      requestId: randomUUID(),
      actionId: randomUUID(),
      payload: { optionId: option.id },
    })
    if (label === '拿起记事本') assert(!(await client.call('director_inspect')).publicItems)
  }
}
