/** Explorer's “Copy as path” includes the quotes. The desktop Core resolves local absolute paths. */
export function unquotePath(input: string) {
  return input.trim().replace(/^"([^"]+)"$/, '$1')
}

export function packagePath(input: string) {
  const path = unquotePath(input)
  if (!path || /[\r\n]/.test(path) || path.includes('\0')) return ''
  return /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]|\/[^/])/i.test(path) ? path : ''
}
