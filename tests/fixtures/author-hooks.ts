import { kitchen } from './kitchen.ts'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { withItemRules } from '../support/item-rules.ts'
import { records } from './authoring.ts'

export function authorHooks(
  name: string,
  root: string,
  asset: (path: string, data: string) => void,
  write: (path: string, data: string | Buffer) => void,
  json: (key: string, value: unknown) => void,
) {
  if (name === 'kitchen') kitchen(asset, write, json)
  const hook = (id: string) =>
    readFileSync(join('tests/fixtures/hooks', id + '.js.txt'), 'utf8').replaceAll('\r\n', '\n')
  const activity = (id: string, script: string) => asset('scripts/activities/' + id + '.js', script)
  if (['launcher-demo', 'ai-girls-awaken-v10'].includes(name)) {
    asset(
      'scripts/activity.js',
      name === 'launcher-demo' ? hook('guess') : hook('guess').replace('character:companion', 'character:gpt'),
    )
    json('frontend/manifest', {
      apiVersion: 1,
      capabilities: ['view', 'history', 'speak', 'perform', 'subscribe', 'resources'],
    })
    write(
      'frontend/index.html',
      '<!doctype html><title>Fixture</title><link rel="stylesheet" href="style.css"><script src="/frontend/sdk.js"></script><script src="app.js"></script>',
    )
    write('frontend/app.js', 'document.title = window.Perspectra ? "Ready" : "Fixture"')
    write(
      'frontend/style.css',
      'body { background: #fff; color: #131313; font-family: sans-serif; line-height: 1.5; margin: 0; padding: 1rem; }',
    )
    json('model-preset', { prompt: '保持角色自己的判断，用自然简短的对白。', temperature: 0.5 })
  }
  if (name === 'private-roles') {
    const npcIds = ['gpt', 'claude', 'deepseek', 'glm', 'gemini', 'qwen'].map(id => 'character:' + id)
    activity(
      'werewolf',
      `
 globalThis.activityScript = {
 definition:{title:'身份隔离',npcIds:${JSON.stringify(npcIds)},operations:[{id:'quit',label:'退出',requiresTurn:false,schema:{type:'object',properties:{},additionalProperties:false}}]},
 initialize({playerId,npcIds}){
 const roles=Object.fromEntries([playerId,...npcIds].map((id,index)=>[id,'role-'+index]))
 return {active:true,phase:'deal',turn:npcIds[0],round:1,public:{},private:Object.fromEntries(Object.entries(roles).map(([id,身份])=>[id,{身份}])),internal:{身份表:roles}}
 },
 policy(){return {speech:'free',speechChoices:[],narration:false,move:false,interactions:[],operations:['quit']}},
 resolve(state){return {game:{...state.game,turn:null,active:false},description:'结束',audience:'participants'}},
 schedule(view){return view.game.active?{kind:'activate',characterId:view.game.turn}:{kind:'wait'}},
 onOutcome(){return {kind:'wait'}}
 }`,
    )
  }
  if (name === 'ai-girls-hosted-guess') asset('scripts/activity.js', hook('hosted'))
  if (name === 'multiple-activities') {
    for (const id of ['guess', 'invite', 'weekend']) activity(id, hook(id))
  }
  if (name === 'cross-scene-activity')
    activity(
      'guess',
      hook('guess')
        .replace('1 + Math.floor(Math.random() * 100)', '73')
        .replace(
          'interactions: []',
          "interactions: ['experiment:message','experiment:phone-call','experiment:phone-accept','experiment:phone-decline','experiment:phone-say','experiment:phone-hangup']",
        ),
    )
  if (name === 'scripted-performance') asset('scripts/activity.js', hook('performance'))
  if (name === 'plugin-capabilities-demo') asset('plugins/greetings.js', hook('capability'))
  if (name === 'porch-note') {
    activity('read-note', hook('choice'))
    for (const key of [
      'acceptance',
      'opener.scenario',
      'empty.scenario',
      'creator-layouts/read-note',
      'frontend/activity-pages',
    ] as const)
      json(key, records[key])
    write(
      'frontend/activities/note.html',
      '<!doctype html><main id="letter"><h1 data-activity-title>读便笺</h1><button id="open-note">展开便笺</button><button id="ask">请阿林帮忙</button><button id="leave">先不拆</button></main>',
    )
    write('frontend/activities/note.css', '.can-open {color: green}')
  }
  if (name === 'status-market') {
    asset(
      'scripts/status.js',
      withItemRules(hook('quest'), { take: ['entity:thermos'], give: ['entity:thermos'], drop: ['entity:thermos'] }),
    )
    asset('knowledge.json', JSON.stringify(records.knowledge))
    json('documents', records.documents)
    write('task-reward.md', '你的演示委托已经完成，可以通过“领取委托报酬”操作领取 30。')
  }
  if (name === 'rpg-turn-battle') {
    asset('scripts/status.js', hook('duel-status'))
    activity('battle', hook('turns'))
  }
  if (name === 'rpg-core-demo') {
    asset('scripts/status.js', hook('battle-status'))
    json('battle.config', records['battle.config'])
    activity('battle', '')
    const output = join(root, 'scripts/activities/battle.js')
    execFileSync(process.execPath, ['examples/rpg-core/generate.mjs', join(root, 'battle.config.json'), output])
  }
}
