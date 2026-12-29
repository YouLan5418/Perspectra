type Scalar = string | number | boolean
type RecordValue = Record<string, unknown>
const object = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value)
const scalar = (value: unknown): value is Scalar =>
  typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))

/** Project only unambiguous leaves. The original config stays authoritative, including unsupported branches. */
export function scriptConfigFields(schema: unknown, text: string) {
  let config: unknown
  try {
    config = JSON.parse(text)
  } catch {
    return
  }
  if (!object(config)) return
  function visit(
    parent: unknown,
    data: RecordValue,
    prefix: string,
    replace: (next: RecordValue) => string,
  ): ScriptField[] {
    if (!object(parent) || parent.type !== 'object' || !object(parent.properties) || complex(parent)) return []
    return Object.entries(parent.properties).flatMap(([key, spec]): ScriptField[] => {
      if (!object(spec) || complex(spec)) return []
      const value = Object.hasOwn(data, key) ? data[key] : undefined
      const label = prefix + (typeof spec.title === 'string' && spec.title.trim() ? spec.title : key)
      if (spec.type === 'object')
        return object(value) ? visit(spec, value, label + ' › ', next => replace({ ...data, [key]: next })) : []
      if (value !== undefined && !scalar(value)) return []
      const type = spec.type
      const choices = type === 'boolean' ? [true, false] : undefined
      const field: ScriptField = {
        label,
        value,
        required: Array.isArray(parent.required) && parent.required.includes(key),
        description: typeof spec.description === 'string' ? spec.description : '',
        type: type === 'number' || type === 'integer' ? type : 'string',
        min: typeof spec.minimum === 'number' ? spec.minimum : undefined,
        max: typeof spec.maximum === 'number' ? spec.maximum : undefined,
        choices,
        update(v) {
          const next = { ...data, [key]: v }
          if (v === undefined) delete next[key]
          return replace(next)
        },
      }
      if (spec.enum !== undefined) {
        if (!Array.isArray(spec.enum) || !spec.enum.length || !spec.enum.every(scalar)) return []
        field.choices = spec.enum
      } else if (type !== 'string' && type !== 'number' && type !== 'integer' && type !== 'boolean') return []
      return [field]
    })
  }
  return visit(schema, config, '', next => JSON.stringify(next, null, 2))
}
function complex(spec: RecordValue) {
  return ['$ref', 'oneOf', 'anyOf', 'allOf', 'if', 'const'].some(key => Object.hasOwn(spec, key))
}
interface ScriptField {
  label: string
  description: string
  required: boolean
  type: 'number' | 'integer' | 'string'
  value: Scalar | undefined
  min: number | undefined
  max: number | undefined
  choices: Scalar[] | undefined
  update(value: Scalar | undefined): string
}
