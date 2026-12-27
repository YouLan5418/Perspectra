<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { RefreshCw, Search } from '@lucide/vue'
import {
  useCapabilityDirectory,
  capabilityDestinations,
  kindLabels,
  sourceLabels,
  type CapabilityDestination,
} from './capability-directory.ts'

const props = defineProps<{ packId: string }>()
const emit = defineEmits<{ open: [section: CapabilityDestination, id?: string] }>()
const {
  book,
  loading,
  error,
  query,
  kind,
  source,
  selected,
  current,
  matches,
  plugins,
  activities,
  provider,
  destination,
  clearFilters,
  reload,
  cancel,
} = useCapabilityDirectory(props.packId)
const operationLabels = { interaction: '普通交互', activity: '活动操作', status: '状态操作' }
onMounted(reload)
onBeforeUnmount(cancel)
</script>

<template>
  <section class="directory" aria-label="工程能力">
    <header>
      <h2>工程能力</h2>
      <button type="button" :disabled="loading" @click="reload"><RefreshCw />重新读取</button>
    </header>
    <p class="note">此目录只读，列出本机有权查看的工程能力声明。游戏中能否使用，还取决于角色权限和当时的世界状态。</p>
    <p v-if="loading" role="status">正在读取工程能力…</p>
    <div v-if="error" role="alert">
      <p>无法读取工程能力，请检查工程文件、插件安装情况和本机授权。</p>
      <p>{{ error }}</p>
    </div>
    <template v-if="book">
      <p v-for="warning in book.warnings" :key="warning" role="alert">{{ warning }}</p>
      <div class="filters">
        <label class="search"
          ><Search /><input
            v-model="query"
            type="search"
            placeholder="搜索名称、标识、插件或所属活动"
            aria-label="搜索工程能力"
        /></label>
        <select v-model="kind" aria-label="能力类别">
          <option value="">全部类别</option>
          <option v-for="(title, key) in kindLabels" :key="key" :value="key">{{ title }}</option>
        </select>
        <select v-model="source" aria-label="能力来源">
          <option value="">全部来源</option>
          <option v-for="(title, key) in sourceLabels" :key="key" :value="key">{{ title }}</option>
        </select>
        <button v-if="query || kind || source" type="button" @click="clearFilters">清除筛选</button>
        <small role="status">{{ matches.length }} / {{ book.entries.length }} 项</small>
      </div>
      <p v-if="!book.entries.length">当前工程没有可显示的能力声明。</p>
      <p v-else-if="!current">没有匹配的能力，试试更换关键词或清除筛选。</p>
      <div v-else class="results">
        <div class="listing" role="group" aria-label="能力列表">
          <button
            v-for="row in matches"
            :key="row.id"
            type="button"
            :aria-pressed="current.id === row.id"
            @click="selected = row.id"
          >
            <span class="category">{{ kindLabels[row.kind] }}</span>
            <span>{{ row.title }}<small v-if="row.source.kind === 'draft'"> · 草稿</small></span>
            <small>{{ row.activity ? (activities.get(row.activity) ?? row.activity) + ' · ' : '' }}{{ row.key }}</small>
          </button>
        </div>
        <article aria-label="能力详情">
          <h3>{{ current.title }}</h3>
          <p v-if="current.description">{{ current.description }}</p>
          <p v-if="current.source.kind === 'draft'" class="note">这是已保存的草稿，导出并校验后再确认游戏中的效果。</p>
          <dl>
            <dt>类别</dt>
            <dd>{{ current.operationKind ? operationLabels[current.operationKind] : kindLabels[current.kind] }}</dd>
            <dt>能力标识</dt>
            <dd>
              <code>{{ current.id }}</code>
            </dd>
            <dt>版本</dt>
            <dd>{{ current.version }}</dd>
            <dt>来源</dt>
            <dd>
              {{ sourceLabels[current.source.kind] }}<span v-if="provider"> · {{ provider.title }}</span>
              <small>{{ current.source.id }} · 版本 {{ current.source.version }}</small>
            </dd>
            <template v-if="current.activity">
              <dt>所属活动</dt>
              <dd>
                {{ activities.get(current.activity) ?? current.activity }}
                <small v-if="activities.has(current.activity)">{{ current.activity }}</small>
              </dd>
            </template>
            <template v-if="current.owner">
              <dt>状态归属</dt>
              <dd>{{ current.owner === 'character' ? '角色' : '公共' }}</dd>
            </template>
            <dt>依赖插件</dt>
            <dd>
              <span v-if="!current.dependencies.length">无声明</span>
              <div v-for="key in current.dependencies" :key="key">
                {{ plugins.get(key)?.title ?? key }}<small v-if="plugins.has(key)">{{ key }}</small>
              </div>
            </dd>
          </dl>
          <p v-if="provider?.reason" class="note">无法在「插件配置」中修改。{{ provider.reason }}</p>
          <button
            v-else-if="destination"
            type="button"
            class="primary"
            @click="emit('open', destination, destination === 'plugins' ? provider?.key : undefined)"
          >
            打开{{ capabilityDestinations[destination] }}
          </button>
        </article>
      </div>
    </template>
  </section>
</template>

<style scoped>
.directory {
  padding: 1rem;
  max-width: 80rem;
  display: grid;
  gap: 0.75rem;
  overflow-wrap: anywhere;
  container-type: inline-size;
}
header,
.filters,
.search {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
header {
  justify-content: space-between;
}
h2,
h3 {
  font-weight: 600;
  font-size: 15px;
}
.note,
.category {
  color: var(--work-muted);
}
.filters {
  flex-wrap: wrap;
}
.filters select {
  flex: 0 0 9em;
  width: auto;
}
.search {
  flex: 1 1 16rem;
  min-width: 0;
}
.search input {
  flex: 1;
}
.results {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
  gap: 1rem;
}
.listing {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: max(12rem, calc(100dvh - 22rem));
  overflow: auto;
  padding: 3px;
}
.listing button {
  flex: none;
  display: grid;
  grid-template-columns: 4.3em minmax(0, 1fr);
  gap: 0.1rem 0.35rem;
  text-align: left;
}
.listing button > small {
  grid-column: 2;
  font-family: var(--work-mono);
}
.listing button[aria-pressed='true'] :is(.category, small) {
  color: inherit !important;
}
article {
  border-left: 1px solid var(--work-line);
  padding-left: 1rem;
}
article > * + * {
  margin-top: 0.85rem;
}
dl {
  display: grid;
  grid-template-columns: 5em minmax(0, 1fr);
  gap: 0.65rem;
}
dt {
  color: var(--work-muted);
}
dd small {
  display: block;
}
code {
  font-family: var(--work-mono);
}
@container (max-width: 39rem) {
  .results {
    grid-template-columns: minmax(0, 1fr);
  }
  .listing {
    max-height: 30dvh;
  }
  article {
    padding: 1rem 0 0;
    border-left: 0;
    border-top: 1px solid var(--work-line);
  }
}
</style>
