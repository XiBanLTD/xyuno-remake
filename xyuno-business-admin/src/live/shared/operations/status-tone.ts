import type { BadgeTone } from '@xinyuzhou/admin-ui';

// These raw states are shared by the operation-list API; presentation labels are independent.
const tones: Record<string, BadgeTone> = {
  active: 'success', answered: 'success', resolved: 'success', approved: 'success',
  published: 'success', settled: 'success', completed: 'success',
  pending: 'warning', open: 'warning',
  rejected: 'danger', failed: 'danger', processing: 'info',
};
export function operationStatusTone(value: unknown): BadgeTone {
  return typeof value === 'string' && Object.hasOwn(tones, value) ? tones[value] : 'neutral';
}
