export const campusModel = 'google-vertex/gemini-3.8-flash'
export const campusEndpoint = 'http://127.0.0.1:8025/v1/chat/completions'

// The gateway can reject the default streamed, forced tool schema. Keep Host validation unchanged.
export function jsonTransport(endpoint, model) {
  if (!model || !/^http:\/\/127\.0\.0\.1:[0-9]+\/v1\/chat\/completions$/u.test(endpoint))
    throw new Error('请指定本机角色模型和服务。')
  return {
    id: 'director-lab-json',
    version: '1',
    open: async () => ({
      model,
      schemaMode: 'native',
      async send(_actor, call, signal) {
        const messages = [
          {
            role: 'system',
            content: '仅回复一个符合下列 JSON Schema 的 JSON 对象，使用中文。' + JSON.stringify(call.schema),
          },
          ...call.messages,
        ]
        const r = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
          redirect: 'error',
          body: JSON.stringify({
            model,
            messages,
            response_format: { type: 'json_object' },
            stream: false,
            max_tokens: call.maxOutputTokens ?? 3000,
          }),
        })
        if (!r.ok) throw new Error('角色模型请求失败。')
        const content = (await r.json()).choices[0].message.content
        try {
          return { value: JSON.parse(content), httpStatus: r.status }
        } catch {
          return { value: content, httpStatus: r.status }
        }
      },
    }),
  }
}
