// No credentials in command arguments, config files, or project settings. Both clients receive an ephemeral grant.
import { fork, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { campusEndpoint, campusModel } from './agent-roles.mjs'

const bridge = fileURLToPath(new URL('../host-plugins/mcp-bridge/director.mjs', import.meta.url))
const descriptor = { command: process.execPath, args: [bridge] }
const envNames = ['PERSPECTRA_DIRECTOR_AGENT_ORIGIN', 'PERSPECTRA_DIRECTOR_AGENT_TOKEN']

// A dedicated Node client receives the same four MCP tools as other clients. No owner variables.
export function launchDraft(grant, snapshot, print, request) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|WINDIR|LANG)$/iu.test(key),
    ),
  )
  const child = fork(new URL('./agent-draft.mjs', import.meta.url), [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    windowsHide: true,
    env: {
      ...env,
      ...grant,
      PERSPECTRA_LAB_SNAPSHOT: snapshot,
      PERSPECTRA_MODEL: campusModel,
      PERSPECTRA_MODEL_ENDPOINT: campusEndpoint,
    },
  })
  const done = new Promise(resolve => {
    let result
    child.once('message', value => {
      result = value
    })
    child.once('error', error => print('外部起草进程未能正常运行。' + error.name))
    child.once('close', () => {
      if (result?.outcome === 'awaiting-owner') print('已送审。输入「预览」查看，确认前不会发布。')
      else if (result?.outcome === 'hold') print('本次不扩展。' + result.reason)
      else if (result?.outcome === 'timeout')
        print('模型本次响应超时，未发布任何内容。请先查看「预览」，没有待审提案时可以再试。')
      else if (result?.outcome === 'no-call' && result.reason) print('未送审。模型说明 · ' + result.reason)
      else if (['cancelled', 'stale'].includes(result?.outcome)) print('本次起草已停止或世界已更新。')
      else print('未产生可送审提案。' + (result?.outcome ?? '进程已结束'))
      resolve()
    })
  })
  // Keep the player's words out of process listings, inherited settings and the review grant.
  child.send({ request })
  return {
    done,
    stop() {
      if (child.connected) child.send('stop')
    },
  }
}

export function clientArgs(client) {
  if (client === 'codex')
    return [
      '-c',
      'mcp_servers.perspectra={command=' +
        JSON.stringify(descriptor.command) +
        ',args=' +
        JSON.stringify(descriptor.args) +
        ',env_vars=' +
        JSON.stringify(envNames) +
        '}',
    ]
  if (client === 'claude')
    return ['--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { perspectra: descriptor } })]
  throw new Error('请选择 codex 或 claude。')
}

// Operator-invoked only. Use the disposable player's URL fragment, never a review credential.
export function openPlayerPage(port, token) {
  if (process.platform !== 'win32') return false
  const child = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$ErrorActionPreference="Stop"; Start-Process -FilePath $env:PERSPECTRA_LAB_PAGE',
    ],
    {
      env: { ...process.env, PERSPECTRA_LAB_PAGE: 'http://127.0.0.1:' + port + '/#token=' + token },
      stdio: 'ignore',
      windowsHide: true,
    },
  )
  return !child.error && child.status === 0
}

// Only started after a local operator asks for a second interactive terminal.
export function launchClient(client, grant, workspace) {
  if (!['codex', 'claude'].includes(client)) throw new Error('未知客户端。')
  if (process.platform !== 'win32')
    throw new Error('本演示的第二终端启动器仅支持 Windows。其他平台可直接使用 stdio 入口。')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('PERSPECTRA_')),
  )
  Object.assign(env, grant, {
    PERSPECTRA_LAB_PROGRAM: process.execPath,
    PERSPECTRA_LAB_ENTRY: fileURLToPath(import.meta.url),
    PERSPECTRA_LAB_TARGET: client,
  })
  const cmd =
    '$ErrorActionPreference="Stop"; $arg = [char]34 + $env:PERSPECTRA_LAB_ENTRY + [char]34 + " " + $env:PERSPECTRA_LAB_TARGET; Start-Process -FilePath $env:PERSPECTRA_LAB_PROGRAM -ArgumentList $arg -WorkingDirectory (Get-Location).Path'
  const runner = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
    env,
    cwd: workspace,
    windowsHide: true,
    stdio: 'ignore',
  })
  if (runner.error || runner.status !== 0) throw new Error('未能启动独立客户端终端，请检查 PowerShell。')
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!envNames.every(name => process.env[name])) throw new Error('请从独立宿主演示中启动。')
  const client = process.argv[2]
  const args = clientArgs(client)
  if (client === 'codex') args.push('--sandbox', 'read-only')
  else args.push('--tools', '')
  const result = spawnSync(client, args, { stdio: 'inherit' })
  if (result.error) console.error('无法启动本机客户端，请确认已安装并加入 PATH。')
  process.exitCode = result.status ?? 1
}
