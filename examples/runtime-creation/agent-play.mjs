// Replay a selected, human-reviewed lab proposal in a new disposable save. Never targets a running player session.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { environmentRoleModels } from '../../apps/host/src/model-connections.ts'
import { startDirectorReview } from '../../apps/host/src/runtime/director-review.ts'
import { openDirectorClient } from '../host-plugins/mcp-bridge/director-client.mjs'
import { makeEmptyCampus } from './campus.ts'
import { playReviewedNotebook } from './agent-scenario.mjs'
import { startStubModel } from '../../tests/support/stub-model.ts'
import { WorldStore } from '@perspectra/core/store'
import { currentEntityState, readRuntimeManifest } from '@perspectra/core/kernel'

const [file, ...play] = process.argv.slice(2)
const selected = JSON.parse(readFileSync(file, 'utf8'))
assert.equal(selected.outcome, 'awaiting-owner')
const operations = selected.steps.find(row => row.status === 'prepared').operations
const stub = play[0] === '--stub' ? await startStubModel() : undefined
if (stub) {
  play.shift()
  console.log('Role playback uses the abstaining local stub.')
}
const endpoint = stub?.models.default.decision.endpoint ?? process.env.PERSPECTRA_MODEL_ENDPOINT
assert(/^http:\/\/127\.0\.0\.1:[0-9]+\/v1\/chat\/completions$/u.test(endpoint))
const models =
  stub?.models ??
  environmentRoleModels({
    PERSPECTRA_MODEL_ENDPOINT: endpoint,
    PERSPECTRA_MODEL: process.env.PERSPECTRA_MODEL,
    PERSPECTRA_THINKING_LEVEL: 'low',
  })
const root = mkdtempSync(join(tmpdir(), 'agent-play-')),
  packPath = join(root, 'pack'),
  dataDirectory = join(root, 'save')
const locations = makeEmptyCampus(packPath)
// The gateway can reject the default streamed, forced tool schema. Keep Host validation unchanged.
const jsonTransport = {
  id: 'director-lab-json',
  version: '1',
  open: async () => ({
    model: process.env.PERSPECTRA_MODEL,
    schemaMode: 'native',
    async send(_actor, call, signal) {
      const messages = [
        {
          role: 'system',
          content: '仅回复一个符合下列 JSON Schema 的 JSON 对象，使用中文。' + JSON.stringify(call.schema),
        },
        ...call.messages,
      ]
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal,
        redirect: 'error',
        body: JSON.stringify({
          model: process.env.PERSPECTRA_MODEL,
          messages,
          response_format: { type: 'json_object' },
          stream: false,
          max_tokens: call.maxOutputTokens ?? 3000,
        }),
      })
      if (!r.ok) throw new Error('角色模型请求失败。')
      const content = (await r.json()).choices[0].message.content
      try {
        return { value: JSON.parse(content), httpStatus: r.status }
      } catch {
        return { value: content, httpStatus: r.status }
      }
    },
  }),
}
const options = {
  models,
  packPath,
  dataDirectory,
  runtimeCreation: true,
  ...(selected.lab ? { directorLabPackHash: selected.pack } : {}),
  storyNodes: true,
  ...(!stub && process.env.PERSPECTRA_LAB_JSON === '1' ? { plugins: { llmTransport: jsonTransport } } : {}),
}
let host, review, agent
const owner = randomBytes(32).toString('hex'),
  token = randomBytes(32).toString('hex')
const originalFetch = globalThis.fetch
let calls = 0,
  failed = 0
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url === endpoint) {
    assert(++calls <= 18)
    const start = performance.now()
    const response = await originalFetch(input, { ...init, redirect: 'error' })
    console.log(
      'model',
      JSON.parse(init.body).model,
      response.status,
      Math.round(performance.now() - start),
      'ms to headers',
    )
    if (!response.ok) failed++
    return response
  }
  assert.equal(new URL(url).origin, review?.origin)
  return originalFetch(input, init)
}
try {
  host = await WorldHostRuntime.create(options)
  assert.equal(host.director.inspect().authoredPack, selected.pack)
  const follow = Boolean(selected.publicItems)
  review = await startDirectorReview(owner, host, {
    token,
    locations,
    brief: selected.brief,
    shareGroundItems: follow,
    shareGroundActions: follow,
  })
  agent = await openDirectorClient(review.origin, token)
  if (follow) await playReviewedNotebook(host, agent, selected.tag)
  const before = host.director.inspect()
  const { snapshot, publicItems, openAtItem } = await agent.call('director_inspect')
  if (follow) {
    assert.deepEqual(publicItems, selected.publicItems)
    if (selected.group === 'J') assert.deepEqual(openAtItem, selected.openAtItem)
    console.log('Existing public item and open actions', publicItems, openAtItem)
  }
  const ready = await agent.call('director_prepare', { snapshot, operations })
  assert.equal(ready.status, 'prepared', ready.error)
  assert.deepEqual(ready.operations, operations)
  assert.equal((await agent.call('director_propose', { draft: ready.draft })).status, 'awaiting-owner')
  assert.deepEqual(before, host.director.inspect())
  const [pending] = host.directorReview().pending
  const result = await fetch(review.origin + '/review/v1/confirm', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + owner, 'content-type': 'application/json' },
    body: JSON.stringify({ ticket: pending.ticket }),
  })
  const publication = await result.json()
  assert.equal(publication.status, 'loaded', publication.error)
  assert.equal((await agent.call('director_status')).status, 'loaded')
  console.log('Host approved in disposable save', before.headSeq, publication.headSeq)
  let front = new FrontendActions(host)
  function items() {
    const db = new WorldStore(join(dataDirectory, 'world.sqlite'))
    try {
      const events = db.readEvents(host.address)
      const state = readRuntimeManifest(db, host.address).manifest.entities.map(row => {
        const now = currentEntityState(events, row.entityId)
        assert(now)
        return { name: row.name, location: now.locationId, heldByPlayer: now.holderId === host.playerId }
      })
      if (state.length) console.log('Items', state)
      return state
    } finally {
      db.close()
    }
  }
  let inventory = items()
  const menu = async () => {
    const v = await front.view()
    console.log(
      'Scene',
      v.scene.locationName,
      v.scene.recipients?.map(row => row.name),
      'Actions',
      v.actions.map(row => row.label),
    )
    return v
  }
  let view = await menu()
  for (const command of play) {
    if (command.startsWith('absent/')) {
      const label = command.slice(7)
      assert(!view.actions.some(row => row.label === label), 'Stale option still available: ' + label)
      console.log('Absent as expected', label)
      continue
    }
    if (command.startsWith('held/') || command.startsWith('placed/')) {
      const [check, name] = command.split('/')
      const item = inventory.find(row => row.name === name)
      assert(item, 'Missing item ' + name)
      if (check === 'held') assert(item.heldByPlayer)
      else assert.equal(item.location, view.scene.locationId)
      console.log('Custody verified', check, name)
      continue
    }
    const count = view.history.length
    const start = performance.now()
    if (command.startsWith('say/')) {
      const [, name, text] = command.split('/')
      const actor = view.scene.recipients.find(row => row.name === name)
      assert(actor, 'NPC not in scene')
      await host.submit('/act speak ' + JSON.stringify({ scope: 'direct', addresseeIds: [actor.id], text }))
    } else {
      const option = view.actions.find(item => item.label === command)
      assert(option, 'No current option for ' + command)
      await front.perform({
        operation: 'perform',
        requestId: randomUUID(),
        actionId: randomUUID(),
        payload: { optionId: option.id },
      })
    }
    console.log(command, Math.round(performance.now() - start), 'ms')
    view = await menu()
    inventory = items()
    console.log(
      'Visible results',
      view.history.slice(count).map(row => row.text),
    )
    if (command.startsWith('say/')) assert(view.history.length > count + 1, 'No visible reply for this trial')
  }
  await agent.close()
  agent = undefined
  await review.close()
  review = undefined
  await host.close()
  host = await WorldHostRuntime.create(options)
  front = new FrontendActions(host)
  const restored = await menu()
  assert.equal(restored.scene.locationName, view.scene.locationName)
  assert.deepEqual(items(), inventory)
  assert.deepEqual(
    restored.actions.map(row => row.label),
    view.actions.map(row => row.label),
  )
  const batches = host.director.inspect().savedRequests.length
  assert.equal(batches, follow ? 2 : 1)
  if (follow) assert.equal(inventory.filter(row => row.name === selected.publicItems[0].name).length, 1)
  console.log('Reopened with identical menu and inventory. Publications', batches, 'Model requests', calls)
  assert.equal(failed, 0, 'role model transport failure')
  if (play.some(line => line.startsWith('say/'))) assert(calls > 0)
} finally {
  globalThis.fetch = originalFetch
  try {
    await agent?.close()
    await review?.close()
    await host?.close()
    await stub?.close()
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
