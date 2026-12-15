import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isJsonObject, worldAddressKey } from '@perspectra/sdk/contracts'
import { listenOnSafePort } from '../safe-port.ts'
import { HostBusyError } from './http-server.ts'
import type { TailRoundRuntime } from './tail-runtime.ts'
import { directorAgent, DirectorInputError, type DirectorAgentGrant } from './director-agent.ts'
import { CompositionError } from './director-actions.ts'

const tokenPattern = /^[0-9a-f]{64}$/u
const ticketPattern = /^[0-9a-f-]{36}$/u
const requestPattern = /^[A-Za-z0-9_:-]{1,100}$/u
const limit = 16 * 1024
const ownerPage =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>导演提案审阅</title><link rel="stylesheet" href="/review.css"><script src="/review.js" defer></script></head><body><main><p class="tag">Perspectra · 仅本机宿主</p><h1>导演提案审阅</h1><p>审阅会话与当前存档分支绑定。预检和撤回不会改变世界。</p><section><h2>当前故事线</h2><p id="scope"></p><p id="scope-note"></p></section><section><h2>待确认的提案</h2><div id="cards"></div><button type="button" id="refresh">刷新</button></section><section><h2>本机草稿</h2><label for="draft">粘贴导演提案 JSON，修改后必须重新预检</label><textarea id="draft" spellcheck="false"></textarea><button type="button" id="prepare">重新预检并提交审阅</button></section><section><h2>发布结果</h2><p id="state" role="status" aria-live="polite">尚未提交。</p><label for="request-id">查询已提交提案的 ID</label><input id="request-id" maxlength="100" autocomplete="off"><button type="button" id="lookup">查询落盘状态</button></section><button type="button" id="revoke">结束本机审阅会话</button></main></body></html>'
const ownerStyle =
  'html{color-scheme:light dark}body{margin:0;font:16px/1.5 system-ui,sans-serif}main{max-width:48rem;margin:auto;padding:2rem 1rem 4rem}.tag{letter-spacing:.07em}section{border:1px solid #8886;border-radius:.9rem;padding:1rem;margin:1rem 0}h1,h2,h3{margin:.25rem 0 .5rem}textarea{display:block;box-sizing:border-box;width:100%;min-height:9rem;margin:.5rem 0;font:14px/1.5 monospace}button,input{font:inherit;margin:.4rem .55rem .4rem 0}button{padding:.3rem .75rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}article{border-left:3px solid #32706b;padding:0 0 0 .85rem;margin:1rem 0}label{display:block}#state{font-weight:650}'
const ownerScript = [
  "'use strict';",
  "const token = new URLSearchParams(location.hash.slice(1)).get('owner'); history.replaceState(null, '', '/');",
  'const $ = id => document.getElementById(id); let local = null, spinning = false, ended = false, cards = [];',
  "const status = text => { $('state').textContent = text; };",
  "const resultText = result => !result ? '尚未提交或当前故事线没有此 ID。' : result.status === 'loaded' ? '已落盘并加载。' : result.status === 'committed-pending-load' ? '已落盘，等待加载。不要再次确认。' : '已落盘，但未能加载。请重开同一存档恢复，不要再次确认。';",
  "async function api(operation, body) { if (!token || ended) throw new Error('当前没有本机宿主审阅授权。'); const r = await fetch('/review/v1/' + operation, { headers: { authorization: 'Bearer ' + token, ...(body ? {'content-type':'application/json'} : {}) }, ...(body ? { method:'POST', body:JSON.stringify(body) } : {}) }); const value = await r.json(); if (!r.ok) throw new Error(value.error || '本机操作未完成。'); return value; }",
  'function element(tag, text) { const el = document.createElement(tag); el.textContent = text; return el; }',
  "function redraw() { if (!cards) return; $('cards').replaceChildren(); if (!cards.length) $('cards').append(element('p','当前没有待确认的提案。')); for (const row of cards) { const card = element('article',''); const summary = row.summary; card.dataset.ticket = row.ticket; card.append(element('h3',row.requestId),element('p','尚未提交 · 凭证过期时间 '+new Date(row.expires).toLocaleTimeString()),element('pre',JSON.stringify(summary,null,2))); const approve = element('button','确认发布'); approve.dataset.operation='confirm'; approve.disabled = spinning || ended || (local?.ticket===row.ticket && local.text!==$('draft').value); approve.onclick = () => run(async () => { $('request-id').value=row.requestId; status('正在确认，随后核对落盘及加载状态…'); const r=await api('confirm',{ticket:row.ticket}); status(resultText(r)); await refresh(); }); const withdraw = element('button','撤回（不发布）'); withdraw.dataset.operation='withdraw'; withdraw.disabled = spinning || ended; withdraw.onclick=()=>run(async()=>{await api('withdraw',{ticket:row.ticket}); if(local?.ticket===row.ticket)local=null; status('已撤回。没有发布。'); await refresh();}); card.append(approve,withdraw); $('cards').append(card); } }",
  "async function refresh() { const info = await api('inspect'); const world=info.inspection; $('scope').textContent=world ? '分支 '+world.branchId+' · 世界前缀 '+world.headSeq+' · 第 '+(world.currentTime.day??'—')+' 天 '+(world.currentTime.slot??'') : '当前运行实例等待加载或恢复。'; $('scope-note').textContent=world?.externalReviewRequired ? '外部动作待核对，暂不能发布。' : world?.activeActivity ? '有活动进行中，请先收口。' : ''; cards=info.pending; if(info.publication) status(resultText(info.publication)); redraw(); }",
  "async function run(task) { if(spinning || ended) return; spinning=true; redraw(); for(const id of ['prepare','refresh','lookup','revoke']) $(id).disabled=true; try { await task(); } catch(error) { status(error.message); } finally { spinning=false; for(const id of ['prepare','refresh','lookup','revoke']) $(id).disabled=ended; redraw(); } }",
  "$('refresh').onclick=()=>run(refresh);",
  "$('draft').oninput=redraw;",
  "$('prepare').onclick=()=>run(async()=>{ const text=$('draft').value; let proposal; try { proposal=JSON.parse(text); } catch { throw new Error('草稿不是有效的 JSON。'); } if(local){await api('withdraw',{ticket:local.ticket}); local=null;} const p=await api('prepare',{proposal}); if(p.result){$('request-id').value=proposal.id;status(resultText(p.result));}else {local={ticket:p.ticket,text};status('预检通过，未发布。请检查后确认。');} await refresh(); });",
  "$('lookup').onclick=()=>run(async()=>{ const result=await api('status',{requestId:$('request-id').value.trim()}); status(resultText(result.publication)); });",
  "$('revoke').onclick=()=>run(async()=>{await api('revoke',{});ended=true;cards=[];status('已结束本机审阅会话。');});",
  'void run(refresh);',
].join('\n')

export function takeDirectorOwnerToken(env: NodeJS.ProcessEnv): string | undefined {
  const token = env.PERSPECTRA_DIRECTOR_OWNER_TOKEN
  delete env.PERSPECTRA_DIRECTOR_OWNER_TOKEN
  if (token !== undefined && !tokenPattern.test(token)) throw new TypeError('导演审阅需要独立的 32 字节本机凭证')
  return token
}

async function bodyOf(req: IncomingMessage) {
  const size = Number(req.headers['content-length'])
  if (
    req.headers['content-type'] !== 'application/json' ||
    req.headers['transfer-encoding'] !== undefined ||
    !Number.isSafeInteger(size) ||
    size < 2 ||
    size > limit
  )
    throw new TypeError('请求大小或格式无效。')
  const chunks: Buffer[] = []
  for await (const raw of req) chunks.push(raw as Buffer)
  const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!isJsonObject(payload)) throw new TypeError('请求格式无效。')
  return payload
}

function security(res: ServerResponse, status: number, type: string) {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy':
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'cross-origin-resource-policy': 'same-origin',
    connection: 'close',
  })
}

/** Opt-in and separate from the player HTTP server. The shell is static; every world read and write requires the owner grant. */
export async function startDirectorReview(token: string, runtime: TailRoundRuntime, grant?: DirectorAgentGrant) {
  if (!tokenPattern.test(token)) throw new TypeError('无效的本机宿主凭证')
  if (grant && (!tokenPattern.test(grant.token) || grant.token === token)) throw new TypeError('外部创作需要独立授权。')
  const agent = grant && directorAgent(runtime, grant)
  const agentKey = grant && Buffer.from(grant.token, 'hex')
  runtime.directorReview()
  const bound = worldAddressKey(runtime.address) + ':' + runtime.worldVersion
  const key = Buffer.from(token, 'hex')
  let origin = ''
  let ended = false
  let closing = false
  const revoke = () => {
    ended = true
    agent?.close()
  }
  const stillBound = () => !ended && worldAddressKey(runtime.address) + ':' + runtime.worldVersion === bound
  let inFlight = false

  const server = createServer({ maxHeaderSize: 4096, requestTimeout: 5000, headersTimeout: 4000 }, (req, res) => {
    function json(status: number, value: object) {
      if (res.destroyed) return
      security(res, status, 'application/json; charset=utf-8')
      res.end(JSON.stringify(value))
    }
    async function route() {
      if (
        req.socket.remoteAddress !== '127.0.0.1' ||
        req.headers.host !== origin.slice(7) ||
        (req.headers.origin !== undefined && req.headers.origin !== origin)
      )
        return json(403, { error: '仅接受当前本机审阅页。' })
      if (req.method === 'GET') {
        const asset =
          req.url === '/'
            ? [ownerPage, 'text/html']
            : req.url === '/review.js'
              ? [ownerScript, 'text/javascript']
              : req.url === '/review.css'
                ? [ownerStyle, 'text/css']
                : undefined
        if (asset) {
          security(res, 200, asset[1] + '; charset=utf-8')
          res.end(asset[0])
          return
        }
      }
      const auth = req.headers.authorization
      const agentRequest = req.url?.startsWith('/agent/') === true
      const expected = agentRequest ? agentKey : key
      if (
        !expected ||
        typeof auth !== 'string' ||
        !/^Bearer [0-9a-f]{64}$/u.test(auth) ||
        !timingSafeEqual(expected, Buffer.from(auth.slice(7), 'hex'))
      )
        return json(401, { error: '当前请求没有相应授权。' })
      if (!stillBound()) {
        revoke()
        return json(410, { error: '审阅会话已结束或故事线已切换。' })
      }
      if (agentRequest) {
        const operation = /^\/agent\/(inspect|prepare|propose|status)$/u.exec(req.url!)?.[1]
        if (!agent || !operation || req.method !== 'POST' || req.headers.origin !== undefined)
          return json(403, { error: '外部创作操作未开放。' })
        const payload = await bodyOf(req)
        if (!stillBound()) return json(410, { error: '创作会话已结束。' })
        if (inFlight) return json(409, { error: '请等待宿主完成审阅操作。' })
        return json(200, agent.call(operation, payload))
      }
      if (req.method === 'GET' && req.url === '/review/v1/inspect') {
        const review = runtime.directorReview()
        return json(200, { ...review, inspection: review.publication ? null : runtime.director.inspect() })
      }
      if (req.method !== 'POST') return json(404, { error: '没有该审阅操作。' })
      const payload = await bodyOf(req)
      if (!stillBound()) return json(410, { error: '审阅会话已结束或故事线已切换。' })
      if (
        req.url === '/review/v1/status' &&
        Object.keys(payload).length === 1 &&
        typeof payload.requestId === 'string' &&
        requestPattern.test(payload.requestId)
      )
        return json(200, { publication: runtime.directorPublicationStatus(payload.requestId) ?? null })
      if (inFlight) return json(409, { error: '正处理另一项宿主操作，请先查询发布状态。' })
      if (req.url === '/review/v1/revoke' && !Object.keys(payload).length) {
        revoke()
        return json(200, { revoked: true })
      }
      if (req.url === '/review/v1/prepare' && Object.keys(payload).length === 1 && Object.hasOwn(payload, 'proposal')) {
        const draft = runtime.director.prepare(payload.proposal)
        if (!draft.ticket) return json(200, { result: draft.publication })
        runtime.director.propose(draft.ticket)
        return json(200, { ticket: draft.ticket })
      }
      const ticket = payload.ticket
      if (typeof ticket === 'string' && ticketPattern.test(ticket) && Object.keys(payload).length === 1) {
        if (req.url === '/review/v1/withdraw') return json(200, { withdrawn: runtime.withdrawDirector(ticket) })
        if (req.url === '/review/v1/confirm') {
          inFlight = true
          try {
            return json(200, await runtime.confirmDirector(ticket))
          } finally {
            inFlight = false
          }
        }
      }
      return json(400, { error: '无效的审阅操作。' })
    }
    void route().catch(error => {
      if (req.url?.startsWith('/agent/')) {
        if (error instanceof DirectorInputError || error instanceof CompositionError)
          return json(409, { error: error.message })
        if (error instanceof SyntaxError) return json(400, { error: '请求不是有效的 JSON。' })
        return json(409, { error: '预检未通过，请核对字段、未来时段及授权范围，或稍后重新检查世界。' })
      }
      if (error instanceof HostBusyError || error instanceof TypeError) return json(409, { error: error.message })
      if (error instanceof SyntaxError) return json(400, { error: '请求不是有效的 JSON。' })
      return json(503, { error: '未完成，先查询落盘结果，再决定是否重新预检。' })
    })
  })
  server.maxConnections = 8
  server.setTimeout(15_000, socket => socket.destroy())
  const port = await listenOnSafePort(server, '127.0.0.1')
  origin = 'http://127.0.0.1:' + port
  return {
    origin,
    async close() {
      if (closing) return
      closing = true
      revoke()
      await new Promise<void>(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}
