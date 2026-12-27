import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Floor, dist } from './navigation.js'
import { sample } from './sample.js'

function checkRoute(floor, start, target) {
  const route = floor.route(start, target)
  assert.ok(route.length > 0)
  assert.deepEqual(route.at(-1), target)
  let prev = start
  for (const waypoint of route) {
    assert.ok(floor.visible(prev, waypoint))
    assert.ok(floor.open(waypoint))
    prev = waypoint
  }
  return route
}

test('a single step cannot jump through a narrow wall even with open endpoints', () => {
  const room = new Floor(-4, 4, -4, 4)
  room.block(0, 0, 0.02, 4)
  const left = { x: -1, z: 0.4 }
  assert.equal(room.visible(left, { x: 1, z: 0.4 }), false)
  assert.deepEqual(room.slide(left, 2, 0), left)
  assert.deepEqual(room.slide(left, 2, 0.5), { x: -1, z: 0.9 })
  assert.deepEqual(room.slide(left, -4, 0), left)
})

test('route goes around a sofa and lands at the walkable edge of a blocked click', () => {
  const room = new Floor(-5, 5, -4, 4)
  room.block(0, 0, 3, 2)
  const start = { x: -4, z: 0 },
    end = { x: 4, z: 0 }
  assert.equal(checkRoute(room, start, end).length, 3)
  const edge = room.route(start, { x: 0, z: 0 }).at(-1)
  assert.ok(room.open(edge))
  assert.ok(dist(edge, { x: 0, z: 0 }) > 1.33 && dist(edge, { x: 0, z: 0 }) < 1.5)
  assert.deepEqual(room.nearest({ x: 2, z: -17 }), { x: 2, z: -4 })
})

test('a route across the river has to pass through the bridge in either direction', () => {
  const street = new Floor(-8.37, 47.7, 0.64, 11.74)
  street.block(29, -3.65, 7.52, 13)
  street.block(29, 10, 7.52, 8.4)
  const start = { x: 18.5, z: 1.12 },
    end = { x: 39.5, z: 1.12 }
  for (const [a, b] of [
    [start, end],
    [end, start],
  ]) {
    const route = checkRoute(street, a, b)
    assert.ok(route.some(p => p.z > 3.18 && p.z < 5.47))
  }
  street.block(29, 4.35, 1.1, 3.15)
  assert.deepEqual(street.route(start, end), [])
})

test('overlapping props leave a usable path to a point in front of a table', () => {
  const floor = new Floor(-5, 5, -5, 5)
  floor.block(-1, 0, 2, 1.6)
  floor.block(0.5, 0, 1.2, 1.4)
  floor.block(1.8, -1, 1, 0.7)
  const start = { x: 1, z: -3 }
  checkRoute(floor, start, { x: 0, z: 1.4 })
  assert.deepEqual(floor.route({ x: 0, z: 0 }, start), [])
})

test('optional drink can start at the counter and works without a prescribed route', () => {
  const read = (id, bag) => sample({ id, text: id }, 'cafe', bag, 'sun')
  const lemon = read('lemons', '').take
  const cup = read('drink', lemon).take
  assert.equal(cup, '香柠苏打')
  assert.equal(cup, read('drink', '').take)
  const choices = read('summer', cup).choices
  assert.equal(choices[0][2], '干花书签')
  assert.equal(choices[1][2], undefined)
  assert.equal(read('drink', choices[0][2]).take, undefined)
  assert.match(read('album', choices[0][2]).lines[0], /书签/)
})
