<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { PLUGIN_SKIP_REASON, useLauncherStore } from '../stores/launcher.ts'
import { filledPluginId } from '../stores/modules.ts'
import type { HostPluginSettings } from '@perspectra/host/plugin-settings'
import type { PluginManifestInfo, PluginManifest } from '../core-types.ts'
import { Button } from './ui/button/index.ts'

/** One saved plugin in settings: its file, what its manifest says it is and uses, and its config form. */
const props = defineProps<{ plugin: HostPluginSettings; index: number }>()
const emit = defineEmits<{ remove: []; inspected: [info: PluginManifestInfo] }>()
const store = useLauncherStore()

const SERVICE_LABELS: Record<PluginManifest['services'][number], string> = {
  frontendServices: '语音与背景音乐',
  capabilities: '外部能力（结果经世界包规则裁定）',
  playerFeed: '读取你能看到的对话',
  worldEvents: '订阅世界包授权的世界事件',
  scheduler: '替换角色调度',
  knowledge: '替换设定知识选择',
  status: '替换状态脚本机制',
  activities: '替换活动脚本与选择机制',
  communication: '替换通信规则',
  autonomy: '替换自主配置与策略',
  pacing: '替换剧情节奏与节拍',
  dice: '替换骰子与随机裁定',
  characterLoop: '替换角色执行循环',
  memory: '替换角色记忆',
  llm: '替换角色模型通道（对话会发给插件指定的服务）',
  decisions: '参与角色决策',
  rules: '增加世界规则',
  content: '提供内容生成与配置文件读取',
}

const info = ref<PluginManifestInfo>()
const manifestRefresh = ref(0)
const inspectingManifest = ref(false)
watch(
  [() => props.plugin.path, manifestRefresh],
  ([path], [oldPath], onCleanup) => {
    const pathChanged = path !== oldPath
    if (pathChanged) {
      info.value = undefined
      if (oldPath !== undefined) {
        props.plugin.nativeAllowed = false
        props.plugin.enabled = false
      }
    }
    inspectingManifest.value = false
    if (!/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(path.trim()) || !/\.(?:mjs|js)$/i.test(path.trim())) return
    inspectingManifest.value = true
    let current = true
    // Debounce edits to the path. An explicit reread can run immediately.
    const timer = setTimeout(
      async () => {
        const result = await store.inspectPlugin(path.trim())
        if (!current || props.plugin.path !== path) return
        inspectingManifest.value = false
        info.value = result
        emit('inspected', result)
        if ('manifest' in result)
          props.plugin.id = filledPluginId(
            props.plugin.id,
            result.manifest.id,
            store.hostPlugins.map(saved => saved.id),
          )
        if ('manifest' in result) void store.refreshPluginSecrets(props.plugin.id, secretFields(result.manifest))
      },
      pathChanged ? 300 : 0,
    )
    onCleanup(() => {
      current = false
      clearTimeout(timer)
    })
  },
  { immediate: true },
)

const manifest = computed(() => (info.value && 'manifest' in info.value ? info.value.manifest : undefined))
const launchReady = computed(() => !!manifest.value?.id)
const fields = computed(() => Object.entries(manifest.value?.config ?? {}))
function secretFields(value: PluginManifest) {
  return Object.entries(value.config ?? {})
    .filter(([, field]) => field.type === 'string' && field.secret)
    .map(([name]) => name)
}
const skipped = computed(() => store.skippedPlugins.find(item => item.id === props.plugin.id))

function value(name: string) {
  return props.plugin.config?.[name]
}
/** An empty input removes the saved value, so the manifest default applies again. */
function setValue(name: string, next: string | number | boolean | undefined) {
  const config = { ...props.plugin.config }
  if (next === undefined || next === '' || (typeof next === 'number' && Number.isNaN(next))) delete config[name]
  else config[name] = next
  if (Object.keys(config).length) props.plugin.config = config
  else delete props.plugin.config
}
function secretDraft(name: string) {
  return store.pluginSecretDrafts[props.plugin.id]?.[name]
}
function setSecret(name: string, next: string) {
  store.pluginSecretDrafts[props.plugin.id] = { ...store.pluginSecretDrafts[props.plugin.id], [name]: next }
}
function secretStored(name: string) {
  return store.pluginSecretsStored[props.plugin.id]?.includes(name) ?? false
}
function setNativeAllowed(checked: boolean) {
  props.plugin.nativeAllowed = checked
  if (!checked) props.plugin.enabled = false
}
function setEnabled(checked: boolean) {
  if (checked && (props.plugin.nativeAllowed !== true || !launchReady.value)) return
  props.plugin.enabled = checked
}
</script>

<template>
  <div class="plugin-block">
    <div class="form-field">
      <label :for="`plugin-id-${index}`">本机设置 ID</label
      ><input :id="`plugin-id-${index}`" v-model="plugin.id" maxlength="64" />
    </div>
    <div class="form-field">
      <label :for="`plugin-path-${index}`">插件文件（.mjs / .js 绝对路径）</label
      ><input :id="`plugin-path-${index}`" v-model="plugin.path" />
    </div>

    <div v-if="manifest" class="plugin-manifest">
      <p class="plugin-title">
        <span v-if="manifest.id"
          >清单 ID <code>{{ manifest.id }}</code> ·
        </span>
        <span class="muted">版本 {{ manifest.version }}</span>
        <span v-if="manifest.author" class="muted"> · {{ manifest.author }}</span>
      </p>
      <p class="plugin-services">
        <span class="muted">声明使用：</span>
        <span v-for="service in manifest.services" :key="service" class="plugin-service">{{
          SERVICE_LABELS[service]
        }}</span>
        <span v-if="!manifest.services.length" class="muted">不使用游戏提供的服务</span>
      </p>
      <p class="muted plugin-note">这是插件作者的声明，宿主不强制；插件是本地代码，拥有与游戏相同的本机权限。</p>
    </div>
    <p v-else-if="info && 'error' in info" class="plugin-skipped" role="status">{{ info.error }}</p>

    <div v-if="fields.length" class="plugin-config">
      <template v-for="[name, field] in fields" :key="name">
        <!-- Not a .form-field: its full-width input styling would stretch the checkbox. -->
        <div v-if="field.type === 'boolean'" class="plugin-boolean">
          <label class="checkbox-row"
            ><input
              type="checkbox"
              :checked="(value(name) ?? field.default ?? false) as boolean"
              @change="setValue(name, ($event.target as HTMLInputElement).checked)"
            />{{ field.title }}</label
          >
          <p v-if="field.description" class="muted field-help">{{ field.description }}</p>
        </div>
        <div v-else class="form-field">
          <label :for="`plugin-${index}-${name}`"
            >{{ field.title }}<span v-if="field.required" aria-label="必填"> *</span></label
          >
          <select
            v-if="field.type === 'string' && field.enum"
            :id="`plugin-${index}-${name}`"
            :value="value(name) ?? field.default ?? ''"
            @change="setValue(name, ($event.target as HTMLSelectElement).value)"
          >
            <option v-if="!field.required && field.default === undefined" value="">（不设置）</option>
            <option v-for="option in field.enum" :key="option" :value="option">{{ option }}</option>
          </select>
          <template v-else-if="field.type === 'string' && field.secret">
            <input
              :id="`plugin-${index}-${name}`"
              type="password"
              autocomplete="off"
              :disabled="!store.real"
              :placeholder="secretStored(name) ? '已保存在系统凭据管理器，输入可替换' : '未设置'"
              :value="secretDraft(name) ?? ''"
              @input="setSecret(name, ($event.target as HTMLInputElement).value)"
            />
            <Button
              v-if="secretStored(name) && secretDraft(name) === undefined"
              variant="outline"
              class="secret-clear"
              @click="setSecret(name, '')"
              >清除已保存的值</Button
            >
          </template>
          <input
            v-else-if="field.type === 'string'"
            :id="`plugin-${index}-${name}`"
            :maxlength="field.maxLength ?? 4096"
            :placeholder="field.default === undefined ? '' : `默认：${field.default}`"
            :value="value(name) ?? ''"
            @input="setValue(name, ($event.target as HTMLInputElement).value)"
          />
          <input
            v-else
            :id="`plugin-${index}-${name}`"
            type="number"
            :step="field.type === 'integer' ? 1 : 'any'"
            :min="field.minimum"
            :max="field.maximum"
            :placeholder="field.default === undefined ? '' : `默认：${field.default}`"
            :value="value(name) ?? ''"
            @input="
              setValue(
                name,
                ($event.target as HTMLInputElement).value === ''
                  ? undefined
                  : Number(($event.target as HTMLInputElement).value),
              )
            "
          />
          <p v-if="field.description" class="muted field-help">{{ field.description }}</p>
          <p v-if="field.type === 'string' && field.secret && !store.real" class="muted field-help">
            浏览器预览无法访问系统凭据管理器。
          </p>
        </div>
      </template>
    </div>

    <div class="plugin-run-choices">
      <label class="checkbox-row"
        ><input
          type="checkbox"
          :checked="plugin.nativeAllowed === true"
          @change="setNativeAllowed(($event.target as HTMLInputElement).checked)"
        />允许在本机执行此插件</label
      >
      <p class="muted field-help">
        读取清单、检查配置或选择模块都不会授予这项许可。撤销后，插件不能在下一次启动时加载。
      </p>
      <label class="checkbox-row"
        ><input
          type="checkbox"
          :checked="plugin.enabled"
          :disabled="!plugin.enabled && (plugin.nativeAllowed !== true || !launchReady)"
          @change="setEnabled(($event.target as HTMLInputElement).checked)"
        />启动游戏时加载此插件</label
      >
      <p v-if="plugin.nativeAllowed !== true" class="muted field-help">先允许在本机执行，才能选择启动时加载。</p>
      <p v-if="!launchReady" class="muted field-help">
        <span v-if="manifest">在插件清单中声明稳定的 id 后才能启用。</span>
        <span v-else>启用前请在插件入口旁提供同名的 .plugin.json 清单，并声明稳定的 id。</span>
      </p>
      <Button
        v-if="info && !launchReady"
        class="plugin-refresh"
        variant="outline"
        :disabled="inspectingManifest"
        @click="manifestRefresh++"
      >
        {{ inspectingManifest ? '正在读取清单…' : '重新读取清单' }}
      </Button>
    </div>
    <p v-if="skipped" class="plugin-skipped" role="status">
      上次启动时{{ PLUGIN_SKIP_REASON[skipped.reason] }}，已跳过<span v-if="skipped.detail">：{{ skipped.detail }}</span
      ><span v-else>。请检查插件文件，或取消勾选后重试。</span>
    </p>
    <Button class="plugin-remove" variant="outline" @click="emit('remove')">移除</Button>
  </div>
</template>

<style scoped>
.plugin-block {
  display: grid;
  gap: 12px;
}
.plugin-remove,
.plugin-refresh {
  justify-self: start;
}
.plugin-manifest,
.plugin-config {
  display: grid;
  gap: 8px;
}
.plugin-manifest p,
.plugin-config p {
  margin: 0;
}
.plugin-title {
  font-size: 14px;
}
.plugin-services {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  font-size: 13px;
}
.plugin-service {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--warning-bg);
  border: 1px solid var(--border);
  font-size: 12px;
}
.plugin-note,
.field-help {
  font-size: 12px;
}
.plugin-boolean {
  display: grid;
  gap: 4px;
}
.plugin-run-choices {
  display: grid;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.plugin-run-choices .checkbox-row:has(input:disabled) {
  color: var(--muted-foreground);
}
.secret-clear {
  justify-self: start;
}
.plugin-skipped {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--warning-bg);
  color: var(--foreground);
  font-size: 13px;
}
</style>
