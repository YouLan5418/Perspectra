// Paired study on two branches of the same prefix. The candidate selector
// sees neither the historical next choice nor the other branch's reflection.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createChatProvider } from '@perspectra/providers/chat'
import { currentLocation } from '@perspectra/core/kernel'
import { actor, model, profiles, withTown, lunch, perform, change, routine } from './town.mjs'
import { choiceReceipt, predictRoute } from './route-evidence.mjs'
import { reflectLunch, settleLunch } from './lunch-reflection.mjs'

const [archive, file, variant] = process.argv.slice(2).filter(arg => arg !== '--hint-first')
const order = process.argv.includes('--hint-first') ? [true, false] : [false, true]
if (variant && variant !== 'flexible') throw Error('可选的第三个参数为 flexible')
if (!archive || !file || existsSync(file)) throw Error('用法：confirm-study.mjs 一组路线实验记录 新结果文件')
const prior = JSON.parse(readFileSync(archive, 'utf8'))
assert.equal(prior.model, model)
assert.equal(prior.results.length, 1)
const [{ index, days }] = prior.results
// Counterfactual sensitivity check, never pooled with the unchanged profiles.
const profile = [...profiles[index]]
if (variant === 'flexible')
  profile[1] += ' 你对日程的个人偏好是每天临时拿主意，即使经常去同一处，也不喜欢把日程固定下来。'
const usage = []
const chat = createChatProvider({
  protocol: 'openai',
  model,
  maxRetries: 0,
  thinkingLevel: 'low',
  timeoutMs: 75000,
  endpoint: new URL('http://127.0.0.1:8025/v1/chat/completions'),
  onCall: c => usage.push({ ms: c.durationMs, http: c.httpAttempts, status: c.status, usage: c.usage }),
})
const pairs = await withTown(async input => {
  const { store, address } = input
  const receipts = []
  for (let d = 0; d < days.length; d++) {
    const opportunity = await lunch(input, d + 1, d === 8 ? change : routine)
    const { candidate } = predictRoute(input, opportunity, receipts)
    const before = store.head(address).headSeq
    if (candidate) {
      const arms = []
      for (const suggest of order) {
        const child = { ...address, branchId: suggest ? 'branch:with-hint' : 'branch:control' }
        store.forkBranch(address, child, before)
        const branch = { ...input, address: child }
        let missing
        const result = await reflectLunch(branch, opportunity, receipts, {
          profile,
          suggest,
          send: (_, call, signal) => {
            const { evidence } = JSON.parse(call.messages[1].content)
            missing = [...candidate.seqs, ...candidate.notices].filter(seq => !evidence.some(e => e.seq === seq)).length
            return chat.decide(call, signal)
          },
        })
        if (result.failure) throw result.failure
        assert.equal(result.calls, 1)
        assert.equal(result.shown, suggest && missing === 0)
        const updates = result.changes
        const committed = await settleLunch(branch)
        assert.equal(committed, updates.length)
        const target = updates[0]?.data.actionTemplate.locationId
        assert.equal(currentLocation(store.readEvents(child), actor), target ?? opportunity.origin)
        assert.equal(await settleLunch(branch), 0)
        assert.equal(store.head(address).headSeq, before)
        arms.push({
          suggest,
          shown: result.shown,
          missing,
          calls: result.calls,
          proposed: result.proposed,
          granted: updates.length,
          target,
          committed,
        })
      }
      return { index, variant, day: d + 1, to: candidate.to, arms }
    }
    const choice = days[d].action
    assert.equal(prior.usage[d].status, 'ok')
    await perform(input, async ({ context }) => {
      const options = context.affordances.find(a => a.actionType === 'move').destinations.map(r => r.locationId)
      assert.ok(opportunity.options.every(id => options.includes(id)))
      return choice === 'stay'
        ? { decision: 'abstain' }
        : { decision: 'perform', actionType: 'move', parameters: { locationId: choice } }
    })
    const proof = choiceReceipt(input, opportunity, { before, source: 'model', choice, attempts: prior.usage[d].http })
    if (proof) receipts.push(proof)
  }
  return { index, arms: [] }
})
assert.equal(usage.length, pairs.arms.length)
console.log(JSON.stringify({ pairs, usage }))
writeFileSync(file, JSON.stringify({ model, pairs, usage }, null, 2), { flag: 'wx' })
