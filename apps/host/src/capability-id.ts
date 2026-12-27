// Escape each segment independently. A slash in a key cannot collide with an activity scope.
export function capabilityId(kind: string, key: string, activity?: string) {
  const part = (s: string) => s.replaceAll('%', '%25').replaceAll('/', '%2F')
  return kind + '/' + (activity === undefined ? '' : part(activity) + '/') + part(key)
}
