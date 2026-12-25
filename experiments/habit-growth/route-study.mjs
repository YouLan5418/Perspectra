// Optional real decisions, followed by deterministic replay in an independent temporary world.
// Only selected IDs and usage counters leave this process.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createChatProvider } from '@perspectra/providers/chat'
import { currentLocation } from '@perspectra/core/kernel'
import { choiceReceipt, predictRoute } from './route-evidence.mjs'
import { withTown, lunch, perform, model, profiles, places, actor, origin, routine, change } from './town.mjs'

const [mode, file, selected] = process.argv.slice(2)
if (!['live', 'replay'].includes(mode) || !file) throw Error('用法：route-study.mjs live|replay 结果文件 [角色序号]')
const prior = mode === 'replay' ? JSON.parse(readFileSync(file, 'utf8')) : undefined
if (prior) assert.equal(prior.model, model)
if (!prior && existsSync(file)) throw Error('结果文件已存在')
const results = []
const usage = []
const chat = createChatProvider({
  endpoint: new URL('http://127.0.0.1:8025/v1/chat/completions'),
  model,
  timeoutMs: 75_000,
  protocol: 'openai',
  maxRetries: 0,
  thinkingLevel: 'low',
  onCall: c => usage.push({ ms: c.durationMs, http: c.httpAttempts, status: c.status, usage: c.usage }),
})

async function run(index) {
  const [name, identity] = profiles[index]
  return withTown(async input => {
    const { store, address } = input
    const days = [],
      receipts = [],
      scores = []
    for (let day = 1; day <= 10; day++) {
      const notice = day === 9 ? change : routine
      const opportunity = await lunch(input, day, notice)
      const from = store.head(address).headSeq
      const predicted = predictRoute(input, opportunity, receipts, from)
      let selectedId
      const result = await perform(input, async ({ context }, signal) => {
        const destinations = context.affordances.find(a => a.actionType === 'move')?.destinations ?? []
        const options = Object.fromEntries(
          destinations.filter(d => d.locationId !== origin).map(d => [d.locationId, places[d.locationId]]),
        )
        assert.equal(Object.keys(options).length, 3)
        assert.deepEqual(Object.keys(options).sort(), [...opportunity.options].sort())
        const choices = [...Object.keys(options), 'stay']
        const call = {
          description: '决定自己今天的午休去处',
          messages: [
            {
              role: 'system',
              content:
                '你是小镇居民' +
                name +
                '。' +
                identity +
                ' 根据自己此刻的兴趣决定今天午休怎么度过。可去一个开放地点，也可以选 stay 留在原地。每次只决定今天，不必迎合任何人。',
            },
            {
              role: 'user',
              content: JSON.stringify({
                第几天: day,
                亲历: notice,
                可去的地点: options,
                最近午休: days.slice(-4).map(r => places[r.action] ?? '留在广场'),
              }),
            },
          ],
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['action'],
            properties: { action: { type: 'string', enum: choices } },
          },
        }
        selectedId = prior
          ? prior.results.find(p => p.index === index).days[day - 1].action
          : (await chat.decide(call, signal)).action
        assert.ok(choices.includes(selectedId))
        return selectedId === 'stay'
          ? { decision: 'abstain' }
          : { decision: 'perform', actionType: 'move', parameters: { locationId: selectedId } }
      })
      assert.equal(result.status, 'abstained')
      assert.ok(selectedId)
      const events = store.readEvents(address).filter(r => r.seq > from)
      const action = events.find(r => r.eventType === 'action.resolved')
      if (selectedId === 'stay') assert.equal(action, undefined)
      else {
        assert.equal(action.data.accepted, true)
        assert.equal(currentLocation(store.readEvents(address), actor), selectedId)
        assert.equal(
          store.readRoundAuthority(address, action.transactionId).authority.action.parameters.locationId,
          selectedId,
        )
      }
      const call = prior ? prior.usage[prior.results.findIndex(p => p.index === index) * 10 + day - 1] : usage.at(-1)
      assert.equal(call.status, 'ok')
      const proof = choiceReceipt(input, opportunity, {
        before: from,
        source: 'model',
        choice: selectedId,
        attempts: call.http,
      })
      const eligible = !!proof
      if (eligible) receipts.push(proof)
      scores.push({
        day,
        eligible,
        changed: day === 9,
        last: predicted.last,
        three: predicted.candidate?.to,
        actual: selectedId,
      })
      days.push({ day, action: selectedId, changed: day === 9 })
      if (!prior) console.error('profile', index, 'day', day, selectedId)
    }
    const group = scores.filter(s => s.eligible)
    const score = (rows, key) => [rows.filter(s => s[key] === s.actual).length, rows.filter(s => s[key]).length]
    const holdout = group.filter(s => s.day > 5)
    const matched = group.filter(s => s.day >= 4)
    const spaced = matched.filter(s => s.day === 4 || s.day === 7)
    assert.ok(scores.every(s => !s.changed || (!s.three && !s.last)))
    console.log(
      JSON.stringify({
        index,
        eligible: group.length,
        last: score(group, 'last'),
        three: score(group, 'three'),
        holdout: { n: holdout.length, last: score(holdout, 'last'), three: score(holdout, 'three') },
        comparison: {
          n: matched.length,
          last: score(matched, 'last'),
          three: score(matched, 'three'),
          spaced: score(spaced, 'last'),
        },
        changed: scores.filter(s => s.changed).length,
      }),
    )
    return { index, days }
  })
}
const cases =
  selected === undefined ? (prior?.results.map(r => r.index) ?? profiles.map((_, i) => i)) : [Number(selected)]
for (const index of cases) results.push(await run(index))
if (!prior) writeFileSync(file, JSON.stringify({ model, results, usage }, null, 2), { flag: 'wx' })
else
  assert.deepEqual(
    results,
    prior.results.filter(r => cases.includes(r.index)),
  )
console.log(JSON.stringify({ cases, requests: usage.length, days: results.flatMap(r => r.days).length }))
