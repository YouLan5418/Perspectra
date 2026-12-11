
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DirectorBatch } from '../../apps/host/src/runtime/runtime-director-batch.ts'
import type { DirectorStoryBinding } from '../../apps/host/src/runtime/runtime-director-templates.ts'
import { greenhouseKeyItem, greenhouseLocation, greenhouseNpc, greenhousePhase2Batch, makeGreenhousePhase1Pack } from './greenhouse.ts'

export const seedTag='entity:festival-seed-tag'
export const openingLine='学姐摊开值班簿：“后室的水阀钥匙上刻着一片银叶。记下刻纹，交完委托后就能在前室换一枚种子牌。”'
export const front='location:front-room'
export const companion='character:companion'
const bindings = [
  { id:'greenhouse-opening-record',template:'scripted-scene/v1',locationId:greenhouseLocation,characterId:greenhouseNpc,
    completedFlag:'festival-read', requires:[], text:openingLine, audience:'participants' },
  { id:'greenhouse-key-witnessed',template:'clue-investigation/v1',locationId:greenhouseLocation,characterId:greenhouseNpc,
    completedFlag:'festival-verified', requires:['greenhouse-opening-record'],itemId:greenhouseKeyItem,
    text:'你和学姐核对了实际在背包里的水阀钥匙，确认柄端有银叶刻纹。',audience:'participants' },
  { id:'greenhouse-seed-exchange',template:'exchange-shop/v1',locationId:front,characterId:companion,
    completedFlag:'festival-traded', requires:['greenhouse-key-witnessed','greenhouse-water-restored'],
    inputItemId:greenhouseKeyItem,outputItemId:seedTag,
    text:'你把水阀钥匙交回前室工作台，从陈列台取走种子牌。',audience:'self' },
  { id:'greenhouse-festival-award',template:'status-milestone/v1',locationId:greenhouseLocation,characterId:greenhouseNpc,
    completedFlag:'festival-earned', requires:['greenhouse-seed-exchange'],itemId:seedTag,rewardKey:'festival-badges',reward:1,
    text:'学姐核对种子牌和兑换记录，发放一枚夏日祭徽章。',audience:'self' },
] satisfies DirectorStoryBinding[]

function activity(index:number,key:string,title:string,after:string[]) {
  const binding=bindings[index]!
  return {kind:'instantiate-activity' as const,key,title,template:binding.template,
    characterId:binding.characterId,locationId:binding.locationId,resultPoint:binding.id,after}
}

export const scenes = [
  activity(0,'opening-record','园艺值班簿',[]),
  activity(1,'key-witness','物证登记',['director-opening-record']),
  activity(2,'seed-exchange','前室兑换',['director-key-witness','director-greenhouse-quest']),
  activity(3,'festival-award','温室里程碑',['director-seed-exchange']),
]
const original=greenhousePhase2Batch.operations
export const greenhousePhase3Batch:DirectorBatch = {
  version:2,id:'greenhouse-festival-phase3',
  operations:[...original.slice(0,3),scenes[0]!,scenes[1]!,original[3]!,scenes[2]!,scenes[3]!],
}

/** The inventory, private role defaults and all rules are base pack data, not generated scripts. */
export function makeGreenhousePhase3Pack(pack:string,flagsFixture=false) {
  makeGreenhousePhase1Pack(pack,true)
  const json=(file:string,value:unknown)=>writeFileSync(join(pack,file),JSON.stringify(value,null,2)+'\n','utf8')
  const read=(file:string)=>JSON.parse(readFileSync(join(pack,file),'utf8'))
  const entities=read('entities.json')
  entities.entities.push({entityId:seedTag,kind:'token',name:'种子牌',locationId:front})
  json('entities.json',entities)
  json('director.json',{...read('director.json'),storyBindings:bindings})
  const status=join(pack,'scripts','status.js')
  const labels=['值班簿已阅读','银叶物证已登记','种子牌已兑换','夏日祭已获奖']
  const statuses=[...bindings.map(({completedFlag:key},i)=>({
    key, label:labels[i],owner:'public',type:'boolean',alwaysKnown:true,bar:true,
  })),{key:'festival-badges',label:'夏日祭徽章',owner:'public',type:'number',alwaysKnown:true,bar:true}]
  const defaults=Object.fromEntries([...bindings.map(row=>[row.completedFlag,false]),['festival-badges',0]])
  writeFileSync(status,readFileSync(status,'utf8')+'\n'+[
    'const base = globalThis.statusScript;',
    'base.definition.statuses.push(...'+JSON.stringify(statuses)+');',
    'const initialize = base.initialize;',
    'base.initialize = (ids) => { const initial = initialize(ids); Object.assign(initial.public,'+JSON.stringify(defaults)+'); return initial; };',
    ...(flagsFixture?[
      'base.definition.operations.push({id:"author-flag",label:"测试作者旗标",actors:"player",schema:{type:"object",properties:{key:{enum:["festival-read","festival-earned"]},value:{type:"boolean"}},required:["key","value"],additionalProperties:false}});',
      'const policy = base.policy, resolve = base.resolve;',
      'base.policy = (...args) => {const result=policy(...args); if(args[1]==="character:player")result.operations.push("author-flag");return result;};',
      'base.resolve = (truth,actor,op,args,...rest) => op==="author-flag" ? {changes:[{holderId:null,key:args.key,value:args.value}],reveals:[],audience:"self",description:"更正了公告旗标。"} : resolve(truth,actor,op,args,...rest);',
    ]:[]),
  ].join('\n')+'\n','utf8')
}
