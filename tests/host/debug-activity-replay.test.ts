import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { expect, it, onTestFinished } from 'vitest'
import type { CaseV1, RunTrace } from '@perspectra/sdk/debug'
import { entry, example, workspace } from '../support/debug-entry.ts'
import { saveGraph } from '../../apps/host/src/editor/project.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { projectTrace } from '../../apps/host/src/simulation/debug/normalize.ts'

it('replays the exact auto-open cycle, spoken handoff and transfer while retaining all story values and correlations', async () => {
  const root = workspace('porch-note')
  const npc = 'character:companion'
  const player = 'character:player'
  const signal = '闹钟响了，书房来信。'
  const handoff = '收好这把开信刀。'
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'alert', label: '闹钟', type: 'boolean', initial: false },
  })
  saveRule(root, {
    kind: 'event',
    base: null,
    row: {
      id: 'opened',
      type: 'note.opened@1',
      trigger: 'hard',
      observation: signal,
      location: 'location:start',
      round: 1,
      set: { key: 'alert', value: true },
      wakeCharacters: [npc],
    },
  })
  saveGraph(root, null, {
    key: 'desk',
    title: '收件',
    graphVersion: 2,
    entryStageId: 'start',
    npcIds: [npc],
    autoStart: { condition: { kind: 'always' } },
    nodes: [
      {
        kind: 'stage',
        id: 'start',
        title: '入场',
        description: '他伸出手。',
        ports: [{ id: 'accept', label: '交接', speech: handoff, condition: { kind: 'always' } }],
      },
      {
        kind: 'effect',
        id: 'give',
        title: '交接',
        description: '同伴替你收好开信刀。',
        items: [{ entityId: 'entity:opener', kind: '拿好开信刀', to: { holderId: npc } }],
      },
      { kind: 'end', id: 'done', title: '离场', audience: 'participants', description: '收件完成。' },
    ],
    edges: [
      { id: 'e1', fromNode: 'start', fromPort: 'accept', toNode: 'give' },
      { id: 'e2', fromNode: 'give', fromPort: 'next', toNode: 'done' },
    ],
  })
  const { server, send, share } = await entry(root)
  try {
    await share()
    const { ref, scenario } = await example(send)
    const doc: CaseV1 = {
      ...scenario,
      steps: [
        {
          id: 'one',
          interact: 'status:take',
          target: 'entity:opener',
          select: { version: 1 },
          expect: {
            evidence: [
              { kind: 'event', type: 'entity.transferred', count: 1 },
              { kind: 'event', type: 'activity.updated', count: 1 },
            ],
          },
        },
        {
          id: 'two',
          activity: 'desk',
          operation: 'accept',
          expect: { evidence: [{ kind: 'event', type: 'entity.transferred', count: 1, match: { toHolderId: npc } }] },
        },
        {
          id: 'three',
          say: '请读信。',
          expect: {
            evidence: [
              {
                kind: 'request',
                at: { actorId: npc, activation: 1, window: 1, attempt: 1 },
                text: handoff,
                present: true,
              },
            ],
          },
        },
      ],
    }
    const { base } = await send('case.put', { ref, scenario: doc, base: null })
    async function run(unit: 'round' | 'frame') {
      const source = unit === 'round' ? 'web' : 'agent'
      let status = await send('create', { ref, base, route: 'main', policy: 'strict' }, source)
      for (let n = 0; n < 30 && (status.nextStepId || !status.drained); n++) {
        const r = await send('advance', { expected: status.handle, to: { unit } }, source)
        status = r.status
        if (unit === 'frame') expect(r.committed.length).toBeLessThanOrEqual(1)
        if (status.state === 'failed') break
      }
      const { trace, report } = await send('result', { handle: status.handle, includeTrace: true }, source)
      expect(
        report.status,
        JSON.stringify({
          errors: report.diagnostics,
          failed: report.routes[0]?.checks.filter(c => c.status !== 'passed'),
          frames: trace?.frames.map(f => [f.step.stepId, f.events.map(e => e.eventType)]),
        }),
      ).toBe('passed')
      await send('stop', { expected: status.handle })
      return trace!
    }
    const a = await run('round'),
      b = await run('frame')
    expect(a.frames[0]!.transactionId).not.toBe(b.frames[0]!.transactionId)
    expect(a.normalizedDigest).toBe(b.normalizedDigest)
    const baseline = projectTrace(a)
    function alter(type: string, step: string, mutate: (data: Record<string, unknown>) => void) {
      const changed: RunTrace = structuredClone(a)
      const event = changed.frames
        .filter(f => f.step.stepId === step)
        .flatMap(f => f.events)
        .find(e => e.eventType === type)
      if (event?.detail.availability !== 'captured') throw Error('missing ' + type)
      mutate(event.detail.value as Record<string, unknown>)
      expect(projectTrace(changed)).not.toEqual(baseline)
    }
    alter('entity.transferred', 'two', d => {
      d.toHolderId = player
    })
    alter('entity.transferred', 'two', d => {
      d.interactionId = 'activity-world:wrong'
    })
    alter('activity.updated', 'two', d => {
      d.description = 'activity:author-text'
    })
    alter('status.updated', 'one', d => {
      d.source = { kind: 'cycle', cycleId: 'unrelated' }
    })
    const text = structuredClone(a)
    text.deliveries.find(r => r.source === 'observation')!.evidence = {
      availability: 'captured',
      value: 'activity:author-text',
    }
    expect(projectTrace(text)).not.toEqual(baseline)
  } finally {
    await server.close()
  }
}, 65000)

it('compares the activity in a live decision and its initiating stimulus without rewriting narrative or losing identity', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pass-book-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const pack = join(home, 'study')
  execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', pack])
  const { send, share, server } = await entry(pack)
  try {
    await share()
    const { ref, scenario } = await example(send)
    const at = { actorId: 'character:cheng', activation: 1, window: 1, attempt: 1 }
    const activity = 'field-study'
    const search = {
      interact: 'investigation:search',
      target: 'location:start',
      select: {
        version: 1,
        targetKind: 'location',
        activity: { key: activity, phase: 'searching', port: 'record', openedAt: 'open', occurrence: 1 },
      },
    }
    const doc: CaseV1 = {
      ...scenario,
      unmatched: 'fail',
      steps: [
        { id: 'open', activity, operation: 'start' },
        { id: 'note', ...search },
        {
          id: 'pass',
          activity,
          operation: 'pass-book',
          decisions: [
            { at, reply: { protocol: 'native_multi', calls: [{ kind: 'operation', ...search }] } },
            { at: { ...at, window: 2 }, reply: { protocol: 'native_multi', abstain: true } },
          ],
          expect: {
            status: { 'character:player.energy': 2, 'character:cheng.energy': 2 },
            evidence: [
              {
                kind: 'rule',
                operation: search.interact,
                actorId: at.actorId,
                version: 1,
                status: 'accepted',
                count: 1,
                subject: { at, call: 1 },
              },
            ],
          },
        },
      ],
    }
    const { base } = await send('case.put', { ref, base: null, scenario: doc }, 'agent')
    const first = await send('create', { ref, base, route: 'main', policy: 'strict' }, 'agent')
    let s = first
    for (let i = 0; i < 16 && (s.nextStepId || !s.drained); i++) {
      const r = await send('advance', { expected: s.handle, to: { unit: 'frame' } }, 'agent')
      expect(r.committed.length).toBeLessThanOrEqual(1)
      s = r.status
      if (s.state === 'failed') break
    }
    const left = await send('result', { handle: s.handle, includeTrace: true }, 'agent')
    expect(left.report.status, JSON.stringify(left.report.diagnostics)).toBe('passed')
    const actual = left.trace!
    const digest = actual.normalizedDigest!
    let next = await send('replay', { expected: s.handle, ref, base, route: 'main', compareTrace: digest })
    for (const step of doc.steps) {
      const { status, stopped, diagnostics } = await send('advance', { expected: next.handle, to: { unit: 'round' } })
      // Keep the failing transition instead of masking it with a second advance on a stopped session.
      const context = JSON.stringify({
        step: step.id,
        state: status.state,
        stopped,
        head: status.handle.headSeq,
        diagnostics,
      })
      expect(['failed', 'budget', 'conflict'].includes(stopped), context).toBe(false)
      expect(status.state, context).not.toBe('failed')
      next = status
    }
    const right = await send('result', { handle: next.handle, includeTrace: true })
    function envelope(trace: RunTrace, index = 0) {
      const request = trace.decisions[index]!.prepared.context
      if (request.availability !== 'captured' || !Array.isArray(request.value)) throw Error('Expected a message list')
      const row = request.value.find(
        m =>
          isJsonObject(m) &&
          m.role === 'user' &&
          isJsonObject(m.rendered) &&
          Array.isArray(m.rendered.sections) &&
          m.rendered.sections.length,
      )
      if (!isJsonObject(row) || typeof row.content !== 'string' || !isJsonObject(row.rendered))
        throw Error('Missing decision request')
      const body = row.content
      type Range = { name: string; start: number; end: number }
      const sections = row.rendered.sections as Range[]
      const marks = row.rendered.marks as { kind: string; start: number; end: number; id: string }[]
      const read = (name: string) => {
        const { start, end } = sections.find(s => s.name === name)!
        return body.slice(start, end)
      }
      const change = (range: Pick<Range, 'start' | 'end'>, value: string) => {
        row.content = body.slice(0, range.start) + value + body.slice(range.end)
      }
      for (const mark of marks) expect(body.slice(mark.start, mark.end)).toBe(JSON.stringify(mark.id))
      const stimulus = sections.find(s => s.name === 'stimulus')
      const receipt = marks.find(
        m => m.kind === 'activity' && stimulus && m.start >= stimulus.start && m.end <= stimulus.end,
      )
      const activity = JSON.parse(read('activity'))
      const result = index ? JSON.parse(read('result')) : undefined
      return {
        activity,
        receipt,
        result,
        replace(name: string, value: string) {
          change(sections.find(s => s.name === name)!, value)
        },
        replaceReceipt(value: string) {
          change(receipt!, JSON.stringify(value))
        },
        read,
      }
    }
    const a = envelope(actual),
      b = envelope(right.trace!)
    expect(a.activity.id).toMatch(/^activity:/u)
    expect(b.activity.id).not.toBe(a.activity.id)
    expect(a.receipt!.id).toBe(a.activity.id)
    expect(b.receipt!.id).toBe(b.activity.id)
    expect(right.report.status, JSON.stringify(right.report.diagnostics).slice(0, 670)).toBe('passed')
    expect(right.trace!.normalizedDigest).toBe(digest)
    const normalized = projectTrace(actual)
    for (const path of ['current', 'stimulus', 'narrative', 'revision']) {
      const modified = structuredClone(actual)
      const { activity: live, replace, replaceReceipt } = envelope(modified)
      if (path === 'current') live.id = b.activity.id
      if (path === 'stimulus') replaceReceipt(b.activity.id)
      if (path === 'narrative') live.game.public.statusText = live.id
      if (path === 'revision') live.revision++
      if (path !== 'stimulus') replace('activity', JSON.stringify(live))
      expect(projectTrace(modified), path).not.toEqual(normalized)
    }
    const follow = envelope(actual, 1)
    const binding = follow.result.action.parameters.bindingId
    expect(binding).toMatch(/^operation:/u)
    expect(binding).not.toBe(envelope(right.trace!, 1).result.action.parameters.bindingId)
    for (const path of ['binding', 'definition', 'actor', 'arguments']) {
      const modified = structuredClone(actual)
      const { result, replace, read } = envelope(modified, 1)
      const params = result.action.parameters
      if (path === 'binding') params.bindingId = 'operation:abcdefabcdefabcdefabcdef'
      if (path === 'definition') params.definitionRef.version++
      if (path === 'actor')
        replace('character', read('character').replace(/^characterId = .+$/mu, 'characterId = character:player'))
      if (path === 'arguments') params.arguments.code = binding
      if (path !== 'actor') replace('result', JSON.stringify(result))
      expect(projectTrace(modified), path).not.toEqual(normalized)
    }
    expect(envelope(actual).activity.id).toBe(a.activity.id)
  } finally {
    await server.close()
  }
}, 60000)
