import { it, expect } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { configCandidates, type ConfigRecords, type ConfigField } from '@perspectra/world-pack/editor-config'
import ConfigFieldEditor from './ConfigFieldEditor.vue'
import ScenarioArguments from './ScenarioArguments.vue'
import ModeConfigFields from './ModeConfigFields.vue'
import { fieldRequired, newField, pluginFormSupported, pluginFormProblem } from './config-form.ts'

const records = {
  characters: [],
  player: '',
  locations: [],
  items: [],
  states: [
    { id: 'heat', name: '水温', ref: { scope: 'world', key: 'heat' }, type: 'number', owner: 'status' },
    { id: 'wet', name: '潮湿', ref: { scope: 'character', key: 'wet' }, type: 'boolean', owner: 'climate' },
  ],
  operations: [{ id: 'climate:dry', name: '烘干' }],
  hints: [
    { path: ['rows', '*', 'listen'], reference: 'state' },
    { path: ['operation'], reference: 'operation' },
  ],
} as ConfigRecords
const spec = {
  type: 'object',
  properties: {
    label: { type: 'string', title: '挂牌', minLength: 1, maxLength: 10 },
    amount: { type: 'integer', title: '份数', default: 2, minimum: 1, maximum: 12 },
    rows: {
      type: 'array',
      items: { type: 'object', properties: { listen: { type: 'string' } }, required: ['listen'] },
    },
    operation: { type: 'string' },
  },
  dependencies: { label: ['amount'] },
} as ConfigField
const display = (initial: string, config: object, data: ConfigRecords = records) =>
  renderToString(createSSRApp(ModeConfigFields, { mode: 'plugin', schema: spec, records: data, config, initial }))

it('uses the same typed state and operation identities in nested controls and CLI candidates', async () => {
  expect(configCandidates('plugin', {}, records, ['rows', '0', 'listen'])?.map(row => row.id)).toEqual(['heat', 'wet'])
  expect(configCandidates('plugin', {}, records, ['operation'])).toEqual(records.operations)
  const html = await display('rows', { rows: [{ listen: 'stale' }] })
  expect(html).toContain('水温')
  expect(html).toContain('character.wet')
  expect(html).toContain('stale · 引用待核对')
  expect(await display('operation', { operation: 'climate:dry' })).toContain('烘干')
})
it('narrows suggestions using the current typed import and retains manual input for changed generators', async () => {
  const config = { rows: [{ listen: 'wet' }] }
  const linked = {
    ...records,
    stateInputs: [
      {
        path: '/rows/0/listen',
        reference: {
          moduleId: 'weather',
          scope: 'world',
          key: 'heat',
          version: 1,
          type: 'number',
          access: 'read',
        } as const,
        candidates: ['heat'],
      },
    ],
  }
  expect(configCandidates('plugin', config, linked, ['rows', '0', 'listen'])?.map(o => o.id)).toEqual(['heat'])
  const html = await display('rows', config, linked)
  expect(html).toContain('wet · 引用待核对')
  expect(html).toContain('手动填写')
  expect(config.rows[0]!.listen).toBe('wet')
})

it('uses schema property dependencies by presence, shows bounds and default, without applying anything on read', async () => {
  const config = { label: '', extra: { kept: true } }
  expect(pluginFormSupported(spec, config)).toBe(true)
  expect(fieldRequired(spec, config, 'amount')).toBe(true)
  expect(fieldRequired(spec, {}, 'amount')).toBe(false)
  const html = await display('amount', config)
  expect(html).toContain('份数 · 必填')
  expect(html).toContain('默认值 2')
  expect(html).toContain('最小值 1')
  expect(html).toContain('最大值 12')
  expect(html).toContain('挂牌')
  expect(config).toEqual({ label: '', extra: { kept: true } })
  expect(newField(spec.properties!.amount!)).toBe(2)
  expect(pluginFormSupported({ ...spec, dependencies: { label: { oneOf: [] } } })).toBe(false)
})
it('associates an exact compiler issue with a nested field, without conflating neighbouring paths', async () => {
  const html = await display('rows', { rows: [{ listen: 'heat' }] }, {
    ...records,
    issues: [
      { path: '/rows/0/listen', message: '使用了不可读状态' },
      { path: '/rows/1/listen', message: '另一行' },
    ],
  } as ConfigRecords)
  expect(html).toContain('aria-invalid="true"')
  expect(html).toContain('aria-describedby=')
  expect(html).toContain('使用了不可读状态')
  expect(html).not.toContain('另一行')
})

it('keeps a manual path for open lists when hints are empty or exhausted and never restores a used enum value', async () => {
  const list = (values: string[], states: ConfigRecords['states'], allowed?: string[]) => {
    const schema = {
      type: 'object',
      properties: {
        keys: {
          type: 'array',
          title: '监测',
          uniqueItems: true,
          items: { type: 'string', ...(allowed ? { enum: allowed } : {}) },
        },
      },
    }
    return renderToString(
      createSSRApp(ModeConfigFields, {
        mode: 'plugin',
        schema,
        config: { keys: values },
        records: { ...records, states, hints: [{ path: ['keys', '*'], reference: 'state' }] },
      }),
    )
  }
  expect(await list([], [])).not.toMatch(/disabled[^>]*>\s*添加监测/)
  expect(await list(['heat'], records.states!.slice(0, 1))).toContain('手动添加')
  const closed = await list(['heat', 'wet'], records.states, ['heat', 'wet', 'unlisted'])
  expect(closed).toContain('<option value="unlisted"')
  expect(closed).not.toContain('<option value="wet"')
  expect(closed).not.toMatch(/disabled[^>]*>\s*添加监测/)
  expect(await list(['heat', 'wet'], records.states, ['heat', 'wet'])).toMatch(/disabled[^>]*>\s*添加监测/)
})

it('identifies the specific unsupported schema or mismatched input and preserves raw values', () => {
  const shape = {
    type: 'object',
    properties: {
      'entry/name': { type: 'array', items: { type: 'object', properties: { '~key': { type: 'boolean' } } } },
    },
  }
  const draft = { 'entry/name': [{ '~key': true }, { '~key': 'yes' }] }
  expect(pluginFormProblem(shape, draft)).toContain('/entry~1name/1/~0key')
  expect(draft['entry/name'][1]).toEqual({ '~key': 'yes' })
  const mixed = { type: 'object', properties: { nested: { oneOf: [{ type: 'boolean' }, { type: 'string' }] } } }
  expect(pluginFormProblem(mixed)).toMatch(/\/nested.*oneOf/)
  expect(pluginFormSupported(mixed)).toBe(false)
  expect(pluginFormProblem(spec, { label: '原样', other: { nested: true } })).toBeUndefined()
})
it('preserves multiline input and leaves Unicode length validation to the host', async () => {
  const html = await display('label', { label: '甲\n乙' })
  expect(html).toContain('<textarea')
  expect(html).toContain('甲\n乙</textarea>')
  expect(await display('label', { label: '甲' })).toContain('<textarea')
  expect(html).not.toMatch(/maxlength=/)
  expect(pluginFormProblem(spec, { label: '甲\r\n乙' })).toContain('/label')
  expect(pluginFormProblem(spec, { rows: [{ listen: '甲\r乙' }] })).toContain('/rows/0/listen')
  expect(pluginFormProblem(spec, { label: '甲\n乙' })).toBeUndefined()
})
it('counts fixed and additional properties together when a nested record has limits', async () => {
  const schema = {
    type: 'object',
    properties: {
      box: {
        type: 'object',
        title: '借阅',
        properties: { name: { type: 'string' } },
        additionalProperties: { type: 'string' },
        minProperties: 1,
        maxProperties: 2,
      },
    },
  }
  const config = { box: { name: '甲', x: '乙' } }
  const html = await renderToString(
    createSSRApp(ModeConfigFields, { mode: 'plugin', schema, records, config, initial: 'box' }),
  )
  expect(html).toContain('移除当前借阅记录')
  expect(html).not.toMatch(/<button[^>]*disabled[^>]*>\s*移除当前借阅记录/)
})

it('preserves line breaks in test arguments and points to raw JSON for carriage returns', async () => {
  const render = (label: string) =>
    renderToString(
      createSSRApp(ScenarioArguments, {
        action: { interact: 'write', arguments: { label } },
        candidates: {
          ...records,
          interactionParameters: [{ id: 'write', schema: spec }],
          statuses: [],
          interactions: ['write'],
        },
      }),
    )
  const html = await render('甲\n乙')
  expect(html).toMatch(/<textarea[^>]*aria-label="挂牌"[^>]*>甲\n乙<\/textarea>/)
  expect(html).not.toContain('maxlength=')
  const raw = await render('甲\r乙')
  expect(raw).toContain('/label')
  expect(raw).toContain('甲\\r乙')
  expect(raw).not.toContain('<textarea')
})

it('blocks adding a reserved fixed name or exceeding the total property count', async () => {
  const render = (value: Record<string, string>, key: string) => {
    const app = createSSRApp(ConfigFieldEditor, {
      mode: 'plugin',
      schema: {
        type: 'object',
        properties: { name: { type: 'string' } },
        additionalProperties: { type: 'string' },
        minProperties: 1,
        maxProperties: 2,
      },
      records,
      config: { box: value },
      path: ['box'],
      label: '借阅',
      value,
    })
    app.mixin({
      serverPrefetch() {
        if (!this.$parent) Reflect.get(this.$, 'setupState').newKey = key
      },
    })
    return renderToString(app)
  }
  const disabled = /<button[^>]*disabled[^>]*>\s*添加借阅记录/
  expect(await render({ x: '乙' }, ' name ')).toMatch(disabled)
  expect(await render({ name: '甲', x: '乙' }, 'y')).toMatch(disabled)
  const open = await render({ x: '乙' }, 'y')
  expect(open).toContain('添加借阅记录')
  expect(open).not.toMatch(disabled)
  expect(open).toMatch(/<button[^>]*disabled[^>]*>\s*移除当前借阅记录/)
})
