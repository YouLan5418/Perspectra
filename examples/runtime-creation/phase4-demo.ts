
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { on, once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocket } from 'ws'
import type { CapabilityListing } from '@perspectra/sdk'
import { CarrierDevices } from '../../apps/host/src/runtime/carrier-capabilities.ts'
import { startCarrierGateway } from '../../apps/host/src/runtime/carrier-gateway.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { startDirectorReview } from '../../apps/host/src/runtime/director-review.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import type { DirectorAssetInput } from '../../apps/host/src/runtime/director-assets.ts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { startStubModel } from '../../tests/support/stub-model.ts'
import { greenhouseLocation, greenhouseNpc } from './greenhouse.ts'
import { greenhousePhase3Batch, makeGreenhousePhase3Pack } from './greenhouse-festival.ts'

export const portraitId = 'garden-portrait'
export const missingId = 'garden-missing'
export const approveLabel = '核验园艺立绘'
const empty = {type:'object',properties:{},additionalProperties:false}
export const device:CapabilityListing={id:'director-artwork',version:'1.0.0',methods:{
  verify:{effect:'external',arguments:empty,result:empty,timeoutMs:4_000},
}}
export const identity=device.id+'@'+device.version

/** Entirely synthetic pixel fixture. The host itself never accepts raw bytes from the device. */
function cannedPng() {
  const w=64,h=64,head=Buffer.alloc(13)
  head.writeUInt32BE(w);head.writeUInt32BE(h,4);head[8]=8;head[9]=6
  const pixels=Buffer.alloc((1+w*4)*h)
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const p=y*(1+w*4)+1+x*4
    const face=(x-32)**2+(y-25)**2<160
    const clothes=(x-32)**2+((y-54)*.9)**2<410
    const plant=x>44&&y>39&&((x-y+6)**2<6||(x+y-112)**2<10)
    pixels.set(plant?[237,212,159,255]:face?[250,223,175,255]:clothes?[55,90,86,255]:[107,145,123,255],p)
  }
  const chunk=(id:string,payload:Buffer)=>{
    const prefix=Buffer.alloc(8);prefix.writeUInt32BE(payload.length);prefix.write(id,4,'ascii')
    const tail=Buffer.alloc(4);tail.writeUInt32BE(crc32(Buffer.concat([prefix.subarray(4),payload])))
    return Buffer.concat([prefix,payload,tail])
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))])
}
const png=cannedPng()
export const portraitDigest=createHash('sha256').update(png).digest('hex')
export function approvedPortrait():readonly DirectorAssetInput[] {
  return [{id:portraitId,png:Buffer.from(png)}]
}

export function makeAssetPack(pack:string){
  makeGreenhousePhase3Pack(pack)
  const read=(path:string)=>JSON.parse(readFileSync(join(pack,path),'utf8'))
  const save=(path:string,value:unknown)=>writeFileSync(join(pack,path),JSON.stringify(value,null,2)+'\n','utf8')
  const source=read('worldpack.source.json')
  source.assetFiles.push('plugins.json','plugins/artwork.js')
  save('worldpack.source.json',source)
  save('director.json',{...read('director.json'),portraitBindings:[{
    id:portraitId,characterId:greenhouseNpc,capabilityId:device.id,version:device.version,
    method:'verify',operation:'artwork-verify',sha256:portraitDigest,
  }]})
  mkdirSync(join(pack,'plugins'))
  save('plugins.json',{modules:[{id:'artwork',entry:'plugins/artwork.js',characters:['character:player'],
    capabilities:[{id:device.id,version:device.version,config:{},required:false,asyncReceipts:[
      {method:'verify',onReceipt:true,dataSchema:{type:'object',properties:{assetId:{type:'string',enum:[portraitId,missingId]}},
        required:['assetId'],additionalProperties:false}},
    ]}],
  }]})
  writeFileSync(join(pack,'plugins','artwork.js'),[
    'globalThis.packPlugin = {',
    '  definition: '+JSON.stringify({statuses:[],actions:[{id:'verify',method:'verify',capability:device.id,
      label:approveLabel,schema:empty}]})+',',
    '  initialize(){return {public:{},characters:{}}},',
    '  policy(_known,actor,place){return {operations:actor==="character:player"&&place.locationId==='+
      JSON.stringify(greenhouseLocation)+'?["verify"]:[]}},',
    '  prepare(){return {}},',
    '  resolve(){return {changes:[],reveals:[],audience:"self",description:"本地素材确认已请求。"}},',
    '  onReceipt(){return null}',
    '}',
  ].join('\n'),'utf8')
}

export async function assetLab(){
  const root=mkdtempSync(join(tmpdir(),'perspectra-director4-')),packPath=join(root,'pack')
  const model=await startStubModel()
  model.decide=()=>({decision:'abstain'})
  const devices=new CarrierDevices([device])
  const services=await loadHostPlugins([],{}, {},{builtinCapabilityProviders:devices.providers()})
  const cleanup=[()=>model.close(),()=>services.close()]
  makeAssetPack(packPath)
  async function open(name='save',installed=true,assets:readonly DirectorAssetInput[]=approvedPortrait(),storyNodes=false){
    const runtime=await WorldHostRuntime.create({packPath,dataDirectory:join(root,name),models:model.models,
      runtimeCreation:true,storyNodes,directorAssets:assets,...(installed?{capabilities:services.capabilities}:{})})
    cleanup.push(()=>runtime.close())
    const frontend=new FrontendActions(runtime)
    const token=randomBytes(32).toString('hex'),ownerToken=randomBytes(32).toString('hex')
    const player=createHostServer(runtime,token,undefined,undefined,{frontendActions:frontend})
    const playerOrigin='http://127.0.0.1:'+(await listenOnSafePort(player))
    cleanup.push(()=>{player.closeAllConnections();return new Promise<void>(done=>player.close(()=>done()))})
    const review=await startDirectorReview(ownerToken,runtime)
    cleanup.push(()=>review.close())
    return {runtime,frontend,token,ownerToken,playerOrigin,review}
  }
  async function carrier(opened:Awaited<ReturnType<typeof open>>, selected?:()=>typeof opened.runtime){
    const token=randomBytes(32).toString('hex')
    const grant=await startCarrierGateway({token,permissions:['view','capabilities'],capabilities:[device]},()=>{
      const engine=selected?.()??opened.runtime
      return {...engine.address,playerId:engine.playerId,worldVersion:engine.worldVersion,
        generation:engine.presentationGeneration,available:engine.carrierAvailable}
    },opened.frontend,devices)
    cleanup.push(()=>grant.close())
    return {grant,token}
  }
  return {root,open,carrier,async close(){
    try{for(const clean of cleanup.reverse())await clean()}finally{rmSync(root,{recursive:true,force:true,maxRetries:6})}
  }}
}

async function* connection(origin:Awaited<ReturnType<Awaited<ReturnType<typeof assetLab>>['carrier']>>,signal:AbortSignal){
  const {grant,token}=origin
  const socket=new WebSocket('ws://127.0.0.1:'+grant.port+'/carrier/v1',{
    handshakeTimeout:4000,headers:{Authorization:'Bearer '+token,'X-Perspectra-Instance':grant.instanceId},
  })
  const closed=()=>socket.terminate()
  signal.addEventListener('abort',closed,{once:true})
  socket.on('error',()=>{})
  try{
    const send=(data:object)=>{if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(data))}
    await once(socket,'open',{signal})
    send({type:'session.hello',protocolVersion:1,instanceId:grant.instanceId,worldId:grant.worldId,
      branchId:grant.branchId,playerId:grant.playerId,capabilities:[identity],client:{name:'fixture-artwork',version:'1'}})
    // Only a single request at a time is relevant to this public demo.
    for await (const [raw] of on(socket,'message',{signal,close:['close']})) {
      const value=JSON.parse(String(raw))
      if(value.type==='capability.invoke')yield {value, send}
    }
  }finally{signal.removeEventListener('abort',closed);socket.terminate()}
}

async function fixtureDevice(
  gateway:Awaited<ReturnType<Awaited<ReturnType<typeof assetLab>>['carrier']>>,
  runtime:WorldHostRuntime,
  signal:AbortSignal,
){
  while(!signal.aborted){
    try{
      for await(const {value,send} of connection(gateway,signal)){
        const scope={capabilityId:value.capabilityId,version:value.version,deviceScope:value.deviceScope}
        send({type:'capability.result',id:value.id,...scope,completion:'queued',data:{}})
        // Real world ledger proves the requester was accepted. This static test accessory does not run physical work.
        for(let attempt=0;attempt<40&&!signal.aborted;attempt++){
          await sleep(75,undefined,{signal})
          const recorded=runtime.externalActionLedger().find(row=>row.actionId===value.actionId)
          if(recorded?.dispatch==='queued'){
            const terminal=Object.freeze({actionId:recorded.actionId,outcome:'applied',data:Object.freeze({assetId:portraitId})})
            for(let delivery=0;delivery<8&&!signal.aborted;delivery++){
              await sleep(delivery===0?500:250,undefined,{signal})
              const current=runtime.externalActionLedger().find(row=>row.actionId===terminal.actionId)
              if(current?.dispatch!=='queued')break
              // Only re-deliver the immutable terminal while Host may be busy. Never re-invoke.
              send({type:'capability.receipt',id:randomUUID(),...scope,receipt:terminal})
            }
            break
          }
        }
      }
    }catch{if(signal.aborted)return}
    await sleep(350,undefined,{signal}).catch(()=>{})
  }
}

if(process.argv.includes('--phase4-demo')){
  const chrome=process.argv[process.argv.indexOf('--phase4-demo')+1]
  if(!chrome)throw new TypeError('请给出本机 Chrome 可执行文件路径')
  const lab=await assetLab(), controller=new AbortController()
  let accessory:Promise<void>|undefined
  try{
    const current=await lab.open()
    const draft=current.runtime.director.prepare(greenhousePhase3Batch)
    current.runtime.director.propose(draft.ticket!)
    accessory=fixtureDevice(await lab.carrier(current),current.runtime,controller.signal)
    const interrupt=()=>controller.abort()
    process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt)
    const session=spawn(resolve(chrome),['--no-first-run','--disable-background-networking',
      '--user-data-dir='+join(lab.root,'chrome'),
      current.review.origin+'/#owner='+current.ownerToken,current.playerOrigin+'/#token='+current.token],{stdio:'ignore'})
    try{
      console.log('已打开隔离本机试玩：先确认夏日祭，前往旧温室，点击「核验园艺立绘」。')
      await Promise.race([once(session,'exit'),new Promise<void>(done=>controller.signal.addEventListener('abort',()=>done(),{once:true}))])
    }finally{
      if(session.exitCode===null&&session.signalCode===null)session.kill()
      process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt)
    }
  }finally{controller.abort();await accessory;await lab.close()}
}
