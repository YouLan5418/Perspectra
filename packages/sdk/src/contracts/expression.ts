import type { WorldJsonObject } from './world-json.ts'

/** Ordered publication content; narration does not establish a controlled world outcome. */
export interface ExpressionSegment extends WorldJsonObject {
  readonly type: 'speech' | 'narration'
  readonly text: string
  /** The speaker's expression while saying this, one of the names the pack's stage declares. Presentation only. */
  readonly expression?: string
}
const EXPRESSION_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/u

export function parseExpressionSegments(value: unknown, maximumCharacters = 2000): ExpressionSegment[] {
  if (!Number.isSafeInteger(maximumCharacters) || maximumCharacters < 1 || maximumCharacters > 16000)
    throw new TypeError('invalid publication character limit')
  if (!Array.isArray(value) || value.length === 0) throw new TypeError('expression segments must be non-empty')
  let length = 0
  return value.map(item => {
    if (
      item === null ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      !['text,type', 'expression,text,type'].includes(Object.keys(item).sort().join(',')) ||
      !['speech', 'narration'].includes(item.type) ||
      typeof item.text !== 'string' ||
      !item.text.trim() ||
      (item.expression !== undefined && (typeof item.expression !== 'string' || !EXPRESSION_NAME.test(item.expression)))
    )
      throw new TypeError('invalid expression segment')
    length += item.text.length
    if (length > maximumCharacters)
      throw new TypeError(`expression segments exceed ${maximumCharacters} characters in total`)
    return {
      type: item.type,
      text: item.text,
      ...(item.expression === undefined ? {} : { expression: item.expression }),
    }
  })
}

/** Current player publications use text/narration; NPC publications carry ordered segments. */
export function publicationSegments(publication: WorldJsonObject): ExpressionSegment[] {
  if (publication.segments !== undefined) {
    if (!Array.isArray(publication.segments)) throw new TypeError('publication segments must be an array')
    return publication.segments.map(value => {
      if (
        value === null ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        (value.type !== 'speech' && value.type !== 'narration') ||
        typeof value.text !== 'string'
      ) {
        throw new TypeError('invalid publication segment')
      }
      // Authorized display/context copies may contain text removed by preset rules.
      return {
        type: value.type,
        text: value.text,
        ...(typeof value.expression === 'string' ? { expression: value.expression } : {}),
      }
    })
  }
  if (
    typeof publication.text !== 'string' ||
    (publication.narration !== undefined && typeof publication.narration !== 'string')
  ) {
    throw new TypeError('publication requires segments or player text/narration')
  }
  return [
    ...(typeof publication.narration === 'string' && publication.narration.length > 0
      ? [{ type: 'narration' as const, text: publication.narration }]
      : []),
    ...(publication.text.length > 0 ? [{ type: 'speech' as const, text: publication.text }] : []),
  ]
}

export function publicationSourceText(publication: WorldJsonObject): string {
  const segments = publicationSegments(publication)
  // Existing player Sources keep their original two-field rendering.
  const ordered =
    publication.segments === undefined
      ? segments.toSorted((a, b) => Number(a.type === 'narration') - Number(b.type === 'narration'))
      : segments
  return ordered
    .map(segment =>
      segment.type === 'speech'
        ? `${publication.characterId}${typeof publication.medium === 'string' ? ` via ${publication.medium}${Array.isArray(publication.addresseeIds) ? ` to ${publication.addresseeIds.join(', ')}` : ''}` : ''} said: ${segment.text}`
        : `${publication.characterId} published narration (not an adjudicated outcome): ${segment.text}`,
    )
    .join('; ')
}

export function checkExpressionPolicy(segments: readonly ExpressionSegment[], policy: WorldJsonObject): void {
  const speech = segments.filter(segment => segment.type === 'speech')
  if (policy.narration === false && policy.speech === 'none') throw new TypeError('本步禁止表达，请勿调用 express。')
  if (policy.narration === false && segments.some(segment => segment.type === 'narration'))
    throw new TypeError('本步禁止旁白，请移除 narration 片段。')
  if (speech.length > 0 && policy.speech === 'none') throw new TypeError('本步禁止对白，请移除 speech 片段。')
  if (
    policy.speech === 'choices' &&
    (speech.length > 1 ||
      speech.some(segment => !Array.isArray(policy.speechChoices) || !policy.speechChoices.includes(segment.text)))
  ) {
    throw new TypeError('原始对白必须从当前固定对白中原样选取，一次发布最多选择一项，只填一个 speech 片段。')
  }
}
