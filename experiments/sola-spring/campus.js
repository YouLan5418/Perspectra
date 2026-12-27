import { newStage, box, soft, ball, cyl, group, label, rod, seeded, shadow } from '../sola-three-walk/craft.js'
import { campusPlan } from './coast.js'
const ink = '#35565a',
  wood = '#a56442',
  cream = '#ffefcd',
  red = '#d66046',
  gold = '#f8bd53',
  teal = '#4a9586'
function plant(g, x, z, h) {
  const pot = group(g, x, 0, z)
  cyl(pot, wood, 0, 0.22, 0, 0.3, 0.44)
  for (let i = -1; i <= 1; i++)
    ball(pot, i ? '#68974d' : '#91bc64', i * 0.2, h * 0.61 + 0.2, 0, h * 0.45, h * 0.78, h * 0.51, 0, 0, -i * 0.4)
  for (const i of [-1, 1]) ball(pot, gold, i * 0.18, h * 0.82, 0.18, 0.17)
}
function table(g, x, z, size = 3.25) {
  const m = group(g, x, 0, z)
  for (const dx of [-1, 1])
    for (const dz of [-1, 1]) box(m, wood, dx * (size / 2 - 0.16), 0.5, dz * 0.43, 0.16, 1, 0.16)
  soft(m, '#ca8850', 0, 0.97, 0, size, 0.16, 1.26)
  box(m, '#f2c275', 0, 1.06, 0, size - 0.09, 0.04, 1.17)
  return m
}
function book(g, x, y, z, color = teal) {
  soft(g, color, x, y, z, 0.59, 0.12, 0.73)
  box(g, cream, x, y + 0.069, z, 0.5, 0.024, 0.66)
  box(g, ink, x, y + 0.09, z, 0.33, 0.01, 0.045)
}
function trim(g, x, y, z) {
  for (let i = 0; i < 11; i++) {
    const c = i % 2 ? cream : red
    box(g, c, x + (i - 5) * 0.39, y, z, 0.391, 0.11, 1.62, 0.21)
    soft(g, c, x + (i - 5) * 0.39, y - 0.27, z + 0.78, 0.38, 0.33, 0.11)
  }
}
function square(stage) {
  const g = stage.props
  box(g, '#82b780', 0, -0.53, 0, 50, 0.84, 40)
  for (let col = -7; col <= 7; col++)
    for (let row = -5; row <= 5; row++)
      box(g, (col + row) % 2 ? '#eccaa2' : '#f1d2a9', col * 1.055, -0.065, row * 1.055, 1.04, 0.13, 1.04)
  for (const side of [-1, 1]) {
    const house = group(g, side * 4.45, 0, -5)
    box(house, side < 0 ? '#ffdaa4' : '#ffe9c2', 0, 1.74, 0, 5.68, 3.65, 3)
    for (const dx of [-1, 1]) {
      box(house, cream, dx * 1.76, 1.63, 1.52, 1.34, 1.77, 0.11)
      box(house, '#82c4c5', dx * 1.76, 1.63, 1.59, 1.11, 1.52, 0.05)
      box(house, cream, dx * 1.76, 1.63, 1.63, 0.08, 1.58, 0.08)
      plant(house, dx * 2.26, 1.91, 1.24)
    }
    box(house, wood, 0, 1.24, 1.58, 1.65, 2.48, 0.18)
    box(house, ink, 0, 1.19, 1.7, 1.41, 2.38, 0.09)
    box(house, '#9fdbca', 0, 1.6, 1.77, 1.1, 1.12, 0.04)
    ball(house, gold, 0.5, 0.9, 1.79, 0.14)
    box(house, side < 0 ? red : teal, 0, 3.75, 0, 6.26, 0.43, 3.76, 0.13)
    label(house, side < 0 ? '纸 箱 商 店' : '教 学 楼', 0, 3.06, 1.61, 2.46, 0.69, cream, side < 0 ? '#b24f36' : ink)
    if (side < 0) trim(house, 0, 2.55, 1.94)
    for (let i = 0; i < 5; i++) {
      const x = side * (8.8 + i * 0.94),
        z = -4.9 + i * 1.95
      cyl(g, wood, x, 1, z, 0.24, 2)
      for (let n = -1; n < 2; n++)
        ball(g, n ? '#83b271' : '#afd46d', x + n * 0.65, 2.42 + (n ? 0 : 0.5), z, 2.5, 2.25, 2.25)
    }
  }
  const basin = group(g, 0, 0, -1.1)
  cyl(basin, '#d99e68', 0, 0.25, 0, 1.21, 0.5)
  cyl(basin, cream, 0, 0.52, 0, 1.25, 0.14)
  cyl(basin, '#59c3cd', 0, 0.61, 0, 1.08, 0.07)
  cyl(basin, wood, 0, 1.09, 0, 0.2, 1)
  cyl(basin, cream, 0, 1.48, 0, 0.58, 0.17)
  for (let i = 0; i < 7; i++) {
    const a = (2 * Math.PI * i) / 7
    rod(
      basin,
      '#99e9ed',
      0.49 * Math.sin(a),
      1.55,
      0.49 * Math.cos(a),
      0.7 * Math.sin(a),
      0.59,
      0.7 * Math.cos(a),
      0.042,
    )
  }
  ball(basin, gold, 0, 1.79, 0, 0.42)
  const post = group(g, -5.1, 0, 1)
  for (const y of [0.17, 2.78]) box(post, wood, 0, y, 0, 1.36, 0.31, 1.36)
  box(post, '#f6dfb9', 0, 1.47, 0, 1.13, 2.65, 1.13)
  label(post, '1926', 0, 1.91, 0.573, 0.96, 0.37, cream, ink)
  plant(post, -0.45, 0.47, 0.73)
  const stall = table(g, 5.15, 1, 2.94)
  for (const x of [-1.28, 1.28]) box(stall, wood, x, 1.79, -0.38, 0.11, 2.37, 0.12)
  trim(stall, 0, 2.91, 0)
  for (let x = -1; x <= 1; x++) book(stall, x * 0.82, 1.15, 0, [red, teal, ink][x + 1])
  for (let x = -6; x <= 6; x++) {
    const y = 4.13 - 0.024 * (36 - x * x)
    box(g, [teal, gold, red, cream][(x + 6) % 4], x * 0.82, y, -3, 0.46, 0.54, 0.08, 0, 0, 0.05 * x)
  }
  rod(g, wood, -5.38, 4.46, -3, 0, 3.44, -3, 0.022)
  rod(g, wood, 0, 3.44, -3, 5.38, 4.46, -3, 0.022)
  stage.scene.background = null
}
function indoor(stage, shop) {
  const g = stage.props,
    r = seeded(shop ? 890 : 612)
  const accent = shop ? '#c6553d' : ink
  box(g, wood, 0, -0.26, 0, 16.5, 0.45, 11.56)
  for (let j = -7; j <= 7; j++) box(g, j % 2 ? '#e4b67c' : '#f3c68e', 0, -0.06, j * 0.755, 16.35, 0.13, 0.74)
  box(g, '#ffdfaa', 0, 2, -4.94, 16.48, 4.13, 0.24)
  for (const x of [-8.04, 8.04]) {
    box(g, '#ddb47a', x, 0.73, 0, 0.2, 1.49, 10.08)
    box(g, wood, x, 1.53, 0, 0.29, 0.17, 10.08)
  }
  for (const x of [-6, 0, 6]) {
    box(g, wood, x, 2.54, -4.79, 2.5, 2.32, 0.19)
    box(g, '#9fd8de', x, 2.54, -4.63, 2.28, 2.09, 0.08)
    box(g, cream, x, 2.54, -4.55, 0.08, 2.06, 0.08)
    box(g, cream, x, 2.54, -4.53, 2.27, 0.08, 0.09)
  }
  for (const x of [-3.17, 3.17]) {
    box(g, wood, x, 2.42, -4.74, 3.04, 1.95, 0.2)
    box(g, accent, x, 2.42, -4.56, 2.84, 1.75, 0.09)
    label(
      g,
      shop ? (x < 0 ? '本 周 新 货' : '手 作 工 作 台') : x < 0 ? '校 史 资 料' : '学 生 理 事 会',
      x,
      2.82,
      -4.49,
      2.47,
      0.52,
      cream,
      accent,
    )
    for (let i = 0; i < 4; i++)
      box(g, i % 2 ? cream : gold, x + (i - 1.5) * 0.57, 2.13, -4.41, 0.41, 0.58, 0.03, 0, 0, 0.16 * (r() - 0.5))
  }
  for (const [x, z] of [
    [-4, -1.9],
    [3.9, -1.9],
    [-3.7, 1.82],
    [5.2, 2],
  ]) {
    const m = table(g, x, z, x > 5 ? 2.39 : 3.28)
    shadow(m, 0, 0, 3.52, 1.83)
    if (shop) {
      for (const i of [-1, 0, 1]) {
        const h = 0.36 + r() * 0.39
        box(m, '#bb8046', i * 0.8, 1.07 + h / 2, 0, 0.75, h, 0.83)
        box(m, cream, i * 0.8, 1.07 + h / 2, 0.429, 0.39, 0.15, 0.018)
        box(m, i ? teal : red, i * 0.8, 1.08 + h, 0, 0.78, 0.07, 0.87)
      }
    } else {
      for (const i of [-1, 1]) {
        const h = x < 0 && z < 0 ? 6 : 1
        for (let j = 0; j < h; j++) book(m, i * 0.75, 1.16 + j * 0.14, 0.1, j % 2 ? teal : accent)
      }
      cyl(m, cream, 0, 1.26, 0, 0.14, 0.36)
      for (let i = -1; i <= 1; i++) box(m, i ? red : teal, i * 0.07, 1.54, 0, 0.04, 0.48, 0.04, 0, 0, -i * 0.17)
    }
  }
  for (const x of [-7, 7]) plant(g, x, -4.52, 1.84)
  box(g, accent, 0, 0.026, 4.33, 3.12, 0.035, 1.45)
  box(g, cream, 0, 0.049, 4.33, 2.86, 0.01, 1.24)
  box(g, accent, 0, 0.064, 4.33, 2.74, 0.01, 1.12)
}
export function campusScene(name) {
  if (!['store', 'classroom', 'plaza'].includes(name)) return
  const stage = newStage(name, campusPlan(name))
  if (name === 'plaza') square(stage)
  else indoor(stage, name === 'store')
  stage.finish()
  return stage
}
