<script setup lang="ts">
import { computed, ref } from 'vue'
import { configObject } from '@perspectra/world-pack/editor-config'
import type { RunCheck, RunEntry } from '@perspectra/sdk/debug'
import type { TestBook } from './scenario-model.ts'
import { outcomes } from './scenario-model.ts'
import { brief, checkSummary, pretty, rowTitle, type FrameActivityNames } from './frame-model.ts'
import { checkSubject, type HistoryRecord } from './frame-history.ts'

const props = defineProps<{
  row: HistoryRecord
  c: TestBook['candidates']
  activityNames?: FrameActivityNames | undefined
  evidence: ReadonlyMap<RunCheck, RunEntry[]>
  titles: Record<string, string>
}>()
const emit = defineEmits<{ seek: [row: RunEntry] }>()
const links = computed(() =>
  props.row.checks
    .map(check => {
      const expected = configObject(check.expected.availability === 'captured' ? check.expected.value : undefined)
      const subject = checkSubject(props.c, check, props.activityNames)
      return {
        check,
        subject,
        summary: checkSummary(props.c, check),
        sources: props.evidence.get(check) ?? [],
        wanted: Object.hasOwn(expected, 'equals') ? JSON.stringify(expected.equals) : brief(check.expected),
      }
    })
    .sort((a, b) => Number(b.check.status === 'failed') - Number(a.check.status === 'failed')),
)
const limit = 24
const openIndex = ref<number | null>(links.value[0]?.check.status === 'failed' ? 0 : null)
const page = ref(0)
function toggleDetail(i: number, event: Event) {
  const card = event.target
  if (!(card instanceof HTMLDetailsElement)) return
  if (card.open && openIndex.value !== i) {
    openIndex.value = i
    page.value = 0
  } else if (!card.open && openIndex.value === i) openIndex.value = null
}
const short = (s: string) => (s.length > 120 ? s.slice(0, 119) + '…' : s)
</script>
<template>
  <section role="group" class="links" aria-label="关联断言">
    <h4>关联断言 · {{ links.length }}</h4>
    <details
      v-for="(item, i) in links"
      :key="item.check.pointer + '-' + item.check.assertionIndex"
      :data-outcome="item.check.status"
      :open="i === openIndex"
      @toggle="toggleDetail(i, $event)"
    >
      <summary>
        <b>{{ outcomes[item.check.status] }}</b> · {{ titles[item.check.kind] ?? item.check.kind }} {{ item.subject }}
        <span v-if="item.sources.length > 1"> · {{ item.sources.length }} 条记录</span>
      </summary>
      <template v-if="openIndex === i">
        <div class="diff">
          <span>预期</span><code>{{ short(item.wanted) }}</code
          ><span>实际</span><code>{{ short(brief(item.check.actual)) }}</code>
        </div>
        <p v-if="item.summary">{{ item.summary }}</p>
        <div v-if="item.sources.length > 1" class="rail">
          <template v-if="item.sources.length > limit">
            <button aria-label="较早的关联证据" :disabled="page === 0" @click="--page">前一组</button>
            <span>{{ page * limit + 1 }} – {{ Math.min((page + 1) * limit, item.sources.length) }}</span>
            <button aria-label="较新的关联证据" :disabled="(page + 1) * limit >= item.sources.length" @click="++page">
              后一组
            </button>
          </template>
          <button
            v-for="source in item.sources.slice(page * limit, (page + 1) * limit)"
            :key="source.index"
            :disabled="source.index === row.entry.index"
            :aria-label="'转到证据 #' + source.index + ' · ' + rowTitle(source, c)"
            @click="emit('seek', source)"
          >
            #{{ source.index }}
          </button>
        </div>
        <details>
          <summary>断言原文 · {{ item.check.pointer }}</summary>
          <pre>{{ pretty({ expected: item.check.expected, actual: item.check.actual }) }}</pre>
        </details>
      </template>
    </details>
  </section>
</template>
<style scoped>
.links {
  margin: 0 0 10px;
}
.links h4 {
  margin: 0 0 5px !important;
  font-size: 12px !important;
  color: #a9bfd6 !important;
}
.links > details {
  margin: 4px 0;
  border: 1px solid #394450;
  background: #1e242c;
  border-radius: 5px;
  padding: 2px 9px;
}
.links > details[data-outcome='failed'] {
  border-color: #955155;
  background: #36252b;
}
.links > details > summary {
  color: var(--work-ink, #edf3ff);
  font-size: 12px;
  padding: 3px 0;
}
.links summary span {
  color: #b7c8d8;
}
[data-outcome='failed'] b {
  color: #ffacaa;
}
[data-outcome='passed'] b {
  color: #8ee0c1;
}
.diff {
  display: grid;
  align-items: baseline;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 3px 12px;
  color: #c3ccda;
  font-size: 12px;
  padding-block: 4px;
}
.diff code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: #edf0f6;
}
</style>
