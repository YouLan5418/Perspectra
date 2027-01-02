export type OperationToolHint = {
  presentation: string
  name?: string
  description?: string
}

export type OperationToolDeclaration = {
  id: string
  version?: number
  label?: string
  tool?: OperationToolHint
}

export const toolGuidance: Record<string, string> = {
  auto: '仅在 native_multi 且本步可行动时，填写名称才可能生成独立工具。活动或冻结窗口中，名称只标注候选，仍由 interact 选择。legacy_single 和 batch_single 不会新增独立工具。',
  interaction: '固定使用 interact 当前候选编号，不投影独立具名工具。填写的名称不用于模型调用。',
  native:
    '仅在 native_multi 且本步可行动时请求独立具名工具，活动或冻结窗口也适用。名称留空时尝试用操作 ID 派生（冒号替换为下划线），派生名仍受格式和冲突检查。没有候选时不能调用。',
}

export const defaultToolGuidance = '未设置工具呈现提示，最终工具取决于当前协议、可用候选和运行时默认策略。'

export const toolNameConflictGuidance =
  '与系统工具、本轮查询或其他操作同名时，独立工具可能被移除。仍在当前候选中的操作可通过 interact 选择。'

const toolNamePattern = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u

export function operationToolName(id: string, tool: OperationToolHint | undefined): string | undefined {
  if (!tool || tool.presentation === 'interaction') return undefined
  const name = tool.name ?? (tool.presentation === 'native' ? id.replaceAll(':', '_') : undefined)
  return typeof name === 'string' && toolNamePattern.test(name) ? name : undefined
}

function namesConflict(left: OperationToolDeclaration, right: OperationToolDeclaration) {
  if (left === right) return false
  const name = operationToolName(left.id, left.tool)
  const other = operationToolName(right.id, right.tool)
  if (!name || !other) return false
  return left.id === right.id && left.version === right.version ? name !== other : name === other
}

export function hasToolNameConflict(
  operations: readonly OperationToolDeclaration[],
  current: OperationToolDeclaration,
) {
  return operations.some(other => namesConflict(current, other))
}

export function operationToolGuidanceReport(operations: readonly OperationToolDeclaration[]) {
  return {
    presentations: toolGuidance,
    default: defaultToolGuidance,
    conflictGuidance: toolNameConflictGuidance,
    operations: operations.map(operation => {
      const name = operationToolName(operation.id, operation.tool)
      const conflictsWith = operations
        .filter(other => namesConflict(operation, other))
        .map(other => ({ id: other.id, ...(other.version === undefined ? {} : { version: other.version }) }))
      return {
        id: operation.id,
        ...(operation.version === undefined ? {} : { version: operation.version }),
        ...(operation.label === undefined ? {} : { label: operation.label }),
        presentation: operation.tool?.presentation ?? 'default',
        ...(name === undefined ? {} : { modelToolName: name }),
        conflictsWith,
      }
    }),
  }
}
