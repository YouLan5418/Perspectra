import scenario from './scenario.schema.json' with { type: 'json' }
import trace from './trace.schema.json' with { type: 'json' }
import service from './service.schema.json' with { type: 'json' }
import type { DebugRequest, DebugResponse } from './protocol.ts'

export type * from './protocol.ts'
export type DebugParams<K extends DebugRequest['method']> = Extract<DebugRequest, { method: K }>['params']
export type DebugResult<K extends DebugRequest['method']> = Extract<DebugResponse, { method: K; ok: true }>['result']
export const debugSchemas = { scenario, trace, service } as const
