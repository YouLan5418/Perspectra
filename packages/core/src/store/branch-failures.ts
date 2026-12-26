import type { DatabaseSync } from 'node:sqlite'

/** Recovery can resume after a crash. Its durable marker is the still-open failure, not the reason text. */
export function hasOpenBranchFailure(db: DatabaseSync, key: string): boolean {
  return (
    db.prepare("SELECT 1 FROM branch_failures WHERE address_key = ? AND status = 'open' LIMIT 1").get(key) !== undefined
  )
}
