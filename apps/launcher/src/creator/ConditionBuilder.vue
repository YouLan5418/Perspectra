<script setup lang="ts">
import { computed } from 'vue'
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
  variables: (EditorVariable & { kind: 'world' | 'local' })[]
  activity?: boolean
}>()
const model = defineModel<ChoiceCondition>({ required: true })
function key(c: ConditionLeaf) {
  return ('negate' in c && c.negate ? '!' : '') + c.kind + ('ref' in c ? '/' + c.ref : '')
}
const choices = computed(() => {
  const rows: { label: string; leaf: ConditionLeaf; definition?: EditorVariable }[] = []
  if (!('conditions' in model.value)) rows.push({ label: '始终满足', leaf: { kind: 'always' } })
  rows.push({ label: '玩家独自在场', leaf: { kind: 'alone' } })
  for (const kind of ['present', 'location'] as const) {
    for (const r of kind === 'present' ? props.project.characters : props.project.locations) {
      rows.push(
        { label: kind === 'present' ? r.name + '在场' : '位于' + r.name, leaf: { kind, ref: r.id } },
        { label: kind === 'present' ? r.name + '不在场' : '不在' + r.name, leaf: { kind, ref: r.id, negate: true } },
      )
    }
  }
  if (props.activity)
    for (const r of props.project.partyCharacters)
      rows.push({ label: r.name + '在场且随队', leaf: { kind: 'party', ref: r.id } })
  for (const r of props.project.items) rows.push({ label: '持有' + r.name, leaf: { kind: 'held', ref: r.id } })
  for (const v of props.variables)
    rows.push({
      label: (v.kind === 'local' ? '本活动' : '世界') + ' · ' + v.label,
      leaf: { kind: v.kind, ref: v.key, value: v.initial },
      definition: v,
    })
  return rows
})
const lookup = (c: ConditionLeaf) => choices.value.find(x => key(x.leaf) === key(c))
function change(i: number, e: Event) {
  const leaf = choices.value.find(x => key(x.leaf) === (e.target as HTMLSelectElement).value)?.leaf
  if (!leaf) return
  if (!('conditions' in model.value)) model.value = { ...leaf }
  else if (leaf.kind !== 'always') model.value.conditions[i] = { ...leaf }
}
function add() {
  const c = model.value
  if ('conditions' in c) c.conditions.push({ kind: 'alone' })
  else if (c.kind !== 'always') model.value = { kind: 'all', conditions: [c, { kind: 'alone' }] }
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
        <option value="all">全部满足</option>
        <option value="any">任意满足</option>
      </select></label
    >
    <div v-for="(c, i) in conditionLeaves(model)" :key="i" class="line" :data-condition="i">
      <select aria-label="条件" :value="key(c)" @change="change(i, $event)">
        <option v-if="!lookup(c)" :value="key(c)">失效 · {{ key(c) }}</option>
        <option v-for="opt in choices" :key="key(opt.leaf)" :value="key(opt.leaf)">{{ opt.label }}</option>
      </select>
      <ScalarField
        v-if="'value' in c && lookup(c)?.definition"
        v-model="c.value"
        :definition="lookup(c)!.definition!"
      />
      <button v-if="'conditions' in model" @click="remove(i)">移除</button>
    </div>
    <button v-if="model.kind !== 'always'" @click="add">添加条件</button>
  </div>
</template>
