import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { OpusRecorder } from './audio';

export function useHoldRecording(enabled: Ref<boolean>, recorded: (data: Uint8Array) => void, feedback: (message: string) => void) {
  const phase = ref<'idle' | 'preparing' | 'recording' | 'limit' | 'finishing'>('idle');
  const cancelOnRelease = ref(false);
  const label = computed(() => {
    if (phase.value === 'idle') return '';
    if (cancelOnRelease.value) return '松开取消';
    if (phase.value === 'preparing') return '正在打开麦克风…';
    if (phase.value === 'limit') return '已录满 28 秒，松开发送';
    if (phase.value === 'finishing') return '正在处理录音…';
    return '录音中 · 松开发送，上滑取消';
  });
  let hold: { id: number; x: number; y: number; target: HTMLTextAreaElement; focusOnTap: boolean } | undefined;
  let recorder: OpusRecorder | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function releasePointer() {
    const pointer = hold;
    hold = undefined;
    clearTimeout(timer);
    if (pointer?.target.hasPointerCapture(pointer.id)) pointer.target.releasePointerCapture(pointer.id);
  }
  function cancel() {
    releasePointer();
    recorder?.cancel();
    recorder = undefined;
    cancelOnRelease.value = false;
    phase.value = 'idle';
  }
  function failure(error: unknown) {
    const name = (error as Error)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') feedback('麦克风未获授权，请在浏览器中允许录音。');
    else if (name === 'NotFoundError') feedback('没有找到可用的麦克风。');
    else feedback((error as Error)?.message || '录音失败，请重试。');
  }
  async function start() {
    if (!hold || !enabled.value) return cancel();
    const active = recorder = new OpusRecorder();
    phase.value = 'preparing';
    try {
      await active.start(() => {
        if (active === recorder && phase.value === 'recording') phase.value = 'limit';
      });
      if (active === recorder) phase.value = 'recording';
    } catch (error) {
      if (active !== recorder) return;
      cancel();
      failure(error);
    }
  }
  function down(event: PointerEvent) {
    if (!enabled.value || !event.isPrimary || event.button !== 0 || hold || recorder) return;
    const target = event.currentTarget as HTMLTextAreaElement;
    const focusOnTap = !target.value && document.activeElement !== target;
    if (focusOnTap) event.preventDefault();
    hold = { id: event.pointerId, x: event.clientX, y: event.clientY, target, focusOnTap };
    target.setPointerCapture(event.pointerId);
    timer = setTimeout(() => void start(), 450);
  }
  function move(event: PointerEvent) {
    if (!hold || event.pointerId !== hold.id) return;
    if (phase.value === 'idle') {
      if (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 12) cancel();
    } else cancelOnRelease.value = hold.y - event.clientY >= 48;
  }
  async function up(event: PointerEvent) {
    if (!hold || event.pointerId !== hold.id) return;
    const { target, focusOnTap, y } = hold;
    const discard = cancelOnRelease.value || y - event.clientY >= 48;
    releasePointer();
    if (discard || !enabled.value) return cancel();
    if (phase.value === 'idle') {
      if (focusOnTap) target.focus();
      return;
    }
    if (phase.value === 'preparing') {
      cancel();
      feedback('麦克风尚未就绪，授权后请再次长按。');
      return;
    }
    const active = recorder;
    if (!active) return;
    phase.value = 'finishing';
    try {
      const data = await active.stop();
      if (active === recorder && enabled.value) {
        recorder = undefined;
        phase.value = 'idle';
        recorded(data);
      }
    } catch (error) {
      if (active !== recorder) return;
      cancel();
      failure(error);
    }
  }
  function interrupted(event: PointerEvent) {
    if (event.pointerId === hold?.id) cancel();
  }
  function contextMenu(event: Event) {
    if (hold && (phase.value !== 'idle' || !hold.target.value)) event.preventDefault();
  }
  function hidden() { if (document.hidden) cancel(); }
  onMounted(() => {
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('blur', cancel);
  });
  watch(enabled, value => { if (!value) cancel(); }, { flush: 'sync' });
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('blur', cancel);
    cancel();
  });
  return { label, down, move, up, interrupted, contextMenu, cancel };
}
