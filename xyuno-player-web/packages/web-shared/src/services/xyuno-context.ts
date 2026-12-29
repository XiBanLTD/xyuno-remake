import { inject, type ComputedRef, type InjectionKey } from 'vue';
export interface XyunoContext { workId: string; formal: boolean; externalResources: boolean }
export const xyunoContextKey: InjectionKey<ComputedRef<XyunoContext>> = Symbol('xyuno-context');
export const islandPresenceKey: InjectionKey<(frame: string, mounted: boolean) => void> = Symbol('island-presence');
export function useXyunoAnchors() {
  const context = inject(xyunoContextKey, undefined);
  return (slot: string) => context ? {
    id: context.value.formal ? `xyuno-${slot}` : undefined,
    'data-xyuno-slot': slot,
  } : {};
}
