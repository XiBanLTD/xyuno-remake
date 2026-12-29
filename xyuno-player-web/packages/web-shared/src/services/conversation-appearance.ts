import { computed, ref, watch, type InjectionKey, type Ref } from 'vue';
import { manualBrightness, rememberBrightness, readSessionUi, writeSessionUi } from './session-ui';

export interface ConversationAppearance {
  brightness: number;
  brightnessSource?: 'auto' | 'manual';
  blur: number;
  showImage: boolean;
  muted?: boolean;
}
export const conversationAppearanceKey: InjectionKey<Ref<ConversationAppearance>> = Symbol('conversation-appearance');
// Keep automatic defaults separate so opening new chats never evicts manual choices.
const defaults = new Map<string, number>();
const defaultSection = 'conversation-auto-brightness';
const memory = new Map<string, ConversationAppearance>();
function normalize(value?: Partial<ConversationAppearance>): ConversationAppearance {
  const bounded = (n: unknown, fallback: number, min: number, max: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  return {
    brightness: bounded(value?.brightness, 30, 0, 130),
    ...(value?.brightnessSource ? { brightnessSource: value.brightnessSource } : {}),
    blur: bounded(value?.blur, 2, 0, 20),
    // Legacy day/night choices also set showImage=false. Retire both overrides
    // so existing sessions use their work background and the global theme.
    showImage: true,
    muted: value?.muted === true,
  };
}
// Manual brightness is local to this browser, other settings to this tab. Raw SKs
// are only used as an in-memory namespace and never persisted to browser storage.
export function useConversationAppearance(scope: () => [string, string, string]) {
  const appearance = ref(normalize());
  let canInitialize = false;
  let migratedAccount = '';
  watch(scope, ([owner, account, session]) => {
    const saved = readSessionUi<Record<string, ConversationAppearance>>(account, 'conversation-appearance', {});
    // Migrate the tab's pre-upgrade choices before it closes, even for other rooms.
    if (account && migratedAccount !== account) {
      for (const [id, item] of Object.entries(saved)) {
        if (item && item.brightnessSource !== 'auto' && manualBrightness(account, id) === undefined)
          rememberBrightness(account, id, item.brightness);
      }
      migratedAccount = account;
    }
    const manual = manualBrightness(account, session);
    const previous = saved[session] || memory.get(owner + ':' + session);
    const automatic = readSessionUi<Record<string, number>>(account, defaultSection, {})[session]
      ?? defaults.get(owner + ':' + session);
    // Even a legacy 0 or 30 is an explicit choice, not a missing setting.
    canInitialize = manual === undefined && !!session && !Number.isFinite(previous?.brightness) && !Number.isFinite(automatic);
    appearance.value = normalize(manual !== undefined ? { ...previous, brightness: manual }
      : previous || { brightness: automatic });
  }, { immediate: true });
  function initializeBrightness(calculate: () => number) {
    if (!canInitialize) return;
    const [owner, account, session] = scope();
    const saved = readSessionUi<Record<string, ConversationAppearance>>(account, 'conversation-appearance', {});
    if (!session || Number.isFinite(saved[session]?.brightness)) return;
    const manual = manualBrightness(account, session);
    if (manual !== undefined) {
      appearance.value = { ...appearance.value, brightness: manual };
      canInitialize = false;
      return;
    }
    const brightness = calculate();
    canInitialize = false;
    appearance.value = { ...appearance.value, brightness };
    defaults.set(owner + ':' + session, brightness);
    if (defaults.size > 100) defaults.delete(defaults.keys().next().value!);
    const values = readSessionUi<Record<string, number>>(account, defaultSection, {});
    values[session] = brightness;
    writeSessionUi(account, defaultSection, Object.fromEntries(Object.entries(values).slice(-100)));
  }
  function update(value: ConversationAppearance) {
    canInitialize = false;
    const [owner, account, session] = scope();
    const moved = value.brightness !== appearance.value.brightness;
    const manual = moved ? undefined : manualBrightness(account, session);
    appearance.value = normalize({ ...value, brightness: manual ?? value.brightness,
      brightnessSource: moved || manual !== undefined || value.brightnessSource === 'manual' ? 'manual' : 'auto' });
    if (moved) rememberBrightness(account, session, appearance.value.brightness);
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
  return { appearance, update, style, initializeBrightness };
}
