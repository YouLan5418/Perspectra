import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { jevShadowAudit } from '../../packages/jev-audit/src/index.ts'
import { currentEntityState } from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { type ShadowRecord } from '../../packages/jev-audit/src/jev-shadow.ts'
import {
  claimCriteria,
  type ClaimQuestion,
  type ClaimKind,
} from '../../packages/jev-audit/src/jev-shadow-claims-client.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

afterEach(() => vi.restoreAllMocks())

it.each([0, 0.999])(
  'Jev stays nonblocking and preserves calls, transcript and world results with fixed scheduling (%s)',
  async random => {
    // Both arms must use the same role order; independent random shuffles can legitimately cost 3 or 4 calls.
    vi.spyOn(Math, 'random').mockReturnValue(random)
    async function play(enabled: boolean) {
      const root = mkdtempSync(join(tmpdir(), 'jev-shadow-web-'))
      let calls = 0,
        performed = false
      const records: ShadowRecord[] = [],
        questions: ClaimQuestion[] = []
      let started!: () => void, release!: () => void
      const classifierStarted = new Promise<void>(done => {
        started = done
      })
      const blocked = new Promise<void>(done => {
        release = done
      })
      const server = createChatServer((request, response) => {
        let body = ''
        request.on('data', chunk => {
          body += String(chunk)
        })
        request.on('end', () => {
          calls += 1
          const input = inputFromWire(JSON.parse(body))
          let output: unknown = { decision: 'abstain' }
          if (input.context.character.characterId === 'character:companion') {
            if (input.continuation)
              output = {
                decision: 'publish',
                segments: [
                  { type: 'narration', text: '黄铜钥匙已经在同行者手里。' },
                  { type: 'speech', text: '拿到了。' },
                ],
              }
            else if (!performed) {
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
            }
          }
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ message: { content: JSON.stringify(output) } }))
        })
      })
      await new Promise<void>(ready => server.listen(0, '127.0.0.1', () => ready()))
      const port = (server.address() as { port: number }).port
      let runtime: WorldHostRuntime | undefined
      try {
        runtime = await WorldHostRuntime.create({
          dataDirectory: root,
          packPath: packFixture('prototype-g1'),
          models: fakeModels(`http://127.0.0.1:${port}/api/chat`, 'openai', 'fixture'),
          ...(enabled
            ? {
                plugins: {
                  decisions: [
                    jevShadowAudit({
                      items: [{ entityId: 'entity:brass-key', name: '黄铜钥匙' }],
                      classify: async (question: ClaimQuestion) => {
                        questions.push(question)
                        started()
                        await blocked
                        const kind: ClaimKind = question.publication.narration ? 'OBJECTIVE_NOW' : 'NONE'
                        return {
                          placement: { kind: 'NONE' as const, probabilities: { NONE: 1 }, confidence: 1 },
                          model: 'fixture',
                          inputTokens: 1,
                          outputTokens: 1,
                          costUsd: 0,
                          claims: question.characters.map(c => ({
                            characterId: c.characterId,
                            kind: c.characterId === 'character:companion' ? kind : 'NONE',
                            referenceSeq: null,
                            confidence: 1,
                            probabilities: Object.fromEntries(
                              Object.keys(claimCriteria).map(label => [label, label === kind ? 1 : 0]),
                            ),
                            referenceProbabilities: { NONE: 1 },
                          })),
                        }
                      },
                      write: async (record: ShadowRecord) => {
                        records.push(record)
                      },
                    }),
                  ],
                },
              }
            : {}),
        })
        const state = await runtime.submit('/act speak {"text":"请拿起黄铜钥匙。"}')
        expect(state.error).toBe(false)
        expect(state.transcript.some(line => line.text.includes('黄铜钥匙已经在同行者手里'))).toBe(true)
        const read = () => {
          const store = new WorldStore(resolve(root, 'world.sqlite'))
          try {
            return store.readEvents(runtime!.address)
          } finally {
            store.close()
          }
        }
        const beforeAudit = read()
        expect(currentEntityState(beforeAudit, 'entity:brass-key')?.holderId).toBe('character:companion')
        if (enabled) {
          await classifierStarted
          expect(records).toHaveLength(0) // submit returned even though the audit cannot finish.
          expect(questions[0]?.publication.actorId).toBe('character:player')
        }
        release()
        // Finish this audit while its world read capability is valid. Closing an instance revokes
        // capabilities and need not finish uncommitted background reactions.
        if (enabled) await expect.poll(() => records.length).toBe(2)
        await runtime.close()
        runtime = undefined
        const store = new WorldStore(resolve(root, 'world.sqlite'))
        try {
          expect(JSON.stringify(store.readEvents(beforeAudit[0]!.address))).toBe(JSON.stringify(beforeAudit))
        } finally {
          store.close()
        }
        if (enabled) {
          expect(records.map(row => row.status)).toEqual(['NO_CLAIM', 'SUPPORTED'])
          expect(records[1]?.publication).toMatchObject({
            actorId: 'character:companion',
            speech: '拿到了。',
            narration: '黄铜钥匙已经在同行者手里。',
          })
          expect(records[1]?.holderEventSeq).not.toBeNull()
        }
        return {
          calls,
          transcript: state.transcript.map(line => line.text),
          eventTypes: beforeAudit.map(event => event.eventType),
        }
      } finally {
        release()
        await runtime?.close()
        await new Promise<void>((done, reject) => server.close(error => (error === undefined ? done() : reject(error))))
        rmSync(root, { recursive: true, force: true })
      }
    }
    expect(await play(true)).toEqual(await play(false))
  },
  30_000,
)
