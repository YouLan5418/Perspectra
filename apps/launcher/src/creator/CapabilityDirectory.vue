<script setup lang="ts">
import StateReferenceList from './StateReferenceList.vue'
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
const emit = defineEmits<{
  open: [section: CapabilityDestination, id?: string | undefined, field?: string | undefined]
}>()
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
  details,
  gameplayModules,
  reason,
  destination,
  destinationId,
  destinationField,
  categories,
  toggleKind,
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
    <p class="note">
      目录只读，覆盖数仅核对本机有权查看的声明。保存后请重新打开导出包核对字段，并运行测试检查触发时机和角色可见范围。
    </p>
    <p v-if="loading" role="status">正在读取工程能力…</p>
    <div v-if="error" role="alert">
      <p>无法读取工程能力，请检查工程文件、插件安装情况和本机授权。</p>
      <p>{{ error }}</p>
    </div>
    <template v-if="book">
      <p v-for="warning in book.warnings" :key="warning" role="alert">{{ warning }}</p>
      <details v-if="gameplayModules.length" class="gameplay">
        <summary>Gameplay 模块声明 · {{ gameplayModules.length }}</summary>
        <article v-for="module in gameplayModules" :key="module.id">
          <h3>
            {{ module.id }} <small>v{{ module.version }} · {{ module.sourceId }}</small>
          </h3>
          <section>
            <strong>对象与地点组件</strong>
            <p v-if="!module.components.length" class="note">未声明</p>
            <ul v-else>
              <li v-for="component in module.components" :key="component.key">
                {{ component.label }} <code>{{ component.key }}</code> ·
                {{ component.scope === 'entity' ? '对象' : '地点' }} · {{ component.type }} ·
                始终知情声明（alwaysKnown）{{ component.alwaysKnown ? '是' : '否' }} · 玩家前端可读真值
                {{ component.playerTruth ? '是' : '否' }}
                <small v-if="component.templateIds?.length">适用模板：{{ component.templateIds.join('、') }}</small>
                <small v-if="component.entityIds?.length">适用对象：{{ component.entityIds.join('、') }}</small>
                <small v-if="component.locationIds?.length">适用地点：{{ component.locationIds.join('、') }}</small>
                <small
                  v-if="
                    !component.templateIds?.length && !component.entityIds?.length && !component.locationIds?.length
                  "
                  >适用：该作用域内未进一步限定的目标</small
                >
              </li>
            </ul>
          </section>
          <section>
            <strong>模块额外物理写权</strong>
            <p v-if="!module.physicalEffects" class="note">未声明</p>
            <ul v-else>
              <li>角色：{{ module.physicalEffects.characters.join('、') || '无' }}</li>
              <li>对象：{{ module.physicalEffects.entities.join('、') || '无' }}</li>
              <li>可开合的容器 {{ module.physicalEffects.containers?.join('、') || '无' }}</li>
              <li>可按这些模板创建对象 {{ module.physicalEffects.createTemplates?.join('、') || '无' }}</li>
              <li>可销毁的对象 {{ module.physicalEffects.removeEntities?.join('、') || '无' }}</li>
              <li>可按这些模板销毁对象 {{ module.physicalEffects.removeTemplates?.join('、') || '无' }}</li>
            </ul>
          </section>
          <section>
            <strong>时间钩子</strong>
            <span v-if="!module.timeHooks.length">未声明</span>
            <span v-for="hook in module.timeHooks" v-else :key="hook.id"
              >{{ hook.title }} <code>{{ hook.id }}</code></span
            >
          </section>
          <section>
            <strong>所需宿主服务</strong>
            <span>{{ module.requiredServices.join('、') || '无' }}</span>
          </section>
        </article>
      </details>
      <details v-if="book.coverage || book.dataVersions?.length" class="report">
        <summary>
          <strong>核对报告</strong>
          <template v-if="book.coverage">
            <span>已登记 {{ book.coverage.total }} 项</span>
            <span>清单已覆盖 {{ book.coverage.matched }} / {{ book.coverage.expected }} 项</span>
            <span v-if="book.coverage.missing.length" class="warning">缺少 {{ book.coverage.missing.length }} 项</span>
            <span v-if="book.coverage.issues.length" class="warning">{{ book.coverage.issues.length }} 个问题</span>
          </template>
          <span v-if="book.dataVersions?.length">数据版本 {{ book.dataVersions.length }} 组</span>
        </summary>
        <div class="report-body">
          <template v-if="book.coverage">
            <p class="note">
              已登记数包含本工程的全部声明。覆盖数只计算核对清单中已登记的标识。报告中的数量不随筛选变化。
            </p>
            <ul v-if="book.coverage.missing.length || book.coverage.issues.length" class="warning">
              <li v-for="id in book.coverage.missing" :key="id">
                缺少声明 · <code>{{ id }}</code>
              </li>
              <li v-for="issue in book.coverage.issues" :key="issue">{{ issue }}</li>
            </ul>
            <div v-if="categories.length" class="categories" role="group" aria-label="按类别筛选">
              <button
                v-for="item in categories"
                :key="item.key"
                type="button"
                :aria-pressed="kind === item.key"
                @click="toggleKind(item.key)"
              >
                {{ item.title }} · {{ item.count }}
              </button>
            </div>
          </template>
          <div v-if="book.dataVersions?.length">
            <strong>工程数据版本</strong>
            <div class="versions" v-for="record in book.dataVersions" :key="record.id">
              <code>{{ record.id }}</code>
              <span>当前版本 {{ record.version }}</span>
              <span>支持版本 {{ record.supported.join('、') || '未声明' }}</span>
            </div>
          </div>
        </div>
      </details>
      <div class="filters">
        <label class="search"
          ><Search /><input
            v-model="query"
            type="search"
            placeholder="搜索名称、标识、字段或使用场景"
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
        <small role="status">显示 {{ matches.length }} / {{ book.entries.length }} 项声明</small>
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
            <template v-for="field in details" :key="field.label">
              <dt>{{ field.label }}</dt>
              <dd>{{ field.text }}</dd>
            </template>
            <dt>依赖插件</dt>
            <dd>
              <span v-if="!current.dependencies.length">无声明</span>
              <div v-for="key in current.dependencies" :key="key">
                {{ plugins.get(key)?.title ?? key }}<small v-if="plugins.has(key)">{{ key }}</small>
              </div>
            </dd>
          </dl>
          <StateReferenceList
            v-if="
              current.stateDefinition &&
              (current.stateDefinition.ref.scope === 'world' || current.stateDefinition.ref.scope === 'character')
            "
            :key="current.id"
            :query="{ kind: current.stateDefinition.ref.scope, id: current.stateDefinition.ref.key }"
            summary-only
          />
          <details v-if="current.signature">
            <summary>字段与参数约束指纹</summary>
            <code>{{ current.signature }}</code>
          </details>
          <p v-if="reason" class="note">无法在「插件配置」中修改。{{ reason }}</p>
          <p v-else-if="current.route === 'capabilities'" class="note">你正在查看此页面。</p>
          <button
            v-else-if="destination"
            type="button"
            class="primary"
            @click="emit('open', destination, destinationId, destinationField)"
          >
            打开{{ capabilityDestinations[destination] }}{{ destinationField === 'autoStart' ? ' · 自动开始' : '' }}
          </button>
          <p v-else class="note">此声明未提供可打开的编辑入口。</p>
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
.report {
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--work-line);
  border-radius: 4px;
  background: var(--bar);
}
.gameplay {
  display: grid;
  gap: 0.65rem;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--work-line);
  border-radius: 4px;
  background: var(--bar);
}
.gameplay > article {
  border-left: 0;
  padding-left: 0;
}
.gameplay section {
  display: grid;
  gap: 0.25rem;
}
.gameplay ul {
  margin: 0;
  padding-left: 1.25rem;
}
.gameplay li small,
.gameplay section > span {
  display: block;
}
.report summary span {
  display: inline-block;
  margin-left: 1rem;
}
.report-body {
  display: grid;
  gap: 0.55rem;
  margin-top: 0.55rem;
  max-height: 32dvh;
  overflow: auto;
  padding: 3px;
}
.report-body ul {
  padding-left: 1.25rem;
}
.categories,
.versions {
  display: flex;
  gap: 0.35rem;
}
.versions {
  column-gap: 1.1rem;
  padding-top: 0.25rem;
}
.filters,
.categories,
.versions {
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
  grid-template-columns: 6.1em minmax(0, 1fr);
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
