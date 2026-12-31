import { expect, it } from 'vitest'
import { GameplayScript } from './gameplay-script.ts'

it('keeps functions in the VM, copies inputs, and forwards only call-scoped computations', () => {
  const script = new GameplayScript(`
    const method = { id: 'test:method', resolve: ({parameters}) => ({status:'accepted', outcome:parameters, effects:[]}) };
    module.exports = { id:'test:script', methods:[method], operations:[{
      id:'test:run', resolve(input) {
        input.state.items.push('private-copy');
        const computed = input.compute(method, { n: input.rollDice('d6').total });
        return computed;
      }
    }] };
  `)
  const state = { items: ['original'] }
  const op = script.definition.operations[0]!
  expect(
    op.resolve({
      state,
      actorId: 'character:a' as never,
      parameters: {},
      rollDice: () => ({ total: 4 }) as never,
      compute: (method, parameters) => {
        expect(method).toBe(script.definition.methods![0])
        return { status: 'accepted', outcome: parameters, effects: [] } as never
      },
    }),
  ).toEqual({ status: 'accepted', outcome: { n: 4 }, effects: [] })
  expect(state.items).toEqual(['original'])
  script.close()
  expect(() => op.resolve({} as never)).toThrow('closed')
})

it('keeps declaration order and original references across nested and repeated exports', () => {
  const script = new GameplayScript(`
    const shared = { resolve() { return 'first' } }
    const method = { resolve() { return 'method' } }
    const nested = Object.create(null)
    nested.items = [shared, undefined, shared, { ["__proto__"]: () => 'own' }]
    module.exports = {
      nested, methods: [method],
      operations: [{ resolve(input) { return [shared, method, input.compute(method, {}), nested.items] } }],
    }
  `)
  try {
    const nested = Reflect.get(script.definition, 'nested').items
    const method = script.definition.methods![0]!
    const result = script.definition.operations[0]!.resolve({
      compute: (ref: unknown) => {
        expect(ref).toBe(method)
        return 'computed'
      },
    } as never) as unknown as unknown[]
    expect(result[0]).toBe(nested[0])
    expect(result[1]).toBe(method)
    expect(result[2]).toBe('computed')
    expect(result[3]).toBe(nested)
    expect(nested[2].resolve()).toBe('first')
    expect(nested[3]['__proto__']()).toBe('own')
  } finally {
    script.close()
  }
})

it('bounds synchronous hooks and refuses async or non-JSON results', () => {
  for (const body of ['while(true) {}', 'return Promise.resolve({})', 'return {n:NaN}', 'return new Map()']) {
    const script = new GameplayScript('module.exports = { operations: [{ resolve() { ' + body + ' } }] }')
    expect(() => script.definition.operations[0]!.resolve({} as never)).toThrow()
    script.close()
  }
})

it('does not expose require, process, clocks or unrecorded randomness', () => {
  const script = new GameplayScript(
    'module.exports = { operations: [{ resolve() { return { require:typeof require, process:typeof process, date:typeof Date }; } }] }',
  )
  expect(script.definition.operations[0]!.resolve({} as never)).toEqual({
    require: 'undefined',
    process: 'undefined',
    date: 'undefined',
  })
  script.close()
})

it('rejects hidden async work before it can create an unhandled rejection', async () => {
  for (const source of [
    'module.exports={operations:[{async resolve(){throw new Error("async")}}]}',
    'module.exports={operations:[{resolve(){(async()=>{throw new Error("async")})()}}]}',
    'module.exports={operations:[{resolve(){import("missing-module")}}]}',
  ])
    expect(() => new GameplayScript(source)).toThrow('synchronous')
  const script = new GameplayScript(
    'module.exports={operations:[{resolve(){Promise.reject(new Error("unhandled")); return {status:"accepted",outcome:null,effects:[]}}}]}',
  )
  expect(() => script.definition.operations[0]!.resolve({} as never)).toThrow()
  await new Promise(resolve => setImmediate(resolve))
  script.close()
})

it('expires retained capabilities and preserves core callback fault identity', () => {
  const script = new GameplayScript(
    'let saved; module.exports={operations:[{resolve(input){ if(input.random) {saved=input.random;return null} try {return saved()} catch {return null} } }]}',
  )
  let count = 0
  script.definition.operations[0]!.resolve({ random: () => ++count } as never)
  script.definition.operations[0]!.resolve({} as never)
  expect(count).toBe(0)
  script.close()
})

it.each([
  'WebAssembly.compile(new Uint8Array())',
  'Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0).value',
  'Array.fromAsync([1])',
  'new AsyncDisposableStack().disposeAsync()',
])('does not expose an asynchronous builtin: %s', async expression => {
  const script = new GameplayScript('module.exports={operations:[{resolve(){' + expression + '; return null}}]}')
  expect(() => script.definition.operations[0]!.resolve({} as never)).toThrow()
  await new Promise(resolve => setImmediate(resolve))
  script.close()
})

it('A43 evaluating a preview cannot mutate the result of a subsequent adjudication', () => {
  const script = new GameplayScript(`
    let previews = 0
    module.exports={operations:[{id:'room:visit',
      offer(){ previews++; return [] },
      resolve(){ return { status:'accepted', outcome: previews, effects: [] } }
    }]}
  `)
  try {
    const op = script.definition.operations[0]!
    const first = op.resolve({} as never)
    op.offer!({ actorId: 'character:host' as never, state: {}, candidates: [] })
    op.offer!({ actorId: 'character:host' as never, state: {}, candidates: [] })
    expect(op.resolve({} as never)).toEqual(first)
  } finally {
    script.close()
  }
})

it('A43 does not carry script globals into the next hook and keeps method references call-scoped', () => {
  const script = new GameplayScript(`
    const method = { id:'room:compute', resolve() { return {status:'accepted',outcome:2,effects:[]} } }
    module.exports={methods:[method],operations:[{id:'room:visit',
      offer(){globalThis.previewCount=(globalThis.previewCount??0)+1;return []},
      resolve(input){const before=globalThis.previewCount??0; const value=input.compute(method,{}); return {status:'accepted',outcome:before+value.outcome,effects:[]}}
    }]}
  `)
  try {
    const op = script.definition.operations[0]!
    op.offer!({ actorId: 'character:host' as never, state: {}, candidates: [] })
    const compute = (method: typeof op) => {
      expect(method).toBe(script.definition.methods![0])
      return method.resolve({} as never)
    }
    expect(op.resolve({ compute } as never)).toMatchObject({ outcome: 2 })
  } finally {
    script.close()
  }
})

it('A43 can diagnose an impure preview during authoring without replaying its recorded callbacks', () => {
  const script = new GameplayScript(
    `
    let count=0
    module.exports={operations:[{id:'room:visit',
      offer(){return [{parameters:{},label:String(++count)}]},
      resolve(input){return {status:'accepted',outcome:input.random(),effects:[]}}
    }]}
  `,
    'scripts/gameplay.js',
    { checkPurity: true },
  )
  try {
    const op = script.definition.operations[0]!
    expect(() => op.offer!({ actorId: 'character:host' as never, state: {}, candidates: [] })).toThrow(
      /deterministic|pure/i,
    )
    let draws = 0
    expect(op.resolve({ random: () => ++draws } as never)).toMatchObject({ outcome: 1 })
    expect(draws).toBe(1)
  } finally {
    script.close()
  }
})
