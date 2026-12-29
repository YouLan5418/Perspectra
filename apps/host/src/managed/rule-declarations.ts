import {
  parseWorldVariable,
  type WorldVariableDefinition as EditorVariable,
} from '@perspectra/world-pack/editor-fields'

export interface PaceRow {
  id: string
  intensity: 'low' | 'medium' | 'high'
}

export const statusFile = 'scripts/status.js'
export const defaultStatus =
  'globalThis.statusScript = {definition:{statuses:[],operations:[]},initialize(ids){return {public:{},characters:Object.fromEntries(ids.map(id=>[id,{}]))}}}\n'
const marker = '\n// Perspectra creator declarations\n;{\nconst records = '

export type ManagedStatus = EditorVariable & { handoff?: true; proposers?: readonly string[] }
export function checkVariableFields(row: EditorVariable) {
  const parsed = parseWorldVariable(row)
  const unknown = Object.keys(row).filter(key => !Object.hasOwn(parsed, key))
  if (unknown.length) throw new TypeError(row.key + ' › 无法无损写入未知变量字段：' + unknown.join('、'))
  return parsed
}
export function suffix(file: string, rows: ManagedStatus[] | PaceRow[]) {
  // Keep old generated sources byte-for-byte recognizable when no other module can propose.
  const permissions = rows.some(v => 'proposers' in v) ? '  ...(v.proposers ? {proposers:v.proposers} : {}),\n' : ''
  // Recognize existing generated suffixes byte for byte. Only emit the extra projections when used.
  const projections = rows.some(v => 'locations' in v || 'bar' in v || 'playerTruth' in v)
    ? `
  ...(v.locations ? {locations:v.locations} : {}),
  ...(v.bar!==undefined ? {bar:v.bar} : {}),
  ...(v.playerTruth!==undefined ? {playerTruth:v.playerTruth} : {}),`
    : ''
  const body =
    file === statusFile
      ? `const script = statusScript
const original = script.initialize
script.definition.statuses = [...script.definition.statuses, ...records.map(v=>({
  key:v.key,label:v.label,type:v.type,owner:'public',alwaysKnown:v.alwaysKnown!==false,${projections}
${permissions}  ...(v.options ? {schema:{type:'string',enum:v.options}} : {})
}))]
script.initialize = function(...args) {
  const state = original.apply(this,args)
  return {...state,public:{...state.public,...Object.fromEntries(records.map(v=>[v.key,v.initial]))}}
}`
      : `const definition=pacingScript.definition
definition.events={...definition.events,...Object.fromEntries(records.map(row=>[row.id,{intensity:row.intensity}]))}`
  return marker + JSON.stringify(rows) + '\n' + body + '\n}\n'
}
export function split<T extends EditorVariable | PaceRow>(file: string, text: string) {
  const start = [...text.matchAll(/\r?\n\/\/ Perspectra creator declarations\r?\n;\{\r?\nconst records = /g)].at(
    -1,
  )?.index
  if (start !== undefined) {
    const normalized = text.slice(start).replaceAll('\r\n', '\n')
    try {
      const rows = JSON.parse(normalized.slice(marker.length).split('\n', 1)[0]!) as T[]
      if (Array.isArray(rows) && normalized === suffix(file, rows as EditorVariable[])) {
        if (file === statusFile) {
          for (const { handoff, proposers, ...row } of rows as ManagedStatus[]) {
            if (handoff !== undefined && handoff !== true) throw new TypeError('接力声明无效')
            if (
              proposers !== undefined &&
              (!Array.isArray(proposers) ||
                proposers.some(p => typeof p !== 'string') ||
                new Set(proposers).size !== proposers.length)
            )
              throw new TypeError('提案方声明无效')
            checkVariableFields(row)
          }
        } else if (rows.some(v => Object.keys(v).some(k => k !== 'id' && k !== 'intensity')))
          throw new TypeError('未知事件节奏字段')
        const original = text.slice(0, start)
        return { original, rows }
      }
    } catch {
      /* Hand edits make the entire script author-owned. */
    }
  }
  return { original: text, rows: [] as T[] }
}
