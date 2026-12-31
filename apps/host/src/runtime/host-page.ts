import { ACTIVITY_PAGE_CLIENT } from './activity-page-client.ts'
import { comparePlayerViews, frontendActionByteLimit, PLAYER_VIEW_PATCH_FIELDS } from '@perspectra/frontend'
import { stagePreferences, createParticipantPicker, PARTICIPANT_PICKER_STYLE } from '@perspectra/frontend'

/** Host-owned outer page. Creator presentation lives in the child frame. */
export const HOST_ACTIVITY_PAGE = String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Perspectra 试玩</title>
<style>
${PARTICIPANT_PICKER_STYLE}
/* 宿主外壳：舞台 100dvh 全屏，宿主控件收进顶部居中极薄透明暗槽与自动收起悬浮胶囊。 */
/* 黑白两色，跟随系统浅色／深色；变量名沿用舞台的旧名字，外壳其余规则不变。 */
:root{--ink:#f7f7f7;--ink-0:#ffffff;--ink-2:#efefef;--ink-3:#ffffff;--lamp:#111111;--lamp-strong:#000000;--lamp-deep:#333333;--lamp-ink:#ffffff;--text:#111111;--muted:#555555;--faint:#8c8c8c;--say:#111111;--act:#5a5a5a;--narr:#333333;--danger-text:#92281d}
@media(prefers-color-scheme:dark){:root{--ink:#0d0d0d;--ink-0:#080808;--ink-2:#171717;--ink-3:#222222;--lamp:#f2f2f2;--lamp-strong:#ffffff;--lamp-deep:#cccccc;--lamp-ink:#111111;--text:#f2f2f2;--muted:#b3b3b3;--faint:#7c7c7c;--say:#f5f5f5;--act:#a6a6a6;--narr:#d0d0d0;--danger-text:#f2a497}}
:root{
  color-scheme:light dark;font:13px/1.6 "Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
  background:var(--ink);color:var(--text);
  --gold:var(--lamp);--gold-hover:var(--lamp-strong);--gold-line:color-mix(in srgb,var(--lamp) 38%,transparent);
  --danger:#f08a7e;
  --line:color-mix(in srgb,var(--text) 9%,transparent);--line-strong:color-mix(in srgb,var(--text) 17%,transparent);
  --font-story:"Noto Serif SC","Source Han Serif SC","Source Han Serif CN","Songti SC","STSong",serif;
  --ease-out:cubic-bezier(0.16, 1, 0.3, 1);
}
*{box-sizing:border-box}[hidden]{display:none!important}
:root[data-chat-appearance]{
  --ink:light-dark(#efeded,#1d1d1f);--ink-0:light-dark(#faf9f7,#29292b);--ink-2:light-dark(#e9e6e2,#343436);--ink-3:var(--ink-0);
  --text:light-dark(#393735,#e8e5e0);--muted:light-dark(#66625e,#bcb8b3);--faint:var(--muted);
  --lamp:var(--text);--lamp-strong:var(--text);--lamp-ink:var(--ink-0);--danger-text:light-dark(#92281d,#f2a497);
}
:root[data-chat-appearance="dark"]{color-scheme:dark}
:root[data-chat-appearance="light"]{color-scheme:light}
body{margin:0;height:100dvh;position:relative;overflow:hidden;background:var(--ink)}
button,input,select,summary{font:inherit}
button,summary{cursor:pointer}
button{
  padding:8px 14px;border:1px solid var(--line-strong);border-radius:9px;
  background:color-mix(in srgb,var(--text) 5.0%,transparent);color:var(--text);
  transition:background .2s var(--ease-out),border-color .2s var(--ease-out),color .2s var(--ease-out);
}
button:hover:not(:disabled){background:color-mix(in srgb,var(--text) 10.0%,transparent);border-color:color-mix(in srgb,var(--text) 28.0%,transparent)}
button:active:not(:disabled){transform:scale(.98)}
button:disabled{opacity:.36;cursor:default;transform:none!important}
:focus-visible{outline:2px solid var(--gold);outline-offset:2px}

/* 顶部居中宿主浮囊：不占舞台高度，悬停或点击小耳片展开，异常与菜单打开时自动保持展开 */
#host-shell{
  position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:20;
  display:flex;flex-direction:column;align-items:center;max-width:calc(100% - 20px);
  padding:8px 6px 6px;pointer-events:none;
}
#host-shell:is([data-open="true"],[data-pinned="true"],:has(:focus-visible),:has(#tools[open]),:has(#frontend-status:not(:empty))){
  pointer-events:auto;
}
#host-moat{
  position:absolute;inset:10px -34px -26px;z-index:-1;pointer-events:none;
}
#host-shell[data-open="true"][data-pinned="false"]:not(:has(#tools[open])) #host-moat{
  pointer-events:auto;
}
#host-hotzone{
  position:absolute;top:0;left:50%;transform:translateX(-50%);z-index:1;
  width:min(220px,46vw);height:14px;pointer-events:auto;
}
#host-tab{
  position:absolute;top:0;left:50%;transform:translateX(-50%);z-index:3;
  pointer-events:auto;display:inline-flex;align-items:center;justify-content:center;gap:5px;
  height:14px;padding:0 11px;border-radius:0 0 9px 9px;
  border:1px solid color-mix(in srgb,var(--text) 10%,transparent);border-top:0;
  background:color-mix(in srgb,var(--ink-0) 38%,transparent);
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
  color:var(--muted);font-size:10px;opacity:.42;
  transition:opacity .16s var(--ease-out),transform .18s var(--ease-out),background .18s var(--ease-out);
}
#host-tab::after{content:"";position:absolute;inset:-2px -12px -8px;background:transparent}
#host-tab:hover,#host-tab:focus-visible{opacity:.9;background:color-mix(in srgb,var(--ink-0) 72%,transparent)}
#host-tab .host-grip{width:22px;height:2px;border-radius:999px;background:currentColor;opacity:.6}
#host-tab-dot{display:none;width:5px;height:5px;border-radius:50%;background:var(--gold)}
#host-shell:has(#stage-toggle:not([hidden])) #host-tab-dot{display:inline-block}

header{
  position:relative;z-index:2;pointer-events:none;
  display:flex;align-items:center;flex-wrap:wrap;justify-content:center;gap:5px;
  padding:3px 6px 3px 10px;border-radius:999px;
  background:color-mix(in srgb,var(--ink-0) 70%,transparent);
  border:1px solid color-mix(in srgb,var(--text) 13%,transparent);
  backdrop-filter:blur(18px) saturate(135%);-webkit-backdrop-filter:blur(18px) saturate(135%);
  box-shadow:0 6px 20px rgba(0,0,0,.16);
  opacity:0;visibility:hidden;transform:translateY(-10px) scale(.97);
  transition:opacity .16s var(--ease-out),transform .18s var(--ease-out),visibility 0s linear .18s;
}
#host-shell:is([data-open="true"],[data-pinned="true"],:has(:focus-visible),:has(#tools[open]),:has(#frontend-status:not(:empty))) #host-tab{
  opacity:0;transform:translate(-50%,-100%);pointer-events:none;
}
#host-shell:is([data-open="true"],[data-pinned="true"],:has(:focus-visible),:has(#tools[open]),:has(#frontend-status:not(:empty))) header{
  pointer-events:auto;opacity:1;visibility:visible;transform:translateY(0) scale(1);
  transition:opacity .16s var(--ease-out),transform .18s var(--ease-out),visibility 0s linear 0s;
}

.brand{display:inline-flex;align-items:center;padding-right:5px;border-right:1px solid var(--line)}
.brand strong{font:600 11.5px var(--font-story);letter-spacing:.1em;color:var(--gold);opacity:.88;user-select:none}
.brand small,#frontend-status:empty{display:none}
#frontend-status{
  color:var(--danger-text);font-size:11.5px;overflow-wrap:anywhere;line-height:1.3;
  padding:1px 7px;border-radius:999px;border:1px solid rgba(240,138,126,.35);
  background:color-mix(in srgb,var(--ink-0) 85%,transparent);
}
.toolbar{display:flex;align-items:center;flex-wrap:wrap;justify-content:center;gap:4px}
.toolbar button{padding:2.5px 9px;font-size:11.5px;line-height:1.45;border-radius:999px}
#play-view-switch{
  display:inline-flex;align-items:center;padding:2px;gap:1px;border-radius:999px;
  background:color-mix(in srgb,var(--text) 7%,transparent);
}
#play-view-switch button{
  padding:1.5px 8px;border:0;border-radius:999px;background:transparent;
  color:var(--muted);font-size:11.5px;line-height:1.4;
}
#play-view-switch button[aria-pressed="true"]{
  background:var(--ink-0);color:var(--text);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.14);
}
#host-tail-tools{display:inline-flex;align-items:center;gap:3px}
#host-tail-tools button{padding:2px 7px}
#host-candidate-count{font-size:11px;color:var(--faint);font-variant-numeric:tabular-nums}
#stage-toggle{background:var(--gold);color:var(--lamp-ink);border-color:var(--gold);font-weight:600}
#stage-toggle:hover:not(:disabled){opacity:.88;background:var(--gold)}
#escape{color:var(--danger-text);border-color:rgba(240,138,126,.36);background:transparent}
#escape:hover:not(:disabled){background:rgba(240,138,126,.14);border-color:rgba(240,138,126,.65)}
#host-pin{
  width:24px;height:24px;padding:0;border:0;border-radius:50%;
  display:inline-flex;align-items:center;justify-content:center;
  background:transparent;color:var(--muted);
}
#host-pin:hover:not(:disabled){color:var(--text);background:color-mix(in srgb,var(--text) 10%,transparent)}
#host-pin[aria-pressed="true"]{background:var(--gold);color:var(--lamp-ink)}
#tools{position:relative}
#tools>summary{
  list-style:none;padding:2.5px 8px;border:1px solid var(--line-strong);
  border-radius:999px;font-size:11.5px;line-height:1.45;color:var(--muted);transition:all .2s var(--ease-out);
}
#tools>summary:hover{color:var(--text);background:color-mix(in srgb,var(--text) 6.0%,transparent)}
#tools>summary::-webkit-details-marker{display:none}
.tool-menu{
  position:absolute;right:0;top:calc(100% + 7px);width:206px;padding:6px;
  background:color-mix(in srgb,var(--ink-2) 92.0%,transparent);
  backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
  border:1px solid var(--line-strong);border-radius:12px;
  box-shadow:0 14px 36px rgba(0,0,0,.42);display:grid;gap:2px;
  animation:menuPop .18s var(--ease-out);
}
@keyframes menuPop{from{opacity:0;transform:translateY(-5px)}to{opacity:1;transform:translateY(0)}}
.tool-menu button{text-align:left;border:0;background:transparent;border-radius:8px;padding:6px 9px;font-size:12px}
.tool-menu button:hover:not(:disabled){color:var(--gold-hover);background:color-mix(in srgb,var(--lamp) 10.0%,transparent)}
.tool-menu p{margin:4px 9px 2px;font-size:11px;color:var(--faint)}

iframe{
  position:absolute;inset:0;width:100%;height:100dvh;
  border:0;background:var(--ink);
}

#game{
  position:absolute;z-index:8;right:20px;top:54px;width:310px;margin:0;padding:18px 18px 16px;
  background:linear-gradient(180deg,color-mix(in srgb,var(--ink-3) 90.0%,transparent),color-mix(in srgb,var(--ink) 95.0%,transparent));
  border:1px solid var(--line-strong);border-radius:18px;
  box-shadow:0 18px 50px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.05);
  max-height:calc(100dvh - 74px);overflow:auto;
  backdrop-filter:blur(22px) saturate(140%);
  -webkit-backdrop-filter:blur(22px) saturate(140%);
  transition:border-color .2s var(--ease-out),padding .25s var(--ease-out);
}
body:has(#activity-page) #game{display:none}
#game:hover{border-color:var(--gold-line)}
#game:not([open]){width:310px;padding:12px 16px}
#game[open] > :not(summary){animation:expandDown .26s var(--ease-out)}
@keyframes expandDown{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:translateY(0)}}
.activity-heading{display:grid;grid-template-columns:1fr auto;gap:3px 8px;list-style:none}
.activity-heading::-webkit-details-marker{display:none}
.activity-heading small{font-size:11px;font-weight:600;letter-spacing:.14em;color:var(--gold)}
.activity-heading strong{font:700 17px/1.35 var(--font-story);letter-spacing:.06em;grid-column:1;overflow-wrap:anywhere}
#activity-toggle{grid-column:2;grid-row:1/4;align-self:center;font-size:11.5px;color:var(--gold)}
#card-status{grid-column:1;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
#activity-toggle:after{content:"展开操作"}
#game[open] #activity-toggle:after{content:"收起"}

#round{color:var(--faint);font-size:11.5px;letter-spacing:.06em;margin:14px 0 2px}
.activity-section-label{font-size:11px;font-weight:600;letter-spacing:.14em;color:var(--gold);margin:16px 0 8px}
#activity-objective{
  font:14px/1.85 var(--font-story);color:var(--narr);margin:8px 0 12px;
  border-left:2px solid var(--gold);white-space:pre-wrap;overflow-wrap:anywhere;
  background:color-mix(in srgb,var(--lamp) 6.0%,transparent);border-radius:0 8px 8px 0;padding:8px 10px 8px 14px;
}
#activity-state{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:8px 0 14px}
#activity-state div{padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--ink-2);min-width:0}
#activity-state dt{font-size:11px;color:var(--faint);letter-spacing:.06em}
#activity-state dd{margin:4px 0 0;font:700 20px/1.2 var(--font-story);color:var(--gold-hover);overflow-wrap:anywhere}
#options,#management{display:flex;flex-direction:column;gap:8px}
.operation{border:1px solid var(--line);border-radius:14px;padding:14px;background:color-mix(in srgb,var(--text) 3.0%,transparent);display:grid;gap:12px}
.operation label{display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--muted)}
.operation input,.operation select,#options>label select{
  padding:9px 12px;border:1px solid var(--line-strong);border-radius:10px;
  background:var(--ink-0);color:var(--text);min-width:0;width:100%;
  transition:border-color .2s var(--ease-out),box-shadow .2s var(--ease-out);
}
.operation input:focus,.operation select:focus,#options>label select:focus{border-color:var(--gold-line);box-shadow:0 0 0 3px color-mix(in srgb,var(--lamp) 12.0%,transparent);outline:none}
.operation input[type="checkbox"]{width:auto;align-self:flex-start}
#options>button,.operation>button{
  background:linear-gradient(160deg,var(--lamp-strong),var(--lamp) 60%,var(--lamp-deep));color:var(--lamp-ink);
  border:0;font-weight:700;letter-spacing:.06em;text-align:center;padding:10px 16px;border-radius:10px;
  box-shadow:0 6px 18px color-mix(in srgb,var(--lamp) 22.0%,transparent);
}
#options>button:hover:not(:disabled),.operation>button:hover:not(:disabled){filter:brightness(1.06);background:linear-gradient(160deg,var(--lamp-strong),var(--lamp) 60%,var(--lamp-deep))}
#options>button[data-tone="danger"]{background:transparent;color:#f2a497;border:1px solid rgba(240,138,126,.3);font-weight:500;box-shadow:none}
#options>button[data-tone="danger"]:hover:not(:disabled){background:rgba(240,138,126,.1);border-color:rgba(240,138,126,.55)}
#management{border-top:1px solid var(--line);margin-top:12px;padding-top:10px}
#management button{font-size:12px;color:var(--muted);text-align:left;border:0;background:transparent;padding:6px 8px;border-radius:8px}
#management button:hover:not(:disabled){color:var(--gold-hover);background:color-mix(in srgb,var(--lamp) 8.0%,transparent)}
#activity-feedback{font-size:12.5px;color:var(--gold-hover);white-space:pre-wrap;overflow-wrap:anywhere;padding-top:10px}
#activity-feedback[data-type="error"]{color:#f2a497}
#activity-feedback:empty,#management:empty{display:none}

.host-notices{
  position:fixed;z-index:18;top:42px;left:50%;transform:translateX(-50%);
  display:flex;flex-direction:column;align-items:center;gap:6px;
  max-width:min(560px,calc(100% - 32px));pointer-events:none;
}
#notice,#memory-status{
  margin:0;color:var(--lamp-strong);border-radius:999px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;text-align:center;
}
#notice:not(:empty),#memory-status:not(:empty){
  pointer-events:auto;padding:6px 15px;
  background:color-mix(in srgb,var(--ink-2) 88.0%,transparent);
  backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);
  border:1px solid var(--line-strong);box-shadow:0 10px 28px rgba(0,0,0,.35);
}
#notice[data-type="error"]{color:var(--danger-text);border-color:rgba(240,138,126,.4)}

@media(min-width:1600px){
  #game{right:28px;width:340px;padding:20px}
  #game:not([open]){width:340px}
}
@media(max-width:540px){
  header{border-radius:16px;padding:4px 8px}
  .brand,#save-progress{display:none}
}
@media(max-width:760px){
  .toolbar{gap:3px}.toolbar button{font-size:11px;padding:2.5px 8px}
  #game{right:12px;top:46px;width:calc(100% - 24px);max-height:38dvh}
  #game:not([open]){width:220px;max-height:90px}
  #escape{font-size:11px}
}
</style></head><body>
<div id="host-shell" data-open="false" data-pinned="false">
  <div id="host-moat" aria-hidden="true"></div>
  <div id="host-hotzone" aria-hidden="true"></div>
  <button id="host-tab" type="button" aria-expanded="false" aria-controls="host-dock" title="展开宿主控制栏"><span class="host-grip" aria-hidden="true"></span><span id="host-tab-dot" aria-hidden="true"></span></button>
  <header id="host-dock"><div class="brand"><strong>Perspectra</strong><small>游玩中</small></div><span id="frontend-status" role="status">正在载入</span><div class="toolbar"><div id="play-view-switch" role="group" aria-label="切换游玩视图" hidden><button id="play-view-stage" type="button" aria-pressed="true">舞台</button><button id="play-view-chat" type="button" aria-pressed="false">聊天</button></div><span id="host-tail-tools" hidden><button id="host-candidate-prev" type="button" aria-label="上一个候选">‹</button><span id="host-candidate-count"></span><button id="host-candidate-next" type="button" aria-label="下一个候选">›</button><button id="regenerate" type="button" aria-label="重新生成" title="重新生成此回合" disabled>↻</button></span><button id="stage-toggle" type="button" hidden aria-pressed="false" title="仅切换查看界面，活动继续进行">返回活动</button><button id="save-progress" type="button">保存进度</button><details id="tools"><summary>更多 ▾</summary><div class="tool-menu"><button id="cancel-regenerate" type="button" hidden>取消重新生成</button><button id="reload-frontend" type="button">重新加载界面</button><button id="default-frontend" type="button">切换官方默认界面</button><button id="memory" type="button" hidden>整理长期记忆</button><p>这些操作不会清空已提交的进度。</p></div></details><button id="escape" type="button" title="逃生：中止活动并恢复自由互动">中止活动</button><button id="host-pin" type="button" aria-pressed="false" title="固定显示（取消自动收起）" aria-label="固定显示宿主栏"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg></button></div></header>
</div>
<div class="host-notices"><p id="notice" role="status"></p><p id="memory-status" role="status"></p></div>
<details id="game" hidden><summary class="activity-heading"><small>当前活动</small><strong id="title"></strong><span id="activity-toggle"></span><span id="card-status"></span></summary><p id="round"></p><p id="activity-objective"></p><dl id="activity-state"></dl><p class="activity-section-label">可执行操作</p><div id="options"></div><p id="activity-feedback" role="status"></p><div id="management"></div></details>
<iframe id="experience" title="游戏界面" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script>
(() => {
  const token=new URLSearchParams(location.hash.slice(1)).get('token')||'';
  history.replaceState(null,'',location.pathname);
  window.addEventListener('hashchange',()=>history.replaceState(null,'',location.pathname));

  const node=id=>document.getElementById(id);
  const frame=node('experience');
  let port=null,connected=false,frameLoaded=false,frontendReady=false,useDefault=false,init=null,playerView=null;
  let epoch=0,streamController=null,readingPending=true,historyOpen=false,presentationMode='reading',readHistorySignature='',shownActivity,panelOpenSent=null;
  function revoke(){streamController?.abort();clearPage();stageBinding=null;readingPending=true;historyOpen=false;shownActivity=undefined;panelOpenSent=null;readHistorySignature='';node('game').open=false;epoch++;if(port)port.close();port=null;connected=false;frameLoaded=false;frontendReady=false}
  async function publicApi(path,payload){
    const basis={epoch,streamController,playerView};
    const response=await fetch('/frontend-api/v1/'+path,{method:payload===undefined?'GET':'POST',
      headers:{'x-playtest-token':token,'content-type':'application/json'},...(payload===undefined?{}:{body:JSON.stringify(payload)})});
    const value=await response.json();if(!response.ok){const error=new Error(value.error||'公开接口请求失败');error.status=response.status;
      if(value.actionReceipt){error.actionReceipt=value.actionReceipt;error.retryable=value.retryable}
      throw error}
    if(path==='view'||path==='action')responseBasis.set(value,basis);
    return value;
  }
  function post(value){if(port)port.postMessage(value)}
  let stageSession=null,stageOpen=false,stageFailed=null,stageBinding=null;
  ${ACTIVITY_PAGE_CLIENT}
  function presentStage(playView){
    updatePage();
    post({type:'presentation',...(playView?{playView}:{}),activityOpen:!!node('game').open&&!node('game').hidden,stageOpen:stageOpen&&!boundPage(),stageId:stageSession});
    node('stage-toggle').textContent=stageOpen?'回场景看看':'返回活动';node('stage-toggle').setAttribute('aria-pressed',String(stageOpen));
  }
  function syncStage(){
    const stage=init?.frontend==='default'&&playerView?.status!=='paused'?playerView?.activityStage:null;
    const page=boundPage(), id=page?playerView.activity.id:(stage?.activityId||null);
    const binding=page?JSON.stringify(['page',page.html,id]):stage?JSON.stringify([stage.moduleId,stage.renderer,id]):null;
    if(binding!==stageBinding){stageBinding=binding;stageSession=id;stageOpen=!!id;stageFailed=null}
    node('stage-toggle').hidden=!id||stageFailed===id;
    if(!id||stageFailed===id)stageOpen=false;
    presentStage();
  }
  node('stage-toggle').onclick=()=>{if(!stageSession||stageFailed===stageSession)return;stageOpen=!stageOpen;presentStage()};
  window.addEventListener('message',event=>{
    if(boundPage()||init?.frontend!=='default'||event.source!==frame.contentWindow||event.origin!=='null'||event.data?.activityId!==stageSession||event.data?.revision!==playerView?.activityStage?.revision||event.data?.renderer!==playerView?.activityStage?.renderer)return;
    if(event.data.type==='activity-stage-failed'){stageFailed=stageSession;stageOpen=false;syncStage()}
    if(event.data.type==='activity-stage-close'){stageOpen=false;presentStage()}
  });

  function applyView(next,notify=true,streamPatch){
    // A reply remains valid for its request, but only its originating view may publish it.
    const basis=responseBasis.get(next);
    if(basis)responseBasis.delete(next);
    if(basis&&(basis.epoch!==epoch||basis.streamController!==streamController||basis.playerView!==playerView))return;
    if(!playerView){playerView=next;syncStage();return}
    const changes=streamPatch??compareViews(playerView,next,${JSON.stringify(PLAYER_VIEW_PATCH_FIELDS)});
    const selected=tail=>tail?.candidateIds?.[(tail.candidateIndex||1)-1]||null;
    const candidateChanged=playerView.tailRound?.id&&playerView.tailRound.id===next.tailRound?.id&&selected(playerView.tailRound)!==selected(next.tailRound);
    if(init?.frontend==='default'&&candidateChanged){readingPending=true;shownActivity=next.activity?{title:next.activity.title,game:{active:next.activity.active,phase:next.activity.phase,public:next.activity.public}}:null;node('game').open=false;panelPresentation()}

    if(init?.frontend==='default'&&(changes.history||changes.historyAppend)){readingPending=true;if(!changes.historyAppend)shownActivity=next.activity?{title:next.activity.title,game:{active:next.activity.active,phase:next.activity.phase,public:next.activity.public}}:null;node('game').open=false;panelPresentation()}
    playerView=next;if(notify&&Object.keys(changes).length)post({type:'view-patch',changes});syncStage();
  }
  const compareViews=(${comparePlayerViews.toString()});
  const actionByteLimit=(${frontendActionByteLimit.toString()});
  const responseBasis=new WeakMap();
  async function connect(){
    if(connected||!frameLoaded||!frontendReady||!init)return;
    connected=true;const current=epoch,channel=new MessageChannel();port=channel.port1;
    port.onmessage=async event=>{
      const r=event.data;
      if(current!==epoch||!r||r.type!=='request'||typeof r.requestId!=='string'||!/^[a-zA-Z0-9:-]{1,100}$/.test(r.requestId))return;
      const reply=value=>{if(current===epoch)channel.port1.postMessage({type:'response',requestId:r.requestId,...value})};
      try{
        const encoded=JSON.stringify(r),limit=playerView?.settings?.inputCharacters||2000;
        const action=['speak','perform','setPluginControl'].includes(r.method);
        const tooLarge=action?new TextEncoder().encode(encoded).byteLength>actionByteLimit(limit):
          encoded.length>(['synthesizeSpeech','selectBgm'].includes(r.method)?100000:Math.max(8192,limit*6+2048));
        if(tooLarge||!r.payload||typeof r.payload!=='object'||Array.isArray(r.payload))throw new Error('前端请求格式无效');
        // These controls belong only to the bundled stage, never to a pack's capability manifest.
        if(r.method==='actionResult'){
          if(init.frontend!=='default'||Object.keys(r.payload).join(',')!=='actionId'||typeof r.payload.actionId!=='string'||!/^[a-zA-Z0-9:-]{1,100}$/.test(r.payload.actionId))throw new Error('结果查询无效');
          reply({ok:true,result:await publicApi('action?actionId='+encodeURIComponent(r.payload.actionId))});return;
        }
        if(['stagePreferences','saveProgress'].includes(r.method)){
          if(init.frontend!=='default')throw new Error('仅官方默认舞台可使用此操作');
          if(r.method==='stagePreferences'){
            const preferences=normalizePreferences(r.payload);syncShellAppearance(preferences);
            try{localStorage.setItem('perspectra.stage.preferences',JSON.stringify(preferences))}catch{}
            // Kept beyond this session by the launcher, once the player stops dragging a slider.
            clearTimeout(preferenceTimer);preferenceTimer=setTimeout(()=>api('/api/stage-preferences',preferences).catch(()=>{}),400);
            reply({ok:true,result:preferences});return;
          }
          if(!init.canSave||Object.keys(r.payload).join(',')!=='title'||typeof r.payload.title!=='string'||r.payload.title.length>80)throw new Error('保存请求无效');
          const result=await api('/api/story-save',{title:r.payload.title});reply({ok:true,result:result.node});return;
        }
        if(pageFrame&&r.method==='perform')throw new Error('请在当前活动页面操作');
        const grant={view:'view',history:'history',speak:'speak',perform:'perform',regenerate:'regenerate',selectCandidate:'regenerate',cancelRegeneration:'regenerate',setPluginControl:'perform',resource:'resources',synthesizeSpeech:'speech',selectBgm:'bgm',getBgmAudio:'bgm'}[r.method];
        if(!grant||!init.capabilities.includes(grant))throw new Error('前端没有该能力');
        if(['view','history'].includes(r.method)){
          if(Object.keys(r.payload).length)throw new Error('查询不接受额外参数');
          const view=await publicApi('view');applyView(view);
          reply({ok:true,result:r.method==='history'?playerView.history:playerView});return;
        }
        if(r.method==='resource'){
          if(Object.keys(r.payload).join(',')!=='path')throw new Error('资源请求格式无效');
          const result=await publicApi('resource',{path:r.payload.path});reply({ok:true,result});return;
        }
        if(r.method==='selectBgm'){
          const result=await publicApi('bgm',r.payload);reply({ok:true,result});return;
        }
        if(['synthesizeSpeech','getBgmAudio'].includes(r.method)){
          const response=await fetch('/frontend-api/v1/'+(r.method==='getBgmAudio'?'bgm/audio':'speech'),{method:'POST',headers:{'x-playtest-token':token,'content-type':'application/json'},body:JSON.stringify(r.payload)});
          if(!response.ok){const value=await response.json();const error=new Error(value.error||'音频获取未完成');error.status=response.status;throw error}
          const contentType=response.headers.get('content-type'),bytes=await response.arrayBuffer();
          reply({ok:true,result:{contentType,bytes}});return;
        }
        const view=await publicApi('action',{requestId:r.requestId,actionId:r.actionId,operation:r.method,payload:r.payload});
        applyView(view);reply({ok:true,view});
      }catch(error){reply({ok:false,error:error.message||'前端操作失败',retryable:error.retryable??(error.status!==400),...(error.actionReceipt&&{actionReceipt:error.actionReceipt})})}
    };
    port.start();
    frame.contentWindow.postMessage({type:'frontend-connect',apiVersion:1},init.frontendMode==='trusted'?init.frontendOrigin:'*',[channel.port2]);
    post({type:'initialized',apiVersion:1,frontendMode:init.frontendMode,capabilities:init.capabilities,view:playerView,...(init.frontend==='default'?{stagePreferences:readPreferences(),stageAssets:init.stageAssets,stageConfig:init.stageConfig,canSave:init.canSave}:{})});panelPresentation();syncStage();
    if(init.streamDisconnected)post({type:'disconnected'});
    else node('frontend-status').textContent='';
  }
  window.addEventListener('message',event=>{
    const expected=init?.frontendMode==='trusted'?init.frontendOrigin:'null';
    if(event.source!==frame.contentWindow||event.origin!==expected||event.data?.type!=='frontend-ready'||event.data.apiVersion!==1)return;
    frontendReady=true;connect();
  });
  window.addEventListener('message',event=>{
    if(init?.frontend!=='default'||event.source!==frame.contentWindow||event.origin!=='null'||event.data?.type!=='frontend-reading'||typeof event.data.pending!=='boolean')return;
    const changed=readingPending!==event.data.pending||historyOpen!==event.data.historyOpen||presentationMode!==event.data.mode||readHistorySignature!==event.data.historySignature;
    readingPending=event.data.pending;historyOpen=event.data.historyOpen===true;presentationMode=event.data.mode;readHistorySignature=event.data.historySignature;
    if(presentationMode==='response'||historyOpen)node('game').open=false;
    panelPresentation();if(changed){signature='';if(latest)render(latest);}

  });
  frame.onload=()=>{frameLoaded=true;connect()};
  const normalizePreferences=(${stagePreferences.toString()});
  const participantPicker=(${createParticipantPicker.toString()});
  let preferenceTimer=null;
  function syncShellAppearance(preferences){
    const root=document.documentElement;
    const sw=node('play-view-switch'),isChat=preferences?.playView==='chat';
    sw.hidden=!preferences;
    node('play-view-stage').setAttribute('aria-pressed',String(!isChat));
    node('play-view-chat').setAttribute('aria-pressed',String(isChat));
    if(isChat)root.dataset.chatAppearance=preferences.appearance;
    else delete root.dataset.chatAppearance;
  }
  function readPreferences(){
    let stored={};try{stored=JSON.parse(localStorage.getItem('perspectra.stage.preferences')||'{}')}catch{}
    const preferences=normalizePreferences(stored,{...playerView?.settings?.reading,...playerView?.settings?.audio,...(playerView?.settings?.appearance?{appearance:playerView.settings.appearance}:{})});
    syncShellAppearance(preferences);return preferences;
  }
  async function mount(fallback=false){
    revoke();syncShellAppearance(null);useDefault=fallback;
    const current=epoch;
    init=null;
    const loaded=await publicApi('init'+(fallback?'?template=default':''));
    if(current!==epoch)return;
    init=loaded;
    readingPending=init.frontend==='default';historyOpen=false;signature='';if(latest)render(latest);
    playerView=init.view;syncStage();
    frame.setAttribute('sandbox',init.frontendMode==='trusted'?'allow-scripts allow-same-origin':'allow-scripts');
    frame.src=init.frontend==='custom'&&!fallback?(init.frontendOrigin||'')+'/frontend/custom/index.html':'/frontend/default.html'+(init.theme&&!fallback?'?theme=1':'');
    events();
    setTimeout(()=>{if(current===epoch&&!connected)node('frontend-status').textContent='前端未连接；可重新加载或切换默认模板'},5000);
  }
  async function events(){
    streamController?.abort();const controller=streamController=new AbortController();
    try{
      const response=await fetch('/frontend-api/v1/events',{headers:{'x-playtest-token':token},signal:controller.signal});
      if(!response.ok)throw new Error('订阅失败');
      const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',streamView=null,ahead=null;
      while(true){
        const {value,done}=await reader.read();if(controller.signal.aborted)return;if(done)throw new Error('连接结束');buffer+=decoder.decode(value,{stream:true});
        let end;while((end=buffer.indexOf('\n\n'))!==-1){
          const block=buffer.slice(0,end);buffer=buffer.slice(end+2);
          const line=block.split('\n').find(l=>l.startsWith('data: '));if(!line)continue;
          const event=JSON.parse(line.slice(6));
          if(event.type==='frontend-policy'){
            mount(true).catch(()=>node('frontend-status').textContent='默认模板载入失败');return;
          }
          if(event.type==='snapshot'){
            ahead=null;streamView=event.view;applyView(streamView,init.capabilities.includes('subscribe'));
            if(connected)node('frontend-status').textContent='';
            if(init.streamDisconnected){init.streamDisconnected=false;if(init.frontend==='default'||init.capabilities.includes('subscribe'))post({type:'reconnected'})}
          }
          if(event.type==='view-patch'&&streamView){
            // A GET or action may have advanced the frame ahead of this stream. Only forward aligned deltas.
            const aligned=streamView===playerView,previousLength=streamView.history.length;
            const {historyAppend,...fields}=event.changes;
            streamView={...streamView,...fields};
            for(const [key,value] of Object.entries(fields))if(value===null&&key!=='scene')delete streamView[key];
            if(historyAppend)streamView.history=streamView.history.concat(historyAppend);
            // Keep consuming a lagging stream without publishing a shorter prefix.
            // A snapshot or an explicit history replacement always takes precedence.
            if(!aligned&&!('history' in fields)&&streamView.history.length<playerView.history.length){
              let matches=true;
              for(let i=ahead===playerView?previousLength:0;i<streamView.history.length;i++){
                if(JSON.stringify(streamView.history[i])!==JSON.stringify(playerView.history[i])){matches=false;break}
              }
              if(matches){ahead=playerView;continue}
            }
            ahead=null;
            applyView(streamView,init.capabilities.includes('subscribe'),aligned?event.changes:undefined);
          }
        }
      }
    }catch{
      if(controller.signal.aborted)return;
      init.streamDisconnected=true;post({type:'disconnected'});node('frontend-status').textContent='公开视图连接断开；正在重连';
      setTimeout(()=>{if(!controller.signal.aborted)events()},1500);
    }
  }
  function switchPlayView(target){
    if(!connected||init?.frontend!=='default')return;
    node('tools').open=false;
    // Release the activity and select the destination reader in the same presentation update.
    stageOpen=false;presentStage(target);
  }
  node('play-view-stage').onclick=()=>switchPlayView('stage');
  node('play-view-chat').onclick=()=>switchPlayView('chat');
  node('reload-frontend').onclick=()=>{node('tools').open=false;mount(useDefault).catch(()=>node('frontend-status').textContent='前端载入失败')};
  node('default-frontend').onclick=()=>{node('tools').open=false;mount(true).catch(()=>node('frontend-status').textContent='默认模板载入失败')};
  window.addEventListener('pagehide',revoke);
  mount().catch(()=>node('frontend-status').textContent='前端初始化失败');

  let latest, posting=false, signature='', pending=null;
  // Page-local presentation only. Sequence orders notices, not requests or world events.
  let currentNotice=null, noticeSequence=0,noticeTimer=null;
  function setNotice(type,operation,content){
    clearTimeout(noticeTimer);currentNotice={type,operation,content,sequence:++noticeSequence};renderNotice();
    if(type==='success'){const sequence=noticeSequence;noticeTimer=setTimeout(()=>{if(currentNotice?.sequence===sequence)clearNotice()},4000)}
  }
  function clearNotice(){currentNotice=null;renderNotice()}
  function renderNotice(){
    const target=node('notice');target.textContent=currentNotice?.content||'';
    target.dataset.type=currentNotice?.type||'';
    target.dataset.operation=currentNotice?.operation||'';
    target.dataset.sequence=currentNotice?String(currentNotice.sequence):'';
    const feedback=node('activity-feedback');feedback.textContent=currentNotice?.operation==='activity'?currentNotice.content:'';feedback.dataset.type=currentNotice?.type||'';if(currentNotice?.operation==='activity')target.textContent='';
  }
  async function api(path,payload) {
    const response=await fetch(path,{method:payload===undefined?'GET':'POST',
      headers:{'x-playtest-token':token,'content-type':'application/json'},
      ...(payload===undefined?{}:{body:JSON.stringify(payload)})});
    const value=await response.json();
    if(!response.ok){const error=new Error(value.error||'请求失败');error.status=response.status;throw error}
    return value;
  }
  async function send(operation,parameters={},selected=latest?.activity) {
    if(posting||readingPending||node('game').hidden)return;
    const a=selected;
    if(!a)return;
    const payload={activityKey:a.activityKey,activityId:operation==='start'?null:a.id,
      revision:operation==='start'?0:a.revision,operation,parameters,requestId:crypto.randomUUID()};
    posting=true;pending=payload;clearNotice();
    try{const state=await api('/api/activity',payload);setNotice(state.error?'error':'success','activity',state.notice||'游戏操作已提交。');render(state);pending=null}
    catch(error){setNotice('error','activity',error.message+'；可用逃生按钮中止活动。')}
    finally{posting=false;signature='';await refresh()}
  }
  function render(state) {
    latest=state;
    node('regenerate').disabled=!state.tailRound?.canRegenerate||posting;
    const tail=state.tailRound,count=tail?.candidateIds?.length||1,index=tail?.candidateIndex||1;
    node('host-tail-tools').hidden=init?.frontend==='default'||!tail?.id;
    node('host-candidate-count').textContent=index+'/'+count;
    node('host-candidate-prev').disabled=!tail?.canRegenerate||posting||index<=1;
    node('host-candidate-next').disabled=!tail?.canRegenerate||posting||index>=count;
    node('cancel-regenerate').hidden=!state.tailRound?.regenerating;
    node('memory').hidden=state.debug?.memoryMode!=='core';
    node('memory').disabled=posting;
    const m=state.memoryMaintenance;
    node('memory').textContent=m&&(m.running+m.queued)>0?'取消后台整理':'后台整理长期记忆';
    node('memory-status').textContent=m&&(m.running+m.queued)>0?'长期记忆在后台整理，可继续游玩。':m&&m.failed>0?'部分角色整理失败，继续使用原档案。':m&&m.completed>0?'后台记忆整理完成。':'';
    renderNotice();
    const a=state.activity;
    const rawHistory=JSON.stringify(state.transcript.map(line=>[line.seq,line.speaker,line.text,line.segments]));
    const selected=tail=>tail?.candidateIds?.[(tail.candidateIndex||1)-1]||null;
    const blocked=init?.frontend==='default'&&(readingPending||rawHistory!==readHistorySignature||selected(state.tailRound)!==selected(playerView?.tailRound));
    if(shownActivity===undefined||!blocked)shownActivity=a?structuredClone(a):null;
    const shown=shownActivity;
    node('game').hidden=!init||!shown||historyOpen||init.frontend==='default'||Boolean(init.capabilities?.includes('perform'));
    panelPresentation();
    if(blocked)node('activity-feedback').textContent='阅读当前演出后继续操作。';
    else if(!currentNotice&&shown?.game?.public?.lastResult)node('activity-feedback').textContent=shown.game.public.lastResult;
    if(!shown||!a)return;
    node('title').textContent=shown.title;
    const active=a.game?.active,display=shown.game?.public||{};
    node('card-status').textContent=(shown.suspended?'已暂停 · 进度保留':display.statusText||(shown.game?.active?'进行中':'尚未开始'))+(Number.isFinite(shown.game?.round)?' · 第 '+shown.game.round+' 回合':'');
    const phaseNames={playing:'进行中',investigation:'调查',prologue:'序章',finished:'已结束','host-aborted':'已中止'};
    node('round').textContent=(display.phaseLabel||phaseNames[shown.game?.phase]||shown.game?.phase||'准备')+(Number.isFinite(shown.game?.round)?' · 第 '+shown.game.round+' 回合':'');
    node('activity-objective').textContent=display.objective||display.instructions||display.description||'请选择当前允许的操作，完成后继续阅读情景中的回应。';
    node('activity-state').replaceChildren();
    const labels={round:'回合',clues:'线索',funds:'资金',stock:'库存',score:'得分',attempts:'次数',health:'生命',phase:'阶段'};
    for(const [key,value] of Object.entries(display)){if(['statusText','lastResult','objective','instructions','description','phaseLabel'].includes(key)||value===null||typeof value==='object')continue;const block=document.createElement('div'),label=document.createElement('dt'),content=document.createElement('dd');label.textContent=labels[key]||key;content.textContent=typeof value==='object'?JSON.stringify(value):String(value);block.append(label,content);node('activity-state').append(block)}
    const key=JSON.stringify([state.activities??[a],state.busy,state.paused,posting,blocked,pending?.requestId]);
    if(key===signature)return;
    signature=key;node('options').replaceChildren();node('management').replaceChildren();
    const add=(text,work,disabled=false,management=false)=>{
      const button=document.createElement('button');button.type='button';button.textContent=text;
      button.disabled=disabled;button.onclick=work;node(management?'management':'options').append(button);return button;
    };
    if(!active)for(const choice of state.activities||[a]){
      if(choice.waitingForChild)continue;
      if(choice.suspended){
        if(!choice.blockedControls?.includes('resume'))add('恢复 '+choice.title,()=>send('resume',{},choice),state.busy||state.paused||posting||blocked);
        if(!choice.blockedControls?.includes('abandon')){const giveUp=add('放弃 '+choice.title,()=>send('abandon',{},choice),state.busy||state.paused||posting||blocked);giveUp.dataset.tone='danger'}
        continue;
      }
      if(choice.manualStart===false)continue;
      if(choice.participantSelection){
        const selection=choice.participantSelection,disabled=state.busy||state.paused||posting||blocked;
        const picker=participantPicker(selection,choice.title,valid=>{button.disabled=disabled||!valid});
        picker.element.disabled=disabled;node('options').append(picker.element);
        const button=add('开始 '+choice.title,()=>{const npcIds=picker.read();
          if(npcIds.length<selection.min||npcIds.length>selection.max){node('notice').textContent='请选择 '+selection.min+' 至 '+selection.max+' 名参与角色';return}
          send('start',{npcIds},choice)},disabled||!picker.valid());
      }else add('开始 '+choice.title,()=>send('start',{},choice),state.busy||state.paused||posting||blocked);
    }
    else {
      if(!a.blockedControls?.includes('suspend'))add('暂停活动 · 保留进度',()=>send('suspend'),state.busy||state.paused||posting||blocked,true);
      if(typeof a.handoffLabel==='string')add(a.handoffLabel,()=>send('host:handoff'),state.busy||state.paused||posting||blocked);
      for(const option of a.options||[]) {
        const group=document.createElement('div');group.className='operation';
        const fields=[];
        for(const [key,schema] of Object.entries(option.argumentSchema.properties)) {
          if(key==='activityId'||key==='revision')continue;
          const label=document.createElement('label');label.textContent=schema.title||key;
          let input;
          const candidates=schema.enum?.map(value=>({value,label:String(value)}))||(Array.isArray(schema.oneOf)&&schema.oneOf.every(choice=>Object.hasOwn(choice,'const'))?schema.oneOf.map(choice=>({value:choice.const,label:choice.title||String(choice.const)})):null);
          if(candidates){input=document.createElement('select');
            for(const [index,item] of candidates.entries()){const op=document.createElement('option');op.value=String(index);op.textContent=item.label;input.append(op)}}
          else {input=document.createElement('input');input.type=schema.type==='integer'||schema.type==='number'?'number':schema.type==='boolean'?'checkbox':'text';
            if(schema.minimum!==undefined)input.min=schema.minimum;if(schema.maximum!==undefined)input.max=schema.maximum;}
          input.disabled=state.busy||state.paused||posting||blocked;
          label.append(input);group.append(label);fields.push([key,schema,input,candidates]);
        }
        const button=document.createElement('button');button.textContent=option.label;button.type='button';
        button.disabled=state.busy||state.paused||posting||blocked;
        button.onclick=()=> {
          const parameters={};
          for(const [key,schema,input,candidates] of fields) {
            if(input.type!=='checkbox'&&input.value===''){node('notice').textContent='请先填写 '+(schema.title||key);return;}
            parameters[key]=candidates?candidates[Number(input.value)].value:schema.type==='integer'||schema.type==='number'?Number(input.value):schema.type==='boolean'?input.checked:input.value;
          }
          send(option.definitionRef.id.slice('activity:'.length),parameters);
        };
        group.append(button);node('options').append(group);
      }
      if(a.game.turn!==a.participants[0])add('重试角色处理',()=>send('retry'),state.busy||state.paused||posting||blocked,true);
    }
    if(pending)add('重试同一请求',async()=>{
      if(posting)return;posting=true;clearNotice();
      try{const state=await api('/api/activity',pending);setNotice(state.error?'error':'success','activity',state.notice||'游戏操作已提交。');render(state);pending=null}
      catch(error){setNotice('error','activity',error.message)}
      finally{posting=false;signature='';await refresh()}
    },state.busy||posting);
  }
  async function refresh(){try{render(await api('/api/state'))}catch(error){if(currentNotice?.operation!=='activity'||currentNotice.type!=='error')setNotice('error','refresh',error.message+'；逃生入口仍可使用。')}}
  function panelPresentation(){
    const open=!!node('game').open&&!node('game').hidden&&!historyOpen;
    document.body.dataset.panel=init?.frontend==='default'&&open?'open':'closed';
    if(panelOpenSent!==open){panelOpenSent=open;post({type:'presentation',activityOpen:open})}
  }
  node('game').ontoggle=()=>{panelPresentation()};
  let regenerationRequest=null;
  node('regenerate').onclick=async()=>{
    node('tools').open=false;
    if(!latest?.tailRound?.canRegenerate||posting)return;
    if(!regenerationRequest||regenerationRequest.tailId!==latest.tailRound.id)regenerationRequest={tailId:latest.tailRound.id,requestId:crypto.randomUUID()};
    posting=true;clearNotice();
    try{const state=await api('/api/regenerate',regenerationRequest);regenerationRequest=null;setNotice('success','regenerate',state.notice);render(state)}
    catch(error){if(error.status)regenerationRequest=null;setNotice('error','regenerate',error.message)}
    finally{posting=false;await refresh()}
  };
  async function chooseCandidate(offset){
    const tail=latest?.tailRound,candidateId=tail?.candidateIds?.[(tail.candidateIndex||1)-1+offset];
    if(!candidateId||!tail.canRegenerate||posting)return;
    posting=true;clearNotice();const id=crypto.randomUUID();
    try{await publicApi('action',{requestId:id,actionId:id,operation:'selectCandidate',payload:{tailId:tail.id,candidateId}})}
    catch(error){setNotice('error','candidate',error.message)}finally{posting=false;await refresh()}
  }
  node('host-candidate-prev').onclick=()=>chooseCandidate(-1);node('host-candidate-next').onclick=()=>chooseCandidate(1);
  node('cancel-regenerate').onclick=async()=>{try{await api('/api/regenerate/cancel',{});regenerationRequest=null}catch(error){setNotice('error','regenerate',error.message)}};
  node('memory').onclick=async()=>{
    node('tools').open=false;
    if(posting)return;posting=true;clearNotice();
    try{const state=await api(latest?.memoryMaintenance&&(latest.memoryMaintenance.running+latest.memoryMaintenance.queued)>0?'/api/memory/cancel':'/api/memory/refresh',{});setNotice(state.error?'error':'success','memory',state.notice||'记忆操作已提交。');render(state)}
    catch(error){setNotice('error','memory',error.message)}
    finally{posting=false;await refresh()}
  };
  node('save-progress').onclick=async()=>{
    const title=prompt('节点名称（可留空）');
    if(title===null)return;
    node('save-progress').disabled=true;
    try{const result=await api('/api/story-save',{title});setNotice('success','story-save','已保存：'+result.node.title)}
    catch(error){setNotice('error','story-save',error.message)}
    finally{node('save-progress').disabled=false}
  };
  node('escape').onclick=async()=>{
    // Independent of current turn, creator options, pause or in-flight model work.
    node('escape').disabled=true;clearNotice();
    try{const state=await api('/api/escape',{});setNotice(state.error?'error':'success','escape',state.notice||'活动已中止，已恢复自由互动。');render(state);pending=null}
    catch(error){setNotice('error','escape',error.message)}
    finally{node('escape').disabled=false;signature='';await refresh()}
  };
  const shell=node('host-shell'),moat=node('host-moat'),hostTab=node('host-tab'),hostDock=node('host-dock'),hostPin=node('host-pin');
  let dockPinned=false,dockTimer=null;
  function setDockOpen(open){
    clearTimeout(dockTimer);
    shell.dataset.open=open?'true':'false';
    hostTab.setAttribute('aria-expanded',String(open||dockPinned));
  }
  function scheduleDockClose(delay=220){
    clearTimeout(dockTimer);
    dockTimer=setTimeout(()=>setDockOpen(false),delay);
  }
  function closeDock(){
    node('tools').open=false;
    setDockOpen(false);
    if(shell.contains?.(document.activeElement))document.activeElement?.blur?.();
  }
  function onExitDock(event){
    const next=event?.relatedTarget;
    if(next&&next!==moat&&shell.contains?.(next))return;
    scheduleDockClose();
  }
  node('host-hotzone').onpointerenter=hostTab.onpointerenter=hostDock.onpointerenter=hostDock.onmouseenter=()=>setDockOpen(true);
  moat.onpointerenter=moat.onpointermove=()=>scheduleDockClose(140);
  moat.onclick=closeDock;
  hostDock.onpointerleave=hostDock.onmouseleave=shell.onpointerleave=shell.onmouseleave=()=>scheduleDockClose();
  hostDock.onpointerout=hostDock.onmouseout=onExitDock;
  hostTab.onclick=()=>{setDockOpen(true)};
  hostPin.onclick=()=>{
    dockPinned=!dockPinned;
    shell.dataset.pinned=dockPinned?'true':'false';
    hostPin.setAttribute('aria-pressed',String(dockPinned));
    hostPin.title=dockPinned?'取消固定（恢复自动收起）':'固定显示（取消自动收起）';
    setDockOpen(false);
  };
  document.addEventListener?.('pointerover',event=>{
    if(event.target===moat)scheduleDockClose(140);
    else if(shell.contains?.(event.target))setDockOpen(true);
    else scheduleDockClose();
  });
  document.addEventListener?.('pointerout',event=>{
    if(shell.contains?.(event.target)&&(!event.relatedTarget||event.relatedTarget===moat||!shell.contains?.(event.relatedTarget)))scheduleDockClose();
  });
  document.addEventListener?.('click',event=>{
    if(event.target!==moat&&shell.contains?.(event.target))return;
    closeDock();
  });
  window.addEventListener('message',event=>{
    if(event.source!==frame.contentWindow||event.data?.type!=='frontend-pointer')return;
    if(!dockPinned&&shell.dataset.open==='true')scheduleDockClose(180);
  });
  window.addEventListener('blur',()=>{
    if(dockPinned)return;
    closeDock();
  });
  document.addEventListener?.('keydown',event=>{
    if(event.key!=='Escape')return;
    closeDock();
  });
  setInterval(refresh,2500);refresh();
})();
</script></body></html>`
