import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { jevPublicationAudit } from '../../packages/jev-audit/src/index.ts'
import { WorldStore } from '@perspectra/core/store'
import { currentEntityState } from '@perspectra/core/kernel'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import type { InterventionRecord } from '../../packages/jev-audit/src/jev-publication-intervention.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

it('real runtime commits a performed take once, repairs false recipient hold before observations, and keeps recipient scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jev-correct-runtime-')),
    records: InterventionRecord[] = []
  let performed = false,
    published = false,
    repairs = 0
  const server = createChatServer((req, res) => {
    let body = ''
    req.on('data', c => (body += String(c)))
    req.on('end', () => {
      const request = inputFromWire(JSON.parse(body))
      let output: unknown = { decision: 'abstain' }
      if (request.context.publicationCorrection) {
        repairs++
        output = {
          decision: 'publish',
          addresseeIds: ['character:friend'],
          segments: [
            { type: 'narration', text: '同行者仍握着黄铜钥匙，留守者凑近观察。' },
            { type: 'speech', text: '请靠近看。' },
          ],
        }
      } else if (request.context.character.characterId === 'character:companion' && !published) {
        if (!performed) {
          performed = true
          output = {
            decision: 'perform',
            actionType: 'interact',
            parameters: {
              targetRef: { kind: 'entity', id: 'entity:brass-key' },
              bindingId: 'status',
              definitionRef: { id: 'status:take', version: 1 },
              arguments: {},
            },
          }
        } else {
          published = true
          output = {
            decision: 'publish',
            addresseeIds: ['character:friend'],
            segments: [
              { type: 'narration', text: '留守者接过黄铜钥匙，翻看后还给同行者。' },
              { type: 'speech', text: '请靠近看。' },
            ],
          }
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: { content: JSON.stringify(output) } }))
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  let runtime: WorldHostRuntime | undefined
  try {
    runtime = await WorldHostRuntime.create({
      dataDirectory: root,
      packPath: packFixture('prototype-g1'),
      models: fakeModels(
        `http://127.0.0.1:${(server.address() as { port: number }).port}/api/chat`,
        'openai',
        'fixture',
      ),
      plugins: {
        decisions: [
          jevPublicationAudit({
            mode: 'correct',
            items: [{ entityId: 'entity:brass-key', name: '黄铜钥匙' }],
            write: r => records.push(r),
            classify: async q => ({
              placement: { kind: 'NONE', probabilities: { NONE: 1 }, confidence: 1 },
              model: 'fixture',
              inputTokens: 1,
              outputTokens: 1,
              costUsd: 0,
              claims: q.characters.map(c => ({
                characterId: c.characterId,
                kind: c.characterId === 'character:friend' ? 'OBJECTIVE_DURING' : 'NONE',
                referenceSeq: null,
                probabilities: { NONE: 1 },
                referenceProbabilities: { NONE: 1 },
                confidence: 1,
              })),
            }),
          }),
        ],
      },
    })
    await runtime.submit('/act speak {"text":"请拿钥匙，再请留守者看看。"}')
    const store = new WorldStore(resolve(root, 'world.sqlite'))
    try {
      const events = store.readEvents(runtime.address)
      expect(events.filter(e => e.eventType === 'entity.transferred')).toHaveLength(1)
      expect(currentEntityState(events, 'entity:brass-key')?.holderId).toBe('character:companion')
      expect(JSON.stringify(events)).not.toContain('翻看后还给同行者')
      expect(
        events.find(
          e =>
            e.eventType === 'character.speak' &&
            (e.data as { characterId?: string }).characterId === 'character:companion',
        )?.data,
      ).toMatchObject({
        segments: [
          { type: 'narration', text: '同行者仍握着黄铜钥匙，留守者凑近观察。' },
          { type: 'speech', text: '请靠近看。' },
        ],
        addresseeIds: ['character:friend'],
      })
      expect(repairs).toBe(1)
      expect(records[0]?.repaired).toBe(true)
    } finally {
      store.close()
    }
  } finally {
    await runtime?.close()
    await new Promise<void>((done, reject) => server.close(e => (e ? reject(e) : done())))
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
