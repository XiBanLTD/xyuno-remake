// Errors presented by the persistent save banner must not also become page
// alerts or transient notifications. Track the actual failure, not its wording.
const saveFailures = new WeakSet<object>();

export function isConversationUnavailable(value: unknown): boolean {
  return !!value && typeof value === 'object' && 'code' in value
    && ['invalid_presentation', 'work_unavailable'].includes(String(value.code));
}

export function ownSaveFailure(value: unknown): Error {
  const error = value instanceof Error ? value : new Error(String(value));
  saveFailures.add(error);
  return error;
}

export function isSaveFailure(value: unknown): boolean {
  return typeof value === 'object' && value !== null && saveFailures.has(value);
}

export function operationError(value: unknown, fallback = '操作失败，请重试。'): string {
  if (isSaveFailure(value)) return '';
  return value instanceof Error ? value.message || fallback : fallback;
}
