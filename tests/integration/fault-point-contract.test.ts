import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it, onTestFinished } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { brandId } from '@perspectra/sdk/contracts'
import { ThrowingFaultInjector } from '@perspectra/testkit'

it('publishes precisely the active fault names reached by real production injection sites', () => {
  const source = (filename: string, text: string) => ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, false)
  const path = 'packages/sdk/src/contracts/protocol.ts'
  const sdk = source(path, readFileSync(path, 'utf8'))
  const definitions = new Map(
    sdk.statements.filter(ts.isTypeAliasDeclaration).map(alias => [alias.name.text, alias.type]),
  )
  function labels(name: string): string[] {
    const type = definitions.get(name)
    if (!type) return []
    const parts = ts.isUnionTypeNode(type) ? type.types : [type]
    return parts.flatMap(member => {
      if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) return [member.literal.text]
      if (ts.isTypeReferenceNode(member) && ts.isIdentifier(member.typeName)) return labels(member.typeName.text)
      throw Error('Unexpected fault declaration in ' + name)
    })
  }
  const published = labels('FaultPoint')
  const retired = labels('RetiredFaultPoint')
  const live = new Set<string>()
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'hit'
    ) {
      const name = node.arguments[0]
      if (name && ts.isStringLiteralLike(name)) live.add(name.text)
    }
    ts.forEachChild(node, visit)
  }
  for (const dir of ['packages/core/src', 'apps/host/src']) {
    for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts') || /\.(?:test|spec)\.ts$/.test(file)) continue
      const content = readFileSync(join(dir, file), 'utf8')
      if (content.includes('hit')) visit(source(file, content))
    }
  }
  expect(published).toEqual(expect.arrayContaining(retired))
  expect(published.filter(name => !retired.includes(name)).sort()).toEqual([...live].sort())
  for (const name of retired) expect(live.has(name)).toBe(false)
})

it.each(['catchUp', 'synchronize'] as const)(
  'injects before %s can publish a partial memory namespace, then replays safely',
  async method => {
    const dir = mkdtempSync(join(tmpdir(), 'memory-hook-'))
    const world = new WorldStore(join(dir, 'world.sqlite'))
    const address = {
      tenantId: brandId('tenant:hook', 'TenantId'),
      worldId: brandId('world:hook', 'WorldId'),
      branchId: brandId('branch:hook', 'BranchId'),
    }
    const actor = brandId('character:reader', 'CharacterId')
    const path = join(dir, 'memory.sqlite')
    onTestFinished(() => {
      world.close()
      rmSync(dir, { recursive: true, force: true })
    })
    world.createBranch(address)
    await world.commitRound({
      address,
      expectedHeadSeq: 0,
      expectedTick: 0,
      nextTick: 1,
      transactionId: brandId('tx:hook', 'TransactionId'),
      roundId: brandId('round:hook', 'InteractionRoundId'),
      outbox: [],
      correlationId: 'inject',
      events: [
        { eventType: 'character.created', eventVersion: 1, data: { characterId: actor, locationId: 'location:home' } },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: { id: 'obs:first', value: { observerId: actor, content: 'first' } },
        },
      ],
    })
    const memory = new AuthorizedSourceStore(path, world, new ThrowingFaultInjector('memory.before-catchup'))
    try {
      expect(() => memory[method](address, actor, 2, 'before')).toThrow('simulated fault at memory.before-catchup')
      expect(memory.watermark(address, actor)).toBeUndefined()
    } finally {
      memory.close()
    }
    const reopened = new AuthorizedSourceStore(path, world)
    try {
      expect(reopened.watermark(address, actor)).toBeUndefined()
      reopened[method](address, actor, 2, 'retry')
      expect(reopened.watermark(address, actor)?.capturedThroughSeq).toBe(2)
      expect(reopened.sources(address, actor, 2)).toHaveLength(1)
    } finally {
      reopened.close()
    }
  },
)
