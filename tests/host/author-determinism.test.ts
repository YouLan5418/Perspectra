import { expect, it } from 'vitest'
import { ActivityScript } from '@perspectra/providers/activities'
import { StatusScripts } from '@perspectra/providers/status'
import { PacingScript } from '@perspectra/plugins/pacing'

const beat = (expression: string) =>
  new PacingScript({
    script: `globalThis.pacingScript = {
  definition:{cycleRounds:16,chance:0.35,cooldownRounds:{low:2,medium:4,high:8},recoveryRounds:3,
    activities:{},beats:{knock:{intensity:'low'}}},
  beats:{knock:{when:()=>[${expression}], apply:()=>Math.random()}}
}`,
  })
const input = { truth: null, world: {} } as never

it.each(['Math.random()', 'Date.now()'])('A43 legacy hooks reject unrecorded %s', expression => {
  const act = new ActivityScript({
    key: 'test',
    entry: 'scripts/activities/test.js',
    source: `globalThis.activityScript={
    definition:{}, initialize(){return Math.random()}, resolve(){return ${expression}}}`,
  })
  expect.soft(() => act.resolve({} as never, 'a', 'play', {}, {}, null)).toThrow()
  const status = new StatusScripts({
    script: `globalThis.statusScript={definition:{},initialize(){return ${expression}}}`,
    modules: [],
  })
  expect.soft(() => status.initialize([])).toThrow()
  const module = new StatusScripts({
    modules: [
      {
        id: 'test',
        characters: ['a'],
        unavailableCapabilities: [],
        source: `
    globalThis.packPlugin = {definition:{statuses:[],actions:[]},onReceipt(){return ${expression}}}
  `,
      },
    ],
  })
  expect.soft(() => module.receiptModule('test', { characters: {}, public: {} }, 'a', 'test', {}, {})).toThrow()
  expect.soft(() => beat(expression).checks('knock', input)).toThrow()
})
it('A43 retains the supplied recorded draws for activity initialization and beat application', () => {
  const act = new ActivityScript({
    key: 'test',
    entry: 'scripts/activities/test.js',
    source: 'globalThis.activityScript={definition:{},initialize(){return Math.random()}}',
  })
  expect(act.initialize({}, () => 0.25)).toBe(0.25)
  expect(beat('true').apply('knock', input, () => 0.75)).toBe(0.75)
})
