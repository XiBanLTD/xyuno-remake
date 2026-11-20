import { computed, ref, watch, type InjectionKey, type Ref } from 'vue';
import { readSessionUi, writeSessionUi } from './session-ui';

export interface ConversationAppearance {
  brightness: number;
  blur: number;
  showImage: boolean;
  muted?: boolean;
}
export const conversationAppearanceKey: InjectionKey<Ref<ConversationAppearance>> = Symbol('conversation-appearance');
const memory = new Map<string, ConversationAppearance>();
function normalize(value?: Partial<ConversationAppearance>): ConversationAppearance {
  const bounded = (n: unknown, fallback: number, min: number, max: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  return {
    brightness: bounded(value?.brightness, 30, 0, 130),
    blur: bounded(value?.blur, 2, 0, 20),
    // Legacy day/night choices also set showImage=false. Retire both overrides
    // so existing sessions use their work background and the global theme.
    showImage: true,
    muted: value?.muted === true,
  };
}
// Tab-local reading preferences, isolated by account and conversation. Raw SKs
// are only used as an in-memory namespace and never persisted to browser storage.
export function useConversationAppearance(scope: () => [string, string, string]) {
  const appearance = ref(normalize());
  watch(scope, ([owner, account, session]) => {
    const saved = readSessionUi<Record<string, ConversationAppearance>>(account, 'conversation-appearance', {});
    appearance.value = normalize(saved[session] || memory.get(owner + ':' + session));
  }, { immediate: true });
  function update(value: ConversationAppearance) {
    const [owner, account, session] = scope();
    appearance.value = normalize(value);
    memory.set(owner + ':' + session, appearance.value);
    if (memory.size > 100) memory.delete(memory.keys().next().value!);
    const saved = readSessionUi<Record<string, ConversationAppearance>>(account, 'conversation-appearance', {});
    delete saved[session];
    saved[session] = appearance.value;
    writeSessionUi(account, 'conversation-appearance', Object.fromEntries(Object.entries(saved).slice(-100)));
  }
  const style = computed(() => ({
    '--scene-brightness': String(appearance.value.brightness / 100),
    '--scene-blur': appearance.value.blur + 'px',
    '--scene-scale': String(1 + appearance.value.blur / 100),
  }));
  return { appearance, update, style };
}
