import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startLab } from '../mcp-capability-lab/lab.ts'
import { noteUser, otherUser, setupLab } from '../mcp-capability-lab/setup.ts'
import { startLabModel, type LiveBudget } from './lab-model.ts'
import { object } from '../../packages/memory-core/src/node/archive.ts'

const note = '夜班表已更新。'
const actor = (input: Parameters<NonNullable<Parameters<typeof startLabModel>[0]['decision']>>[0]) =>
  object(object(input.context).character).characterId
export async function runMcpDemo(live?: LiveBudget, template?: string) {
  const root = await mkdtemp(join(tmpdir(), 'perspectra-public-mcp-rounds-'))
  let phase = 'read',
    npcRead = false
  const model = await startLabModel({
    ...(live ? { live } : {}),
    selectedLive: (kind, input) =>
      kind === 'decision' && phase === 'report' && actor(input) === noteUser ? 'B:note-report' : undefined,
    decision(input) {
      if (phase === 'read' && actor(input) === noteUser && !npcRead && input.canPerform === true) {
        npcRead = true
        return {
          decision: 'perform',
          actionType: 'interact',
          parameters: {
            targetRef: { kind: 'character', id: noteUser },
            bindingId: 'status',
            definitionRef: { id: 'status:notes-lookup', version: 1 },
            arguments: {},
          },
        }
      }
      return { decision: 'abstain' }
    },
  })
  try {
    const paths = await setupLab(root, template ? { template } : {})
    const lab = await startLab(paths, { models: model.models })
    try {
      const speak = async (id: string, text: string) => {
        const reply = await lab.action('speak', { text, scope: 'direct', addresseeIds: [id] })
        assert(reply.ok)
      }
      const menus = async () => (await lab.view()).actions.map((row: { label: string }) => row.label)
      const perform = async (label: string) => {
        const result = await lab.perform(label)
        assert(result.ok, label + ' returned ' + result.status)
      }
      const effects = async () => JSON.parse(await readFile(paths.notesPath, 'utf8')) as { actionId: string }[]
      const externalCalls = async () =>
        (await readFile(paths.notesPath + '.calls', 'utf8'))
          .trim()
          .split('\n')
          .map(line => JSON.parse(line) as { name: string; operationId: string | null })
      await speak(noteUser, '请查看仪器试验的公开值班笔记。')
      assert.equal((await externalCalls()).filter(row => row.name === 'public_note_search').length, 1)
      phase = 'normal'
      await perform('写入测试笔记')
      assert.equal((await effects()).length, 1)
      const unknown = await lab.perform('测试外部结果未知')
      assert.equal(unknown.status, 500, 'unknown cannot be reported as a successful write')
      const diagnostic = await (await lab.operatorFetch()).json()
      const pending = diagnostic.recent.find((row: { dispatch: string }) => row.dispatch === 'intent')
      assert(pending && diagnostic.quarantine.length === 1, 'unknown result requires trusted reconciliation')
      assert.equal((await effects()).length, 2)
      assert((await lab.view()).externalCapabilityNotice)
      assert(!(await menus()).includes('写入测试笔记'))
      assert((await menus()).includes('查阅测试笔记'))
      await perform('前往 后室')
      assert.equal((await lab.view()).scene.locationId, 'location:back-room')
      assert(!(await menus()).includes('查阅测试笔记'), 'tool must not appear in the wrong room')
      await perform('前往 前室')
      assert.equal((await lab.view()).scene.locationId, 'location:front-room')
      await speak(otherUser, '你没有看值班笔记的话，可以直说不知道。')
      const control = model.seen
        .slice()
        .reverse()
        .find(row => row.kind === 'decision' && actor(row.input) === otherUser)
      assert(control && !JSON.stringify(control.input).includes(note))
      phase = 'report'
      await speak(noteUser, '刚才你看过值班笔记，告诉我它的结论。不要猜测其他人的写入结果。')
      const informed = model.seen
        .slice()
        .reverse()
        .find(row => row.kind === 'decision' && actor(row.input) === noteUser)
      assert(
        informed && JSON.stringify(informed.input).includes(note),
        'role must receive the clipped note itself, not a player warning',
      )
      assert(!JSON.stringify(model.seen).includes(lab.secret))
      assert(!(await menus()).includes('写入测试笔记'), 'dialogue must not clear an unknown write')
      const evidence = (await effects()).find(row => row.actionId === pending.actionId)
      assert(evidence, 'synthetic notebook must contain operator-verifiable evidence')
      const repaired = await lab.runtime.reconcileExternalAction({ actionId: evidence.actionId, outcome: 'applied' })
      assert.equal(repaired.admission, 'accepted')
      assert((await menus()).includes('写入测试笔记'))
      assert(!(await lab.view()).externalCapabilityNotice)
      const attempts = (await externalCalls()).filter(row => row.operationId === pending.actionId)
      assert.equal(attempts.length, 1)
      return {
        reads: 1,
        confirmedWrite: 1,
        limitedUnknownWrite: 1,
        unknownWriteAttempts: attempts.length,
        returnedFromAnotherRoom: true,
        roleRead: true,
        bystanderRead: false,
        toolReenabled: true,
        ...(live
          ? {
              liveReply: (await lab.view()).history
                .filter(
                  (row: { player?: boolean; speaker?: string; text: string }) =>
                    !row.player && row.speaker === '澄' && row.text.length < 500,
                )
                .slice(-3)
                .map((row: { text: string }) => row.text.slice(0, 200)),
            }
          : {}),
      }
    } finally {
      await lab.close()
    }
  } finally {
    await model.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
