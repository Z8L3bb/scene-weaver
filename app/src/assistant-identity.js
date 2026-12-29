export const assistantName = '成景助手'

// Old saved assistant messages remain valid project history. Present their
// former identity under the current product name without rewriting user input.
export function assistantCopy(value) {
  return String(value ?? '').replace(/\bAgnes\b|爱思/gi, assistantName)
}
