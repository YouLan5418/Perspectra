import { townChannel, townRoles } from './town-decisions.mjs'
import { model as gemini } from '../../sola-three-walk/gemini.mjs'
import { serveWalk } from '../../sola-three-walk/walk-service.mjs'
import { compileTown, townSpace, TownLife } from './town-life.mjs'

// Initial preferences were chosen individually by the three characters on
// 8025 (openai/gpt-6.1-terra). These are not receipts or a shared itinerary.
// Each visit is evidenced at its actual starting fixture in the new world.
export const preferences = {
  abu: { first: 'sofa', next: 'hotpot', repeat: false },
  chisa: { first: 'booth', next: 'shelf', repeat: false },
  summer: { first: 'piano', next: 'booth', repeat: false },
}
export const terra = 'openai/gpt-6.1-terra'
export async function serveTown(html, pack) {
  const model = process.env.SOLA_RIDGE_MODEL || terra
  if (model !== terra && model !== gemini) throw Error('请选择 openai/gpt-6.1-terra 或 google-vertex/gemini-3.8-flash')
  const label = model === terra ? 'GPT 6.1 Terra' : 'Gemini 3.8 Flash'
  const roles = await townRoles(pack),
    spec = await compileTown(roles.portrayals),
    space = townSpace()
  return serveWalk({
    port: Number(process.env.SOLA_COMPANY_PORT || 17841),
    page: html.replace('MODEL_LABEL', label),
    talk: (life, turn, signal) => life.channel.talk(turn, signal),
    title: '山海漫游 · 同伴　' + label,
    service: 'sola-ridge-' + model,
    open: available => openTown(spec, space, roles, model, available),
  })
}
export async function openTown(spec, space, roles, model, available) {
  const life = await TownLife.open(
    spec,
    space,
    preferences,
    (view, signal) => life.channel.decide(view, signal),
    available,
  )
  try {
    life.channel = await townChannel(life, roles, model)
    return life
  } catch (error) {
    await life.close()
    throw error
  }
}
