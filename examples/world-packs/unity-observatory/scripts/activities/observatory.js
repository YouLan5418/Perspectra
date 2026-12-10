const opening = '雨线横扫海面。暮宁让你对准黄铜镜，她会扣稳中继。请在 Unity 确认每一步，最后回这里核对航标。'
const player = 'character:player'
const companion = 'character:companion'
globalThis.activityScript = {
  definition: { title: '修复潮灯航标', npcIds: [companion], readsScene: true, opening, operations: [], steps: ['settle'] },
  canStart(world) { return world.locationId === 'location:observatory' && world.characterIds.includes(companion) },
  initialize({ playerId }) {
    return { active: true, phase: 'repair', turn: playerId, round: 1,
      public: { statusText: opening }, private: { [playerId]: {}, [companion]: {} }, internal: {} }
  },
  policy() {
    return { speech: 'free', speechChoices: [], narration: true, move: false,
      interactions: ['status:observatory-align','status:observatory-seal','status:observatory-verify'], operations: [] }
  },
  resolve() { return { rejectReason: '没有这样的航标操作。' } },
  onPublished(state, actor, expression) {
    if (actor === companion && state.game.turn === companion) return { ...state.game, turn: player }
    if (actor !== player) return null
    const text = (expression.segments ?? [{ text: expression.text }]).map(segment => segment.text ?? '').join('')
    if (!text.includes('扣稳中继')) return null
    return { ...state.game, turn: companion }
  },
  schedule(state) {
    return state.game.turn === companion ? { kind: 'activate', characterId: companion } : { kind: 'wait' }
  },
  onOutcome() { return { kind: 'wait' } },
  advance(state, _world, truth) {
    if (truth?.public?.['observatory-verified'] !== state.id || truth.public['observatory-medals']) return null
    const description = '潮灯亮回海面。你和暮宁共同修复了航标，获得一枚潮灯纪念章。'
    return { step: 'settle', result: {
      game: { ...state.game, active: false, phase: 'ended', turn: null,
        public: { statusText: description } },
      description, audience: 'participants',
      status: { changes: [{ holderId: null, key: 'observatory-medals', value: 1 }], reveals: [] },
    } }
  },
}
