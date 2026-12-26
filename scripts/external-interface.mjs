#!/usr/bin/env node
// Native local client. Only the intended caller supplies its separate credential via the environment.
const [operation, instance, id, characterId, ...extra] = process.argv.slice(2)
const args = process.argv.slice(2)
const usage =
  'capabilities <instanceId> | request <instanceId> <requestId> <characterId> | result <instanceId> <requestId>'
const prefix = '/external/v1'
const requestsPath = prefix + '/characters/requests'
// Same path-segment contract as the Host. Keep the standalone CLI dependency-free.
const opaqueId = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,96}$/
const instanceUuid = /^[0-9a-f-]{36}$/
let path, body
if (operation === 'capabilities' && instanceUuid.test(instance ?? '') && args.length === 2)
  path = prefix + '/capabilities'
else if (instanceUuid.test(instance ?? '') && opaqueId.test(id ?? '') && !extra.length) {
  if (operation === 'request' && args.length === 4 && /^[A-Za-z0-9._:-]{1,128}$/.test(characterId)) {
    path = requestsPath
    body = { requestId: id, characterId }
  } else if (operation === 'result' && args.length === 3) path = requestsPath + '/' + id
}
const root = process.env.PERSPECTRA_EXTERNAL_URL ?? ''
const credential = process.env.PERSPECTRA_EXTERNAL_TOKEN ?? ''
if (!path || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(root) || !/^[0-9a-f]{64}$/.test(credential)) {
  console.error(
    'Set PERSPECTRA_EXTERNAL_URL to the Host loopback origin and PERSPECTRA_EXTERNAL_TOKEN to its separate key. Usage: ' +
      usage,
  )
  process.exitCode = 2
} else {
  try {
    const response = await fetch(root + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + credential,
        ...(instance ? { 'x-perspectra-instance': instance } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    process.stdout.write(JSON.stringify(await response.json()) + '\n')
    if (!response.ok) process.exitCode = 1
  } catch {
    console.error(
      'Delivery unknown. Query the same request ID in its original instance; do not send a new request automatically.',
    )
    process.exitCode = 1
  }
}
