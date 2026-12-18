export interface DecisionBudget {
  remainingBudget: number
}

/** Called synchronously at admission, before any work that may consume a decision. */
export function admitDecision(budget: DecisionBudget | undefined) {
  if (!budget || !Number.isSafeInteger(budget.remainingBudget) || budget.remainingBudget <= 0) return false
  budget.remainingBudget--
  return true
}
