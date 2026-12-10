const player = 'character:player'
const companion = 'character:companion'
const empty = { type: 'object', additionalProperties: false, properties: {} }
globalThis.packPlugin = {
  definition: {
    statuses: [
      { key: 'observatory-verified', label: '已验证的航标活动', type: 'string', owner: 'public', alwaysKnown: true },
      { key: 'observatory-medals', label: '铜制纪念章', type: 'number', owner: 'public', alwaysKnown: true, bar: true },
    ],
    actions: [
      ['align', '校准黄铜反光镜'],
      ['seal', '锁定中继'],
    ].map(([method, label]) => ({ id: method, label, schema: empty, capability: 'unity-observatory', method, activities: ['observatory'] })),
  },
  initialize(ids) {
    return { public: { 'observatory-verified': '', 'observatory-medals': 0 }, characters: Object.fromEntries(ids.map(id => [id, {}])) }
  },
  policy(view, actor) {
    return { operations: view.public['observatory-medals'] ? [] : actor === player ? ['align'] : actor === companion ? ['seal'] : [] }
  },
  prepare(_view, actor, operation, _params, world) {
    if (!world.activityId || actor !== (operation === 'seal' ? companion : player)) throw new Error('不符合合作资格')
    return { activityId: world.activityId }
  },
  resolve() { return { rejectReason: '必须等外部权威完整回报' } },
  onReceipt(truth, actor, operation, receipt, world) {
    if (receipt.outcome === 'not-executed' || world.activityId === undefined) return null
    const data = receipt.data
    if (actor !== companion || operation !== 'seal' || !data?.activityId || data.activityId !== world.activityId ||
        data.aligned !== true || data.sealed !== true || data.alignActionId === data.sealActionId ||
        data.sealActionId !== receipt.actionId || truth.public['observatory-medals'] ||
        truth.public['observatory-verified'] === data.activityId)
      throw new TypeError('航标终态与当前活动不符')
    return {
      status: {
        changes: [{ holderId: null, key: 'observatory-verified', value: data.activityId }],
        reveals: [], description: '已核对两项操作的外部终态。', audience: 'self',
      },
      activity: { point: 'beacon-restored', data: {
        activityId: data.activityId,
        originalActivityRevision: world.originalActivityRevision,
        revisionChanged: world.revisionChanged,
      } },
    }
  },
}
