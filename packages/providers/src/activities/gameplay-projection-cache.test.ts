import { Script } from 'node:vm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { GameplayScript } from './gameplay-script.ts'

const actorId = brandId('character:a', 'CharacterId')
const input = { actorId, state: {}, candidates: [], locationId: 'room' }
const state = { public: {}, characters: {} }

function open(source: string, checkPurity = false) {
  const script = new GameplayScript(source, 'projection.js', { checkPurity })
  onTestFinished(() => script.close())
  return script
}

// Check VM execution, not elapsed time or the implementation's internal cache.
function observe() {
  const vm = vi.spyOn(Script.prototype, 'runInContext')
  onTestFinished(() => vm.mockRestore())
  return <T>(invoked: boolean, run: () => T) => {
    vm.mockClear()
    const result = run()
    expect(vm.mock.calls.length > 0).toBe(invoked)
    return result
  }
}

it('reuses only identical projection inputs, returning fresh nested objects and rejecting warm reads after close', () => {
  const script = open(`module.exports={projectState({actorId,state}) { return {actorId, values:[state.public]} }}`)
  const project = script.definition.projectState!
  const read = () => project({ actorId, state })
  const check = observe()
  const first = check(true, read)
  Object.assign((first.values as object[])[0]!, { edited: true })
  expect(check(false, read)).toEqual({ actorId, values: [{}] })
  check(true, () => project({ actorId: brandId('character:b', 'CharacterId'), state }))
  check(true, () => project({ actorId, state: { ...state, public: { count: 1 } } }))
  script.close()
  expect(read).toThrow('closed')
})

it('separates operations, actors, locations, candidates, state, property order and script instances', () => {
  const source = `module.exports={operations:['left','right'].map(id=>({
    offer(input){return [{id,label:id,parameters:{keys:Object.keys(input.state)}}]}
  }))}`
  const script = open(source)
  const other = open(source.replace('left', 'north'))
  const left = script.definition.operations[0]!.offer!
  const check = observe()
  const first = check(true, () => left(input))
  Object.assign(first[0]!.parameters, { keys: ['edited'] })
  expect(check(false, () => left({ ...input }))[0]!.parameters.keys).toEqual([])
  check(true, () => left({ ...input, actorId: brandId('character:b', 'CharacterId') }))
  check(true, () => left({ ...input, locationId: 'hall' }))
  check(true, () => left({ ...input, candidates: [{ actionType: 'move', actionVersion: 1 }] }))
  check(true, () => left({ ...input, state: { a: 1, b: 2 } }))
  check(true, () => left({ ...input, state: { b: 2, a: 1 } }))
  expect(check(true, () => script.definition.operations[1]!.offer!(input))[0]!.label).toBe('right')
  expect(check(true, () => other.definition.operations[0]!.offer!(input))[0]!.label).toBe('north')
})

it('skips restrictions, execution, callbacks, nested references, failures and purity diagnostics', () => {
  const source = `
    const fields = {side:'left'}
    module.exports={fields,restrictions:[{check(){return {code:'WAIT',message:'wait'}}}],
      operations:[{
        resolve(){return {status:'accepted',outcome:null,effects:[]}},
        offer({read,fail,ref}){
          if(fail)throw new Error('not ready')
          if(read)read()
          return ref ? [{id:'box',label:'box',parameters:fields}] : []
        }
      }]}
  `
  const script = open(source)
  const pure = open(source, true)
  const op = script.definition.operations[0]!
  const read = vi.fn(() => 1)
  const check = observe()
  for (let i = 0; i < 2; i++) {
    check(true, () => script.definition.restrictions![0]!.check({ ...input, operationId: 'move', parameters: {} }))
    check(true, () => op.resolve({} as never))
    check(true, () => op.offer!({ ...input, read } as never))
    check(true, () => op.offer!({ ...input, ref: true } as never))
    check(true, () => expect(() => op.offer!({ ...input, fail: true } as never)).toThrow('not ready'))
    check(true, () => pure.definition.operations[0]!.offer!(input))
  }
  expect(read).toHaveBeenCalledTimes(2)
})

it('evicts the first of 16 entries across both hooks, even when recently read', () => {
  const script = open('module.exports={projectState(){return {}},operations:[{offer(){return []}}]}')
  const check = observe()
  const project = () => script.definition.projectState!({ actorId, state })
  const offer = (n: number) => script.definition.operations[0]!.offer!({ ...input, state: { n } })
  check(true, project)
  for (let n = 1; n < 16; n++) check(true, () => offer(n))
  check(false, project)
  check(true, () => offer(16))
  check(false, () => offer(1))
  check(true, project)
})

it('bounds the combined UTF-8 bytes of the encoded input and result', () => {
  const script = open(`module.exports={projectState({state}){return {text:'雨'.repeat(state.public.size)}}}`)
  const check = observe()
  const project = (length: number, size: number) => () =>
    script.definition.projectState!({ actorId, state: { ...state, public: { text: '风'.repeat(length), size } } })
  for (const read of [project(6000, 0), project(0, 6000), project(3000, 3000)]) {
    check(true, read)
    check(true, read)
  }
  const small = project(2000, 2000)
  check(true, small)
  check(false, small)
})
