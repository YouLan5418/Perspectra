<script setup lang="ts">
import { computed } from 'vue'
import {
  asRecord,
  dateTimeLabel,
  durationLabel,
  inlineJson,
  KIND_LABEL,
  pacingReasons,
  requestStatus,
} from './format.ts'
import { useCreatorStore } from './store.ts'
import RuntimeCapabilities from './RuntimeCapabilities.vue'
import { itemCustodyLabel } from './model.ts'

const store = useCreatorStore()
const recent = computed(() =>
  [...store.trace]
    .reverse()
    .filter(node => !node.processing)
    .slice(0, 12),
)
const pacing = computed(() => store.world?.pacing)
const reason = computed(() => asRecord(pacing.value?.reason))
const publicStatuses = computed(() => Object.entries(asRecord(store.world?.statusTruth?.public)))
</script>

<template>
  <div class="cr-scroll">
    <section class="cr-section">
      <h2>角色（{{ store.characters.length }}）</h2>
      <div class="cr-list-head" data-layout="people">
        <span>角色</span><span>位置与场景</span><span>最近移动</span><span>传输状态</span>
      </div>
      <div
        v-for="character in store.characters"
        :key="character.id"
        class="cr-list-row"
        data-layout="people"
        role="button"
        tabindex="0"
        @keydown.enter="store.selectCharacter(character.id)"
        @keydown.space.prevent="store.selectCharacter(character.id)"
        @click="store.selectCharacter(character.id)"
      >
        <span class="cr-strong">{{ character.name }}</span>
        <span class="cr-muted" :title="character.sceneIds.join('、')"
          >{{ character.locationName ?? '位置未知' }} ·
          {{ character.sceneIds.length ? character.sceneIds.length + ' 个场景' : '无场景' }}</span
        >
        <span class="cr-muted">{{ character.lastMovementSeq === null ? '—' : `#${character.lastMovementSeq}` }}</span>
        <span
          ><span class="cr-tag" :class="requestStatus(character.processing.transport)[1]">{{
            requestStatus(character.processing.transport)[0]
          }}</span></span
        >
      </div>
      <p v-if="!store.characters.length" class="cr-muted">尚未读取角色。</p>
    </section>

    <section v-if="store.world?.runtimeCapabilities?.length && !store.pollError && !store.error" class="cr-section">
      <RuntimeCapabilities :entries="store.world.runtimeCapabilities" />
    </section>

    <section class="cr-section">
      <h2>受追踪物品（{{ store.entities.length }}）</h2>
      <div
        v-for="entity in store.entities"
        :key="entity.id"
        class="cr-list-row"
        data-layout="items"
        role="button"
        tabindex="0"
        @keydown.enter="store.selectEntity(entity.id, entity.name)"
        @keydown.space.prevent="store.selectEntity(entity.id, entity.name)"
        @click="store.selectEntity(entity.id, entity.name)"
      >
        <span class="cr-strong">{{ entity.name }}</span>
        <span class="cr-muted">归属 {{ itemCustodyLabel(entity.state, store.names) || '无人' }}</span>
        <span class="cr-muted"
          >有效地点 {{ store.label(entity.effectiveLocationId, 'locations') || '未知' }}（{{
            entity.locationBasis === 'holder'
              ? '随保管者'
              : entity.locationBasis === 'container'
                ? '随容器'
                : entity.locationBasis === 'entity'
                  ? '物品自身'
                  : '位置未知'
          }}）</span
        >
        <span class="cr-muted">#{{ entity.lastChangeSeq }}</span>
      </div>
      <p v-if="!store.entities.length" class="cr-muted">没有事件日志重建出的受追踪物品。</p>
    </section>

    <section class="cr-section">
      <h2>公开状态</h2>
      <div class="cr-grid">
        <div
          v-for="[key, value] in publicStatuses"
          :key="key"
          class="cr-field-card"
          @click="store.select({ kind: 'status', id: `public.${key}`, label: `状态 · ${key}` })"
        >
          <small>{{ key }}</small
          ><span class="cr-mono">{{ inlineJson(value, 80) || '（空）' }}</span>
        </div>
      </div>
      <p v-if="!publicStatuses.length" class="cr-muted">当前没有安装公开状态，或未安装状态模块。</p>
    </section>

    <section class="cr-section">
      <h2>最近事件</h2>
      <div
        v-for="node in recent"
        :key="node.key"
        class="cr-compact"
        :class="{ selected: store.selectedKey === node.key }"
        role="button"
        tabindex="0"
        @keydown.enter="store.selectNode(node)"
        @keydown.space.prevent="store.selectNode(node)"
        @click="store.selectNode(node)"
      >
        <span class="cr-kind" :class="node.tone">{{ KIND_LABEL[node.kind] }}</span>
        <strong style="min-width: 56px; font-size: 12.5px">{{ store.label(node.characterId) || '世界' }}</strong>
        <span class="cr-compact-main">{{ node.summary }}</span>
        <span class="cr-tag" :class="node.tone">{{ node.statusLabel }}</span>
        <span class="cr-cell-num">{{
          node.durationMs === undefined ? `#${node.seq ?? '—'}` : durationLabel(node.durationMs)
        }}</span>
      </div>
      <p v-if="!recent.length" class="cr-muted">暂无轨迹。</p>
    </section>

    <section class="cr-section">
      <h2>最近一次剧情节奏判定</h2>
      <p v-if="pacing">
        <span v-if="reason.round != null">第 {{ reason.round }} 轮 · </span>
        {{ pacingReasons[String(reason.why)] ?? reason.why ?? '未报告原因' }}
        <span v-if="pacing.key"> · {{ pacing.key }}</span>
      </p>
      <p v-else class="cr-muted">当前实例尚无节奏判定记录。</p>
      <button class="cr-button" @click="store.view = 'world-events'">查看世界事件与节拍</button>
      <details v-if="pacing">
        <summary>判定详情</summary>
        <pre class="cr-pre">{{ JSON.stringify(pacing, null, 2) }}</pre>
      </details>
    </section>
    <details class="cr-section cr-world-meta">
      <summary>世界身份与运行信息</summary>
      <dl class="cr-kv">
        <dt>作品</dt>
        <dd>{{ store.world?.title || '—' }}</dd>
        <dt>世界版本</dt>
        <dd class="cr-mono">{{ store.world?.worldVersion ?? '—' }}</dd>
        <dt>地址</dt>
        <dd class="cr-mono">
          {{
            store.world
              ? [store.world.address.tenantId, store.world.address.worldId, store.world.address.branchId].join('/')
              : '—'
          }}
        </dd>
        <dt>已提交事件</dt>
        <dd>#{{ store.world?.headSeq ?? 0 }} · 时刻 {{ store.world?.tick ?? 0 }}</dd>
        <dt>世界包标识</dt>
        <dd class="cr-mono">{{ store.world?.packHash ?? '—' }}</dd>
        <dt>故事线起点</dt>
        <dd>{{ store.world?.storyParentNodeId ?? '无父节点' }}</dd>
        <dt>运行状态</dt>
        <dd>
          {{ store.sourceBusy ? '处理中' : store.paused ? '已暂停' : '空闲' }} ·
          {{ store.captureEnabled ? '采集已开启' : '未开启采集' }}
        </dd>
        <dt>采集时间</dt>
        <dd>{{ dateTimeLabel(store.world?.capturedAt) || '—' }}</dd>
      </dl>
    </details>
    <section class="cr-section">
      <h2 id="cr-read-limits">已知限制</h2>
      <ul class="cr-muted" style="padding-left: 18px; margin: 0">
        <li v-for="item in store.limitations" :key="item">{{ item }}</li>
      </ul>
    </section>
  </div>
</template>
