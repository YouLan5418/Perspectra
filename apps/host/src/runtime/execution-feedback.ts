import { executionFacts, type ExecutionResult } from '@perspectra/core'
import { formatExecutionResult } from '@perspectra/providers/chat'

export const characterExecutionResult: ExecutionResult = input => formatExecutionResult(executionFacts(input))
