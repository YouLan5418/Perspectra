const empty = {type:'object', additionalProperties:false, properties:{}}
const reads = {lookup:'query', timeout:'timeout', echo:'echo'}
const writes = {write:'normal', decline:'decline', uncertain:'ambiguous', crashed:'process-exit', invalid:'invalid-output', unsent:'not-authorized-by-operator'}
const actions = [
  ['lookup','查阅测试笔记','search'], ['timeout','测试只读超时','search'], ['echo','测试凭据回显过滤','search'],
  ['write','写入测试笔记','append'], ['decline','测试明确未执行','append'],
  ['uncertain','测试外部结果未知','append'], ['crashed','测试设备进程退出','append'],
  ['invalid','测试结果格式错误','append'], ['unsent','测试未发送','append'],
]
globalThis.packPlugin = {
  definition: {
    statuses: [{key:'notes-count',label:'测试笔记写入次数',type:'number',owner:'character',bar:true}],
    actions: actions.map(([id,label,method]) => ({id,label,method,capability:'mcp-notes',schema:empty,
      ...(method === 'append' ? {actors:'player'} : {})})),
  },
  initialize(ids) {
    return {public:{},characters:Object.fromEntries(ids.map(id => [id,{'notes-count':0}]))}
  },
  policy(_known, actor, place) {
    return {operations:place.locationId !== 'location:front-room' ? [] :
      actions.filter(([, , method]) => method === 'search' || actor === 'character:player').map(([id]) => id)}
  },
  prepare(_known, _actor, id) {
    return Object.hasOwn(reads,id) ? {query:reads[id]} : {title:writes[id],line:'本次联调只写入临时公共笔记。'}
  },
  resolve(truth, actor, id, _args, _world, _target, data) {
    if (Object.hasOwn(reads,id) && data?.items?.[0])
      return {changes:[],reveals:[],description:'查阅笔记：'+data.items[0].title+'；'+data.items[0].excerpt,audience:'self'}
    if (Object.hasOwn(writes,id) && data?.ok === true)
      return {changes:[{holderId:actor,key:'notes-count',value:truth.characters[actor]['notes-count']+1}],
        reveals:[],description:'已写入测试笔记。',audience:'self'}
    return {rejectReason:'未获得笔记结果。'}
  },
}
