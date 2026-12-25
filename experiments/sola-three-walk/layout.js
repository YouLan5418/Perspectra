// The renderer and the host plan routes on exactly the same X/Z geometry.
import { Floor } from './navigation.js'
export const houses = [
  {
    id: 'home',
    x: 0,
    title: '阿布家',
    facade: '#ffe1a4',
    timber: '#a7603d',
    roof: ['#b84f39', '#db6241', '#e5794c', '#ce5136'],
    door: '#398288',
    trim: '#fff6db',
    width: 8.55,
  },
  {
    id: 'cafe',
    x: 18.5,
    title: '家庭餐厅',
    facade: '#ffdfa0',
    timber: '#91472e',
    roof: ['#377873', '#469188', '#5c9991', '#37746e'],
    door: '#315e60',
    trim: '#fff6d4',
    width: 10.25,
  },
  {
    id: 'hall',
    x: 39.5,
    title: '管弦乐排练室',
    facade: '#dc8d60',
    timber: '#935746',
    roof: ['#3d5769', '#41647c', '#557d8b', '#4a6c8a'],
    door: '#334865',
    trim: '#fff2c8',
    width: 10.7,
  },
]
export const trees = [
  [-6.7, 1.4, 1.06],
  [6.8, 1.02, 0.97],
  [10.6, 1.28, 0.93],
  [24.44, 1.2, 0.78],
  [33, 1.09, 0.87],
  [46.26, 1.05, 0.97],
  [9.26, 7.95, 0.84],
  [-6.9, 8.56, 0.73],
  [23.5, 8.9, 0.77],
  [34.3, 8.28, 0.74],
  [46.63, 8.44, 0.85],
]
export const fences = [
  [-8.88, -5.6],
  [3.24, 5.86],
  [7.41, 9.5],
  [11.56, 13.12],
  [33.57, 34.66],
  [44.53, 45.61],
  [47.1, 49.3],
]
export const lampXs = [-8, 5.48, 12.6, 24.45, 33.4, 45.36]
export const benches = [
  [5.67, 7.6],
  [14.1, 7.87],
  [39.5, 7.71],
]
export const tables = [
  [-4.52, -2.885],
  [-4.52, 1.792],
]
export const seats = [
  [2.25, -2.992, -0.296],
  [4.957, -2.913, -0.412],
  [5.281, 1.146, -0.879],
  [2.86, 2.884, -0.748],
]

export function layout(name) {
  const street = name === 'lane'
  const floor = street ? new Floor(-8.37, 47.7, 0.64, 11.74) : new Floor(-7.62, 7.62, -4.74, 5.12)
  const spots = []
  const block = (...args) => floor.block(...args)
  function spot(id, text, x, z, opts = {}) {
    spots.push({ id, text, x, z, height: 1.1, reach: 1.55, aim: { x, z }, ...opts })
  }
  if (street) {
    block(29, -3.65, 7.52, 13)
    block(29, 10, 7.52, 8.4)
    block(-1.94, 1.06, 0.54, 0.53)
    for (const h of houses) {
      const { id, x, width: w } = h
      if (id === 'cafe') {
        for (const dir of [-1, 1]) {
          block(x + dir * 3.43, 1.88, 2.68, 1.27)
          block(x + dir * 4.97, 1.31, 0.16, 0.16)
        }
      }
      for (const dir of [-1, 1]) block(x + (dir * w) / 2, 0.45, 0.64, 0.66)
      spot('door:' + id, id === 'home' ? '走进客厅' : '进入' + h.title, x, 0.36, {
        height: 0.935,
        reach: 1.45,
        aim: { x, z: 1.12 },
        kind: 'door',
      })
    }
    for (const [x, z, d] of trees) block(x, z, 1.22 * d, 1.2 * d)
    block(-4.48, 1.98, 1.15, 1.07)
    block(-3.36, 2.51, 0.97, 0.68)
    spot('lemons', '摘香柠', -3.36, 2.51, { height: 0.85, aim: { x: -3.36, z: 3.48 }, kind: 'item' })
    for (const [a, b] of fences) block((a + b) / 2, 1.84, b - a, 0.18)
    for (const x of lampXs) block(x, 2.45, 0.32, 0.32)
    for (const [x, z] of benches) block(x, z, 2.32, 0.93)
    spot('seat', '坐下看一会儿海', 5.67, 7.6, { height: 1.27, aim: { x: 5.67, z: 6.35 }, kind: 'item' })
    block(-7.77, 11.36, 8.46, 5.28, 0)
    block(23.04, 11.36, 49.92, 5.28, 0)
    spot('jetty', '望向水面', -2.73, 11.68, { height: 0.51, aim: { x: -2.73, z: 11.1 }, kind: 'item' })
    block(42.923, 1.511, 2.792, 0.592)
    block(36.235, 1.188, 2.289, 0.747)
    block(12.88, 7.824, 0.44, 0.44)
  } else {
    for (const d of [-1, 1]) block(7.14 * d, 4.66, 1.23, 1.14)
    spot('exit', '回到街上', 0, 5.28, { kind: 'exit', height: 0.4, aim: { x: 0, z: 4.75 }, reach: 1.35 })
    if (name === 'home') {
      block(-3.004, -3.478, 0.66, 0.66)
      block(0, -3.33, 4.938, 1.951)
      block(-4.476, -0.52, 2.04, 2.62)
      block(-0.332, -0.692, 3.157, 1.565)
      spot('album', '翻看相册', -1.091, -0.587, { kind: 'item', height: 1.22, aim: { x: -1.091, z: 0.73 } })
      block(-5.56, -4.825, 3.309, 0.961)
      block(3.338, -3.566, 1.279, 1.218)
      block(5.984, -4.32, 3.19, 1.268)
      spot('radio', '转动调频旋钮', 6.034, -4.027, { kind: 'item', height: 2.03, aim: { x: 6.034, z: -3.097 } })
      block(6.21, 0.766, 1.52, 1.52)
    } else if (name === 'cafe') {
      for (const [x, z] of tables) {
        block(x, z, 2.472, 1.786)
        for (const d of [-1, 1]) {
          const p = x + d * 1.656
          block(p, z, 0.912, 0.946)
        }
      }
      spot('cake', '看今日甜点', -3.786, 1.991, { kind: 'item', height: 1.629, aim: { x: -3.79, z: 3.224 } })
      block(3.919, -4.724, 7.685, 1.216)
      block(3.969, -1.585, 7.187, 1.649)
      for (let i = 0; i < 3; i++) block(3.478 + i * 1.563, 0.06, 0.826, 0.81)
      block(-7.138, -0.514, 1.05, 1.036)
      spot('drink', '拿一杯香柠苏打', 1.345, -1.216, { kind: 'item', height: 2.321, aim: { x: 1.42, z: -0.018 } })
    } else if (name === 'hall') {
      block(-3.749, -2.102, 3.94, 3.927)
      block(-4.014, 0.452, 1.919, 0.902)
      spot('piano', '看看琴键', -3.394, -0.244, {
        kind: 'item',
        height: 1.545,
        aim: { x: -2.462, z: 0.887 },
        reach: 1.74,
      })
      block(6.923, -4.871, 2.06, 0.82)
      for (const [x, z, a] of seats) {
        block(x, z, 1.022, 0.955)
        const px = x + Math.sin(a) * 0.963,
          pz = z + Math.cos(a) * 0.963
        block(px, pz, 0.824, 0.711)
      }
      block(6.824, -1.817, 1.422, 0.927)
      block(6.824, 1.431, 1.422, 0.927)
      block(-4.157, 3.422, 3.422, 1.298)
      spot('case', '看琴盒上的便签', -4.157, 3.422, { kind: 'item', height: 0.892, aim: { x: -4.157, z: 2.28 } })
    } else throw Error('未知地点')
  }
  return { floor, spots, spot, block }
}
