/** A clock, one reachable item and two auto-start conditions for simulation and stage editing. */
export function kitchen(
  asset: (path: string, data: string) => void,
  write: (path: string, data: string | Buffer) => void,
  json: (key: string, value: unknown) => void,
) {
  const actor = 'character:deepseek'
  asset(
    'autonomy.json',
    JSON.stringify({
      characters: [
        {
          characterId: actor,
          triggers: [{ actionType: 'speak' }],
          everyPlayerTurns: 1,
          opportunities: 1,
          interactions: ['status:cook-simple'],
          locationIds: ['location:living-room', 'location:kitchen', 'location:bedroom'],
          targetIds: ['entity:kitchen-pot'],
        },
      ],
    }),
  )
  asset(
    'scripts/status.js',
    `
 const operations=['cook-simple','brew-shared-tea'].map(id=>({id,label:id==='cook-simple'?'做一锅热乎的黄金蛋炒饭':id,targets:['entity:kitchen-pot'],schema:{type:'object',properties:{},additionalProperties:false}}))
 operations.push({id:'sleep-next-day',label:'睡觉',schema:{type:'object',properties:{},additionalProperties:false}})
 globalThis.statusScript={
 definition:{statuses:[{key:'slot',label:'时段',type:'string',owner:'public',alwaysKnown:true}],operations},
 initialize(ids){return {public:{slot:'深夜'},characters:Object.fromEntries(ids.map(id=>[id,{}]))}},
 policy(known,actor,place){
 const ids=operations.map(o=>o.id)
 return {operations:ids,targets:Object.fromEntries(ids.slice(0,2).map(id=>[id,place.items.map(i=>i.entityId)]))}
 },
 resolve(){return {changes:[],reveals:[],description:'完成'}}
 }`,
  )
  for (const key of ['prologue', 'midnight-fridge']) {
    const intro = key === 'prologue'
    asset(
      'scripts/activities/' + key + '.js',
      `
 globalThis.activityScript={
 definition:{title:'${key}',npcIds:['character:deepseek'],operations:[{id:'next',label:'继续',requiresTurn:true,schema:{type:'object',properties:{},additionalProperties:false}}]},
 autoStart(truth, world, previous) {
 return {when:[['首次',previous===null],${intro ? '' : "['时段是深夜',truth.public.slot==='深夜'],['玩家在厨房',world.locationId==='location:kitchen'],['同伴在厨房',world.characterIds.includes('character:deepseek')]"}],notice:'${key}'}
 },
 initialize({playerId,npcIds}){return {active:true,phase:'start',turn:playerId,round:1,public:{},private:{[playerId]:{},[npcIds[0]]:{}},internal:{}}},
 policy(){return {speech:'free',speechChoices:[],narration:false,move:false,interactions:[],operations:['next']}},
 resolve(state){return {game:{...state.game,active:false,turn:null},description:'结束',audience:'participants'}},
 schedule(){return {kind:'wait'}},onOutcome(){return {kind:'wait'}}
 }`,
    )
  }
  json('role-presets', { characters: { 'character:gpt': { prompt: 'test' } } })
  json('frontend/stage', { characters: { 'character:claude': {} } })
  write(
    'frontend/portraits/claude.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYRkAAAAASUVORK5CYII=',
      'base64',
    ),
  )
}
