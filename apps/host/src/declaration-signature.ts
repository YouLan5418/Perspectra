import { createHash } from 'node:crypto'

// Compare schema changes without publishing parameter defaults or the original schema.
export function declarationSignature(value: unknown) {
  const canonical = JSON.stringify(value, (_key, node) =>
    node && typeof node === 'object' && !Array.isArray(node)
      ? Object.fromEntries(
          Object.keys(node)
            .sort()
            .map(key => [key, node[key]]),
        )
      : node,
  )
  return createHash('sha256').update(canonical).digest('hex')
}
