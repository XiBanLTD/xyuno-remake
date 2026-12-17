import type { BadgeTone } from '@xinyuzhou/admin-ui';
const tones: Record<string, BadgeTone> = {
  unconfigured: 'warning', available: 'warning', assigned: 'warning', insufficient: 'warning',
  executing: 'info', unknown: 'warning', failed: 'danger', completed: 'success',
};
export function workflowStatusTone(value: string): BadgeTone {
  return Object.hasOwn(tones, value) ? tones[value] : 'neutral';
}
