import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertExternalHistoryPaired, unpairedExternalHistory } from './external-history.ts'
import {
  sqliteFilePath,
  assertNoticeCursor,
  noticeCursorAt,
  noticeStorageEnabled,
  type NoticeCursor,
} from '@perspectra/core/store'

interface StoryPosition {
  headSeq: number
  tick: number
  noticeCursor?: NoticeCursor
}

/** Read the immutable backup, never a live head sampled before the SQLite backup finished. */
export function readStoryPosition(directory: string, expectedKey?: string, parent?: StoryPosition): StoryPosition {
  const db = new DatabaseSync(sqliteFilePath(join(directory, 'world.sqlite')), { readOnly: true })
  try {
    assertExternalHistoryPaired(db)
    const heads = db.prepare('SELECT address_key, head_seq, tick FROM heads').all()
    if (heads.length !== 1) throw new Error('故事节点需要唯一世界分支。')
    const key = String(heads[0]!.address_key),
      headSeq = Number(heads[0]!.head_seq),
      tick = Number(heads[0]!.tick)
    if (expectedKey !== undefined && expectedKey !== key) throw new Error('故事节点的世界分支不一致。')
    if (!noticeStorageEnabled(db)) {
      if (parent?.noticeCursor) throw new Error('子节点缺少父节点的告示存档格式。')
      return { headSeq, tick }
    }
    if (parent) {
      const cut = noticeCursorAt(db, key, parent.headSeq, parent.noticeCursor?.metadataSeq ?? 0)
      if (parent.noticeCursor !== undefined) assertNoticeCursor(parent.noticeCursor, cut)
    }
    return { headSeq, tick, noticeCursor: noticeCursorAt(db, key, headSeq) }
  } finally {
    db.close()
  }
}

/** The first saved candidates may predate any saved common node. They must still have the same Genesis. */
export function storyPrefix(db: DatabaseSync) {
  const head = db
    .prepare(
      `SELECT h.event_hash, g.event_hash AS genesis
       FROM heads h JOIN branch_activations a USING(address_key)
       JOIN round_commits c ON c.transaction_id=a.transaction_id
       JOIN events g ON g.address_key=h.address_key AND g.seq=c.head_seq`,
    )
    .get()
  if (!head) throw new Error('故事节点缺少创世事件。')
  return { eventHash: String(head.event_hash), genesis: String(head.genesis) }
}

/** The event hash includes every previous event and the world address. Equal ticks alone do not imply ancestry.
 * Resolve ties in favour of the most recently saved copy. Notice cuts are checked separately by readStoryPosition. */
export function storyParent<T extends StoryPosition>(
  db: DatabaseSync,
  earlier: readonly T[],
  prefixOf: (node: T) => ReturnType<typeof storyPrefix> & { readonly unpaired?: boolean },
): T | undefined {
  if (!earlier.length) return undefined
  const head = db.prepare('SELECT address_key, head_seq FROM heads').get()!
  const event = db.prepare('SELECT event_hash FROM events WHERE address_key=? AND seq=?')
  const candidates = [...earlier].reverse().sort((a, b) => b.headSeq - a.headSeq)
  const parent = candidates.find(node => {
    if (node.headSeq > Number(head.head_seq)) return false
    const hash = node.headSeq ? event.get(head.address_key!, node.headSeq)?.event_hash : 'genesis'
    if (!hash) throw new Error('故事节点缺少世界事件。')
    // A legacy snapshot can match every World event but still contain an external
    // dispatch with no matching restorable state. Keep looking for a valid ancestor.
    const prefix = prefixOf(node)
    return !prefix.unpaired && prefix.eventHash === hash
  })
  if (!parent && prefixOf(earlier[0]!).genesis !== storyPrefix(db).genesis)
    throw new Error('节点祖先与实际世界创世前缀不一致。')
  return parent
}

/** Read legacy nodes from their immutable SQLite snapshots too. Never trust an index entry alone. */
export function savedStoryPrefix(directory: string, key: string, node: StoryPosition) {
  const db = new DatabaseSync(sqliteFilePath(join(directory, 'world.sqlite')), { readOnly: true })
  try {
    const head = db.prepare('SELECT head_seq,tick FROM heads WHERE address_key=?').get(key)
    if (!head) throw new Error('故事节点的世界分支不一致。')
    const headSeq = Number(head.head_seq)
    assertStoryPosition(node, {
      headSeq,
      tick: Number(head.tick),
      ...(noticeStorageEnabled(db) ? { noticeCursor: noticeCursorAt(db, key, headSeq) } : {}),
    })
    return { ...storyPrefix(db), unpaired: unpairedExternalHistory(db) }
  } finally {
    db.close()
  }
}

export function assertStoryPosition(node: StoryPosition, actual: StoryPosition) {
  if (node.headSeq !== actual.headSeq || node.tick !== actual.tick) throw new Error('故事节点时刻与数据库不一致。')
  if (node.noticeCursor !== undefined || actual.noticeCursor !== undefined) {
    if (!node.noticeCursor || !actual.noticeCursor) throw new Error('故事节点缺少配对的告示游标或登记库。')
    assertNoticeCursor(node.noticeCursor, actual.noticeCursor)
  }
}
