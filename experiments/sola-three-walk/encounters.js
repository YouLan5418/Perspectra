// Sources shared by the 3D markers and the local prototype's range checks.
export const meetings = {
  lane: { actor: 'abu', name: '阿布', x: 1.24, z: 2.52, reach: 1.95, aim: { x: 0.27, z: 3.22 } },
  home: { actor: 'abu', name: '阿布', x: 1.981, z: 0.663, reach: 1.94, aim: { x: 0.938, z: 1.326 } },
  cafe: { actor: 'chisa', name: '千咲', x: 1.996, z: 1.636, reach: 1.94, aim: { x: 0.968, z: 2.257 } },
  hall: { actor: 'summer', name: '夏空', x: 0.747, z: 0.607, reach: 1.94, aim: { x: -0.224, z: 1.454 } },
}
export const names = { player: '漂泊者', abu: '阿布', chisa: '千咲', summer: '夏空' }
export const places = { lane: '海风小径', home: '阿布家', cafe: '家庭餐厅', hall: '排练室' }
export const spawns = { player: { place: 'lane', x: -0.108, z: 3.568 } }
for (const place of ['lane', 'cafe', 'hall']) {
  const { actor, x, z } = meetings[place]
  spawns[actor] = { place, x, z }
}
export function placeActor(stage) {
  const { actor, name, x, z, reach, aim } = meetings[stage.name]
  const street = stage.name === 'lane'
  stage.spot(actor, name, x, z, { height: street ? 1.37 : 1.34, reach, kind: 'talk', aim })
  stage.block(x, z, street ? 0.66 : 0.65, street ? 0.54 : 0.52)
}
export function inReach({ place, actor, x, z, person }) {
  const m = person
    ? Object.hasOwn(places, place) &&
      person.place === place &&
      Object.hasOwn(names, actor) &&
      actor !== 'player' && { actor: person.id, x: person.x, z: person.z, reach: 1.95 }
    : Object.hasOwn(meetings, place) && meetings[place]
  return !!m && actor === m.actor && Number.isFinite(x) && Number.isFinite(z) && Math.hypot(m.x - x, m.z - z) <= m.reach
}
export function canOffer(scene) {
  return scene.place === 'hall' && scene.actor === 'summer' && scene.hand === '香柠苏打' && inReach(scene)
}
export const exchanges = {
  decline: { hand: '香柠苏打', note: '夏空没有接过苏打' },
  accept: { hand: '', note: '夏空收下了苏打' },
  exchange: { hand: '干花书签', note: '夏空收下了苏打，回赠一枚干花书签' },
}
export function settle(scene, action) {
  if (scene.kind !== 'offer' || !canOffer(scene) || typeof action !== 'string' || !Object.hasOwn(exchanges, action))
    throw Error('当前不能交接物品')
  return exchanges[action]
}
