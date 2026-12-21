import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, beforeEach, afterEach } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation, matchAction } from '../../apps/host/src/simulation/simulation.ts'
import { op, assertStep, playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { EditConflict, manifest } from '../../apps/host/src/editor/project.ts'
import {
  interactionsDraft,
  saveInteractionsDraft,
  ejectInteractions,
  interactionScript,
} from '../../apps/host/src/editor/interaction-script.ts'
import {
  gameplayFile,
  isGeneratedGameplayScript,
  parseInteractionsDraft,
} from '../../apps/host/src/editor/interaction-compiler.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'perspectra-creator-'))
  root = join(temp, 'source')
  cpSync(packFixture('porch-note'), root, { recursive: true })
})
afterEach(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }))

const npc = 'character:companion',
  item = 'entity:opener',
  dest = 'location:library'
const draft = parseInteractionsDraft({
  version: 1,
  interactions: [
    {
      id: 'porch:unlock',
      label: '打开柜子',
      targetKind: 'self',
      allowNpc: false,
      when: { kind: 'world', ref: 'unlocked', value: false },
      effects: [
        { kind: 'set-world-var', ref: 'unlocked', value: true },
        { kind: 'emit-observation', audience: 'self', text: '柜底刻有数字' },
        { kind: 'emit-observation', audience: 'scene', text: '柜门开了' },
      ],
      responders: 'none',
    },
    {
      id: 'porch:take',
      label: '取钥匙',
      targetKind: 'self',
      allowNpc: false,
      when: { kind: 'world', ref: 'unlocked', value: true },
      effects: [{ kind: 'transfer-item', entityId: item, to: 'self' }],
      responders: [npc],
    },
    {
      id: 'porch:give',
      label: '交出钥匙',
      targetKind: 'scene-character',
      allowNpc: true,
      npcHint: '愿意时可交出钥匙',
      when: { kind: 'held', ref: item },
      effects: [{ kind: 'transfer-item', entityId: item, to: 'target' }],
      responders: 'scene',
    },
  ],
  travelLocks: [
    {
      id: 'gate:key',
      fromLocationId: 'location:start',
      toLocationId: dest,
      condition: { kind: 'held', ref: item },
      rejectMessage: '先找到钥匙',
      showBlocked: true,
    },
    {
      id: 'gate:world',
      toLocationId: dest,
      condition: { kind: 'world', ref: 'unlocked', value: true },
      rejectMessage: '请先打开柜子',
    },
  ],
})
function setup() {
  saveRule(root, {
    kind: 'variable',
    base: null,
    row: { key: 'unlocked', label: '已打开', type: 'boolean', initial: false },
  })
  return interactionsDraft(root)
}
it('checks real movement, scopes witnesses and responders and commits custody through the engine', async () => {
  const { base } = setup()
  await editorCommand(root, { operation: 'interactions-draft-save', base, draft })
  await expect(saveInteractionsDraft(root, { base, draft })).rejects.toThrow(EditConflict)
  const { directory } = await exportProject(root, join(temp, 'out'))
  expect(manifest(directory).scripts?.gameplay.responders).toEqual({ 'porch:unlock': [], 'porch:take': [npc] })
  expect(interactionsDraft(directory).mode).toBe('managed')
  const sim = await LensSimulation.open(directory)
  try {
    const controls = playerControls(sim, sim.playerId)
    const find = async (id: string) => (await controls.view()).actions.find(a => op(a) === id)
    const move = async () =>
      sim.step({ kind: 'action', action: matchAction({ move: dest }, (await sim.state()).availableActions ?? []) })
    const act = async (id: string) => controls.step({ kind: 'action', action: (await find(id))!.action })
    const blocked = await move()
    expect(() => assertStep(blocked)).toThrow('先找到钥匙')
    expect(await find('porch:take')).toBeUndefined()
    expect(sim.npcOptions()[npc]?.some(a => a.definitionId === 'porch:unlock')).toBe(false)
    const unlocked = await act('porch:unlock')
    expect(unlocked.activated).not.toContain(npc)
    expect((await sim.statusTruth()).public).toMatchObject({ unlocked: true })
    expect(await find('porch:unlock')).toBeUndefined()
    const viewers = (text: string) =>
      sim
        .events()
        .filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes(text))
        .map(e => (e.data as { value: { observerId: string } }).value.observerId)
    expect(viewers('柜底刻有数字')).toEqual([sim.playerId])
    expect(new Set(viewers('柜门开了'))).toEqual(new Set([sim.playerId, npc]))
    const taken = await act('porch:take')
    expect(taken.activated).toContain(npc)
    expect(await find('porch:give')).toMatchObject({ target: { id: npc } })
    assertStep(await move())
    expect(sim.events().some(e => e.eventType === 'character.moved' && JSON.stringify(e.data).includes(dest))).toBe(
      true,
    )
    expect(await find('porch:give')).toBeUndefined()
  } finally {
    await sim.close()
  }
}, 60000)
it('protects hand edits, checks references, and ejects an editable registered module', async () => {
  const { base } = setup()
  await expect(
    saveInteractionsDraft(root, {
      base,
      draft: { ...draft, travelLocks: [{ ...draft.travelLocks[0], toLocationId: 'missing' }] },
    }),
  ).rejects.toThrow('不存在')
  const saved = await saveInteractionsDraft(root, { base, draft })
  const out = (await exportProject(root, join(temp, 'generated'))).directory
  const path = join(out, gameplayFile)
  const source = readFileSync(path, 'utf8')
  expect(isGeneratedGameplayScript(source)).toBe(true)
  expect(isGeneratedGameplayScript(source.replace('打开柜子', '推开柜子'))).toBe(false)
  writeFileSync(path, source + '// hand edit')
  expect(interactionsDraft(out).mode).toBe('handwritten')
  await expect(saveInteractionsDraft(out, { base: interactionsDraft(out).base, draft })).rejects.toThrow('手写')
  expect(readFileSync(path, 'utf8')).toBe(source + '// hand edit')
  expect((await ejectInteractions(root, { base: saved.base })).mode).toBe('handwritten')
  expect(interactionScript(root).operations.map(o => o.id)).toEqual(draft.interactions.map(a => a.id))
  const directory = (await exportProject(root, join(temp, 'manual'))).directory
  const sim = await LensSimulation.open(directory)
  try {
    const controls = playerControls(sim, sim.playerId)
    await controls.itemAction(item, 'status:take', '无法拿取')
    const move = matchAction({ move: dest }, (await sim.state()).availableActions ?? [])
    const denied = await sim.step({ kind: 'action', action: move })
    expect(() => assertStep(denied)).toThrow('请先打开柜子')
    const give = (await controls.view()).actions.find(a => op(a) === 'porch:give')
    await controls.perform(give, '缺少交付操作')
    expect(
      sim
        .events()
        .filter(e => e.eventType === 'entity.transferred')
        .at(-1)?.data,
    ).toMatchObject({ toHolderId: npc, entityId: item })
  } finally {
    await sim.close()
  }
}, 60000)
