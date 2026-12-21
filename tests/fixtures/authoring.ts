export const records = {
  acceptance: {
    cases: [
      { id: 'empty', scenario: 'empty.scenario.json', required: ['choices', 'leave'] },
      { id: 'opener', scenario: 'opener.scenario.json', required: ['take', 'open-choice', 'read'] },
    ],
  },
  'opener.scenario': {
    title: '拿刀再拆信',
    steps: [
      {
        id: 'take',
        interact: 'status:take',
        target: 'entity:opener',
        expect: {
          offers: [{ at: 'before', operation: 'status:take', target: 'entity:opener', present: true }],
          resolution: { status: 'accepted', operation: 'status:take' },
        },
      },
      {
        id: 'open-choice',
        activity: 'read-note',
        operation: 'start',
        expect: { offers: [{ at: 'after', operation: 'activity:open-note', target: 'read-note', present: true }] },
      },
      {
        id: 'read',
        activity: 'read-note',
        operation: 'open-note',
        expect: { resolution: { status: 'accepted' }, notStarted: 'read-note' },
      },
    ],
  },
  'empty.scenario': {
    title: '空手读信',
    steps: [
      {
        id: 'choices',
        activity: 'read-note',
        operation: 'start',
        expect: {
          started: 'read-note',
          offers: [
            { at: 'after', operation: 'activity:open-note', target: 'read-note', present: false },
            { at: 'after', operation: 'activity:ask-alin', target: 'read-note', present: true },
          ],
        },
      },
      {
        id: 'leave',
        activity: 'read-note',
        operation: 'leave',
        expect: { notStarted: 'read-note', resolution: { status: 'accepted' } },
      },
    ],
  },
  'creator-layouts/read-note': [
    { id: 'unseal', title: '拆阅便笺' },
    { id: 'open-note', parent: 'unseal' },
    { id: 'ask-alin', parent: 'unseal' },
  ],
  'frontend/activity-pages': {
    'read-note': {
      html: 'activities/note.html',
      css: 'activities/note.css',
      elements: [
        {
          id: 'letter',
          rules: [
            {
              field: { source: 'held', key: 'entity:opener' },
              compare: 'eq',
              value: true,
              effect: { kind: 'class', value: 'can-open' },
            },
          ],
        },
        {
          id: 'open-note',
          operation: 'activity:open-note',
          rules: [
            { field: { source: 'held', key: 'entity:opener' }, compare: 'eq', value: true, effect: { kind: 'show' } },
          ],
        },
        { id: 'ask', operation: 'activity:ask-alin' },
        { id: 'leave', operation: 'activity:leave' },
      ],
    },
  },
  knowledge: {
    maximumCharacters: 1000,
    entries: [
      {
        documentId: 'document:task-reward',
        keywords: [],
        constant: true,
        priority: 10,
        when: {
          type: 'object',
          required: ['self'],
          properties: {
            self: {
              type: 'object',
              required: ['quests'],
              properties: {
                quests: {
                  type: 'object',
                  required: ['market'],
                  properties: {
                    market: { type: 'object', required: ['stage'], properties: { stage: { const: 'done' } } },
                  },
                },
              },
            },
          },
        },
      },
    ],
  },
  documents: {
    schemaVersion: 'worldpack-documents/v2',
    documents: [
      { documentId: 'document:task-reward', contentRef: 'task-reward.md', usage: 'world_context', audience: 'public' },
    ],
  },
  'battle.config': {
    title: '遗迹敌群战',
    playerId: 'character:player',
    outcomeStatus: 'encounter',
    potions: 2,
    reward: { key: 'gold', amount: 45 },
    skills: [
      { id: 'strike', name: '普通攻击', kind: 'damage', scope: 'one', power: 8, mp: 0 },
      { id: 'fire', name: '火球术', kind: 'damage', scope: 'one', power: 16, mp: 3 },
      { id: 'nova', name: '毒雾新星', kind: 'damage', scope: 'all', power: 8, mp: 4, poison: { damage: 4, turns: 2 } },
      { id: 'heal', name: '治疗术', kind: 'heal', scope: 'one', power: 14, mp: 3 },
    ],
    units: [
      {
        id: 'unit:hero',
        name: '冒险者',
        team: 'party',
        characterId: 'character:player',
        hp: 40,
        mp: 8,
        attack: 2,
        defense: 1,
        speed: 30,
        skills: ['strike', 'fire', 'nova', 'heal'],
      },
      {
        id: 'unit:mage',
        name: '澄',
        team: 'party',
        characterId: 'character:companion',
        hp: 30,
        mp: 12,
        attack: 0,
        defense: 1,
        speed: 20,
        skills: ['strike', 'fire', 'heal'],
      },
      {
        id: 'unit:golem',
        name: '遗迹守卫',
        team: 'enemy',
        hp: 50,
        mp: 0,
        attack: 1,
        defense: 2,
        speed: 10,
        skills: ['strike'],
      },
      {
        id: 'unit:drone',
        name: '浮游机',
        team: 'enemy',
        hp: 24,
        mp: 0,
        attack: 0,
        defense: 0,
        speed: 5,
        skills: ['strike'],
      },
    ],
  },
}
export const scenario = {
  title: '搜证、重复与精力耗尽',
  steps: [
    {
      interact: 'investigation:search',
      expect: {
        resolution: { status: 'accepted', operation: 'investigation:search' },
        status: { 'character:player.energy': 1, 'character:player.clues': ['clue:letter'] },
        knows: { 'character:cheng': '翻找' },
        doesNotKnow: { 'character:cheng': 'clue:letter', 'character:aru': ['翻找', 'clue:letter'] },
        panelsContain: ['一封信'],
        contextContains: { 'character:cheng': '翻找' },
        contextExcludes: { 'character:cheng': 'clue:letter' },
      },
      id: 'search',
    },
    {
      interact: 'investigation:search',
      expect: {
        resolution: { status: 'accepted', operation: 'investigation:search' },
        status: { 'character:player.energy': 0, 'character:player.clues': ['clue:letter'] },
      },
      id: 'repeat',
    },
    {
      action: {
        actionType: 'interact',
        parameters: {
          bindingId: 'gameplay',
          definitionRef: { id: 'investigation:search', version: 1 },
          targetRef: { kind: 'location', id: 'location:living-room' },
          arguments: {},
        },
      },
      expect: {
        resolution: { status: 'rejected', code: 'INSUFFICIENT_ENERGY', operation: 'investigation:search' },
        status: { 'character:player.energy': 0, 'character:player.clues': ['clue:letter'] },
      },
      id: 'exhausted',
    },
  ],
}
