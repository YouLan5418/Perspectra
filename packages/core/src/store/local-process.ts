/** Only ESRCH proves death. Opaque ids, permission errors and PID reuse must keep the normal lease. */
export function localProcessExited(id: string | undefined): boolean {
  if (id === undefined) return false
  const pid = Number(id)
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}
