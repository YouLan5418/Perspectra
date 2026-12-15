// Trusted script in the opt-in campus only. A spoken "yes" has no effect on the address book.
globalThis.activityScript = {
  definition: {
    title: '交换联系方式',
    participants: { mode: 'player-select', min: 1, max: 1 },
    operations: [
      {
        id: 'respond',
        label: '回应交换联系方式的邀请',
        requiresTurn: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['choice'],
          properties: { choice: { type: 'string', enum: ['同意', '拒绝'] } },
        },
      },
      {
        id: 'cancel',
        label: '撤回交换邀请',
        requiresTurn: false,
        schema: { type: 'object', additionalProperties: false, properties: {} },
      },
    ],
  },
  initialize({ playerId, npcIds }) {
    return {
      active: true,
      phase: 'invited',
      turn: npcIds[0],
      round: 1,
      public: { statusText: '玩家提出交换联系方式，等待对方决定。双方同意后才能异地通信。' },
      private: { [playerId]: {}, [npcIds[0]]: {} },
      internal: {},
    }
  },
  policy(view, actorId) {
    return {
      speech: 'free',
      speechChoices: [],
      narration: false,
      move: false,
      interactions: [],
      operations: [actorId === view.participants[0] ? 'cancel' : 'respond'],
    }
  },
  resolve(state, actorId, operation, parameters, _world, truth) {
    const [player, partner] = state.participants
    const cancelled = operation === 'cancel' && actorId === player
    if (state.game.phase !== 'invited' || (!cancelled && (operation !== 'respond' || actorId !== partner)))
      return { rejectReason: '当前不能回应这次邀请。' }
    const accepted = !cancelled && parameters.choice === '同意'
    const description = cancelled ? '已撤回邀请。' : accepted ? '双方交换了联系方式。' : '对方婉拒了这次交换。'
    const game = {
      ...state.game,
      active: false,
      turn: null,
      round: 2,
      phase: cancelled ? 'cancelled' : accepted ? 'accepted' : 'declined',
      public: { statusText: description },
    }
    const result = { game, description, audience: 'participants' }
    if (!accepted) return result
    const key = 'campus-contacts'
    const changes = []
    for (const [holderId, other] of [
      [player, partner],
      [partner, player],
    ]) {
      const current = truth.characters[holderId][key]
      if (!current.includes(other)) changes.push({ holderId, key, value: [...current, other] })
    }
    if (changes.length)
      result.status = {
        changes,
        reveals: changes.map(({ holderId }) => ({ holderId, observerId: holderId, key })),
      }
    return result
  },
  schedule(view) {
    return view.game.active ? { kind: 'activate', characterId: view.game.turn } : { kind: 'wait' }
  },
  onOutcome() {
    return { kind: 'wait' }
  },
}
