<script setup lang="ts">
import { computed } from 'vue'
import type { CreatorInspectionSnapshot } from '../../../host/src/runtime/creator-inspection.ts'
type Projection = NonNullable<NonNullable<CreatorInspectionSnapshot['character']>['operationProjection']>
const props = defineProps<{ projection: Projection; head: number }>()
const refKey = (op: { id: string; version: number }) => op.id + '@' + op.version
const candidates = computed(() => props.projection.candidates)
const wire = computed(() => props.projection.confirmedTools)
const offered = computed(() => new Set(candidates.value?.operations.map(refKey)))
const allowed = computed(() => props.projection.registered.filter(row => row.granted).length)
</script>

<template>
  <details class="cr-projection">
    <summary>操作与模型工具 · 静态授权 {{ allowed }} / {{ projection.registered.length }}</summary>
    <p class="cr-muted">
      仅供创作者检查。静态授权来自当前世界的角色配置，活动、位置和状态还会影响操作。此表不进入角色认知。
    </p>
    <p v-if="candidates">
      最近候选 · {{ candidates.source === 'player' ? '玩家菜单' : '角色决策' }} ·
      {{ candidates.asOfWorldSeq === null ? '时刻未知' : '#' + candidates.asOfWorldSeq }} ·
      {{ candidates.operations.length }} 项
      <span v-if="candidates.asOfWorldSeq !== head" class="cr-tag warn">当前可用性未确认</span>
    </p>
    <p v-else class="cr-muted">没有已采集的角色候选。开启「模型请求」采集后，在下一次角色决策时记录。</p>
    <table v-if="projection.registered.length">
      <thead>
        <tr>
          <th>已注册操作</th>
          <th>静态授权</th>
          <th>最近候选</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="op in projection.registered" :key="refKey(op)">
          <td>
            <code>{{ refKey(op) }}</code
            ><small>{{ op.scope === 'activity' ? '限活动参与者' : '世界操作' }}</small>
          </td>
          <td>{{ op.granted ? '已授权' : '未授权' }}</td>
          <td>{{ !candidates ? '未采集' : offered.has(refKey(op)) ? '已列出' : '未列出' }}</td>
        </tr>
      </tbody>
    </table>
    <template v-if="wire">
      <h3>实际请求 · {{ wire.protocol }} · {{ wire.mode }}</h3>
      <p class="cr-muted">最近一次已确认的工具声明。提交结果请查看行动记录。</p>
      <ul>
        <li v-for="tool in wire.tools" :key="tool.name">
          <code>{{ tool.name }}</code>
          <span v-if="tool.operations?.length"> → {{ tool.operations.map(refKey).join('、') }}</span>
        </li>
      </ul>
    </template>
    <p v-else-if="candidates?.source !== 'player'" class="cr-muted">本次没有已确认的工具清单。</p>
  </details>
</template>

<style scoped>
.cr-projection {
  margin: 0.8rem 0;
  padding: 0.65rem 0.75rem;
  border: 1px solid var(--cr-line);
  border-radius: 8px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
table {
  width: 100%;
  text-align: left;
  border-collapse: collapse;
  font-size: 12px;
}
td,
th {
  padding: 6px 3px;
  border-bottom: 1px solid var(--cr-line-2);
}
th:not(:first-child) {
  white-space: nowrap;
}
small {
  display: block;
  color: var(--cr-muted);
  font-size: 11px;
}
code {
  font-family: var(--cr-mono);
}
ul {
  margin: 0.3rem 0;
  padding-left: 1.2rem;
}
</style>
