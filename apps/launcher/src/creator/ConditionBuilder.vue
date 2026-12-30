<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  conditionGroups,
  conditionChoices,
  conditionValueKey as key,
} from '@perspectra/host/editor/activity-references'
import {
  conditionLeaves,
  type ChoiceCondition,
  type ConditionLeaf,
  type EditorVariable,
} from '@perspectra/world-pack/editor-fields'
import type { EditorProject } from '../../../host/src/editor/project.ts'
import ScalarField from './ScalarField.vue'
const props = defineProps<{
  project: EditorProject
  variables: (EditorVariable & { kind: 'world' | 'local' | 'character' })[]
  context: Parameters<typeof conditionChoices>[2]
}>()
const model = defineModel<ChoiceCondition>({ required: true })
const choices = computed(() =>
  conditionChoices(props.project, props.variables, props.context, 'conditions' in model.value),
)
const query = ref('')
const canSearch = computed(() => choices.value.length >= 10)
const filtered = computed(() => {
  const text = query.value.toLowerCase().trim()
  return text && canSearch.value
    ? choices.value.filter(opt => (opt.label + ' ' + opt.key).toLowerCase().includes(text))
    : choices.value
})
const single = computed(() =>
  canSearch.value && query.value.trim() && filtered.value.length === 1 ? filtered.value[0] : undefined,
)
const menu = (c: ConditionLeaf) => {
  const current = lookup(c)
  return current && !filtered.value.includes(current) ? [current, ...filtered.value] : filtered.value
}
watch(model, () => {
  query.value = ''
})
const lookup = (c: ConditionLeaf) => choices.value.find(x => x.value === key(c))
function change(i: number, next: string) {
  const leaf = choices.value.find(x => x.value === next)?.leaf
  if (!leaf) return
  query.value = ''
  if (!('conditions' in model.value)) model.value = { ...leaf }
  else if (leaf.kind !== 'always') model.value.conditions[i] = { ...leaf }
}
// Keep native arrow navigation. Enter confirms a single filtered alternative on the focused row only.
function confirmMatch(event: KeyboardEvent, i: number, current: ConditionLeaf) {
  const match = single.value
  if (
    !match ||
    match.value === key(current) ||
    event.isComposing ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return
  event.preventDefault()
  change(i, match.value)
}
const additions = computed(() => filtered.value.filter(o => o.leaf.kind !== 'always'))
function add(next: string) {
  const leaf = additions.value.find(o => o.value === next)?.leaf
  const current = model.value
  if (!leaf || leaf.kind === 'always' || current.kind === 'always') return
  if ('conditions' in current) current.conditions.push({ ...leaf })
  else model.value = { kind: 'all', conditions: [current, { ...leaf }] }
  query.value = ''
}
function pickAddition(event: Event) {
  const select = event.target as HTMLSelectElement
  add(select.value)
  select.value = ''
}
function remove(i: number) {
  const c = model.value
  if (!('conditions' in c)) return
  c.conditions.splice(i, 1)
  if (c.conditions.length === 1) model.value = c.conditions[0]!
}
</script>
<template>
  <div class="conditions">
    <label v-if="'conditions' in model"
      >匹配<select v-model="model.kind">
        <option v-for="(group, id) in conditionGroups" :key="id" :value="id">{{ group.title }}</option>
      </select></label
    >
    <input
      v-if="canSearch"
      type="search"
      v-model="query"
      aria-label="筛选条件"
      placeholder="按角色、地点、变量等名称筛选条件"
    />
    <small v-if="canSearch && query.trim()" role="status"
      >找到 {{ filtered.length }} 项。筛选不会修改条件。<template v-if="single"
        >在下拉框按 Enter 改用唯一匹配项。</template
      ><template v-if="context === 'activity' && !filtered.length"
        >试试清空筛选。若要检查操作者个人状态，请在「日常交互」里设条件，再用本选项的「绑定操作」选择该交互。</template
      ></small
    >
    <template v-for="(c, i) in conditionLeaves(model)" :key="i">
      <div class="line" :data-condition="i">
        <span v-if="canSearch && query.trim()" class="current-condition">{{
          'conditions' in model ? '第 ' + (i + 1) + ' 项' : '当前'
        }}</span>
        <select
          aria-label="条件"
          :value="key(c)"
          @keydown.enter="confirmMatch($event, i, c)"
          @change="change(i, ($event.target as HTMLSelectElement).value)"
        >
          <option v-if="!lookup(c)" :value="key(c)">失效 · {{ key(c) }}</option>
          <option v-for="opt in menu(c)" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
        </select>
        <label
          v-if="'value' in c && lookup(c)?.definition"
          class="comparison"
          :class="{ compact: lookup(c)!.definition!.type === 'boolean' }"
        >
          <span>等于</span>
          <ScalarField toggle-label="条件等于" v-model="c.value" :definition="lookup(c)!.definition!" />
        </label>
        <button v-if="'conditions' in model" @click="remove(i)">移除</button>
      </div>
      <button
        v-if="single && single.value !== key(c)"
        type="button"
        class="apply-match"
        data-help="替换本项。变量默认使用初值，改用后可调整比较值。"
        @click="change(i, single.value)"
      >
        {{ 'conditions' in model ? '第 ' + (i + 1) + ' 项' : '' }}改用「{{ single.label }}」
      </button>
    </template>
    <template v-if="model.kind !== 'always'">
      <button
        v-if="single && single.leaf.kind !== 'always'"
        type="button"
        class="apply-match"
        data-help="保留原有条件，再添加这一项。可切换匹配方式。"
        @click="add(single.value)"
      >
        追加为第 {{ conditionLeaves(model).length + 1 }} 项「{{ single.label }}」
      </button>
      <label v-else
        >添加条件<select aria-label="添加条件" :disabled="!additions.length" @change="pickAddition">
          <option value="" disabled selected>
            {{ additions.length ? '选择要添加的条件' : '没有匹配的可追加条件' }}
          </option>
          <option v-for="opt in additions" :value="opt.value" :key="opt.value">{{ opt.label }}</option>
        </select></label
      >
    </template>
    <small v-else
      >选好条件即写入草稿。要组合多项，可从「添加条件」选择下一项，再设置{{
        Object.values(conditionGroups)
          .map(g => g.title)
          .join('或')
      }}。</small
    >
  </div>
</template>
<style scoped>
.conditions > small {
  display: block;
  margin-block: 5px;
}
.conditions > .line {
  flex-wrap: wrap;
}
.conditions > .line > select {
  flex: 1 1 min(165px, 100%);
}
.current-condition {
  color: var(--accent);
  font-size: 12px;
}

.line > label.comparison {
  display: flex;
  white-space: nowrap;
  gap: 5px;
  flex: 1 1 100px;
  min-width: 0;
  margin: 0;
}
.line > label.compact {
  flex: none;
}
.comparison > :is(input, select) {
  min-width: 0;
}
.apply-match {
  max-width: calc(100% - 2px);
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
