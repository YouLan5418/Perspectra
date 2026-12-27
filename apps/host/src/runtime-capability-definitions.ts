import type { CompiledWorldPackV5 } from '@perspectra/world-pack'
import { turnToolDeclarations } from '@perspectra/providers/chat'
import { hostServiceTitles } from './host-plugin-manifest.ts'
import { recallDeclarations } from './runtime/character-recall-queries.ts'

export interface RuntimeDefinition {
  kind: 'service' | 'tool'
  key: string
  title: string
  description?: string
}

const toolTitles: Record<string, string> = {
  express: '角色表达',
  move: '移动',
  interact: '交互',
  retire_habit: '停用习惯',
  abstain: '沉默或结束',
  submit_actions: '提交决策',
  recall_observations: '回溯亲历观察',
  recall_messages: '回溯本人消息',
}

export function toolDefinitions(): RuntimeDefinition[] {
  const tools = [
    ...turnToolDeclarations(),
    ...Object.entries(recallDeclarations).map(([name, description]) => ({ name, description })),
  ]
  return tools.map(({ name, description }) => ({
    kind: 'tool',
    key: name,
    title: toolTitles[name] ?? name,
    description,
  }))
}

/** All service slots accepted by the installer and all built-in turn tools, without opening a world. */
export function runtimeDefinitions(): RuntimeDefinition[] {
  return [
    ...Object.entries(hostServiceTitles).map(([key, title]) => ({ kind: 'service' as const, key, title })),
    ...toolDefinitions(),
  ]
}

/** A pack declares requirements. The actual providers and current role permissions are chosen at runtime. */
export function projectRuntimeDefinitions(
  pack: CompiledWorldPackV5,
  requiredServices: Iterable<string> = [],
): RuntimeDefinition[] {
  const required = new Set([...Object.keys(pack.services ?? {}), ...requiredServices])
  return runtimeDefinitions().filter(d => d.kind === 'tool' || required.has(d.key))
}
