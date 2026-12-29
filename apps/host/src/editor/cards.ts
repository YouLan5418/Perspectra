import { isDeepStrictEqual } from 'node:util'
import { officialPackPlugins } from '../official-pack-metadata.ts'
import { EditConflict } from './edit-conflict.ts'
import { pluginBook, saveModeSource } from './mode-source.ts'
import { pluginConfigBook, savePluginConfig } from './plugin-config.ts'
import { pluginFieldHints } from './plugin-fields.ts'

const descriptor = officialPackPlugins.find(p => p.id === 'official-cards')!
export const cardsBook = (source: string) => ({
  ...pluginBook(source, descriptor),
  hints: pluginFieldHints(descriptor.id),
})

export async function saveCards(source: string, body: Record<string, unknown>, assertWritable: () => void) {
  // The cards CLI uses a file and base object. Bind both to one snapshot and let the registered
  // plugin editor enforce ownership, schema, active seats, workspace and pack hash when saving.
  if (body.operation === 'cards-save') {
    const { entries, packHash } = await pluginConfigBook(source)
    const entry = entries.find(p => p.id === descriptor.id)
    if (!entry) throw new TypeError('请先启用牌桌并核对配置文件。')
    const current: unknown = JSON.parse(entry.text)
    if (body.file !== entry.path || !isDeepStrictEqual(body.base, current))
      throw new EditConflict(entry.path, body.base, current, body.config)
    await savePluginConfig(source, { id: entry.id, packHash, value: body.config }, assertWritable)
    return cardsBook(source)
  }

  // Creating a table or repairing a missing selection also updates the source manifest.
  return saveModeSource(
    source,
    body,
    descriptor,
    cardsBook,
    () => ({ npcIds: body.npcIds }),
    true,
    (_config, book) => {
      if ('base' in body && (book.file !== body.file || !isDeepStrictEqual(body.base, book.config)))
        throw new EditConflict(book.file, body.base, book.config, body.npcIds)
      if (!book.configExists) {
        const ids = body.npcIds
        if (!Array.isArray(ids) || ids.length < 2 || ids.length > 8 || new Set(ids).size !== ids.length)
          throw new TypeError('牌桌需要 2–8 名不同的非玩家角色')
        if (ids.some(id => id === book.player || !book.characters.some(c => c.id === id)))
          throw new TypeError('牌桌对手必须是包内非玩家角色')
      }
      assertWritable()
    },
  )
}
