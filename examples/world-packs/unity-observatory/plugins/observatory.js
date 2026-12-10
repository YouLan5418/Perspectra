const empty = { type: 'object', additionalProperties: false, properties: {} }
const player = 'character:player'
const companion = 'character:companion'
const acts = [
  ['align', '对准黄铜反光镜', 'align'],
  ['seal', '扣稳中继', 'seal'],
  ['verify', '核对航标并领取纪念章', 'progress'],
]
globalThis.packPlugin = {
  definition: {
    statuses: [
      { key: 'observatory-verified', label: '已验证的航标活动', type: 'string', owner: 'public', alwaysKnown: true },
      { key: 'observatory-medals', label: '潮灯纪念章', type: 'number', owner: 'public', alwaysKnown: true, bar: true },
    ],
    actions: acts.map(([id, label, method]) => ({
      id, label, schema: empty, capability: 'unity-observatory', method, activities: ['observatory'],
    })),
  },
  initialize(ids) {
    return { public: { 'observatory-verified': '', 'observatory-medals': 0 }, characters: Object.fromEntries(ids.map(id => [id, {}])) }
  },
  policy(view, actor) {
    return { operations: view.public['observatory-medals'] ? [] : actor === player ? ['align', 'verify'] : actor === companion ? ['seal'] : [] }
  },
  prepare(_view, actor, operation, _params, world) {
    if (!world.activityId || actor !== (operation === 'seal' ? companion : player)) throw new Error('不符合航标操作资格。')
    return { activityId: world.activityId }
  },
  resolve(truth, actor, operation, _params, world, _target, result) {
    if (actor !== player || operation !== 'verify' || typeof result?.activityId !== 'string' || !result.activityId)
      return { rejectReason: '外部操作排队不算完成。' }
    if (truth.public['observatory-medals'] || truth.public['observatory-verified'] === result.activityId)
      return { rejectReason: '这次修理已经核对。' }
    if (result?.aligned !== true || result.sealed !== true ||
        typeof result.alignActionId !== 'string' || !result.alignActionId ||
        typeof result.sealActionId !== 'string' || !result.sealActionId ||
        result.alignActionId === result.sealActionId)
      return { rejectReason: '航标还没完成双人核验；须在 Unity 完成调镜和扣稳中继。' }
    return { changes: [{ holderId: null, key: 'observatory-verified', value: result.activityId }],
      reveals: [], description: '双人的操作结果已核实，潮灯正在恢复。', audience: 'scene' }
  },
}
