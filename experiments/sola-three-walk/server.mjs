import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveWalk } from './walk-service.mjs'
import { readCast, respond, choose } from './gemini.mjs'
import { WalkWorld, compileWalk } from './world.mjs'
import { Life } from './life.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
const html = await readFile(join(dir, '夏日漫游.html'), 'utf8')
const page = html
  .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-live="gemini">')
  .replace('<title>夏日漫游', '<title>连续习惯漫游')
const pack = resolve(
  dir,
  process.argv[2] || '../Perspectra Sola Calendar/examples/world-packs/second-sola-unnamed-dream-native',
)
const cast = await readCast(pack)
const spec = await compileWalk()
serveWalk({
  port: Number(process.env.SOLA_WALK_PORT || 17828),
  page,
  talk: (_life, turn, signal, send) => respond(cast, turn, signal, send),
  title: '连续习惯漫游',
  service: 'sola-continuous-walk',
  open: async available =>
    new Life(await WalkWorld.open(spec), (view, signal) => choose(cast, view, signal), available),
})
