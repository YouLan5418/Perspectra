/** The chat feed shares the official stage's authorized history, composer and action controls. */
export const CHAT_STYLE = String.raw`
:root[data-play-view="chat"] {
  --bg:light-dark(#efeded,#1d1d1f); --surface:light-dark(#faf9f7,#29292b); --surface-2:light-dark(#e9e6e2,#343436);
  --text:light-dark(#393735,#e8e5e0); --muted:light-dark(#66625e,#bcb8b3); --faint:light-dark(#726d68,#a39f9a);
  --line:light-dark(#dbd8d4,#38383a); --line-strong:light-dark(#c6c2bd,#555456);
  --accent:light-dark(#675d50,#d4c4af); --accent-ink:light-dark(#fff,#292622);
  --font-ui:"Microsoft YaHei UI","PingFang SC","Noto Sans SC","Segoe UI",sans-serif;
  --say:var(--text); --act:var(--muted); --surface-glass:var(--surface); --font-story:var(--font-ui);
  --chat-width:960px; --chat-gutter:clamp(14px,3vw,36px);
}
:root[data-play-view="chat"] main {display:flex;flex-direction:column;min-height:0;background:var(--bg)}
#chat-people:empty,.line .avatar img{display:none}
[data-play-view="chat"] :is(.backdrop,#characters,#history-toggle,#reply-bar,#reply-context,.dialogue-meta,#dialogue,.dialogue-footer,#auto-progress){display:none!important}
[data-play-view="chat"] .world-header{
  position:relative;inset:auto;flex:none;align-items:center;flex-direction:row;flex-wrap:wrap;gap:6px 16px;
  padding:9px max(var(--chat-gutter),calc((100% - var(--chat-width))/2 + var(--chat-gutter)));
  background:var(--surface);border-bottom:1px solid var(--line);
}
[data-play-view="chat"] .scene-heading{flex:1 1 160px;align-items:center;gap:12px;min-width:0}
[data-play-view="chat"] .scene-heading:before{display:none}
[data-play-view="chat"] .scene-heading>div{display:flex;align-items:center;flex-wrap:wrap;gap:3px 12px;min-width:0}
[data-play-view="chat"] #title{display:none}
[data-play-view="chat"] #scene{border:0;background:transparent;padding:2px 0;font:650 17px/1.45 var(--font-ui);letter-spacing:0;overflow-wrap:anywhere}
[data-play-view="chat"] #status-toggle{margin:0;font-size:12px;min-height:28px}
[data-play-view="chat"] .stage-tools{flex:none;width:auto;max-width:100%;margin-left:auto}
[data-play-view="chat"] .stage-tools button{font:500 13px/1.5 var(--font-ui);border-radius:7px}
#chat-people{display:flex;align-items:center;gap:4px;overflow-x:auto;max-width:100%;scrollbar-width:thin}
#chat-people:not(:empty){flex-basis:100%}
#chat-people button{flex:none;min-height:28px;max-width:16em;padding:2px 8px;color:var(--muted);background:transparent;border-color:var(--line);border-radius:6px;translate:none;font:500 12px/1.5 var(--font-ui)}
#chat-reader{position:relative;flex:1;min-height:0;order:2;display:flex;justify-content:center}
#chat-scroll{min-width:0;width:100%;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-gutter:stable both-edges;padding:12px max(var(--chat-gutter),calc((100% - var(--chat-width))/2 + var(--chat-gutter))) 10px}
#chat-scroll #history{overflow:visible;padding:0}
#chat-scroll .line{margin:0;padding:16px 0;gap:14px}
#chat-scroll .avatar{position:relative;overflow:hidden;width:38px;height:42px;border-radius:8px;background:var(--surface-2);border:1px solid var(--line);color:var(--muted);font:600 16px/1 var(--font-ui)}
#chat-scroll .player .avatar{background:var(--accent);color:var(--accent-ink)}
#chat-scroll .avatar img{display:block;position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 12%;transform:scale(1.8);transform-origin:50% 12%;background:var(--surface-2)}
#chat-scroll .message{flex:1}
#chat-scroll .speaker{font:650 14px/1.6 var(--font-ui);letter-spacing:0;color:var(--text)}
#chat-scroll .text{margin-top:4px;font:var(--fs-story)/var(--story-line-height) var(--font-ui);color:var(--text)}
#chat-scroll .text .narration{color:var(--muted);font-style:italic}
#chat-scroll .text br:last-child{display:none}
#chat-scroll .scene-notice{padding:6px 0 6px 52px}
#chat-scroll .scene-notice :is(.speaker,.avatar){display:none}
#chat-scroll .scene-notice .text{font-size:14px;color:var(--muted)}
#chat-scroll .empty-history{padding:36px 0;font-size:14px}
#chat-scroll .round-tools{justify-content:flex-end;border:0;margin:0;padding:4px 0 12px}
#chat-scroll .round-tools button{display:grid;place-items:center;min-width:32px;min-height:32px;padding:4px;border:0;background:transparent;color:var(--muted)}
#chat-reader #latest{position:absolute;bottom:4px;margin:0;box-shadow:var(--shadow)}
[data-play-view="chat"] main .stage-bottom,[data-play-view="chat"] main:has(.panel:not([hidden])) .stage-bottom{
  order:3;position:relative;inset:auto;transform:none;flex:none;align-self:center;gap:4px;width:min(100%,var(--chat-width));
  padding:4px var(--chat-gutter) max(10px,env(safe-area-inset-bottom));transition:none;
}
[data-play-view="chat"] .stage-action-bar{position:static;max-width:100%;margin:0;padding:0;gap:4px}
[data-play-view="chat"] .stage-action-bar button{min-height:32px;border:0;border-radius:6px;padding:4px 8px;background:transparent;color:var(--muted)}
[data-play-view="chat"] #actions-toggle::before{content:"＋ " / ""}
[data-play-view="chat"] .stage-action-bar :is(#move-toggle,#nearby-toggle){display:none}
[data-play-view="chat"] #status{top:3px;bottom:auto;right:var(--chat-gutter)}
[data-play-view="chat"] #composer{max-height:48dvh;animation:none;border-radius:10px;box-shadow:none}
[data-play-view="chat"] #dialogue-wrap{border:0;background:transparent;box-shadow:none;padding:0}
[data-play-view="chat"] #activity-card{order:1;position:relative;inset:auto;align-self:center;width:min(100%,var(--chat-width))!important;max-width:100%;min-width:0;min-height:0;max-height:27dvh;height:auto!important;resize:none;box-shadow:none}
@media(max-width:640px){
  [data-play-view="chat"] .world-header{padding-block:6px;gap:3px 8px}
  [data-play-view="chat"] .scene-heading{flex-basis:110px}
  [data-play-view="chat"] #status-bar{display:none}
  #chat-scroll .line{gap:10px;padding-block:12px}
  #chat-scroll .avatar{width:30px;height:34px}
  #chat-scroll .scene-notice{padding:4px 0 4px 40px}
}
`
