import type { OperationAvailability, OperationToolProjection } from '@perspectra/sdk'

// These values are the choice domains used to validate actual Host descriptors.
// The editor supplies localized labels only. It never grants admission here.
export const ordinary = Object.freeze({ scope: 'world', access: 'everyone' } as const)
export const participant = Object.freeze({ scope: 'activity', access: 'participant' } as const)
export const operationAccess = Object.freeze([
  ordinary,
  Object.freeze({ scope: 'world', access: 'assigned' } as const),
  participant,
  Object.freeze({ scope: 'activity', access: 'assigned' } as const),
] satisfies OperationAvailability[])
export const toolPresentations = Object.freeze([
  'auto',
  'interaction',
  'native',
] satisfies OperationToolProjection['presentation'][])
export const toolNamePattern = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u
