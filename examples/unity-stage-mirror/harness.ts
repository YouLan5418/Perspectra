import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgStageMirror, type StageMirrorFrame } from '../../apps/host/src/runtime/stage-mirror.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { openRpgFixture } from '../../tests/support/rpg-fixture.ts'
import type { PlayerView } from '@perspectra/frontend'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

export const executable = join(tmpdir(), 'PerspectraUnityStageMirror', 'UnityStageMirror.exe')
export type MirrorGrant = Awaited<ReturnType<typeof openRpgStageMirror>>
export type Draw = Omit<StageMirrorFrame, 'version'> & {
  pid: number
  outcome: 'waiting' | 'not-paired' | 'offline' | 'snapshot' | 'updated' | 'cleared'
}

export async function startStageMirrorLab() {
  const battle = await openRpgFixture({
    config: config => {
      for (const map of config.maps) map.scripted = []
      config.enemies.golem.hp = 60
    },
    places: { 'character:player': 'location:ruin-1', 'character:cheng': 'location:ruin-1' },
    decide: input => {
      const context = input.context as WorldJsonObject
      const actor = (context.character as WorldJsonObject).characterId
      const activity = context.activity as WorldJsonObject | undefined
      const game = activity?.game as WorldJsonObject | undefined
      return game?.phase === 'fighting' && game.turn === actor && !input.continuation
        ? {
            decision: 'perform', actionType: 'interact',
            parameters: {
              targetRef: { kind: 'character', id: actor }, bindingId: activity!.id,
              definitionRef: { id: 'activity:guard', version: 1 },
              arguments: { activityId: activity!.id, revision: activity!.revision },
            },
          }
        : { decision: 'abstain' }
    },
  })
  const { runtime } = battle
  const browserAuth = randomBytes(32).toString('hex')
  const server = createHostServer(runtime, browserAuth)
  const grants: MirrorGrant[] = []
  const players: (() => Promise<void>)[] = []
  const close = async () => {
    await Promise.all(players.map(stop => stop()))
    await Promise.all(grants.map(grant => grant.close()))
    if (server.listening) await new Promise<void>(done => {
      server.close(() => done())
      server.closeAllConnections()
    })
    await battle.close()
  }
  try {
    const browserOrigin = 'http://127.0.0.1:' + await listenOnSafePort(server)
    // Same authorization and stage projection as the browser, but not its token, transcript, actions or raw state.
    const playerView = new FrontendActions(runtime)
    const browser = async <T>(route: string, body?: object) => {
      const response = await fetch(browserOrigin + route, {
        headers: { 'x-playtest-token': browserAuth, 'content-type': 'application/json' },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30000),
      })
      return { status: response.status, data: await response.json() as T }
    }
    const browserView = async () => {
      const response = await browser<PlayerView>('/frontend-api/v1/view')
      if (response.status !== 200) throw new Error('Could not load the public player stage')
      return response.data
    }
    const ready = await browser('/api/submit', { text: '准备战斗。' })
    if (ready.status !== 200 || !(await browserView()).activityStage)
      throw new Error('Official RPG battle did not open in the isolated Host')

    async function grant(ttlMs?: number) {
      const current = await openRpgStageMirror(async () => (await playerView.view()).activityStage, ttlMs)
      grants.push(current)
      return current
    }
    function launch(current: MirrorGrant, path = executable) {
      const log = join(battle.data, 'stage-mirror-' + randomUUID() + '.log')
      const child = spawn(resolve(path), [
        '-logFile', log, '-screen-fullscreen', '0', '-screen-width', '900', '-screen-height', '540',
      ], {
        stdio: 'ignore',
        // Do not inherit browser, reviewer, model or unrelated plugin credentials.
        env: {
          SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP,
          USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA,
          PERSPECTRA_STAGE_MIRROR_URL: current.endpoint,
          PERSPECTRA_STAGE_MIRROR_TOKEN: current.token,
          PERSPECTRA_STAGE_MIRROR_ACTIVITY: current.activityId,
        },
      })
      const closed = new Promise<void>(done => child.once('close', () => done()))
      let failure: Error | undefined
      child.once('error', error => { failure = error })
      const stop = async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
        await closed
      }
      players.push(stop)
      function draws(): Draw[] {
        if (failure) throw failure
        try {
          return Array.from(readFileSync(log, 'utf8').matchAll(/PERSPECTRA_STAGE_DRAW (\{[^\r\n]+\})/g))
            .map(match => JSON.parse(match[1]!) as Draw)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
          throw error
        }
      }
      function diagnostics() {
        try { return readFileSync(log, 'utf8').slice(-2400) }
        catch { return 'Unity log unavailable; player exit=' + String(child.exitCode) }
      }
      return { pid: child.pid, closed, stop, draws, diagnostics }
    }
    return {
      launch, grant, close, browser, browserView, browserAuth,
      modelCalls: () => battle.inputs.length,
      browserUrl: browserOrigin + '/#token=' + browserAuth,
      perform: (optionId: string, args?: WorldJsonObject) => browser<PlayerView>('/frontend-api/v1/action', {
        actionId: randomUUID(), requestId: randomUUID(), operation: 'perform',
        payload: { optionId, ...(args ? { arguments: args } : {}) },
      }),
    }
  } catch (error) {
    await close()
    throw error
  }
}
