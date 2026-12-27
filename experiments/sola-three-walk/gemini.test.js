import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requestFor, valid, speechChunks, validateOffer } from './gemini.mjs'
import { meetings, settle } from './encounters.js'

const cast = {
  abu: { name: '阿布', voice: '语气一' },
  summer: { name: '夏空', voice: '语气二' },
  chisa: { name: '千咲', voice: '语气三' },
}
function scene(place, kind = 'meet') {
  const { actor, x, z } = meetings[place]
  return { actor, place, x: x + 0.97, z: z + 0.789, weather: 'sun', kind, past: [], hand: '' }
}
const drink = { ...scene('hall', 'offer'), hand: '香柠苏打' }
test('only a nearby person in this scene can be addressed', () => {
  for (const place of Object.keys(meetings)) {
    const t = scene(place)
    assert.equal(valid(t), true)
    for (const other of [
      { x: t.x + 5 },
      { actor: 'player' },
      { weather: 'unknown' },
      { kind: 'say', text: '  ' },
      { kind: 'offer' },
      { place: 'toString' },
    ]) {
      assert.equal(valid({ ...t, ...other }), false)
    }
  }
})
test('only the current actor can remember their own turns across locations', () => {
  const t = { ...scene('lane', 'say'), text: '叫我橘子船长', speech: '好的。' }
  const home = { ...scene('home'), past: [t] }
  const body = requestFor(cast, home)
  assert.equal(body.messages.filter(m => m.role === 'system').length, 1)
  assert.match(JSON.stringify(body), /橘子船长/)
  assert.doesNotMatch(JSON.stringify(body), /语气二|语气三/)
  assert.equal(valid({ ...scene('cafe'), past: [t] }), false)
  assert.equal(valid({ ...scene('home'), past: Array(11).fill(t) }), false)
})
test('speech cannot settle a gift, actions have to match the offered scene and item', () => {
  assert.equal(valid(drink), true)
  const ordinary = requestFor(cast, { ...scene('hall', 'say'), text: '送你苏打，给我干花书签。' })
  assert.equal(ordinary.response_format, undefined)
  assert.equal(ordinary.stream, true)
  assert.throws(() => settle({ ...drink, kind: 'say' }, 'accept'))
  assert.equal(requestFor(cast, drink).response_format.type, 'json_schema')
  assert.throws(() => validateOffer(drink, '{"speech":"谢谢","action":"unlock"}'))
  assert.throws(() => validateOffer(drink, '{"speech":"","action":"accept"}'))
  for (const altered of [{ hand: '' }, { place: 'cafe' }, { x: -5 }, { actor: 'abu' }])
    assert.throws(() => settle({ ...drink, ...altered }, 'accept'))
  assert.equal(settle(drink, 'decline').hand, '香柠苏打')
  assert.equal(settle(drink, 'exchange').hand, '干花书签')
  assert.equal(settle(drink, 'accept').hand, '')
})
test('stream passes only spoken content across split UTF-8 and rejects incomplete replies', async () => {
  const data =
    'data: {"choices":[{"delta":{"reasoning_details":"internal"}}]}\r\ndata: {"choices":[{"delta":{"content":"海风"}}]}\r\n'
  async function run(str) {
    const body = new ReadableStream({
      start(controller) {
        for (const byte of new TextEncoder().encode(str)) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    })
    let out = ''
    for await (const text of speechChunks(body)) out += text
    return out
  }
  assert.equal(await run(data + 'data: [DONE]\n'), '海风')
  await assert.rejects(run(data), /提前结束/)
  await assert.rejects(run(data + 'data: {"choices":[{"finish_reason":"length"}]}\n'), /未完整/)
})
