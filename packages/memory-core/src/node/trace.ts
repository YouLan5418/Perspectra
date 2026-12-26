import { appendFileSync, statSync, renameSync } from 'node:fs'

const limit = 4 * 1024 * 1024

/** Bound each managed journal to one live file and its previous generation.
 * A missing generation during rotation can mean a second worker already moved it. */
export function appendTrace(path: string, line: string) {
  if (Buffer.byteLength(line) > limit) line = '{"status":"oversize"}\n'
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0
  if (size + Buffer.byteLength(line) > limit) {
    try {
      renameSync(path, path.slice(0, -6) + '.prev.jsonl')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    }
  }
  appendFileSync(path, line)
}
