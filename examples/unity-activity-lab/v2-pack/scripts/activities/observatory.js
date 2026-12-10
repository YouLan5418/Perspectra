const opening = '航标等待修复。校准铜镜后，让暮宁锁定中继。确认两项操作后航标会自动恢复。'
const player = 'character:player'
const companion = 'character:companion'
globalThis.activityScript = {
  definition: { title: '修复雾港航标', npcIds: [companion], readsScene: true,
    opening, operations: [], points: ['beacon-restored'] },
  canStart(world) { return world.locationId === 'location:observatory' && world.characterIds.includes(companion) },
  initialize({ playerId }) {
    return { active: true, phase: 'repair', turn: playerId, round: 1,
      public: { statusText: opening }, private: { [playerId]: {}, [companion]: {} }, internal: {} }
  },
  policy() {
    return { speech: 'free', speechChoices: [], narration: true, move: false,
      interactions: ['status:observatory-align','status:observatory-seal'], operations: [] }
  },
  resolve(state, actor, operation, data, world, truth) {
    if (operation !== 'receipt:beacon-restored' || actor !== companion || data.activityId !== state.id ||
        state.game.phase !== 'repair' || world.activityRevision !== state.revision ||
        world.originalActivityRevision !== data.originalActivityRevision || world.revisionChanged !== data.revisionChanged ||
        truth?.public?.['observatory-verified'] !== state.id || truth.public['observatory-medals'])
      return { rejectReason: '尚不能结算这场航标活动' }
    const description = '航标恢复，获得一枚铜制纪念章。'
    return {
      game: { ...state.game, active: false, phase: 'ended', turn: null, public: { statusText: description } },
      description, audience: 'participants', points: [{ id: 'beacon-restored' }],
      status: { changes: [{ holderId: null, key: 'observatory-medals', value: 1 }], reveals: [] },
    }
  },
  onPublished(state, actor, expression) {
    if (actor === companion && state.game.turn === companion) return { ...state.game, turn: player }
    if (actor !== player) return null
    const text = (expression.segments ?? [{ text: expression.text }]).map(segment => segment.text ?? '').join('')
    if (!text.includes('扣稳中继') && !text.includes('锁定中继')) return null
    return { ...state.game, turn: companion }
  },
  schedule(state) { return state.game.turn === companion ? { kind: 'activate', characterId: companion } : { kind: 'wait' } },
  onOutcome() { return { kind: 'wait' } },
}
