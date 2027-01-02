// 灯下勘查。与 investigation.cjs 一同使用，复制到 scripts/activities/field-study.js 并启用 pack-scripts。
// 搜查由原操作扣除精力、发放私人线索。勘查簿只公开记录次数。
globalThis.activityScript = {
  definition: {
    title: '灯下勘查',
    opening: '澄把台灯移到桌边，翻开一册空白的勘查簿。',
    npcIds: ['character:cheng'],
    operations: [
      {
        id: 'pass-book',
        label: '把勘查簿交给澄',
        requiresTurn: true,
        schema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        id: 'reclaim-book',
        label: '收回勘查簿',
        requiresTurn: false,
        schema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        id: 'leave',
        label: '合上勘查簿',
        requiresTurn: true,
        schema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
    bindings: [
      {
        id: 'record',
        operation: { id: 'investigation:search', version: 1 },
        mode: 'bind',
        requiresTurn: true,
        phases: ['searching'],
      },
    ],
  },
  initialize({ playerId, npcIds }) {
    return {
      active: true,
      phase: 'searching',
      turn: playerId,
      round: 1,
      public: { records: 0, statusText: '勘查簿上还没有记录。' },
      private: Object.fromEntries([playerId, ...npcIds].map(id => [id, {}])),
      internal: {},
    }
  },
  policy(view, actorId) {
    return {
      speech: 'free',
      speechChoices: [],
      narration: true,
      move: false,
      interactions: [],
      operations: actorId === 'character:cheng' ? ['record']
        : view.game.turn === 'character:cheng' ? ['reclaim-book'] : ['record', 'pass-book', 'leave'],
    }
  },
  settle({ state, actorId, bindingId, operation, targetRef, parameters, outcome }) {
    if (bindingId !== 'record' || operation.id !== 'investigation:search' || targetRef.kind !== 'location' ||
      Object.keys(parameters).length || !outcome.clue)
      return { status: 'rejected', rejection: { code: 'NO_FINDING', message: '这次没有可登记的发现。' } }
    const records = state.game.public.records + 1
    return {
      status: 'accepted',
      game: {
        ...state.game,
        round: state.game.round + 1,
        turn: state.participants[0],
        public: { records, statusText: '已登记 ' + records + ' 次勘查。' },
        private: { ...state.game.private, [actorId]: { lastRoom: targetRef.id } },
      },
      description: '澄在勘查簿上记下一笔。',
    }
  },
  resolve(state, actorId, operation) {
    if (operation === 'reclaim-book' && actorId === state.participants[0] && state.game.turn === 'character:cheng')
      return {
        game: { ...state.game, turn: actorId },
        description: '你收回了勘查簿。', audience: 'participants',
      }
    if (operation === 'pass-book' && actorId === state.participants[0])
      return {
        game: { ...state.game, turn: 'character:cheng' },
        description: '你把勘查簿交给澄。', audience: 'participants',
      }
    if (operation !== 'leave') return { rejectReason: '请从勘查簿选择操作。' }
    return {
      game: { ...state.game, active: false, phase: 'closed', turn: null, round: state.game.round + 1 },
      description: '合上勘查簿，澄关了台灯。',
      audience: 'participants',
    }
  },
  schedule(state) {
    return state.game.active && state.game.turn === 'character:cheng'
      ? { kind: 'activate', characterId: 'character:cheng' }
      : { kind: 'wait' }
  },
  onOutcome() { return { kind: 'wait' } },
}
