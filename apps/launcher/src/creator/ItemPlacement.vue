<script setup lang="ts">
import { computed, ref } from 'vue'
import { choiceNames, fields, type Values, type WorldRecord } from '@perspectra/world-pack/editor-fields'
import type { worldRecords } from '../../../host/src/editor/world-records.ts'
import { namedOptions } from './workbench-model.ts'
import { itemIndex, useItemTemplate } from '@perspectra/host/editor/item-placement'

const props = defineProps<{
  id: string | undefined
  dirty: boolean
  records: WorldRecord[]
  templates: ReturnType<typeof worldRecords>['templates']
}>()
const values = defineModel<Values>({ required: true })
const emit = defineEmits<{ open: [id: string]; saveTemplate: [templateId: string] }>()
const newTemplate = ref('')
const duplicate = computed(() => props.templates.some(t => t.templateId === newTemplate.value.trim()))
const index = computed(() => itemIndex(props.records))
const placement = computed(() => index.value.trace(values.value))
const contents = computed(() => index.value.children.get(props.id ?? '') ?? [])
const containers = computed(() => namedOptions(index.value.containers(props.id, values.value)))
const people = computed(() => namedOptions([...index.value.holders.values()]))
const parent = computed({
  get: () =>
    values.value.holderId
      ? 'character:' + values.value.holderId
      : values.value.containerId
        ? 'item:' + values.value.containerId
        : '',
  set: (choice: string) => {
    values.value = index.value.place(values.value, choice)
  },
})
const states = fields.item.find(f => f.key === 'access')!.choices!
const template = computed(() => props.templates.find(t => t.templateId === values.value.templateId))
function applyTemplate() {
  const t = template.value
  if (!t || (contents.value.length && !t.access)) return
  values.value = useItemTemplate(values.value, t)
}
</script>

<template>
  <section class="placement" aria-label="物品归属与容器">
    <div class="setting">
      <label for="field-containerId">开局归属</label>
      <div>
        <select id="field-containerId" v-model="parent">
          <option value="">直接放在地点</option>
          <optgroup v-if="people.length" label="由角色保管">
            <option v-for="p in people" :key="p.id" :value="'character:' + p.id" :title="p.id">{{ p.label }}</option>
          </optgroup>
          <optgroup v-if="containers.length" label="放入容器">
            <option v-for="c in containers" :key="c.id" :value="'item:' + c.id" :title="c.id">{{ c.label }}</option>
          </optgroup>
        </select>
        <div class="path" aria-live="polite">
          <strong>{{ placement.path || '待选择地点' }} › {{ values.name || values.kind || '新物品' }}</strong>
          <small v-if="placement.holder">随保管人移动，其他角色同地时不会自动看见。</small>
          <small v-if="placement.hint">{{ placement.hint }}</small>
          <small v-if="placement.invalid || (placement.ancestors.length >= 4 && values.access)" class="warning"
            >请重新选择上层容器。沿途最多允许四层容器。</small
          >
        </div>
      </div>
    </div>
    <details class="advanced">
      <summary>
        容器 / 属性
        <small
          >{{ values.access ? choiceNames[String(values.access)] : '普通物品'
          }}{{ values.templateId ? ' · ' + values.templateId : '' }}</small
        >
      </summary>
      <div class="setting">
        <label for="field-access">容器状态</label>
        <div>
          <select id="field-access" v-model="values.access">
            <option
              v-for="state in states"
              :key="state"
              :value="state"
              :disabled="(!state && !!contents.length) || (!!state && placement.ancestors.length >= 4)"
            >
              {{ state ? choiceNames[state] : '普通物品' }}
            </option>
          </select>
          <small v-if="values.access"
            >透明度决定关闭时能否看到内容物。当前直接装入 {{ contents.length }} / 64 件，最多嵌套四层。</small
          >
          <div v-if="contents.length" class="contents">
            <small>移出全部物品后才能改为普通物品。</small>
            <button v-for="r in contents" :key="r.id" type="button" :title="r.id" @click="emit('open', r.id)">
              {{ r.name }}
            </button>
          </div>
        </div>
      </div>
      <div v-if="templates.length || id" class="setting">
        <label :for="templates.length ? 'field-templateId' : 'new-template'">物品模板</label>
        <div>
          <select v-if="templates.length" id="field-templateId" v-model="values.templateId">
            <option value="">不关联</option>
            <option v-for="t in templates" :key="t.templateId" :value="t.templateId" :title="t.file">
              {{ t.name || t.kind }} · {{ t.templateId }}
            </option>
          </select>
          <template v-if="template">
            <small>关联只记录模板 ID。套用会替换本物品的名称、种类和容器状态。</small>
            <button
              type="button"
              :disabled="
                (!template.access && !!contents.length) || (!!template.access && placement.ancestors.length >= 4)
              "
              @click="applyTemplate"
            >
              套用模板字段
            </button>
          </template>
          <details v-if="id">
            <summary>从此物品新建模板</summary>
            <small>仅复制已保存的名称、种类和容器状态。创建后可在其他物品中选用。</small>
            <input
              id="new-template"
              v-model="newTemplate"
              aria-label="新模板 ID"
              placeholder="新模板 ID"
              @keydown.enter.prevent
            />
            <small v-if="dirty">请先保存物品改动。</small>
            <small v-else-if="duplicate">该 ID 已存在，请改用新 ID。</small>
            <button
              type="button"
              :disabled="dirty || !newTemplate.trim() || duplicate"
              @click="emit('saveTemplate', newTemplate.trim())"
            >
              创建模板
            </button>
          </details>
        </div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.advanced > summary {
  cursor: pointer;
  padding: 10px 0;
  font-weight: 600;
}
.advanced > summary small {
  margin-left: 6px;
  color: var(--work-muted);
  font-weight: 400;
  overflow-wrap: anywhere;
}
.advanced:not([open]) {
  border-bottom: 1px solid var(--work-line);
}
.setting {
  display: grid;
  gap: 6px;
  padding-block: 10px;
  border-bottom: 1px solid var(--work-line);
  overflow-wrap: anywhere;
}
.setting > label {
  font-weight: 650;
}
.setting > div {
  min-width: 0;
}
.setting select,
.setting input {
  width: 100%;
}
.setting details,
.setting input {
  margin-top: 7px;
}
.setting summary {
  cursor: pointer;
}
.setting small {
  display: block;
  color: var(--work-muted);
  margin-top: 5px;
}
.setting .warning {
  color: #ffc37a;
}
.setting button {
  margin: 5px 5px 0 0;
  max-width: 100%;
  white-space: normal;
}
.path {
  margin-top: 8px;
  border-left: 2px solid var(--accent);
  padding-left: 10px;
}
.path strong {
  color: var(--accent);
  font-weight: 500;
}
@container (min-width: 520px) {
  .setting {
    grid-template-columns: 118px minmax(0, 1fr);
    gap: 14px;
  }
  .setting > label {
    padding-top: 8px;
  }
}
</style>
