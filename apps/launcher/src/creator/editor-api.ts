let token = ''
export function setEditorToken(value: string): void {
  token = value
}
let editorWorkspace = ''
export function selectEditorWorkspace(id: string) {
  editorWorkspace = id
}
export function currentEditorWorkspace() {
  return editorWorkspace
}
export const editorChanges = new EventTarget()
export async function editorRequest<T>(
  operation: string,
  data: Record<string, unknown> = {},
  workspace = editorWorkspace,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/api/editor', {
    ...(signal ? { signal } : {}),
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-editor-token': token },
    body: JSON.stringify({
      ...data,
      operation,
      workspace,
    }),
  })
  const body = await response.json()
  if (!response.ok) throw Object.assign(new Error(body.error ?? '编辑失败'), { details: body, status: response.status })
  if (
    workspace === editorWorkspace &&
    /(?:^save$|-(?:save|delete|enable|eject|import|assist)$|^assist$|^place-character$|^location-opening-active$)/.test(
      operation,
    )
  )
    editorChanges.dispatchEvent(new Event('change'))
  return body as T
}
