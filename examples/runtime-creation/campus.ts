import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeGreenhouseDemoPack } from './greenhouse.ts'

/** Borrow the tiny V5 fixture and clock only. No quest, named result, inventory, location hint or fixed plot. */
export function makeEmptyCampus(path: string) {
  makeGreenhouseDemoPack(path)
  const read = (file: string) => JSON.parse(readFileSync(join(path, file), 'utf8'))
  const write = (file: string, data: unknown) => writeFileSync(join(path, file), JSON.stringify(data, null, 2) + '\n')
  write('world.json', {
    ...read('world.json'),
    title: '南桥大学',
    description: '普通的现代大学校园，你可以自行决定今天做什么。',
  })
  write('worldpack.source.json', { ...read('worldpack.source.json'), packId: 'pack:director-campus' })
  const places = read('locations.json')
  places.locations[0].name = '学生活动中心'
  places.locations[1].name = '阅览室'
  write('locations.json', places)
  const cast = read('characters.json'),
    cognition = read('cognition.json')
  const roles = ['刚到活动中心的学生。', '学生志愿者，喜欢手工制作。', '在活动中心休息的学生，喜欢慢跑。']
  cast.characters.forEach((row: { portrayal: { summary: string } }, i: number) => {
    row.portrayal.summary = roles[i]!
  })
  for (const character of cognition.characters) {
    character.observations = []
    character.goals = []
  }
  write('characters.json', cast)
  write('cognition.json', cognition)
  return places.locations.map((p: { locationId: string; name: string }) => ({ id: p.locationId, name: p.name })) as {
    id: string
    name: string
  }[]
}
