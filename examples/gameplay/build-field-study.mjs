// node examples/gameplay/build-field-study.mjs <new-directory>
// Build the public example without changing the shared template or copying an existing save.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.length !== 3) throw new Error('请指定一个尚未创建的世界包目录。')
const target = resolve(process.argv[2])
const template = fileURLToPath(new URL('../public-world/', import.meta.url))
const source = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const write = (name, value) => writeFileSync(join(target, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
const manifest = JSON.parse(readFileSync(join(template, 'worldpack.source.json'), 'utf8'))
mkdirSync(target)
mkdirSync(join(target, 'scripts/activities'), { recursive: true })
const search = 'investigation:search'
const grant = { allow: [search] }
const entry = 'scripts/gameplay.cjs'
manifest.packId = 'pack:field-study'
manifest.assetFiles = [entry, 'scripts/activities/field-study.js']
manifest.operationGrants = { characters: { 'character:player': grant, 'character:cheng': grant } }
manifest.scripts = { gameplay: { entry, config: { energy: 3 } } }
for (const [key, value] of Object.entries(manifest)) {
  if (key === 'assetFiles' || !/Files?$/u.test(key)) continue
  for (const file of [value].flat()) {
    const data = JSON.parse(readFileSync(join(template, file), 'utf8'), (_key, item) =>
      typeof item === 'string' ? item.replaceAll('character:companion', 'character:cheng').replaceAll('阿林', '澄') : item,
    )
    if (file === 'world.json') {
      data.title = '灯下勘查'
      data.description = '门廊里有一封没拆的便笺。你可以独自搜查，也可以和澄一起登记发现。'
    }
    write(file, data)
  }
}
// One implementation of search. Opt in to explicit actor grants and a named projection for this pack.
const gameplay = source('investigation.cjs') + `
const search = module.exports.operations.find(op => op.id === 'investigation:search')
search.availability = { scope: 'world', access: 'assigned' }
search.tool = { presentation: 'native', name: 'search_room', description: '搜查当前房间，消耗一点精力。' }
`
writeFileSync(join(target, entry), gameplay, { flag: 'wx' })
copyFileSync(new URL('field-study.js', import.meta.url), join(target, 'scripts/activities/field-study.js'))
write('worldpack.source.json', manifest)
