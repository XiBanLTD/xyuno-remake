import { BusinessEvents } from '../../../../packages/web-shared/src/services/business-events';

/** Resume a durable request, never create a new turn. A socket only wakes an
 * authoritative HTTP lookup; missed events still have a bounded polling path. */
export function startSessionRecovery(
  key: string,
  requestId: () => string | undefined,
  query: (signal: AbortSignal) => Promise<boolean>,
  onUnavailable: (error?: unknown) => void,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let events: BusinessEvents | undefined;
  let subscribed = false, inFlight = false, wakePending = false;
  let delay = 1000, nextSubscription = 0, subscriptionId = '';
  const offline = () => navigator.onLine === false;
  const hidden = () => document.visibilityState === 'hidden';
  const closeEvents = () => {
    const previous = events;
    events = undefined;
    subscribed = false;
    previous?.close();
  };
  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (!controller.signal.aborted) timer = setTimeout(() => void check(), ms);
  };
  const subscribe = () => {
    const id = requestId();
    if (id !== subscriptionId) { closeEvents(); subscriptionId = id || ''; nextSubscription = 0; }
    if (!id || events || Date.now() < nextSubscription || hidden() || offline()) return;
    const stream = new BusinessEvents(key);
    events = stream;
    nextSubscription = Date.now() + 15000;
    // Reconnection does not replay old audio. Only task completion is needed.
    void stream.open(id, controller.signal, () => {}).then(() => {
      if (events !== stream || controller.signal.aborted) return;
      subscribed = true;
      return stream.done;
    }).then(() => {
      if (events !== stream || controller.signal.aborted) return;
      closeEvents();
      wake();
    }, () => {
      if (events !== stream || controller.signal.aborted) return;
      closeEvents();
      schedule(1000);
    });
  };
  async function check() {
    if (controller.signal.aborted) return;
    if (inFlight) { wakePending = true; return; }
    if (offline()) { onUnavailable(); schedule(30000); return; }
    inFlight = true;
    try {
      if (!await query(controller.signal)) { stop(); return; }
      if (!controller.signal.aborted) subscribe();
    } catch (error) {
      if (controller.signal.aborted) return;
      onUnavailable(error);
      // Invalid identity/ownership needs user action, not an endless retry.
      if ([401, 403, 404].includes(Number((error as { status?: number })?.status))) { stop(); return; }
    } finally {
      inFlight = false;
      if (!controller.signal.aborted) {
        schedule(wakePending ? 0 : hidden() ? 30000 : subscribed ? 15000 : delay);
        wakePending = false;
        delay = Math.min(8000, delay * 2);
      }
    }
  }
  function wake() {
    delay = 1000;
    if (inFlight) wakePending = true;
    else schedule(0);
  }
  function visibility() {
    if (hidden()) { closeEvents(); schedule(30000); }
    else { nextSubscription = 0; wake(); }
  }
  function network() {
    closeEvents(); nextSubscription = 0;
    if (offline()) { onUnavailable(); schedule(30000); }
    else wake();
  }
  function stop() {
    if (controller.signal.aborted) return;
    controller.abort();
    clearTimeout(timer);
    closeEvents();
    window.removeEventListener('online', network);
    window.removeEventListener('offline', network);
    document.removeEventListener('visibilitychange', visibility);
  }
  window.addEventListener('online', network);
  window.addEventListener('offline', network);
  document.addEventListener('visibilitychange', visibility);
  schedule(0);
  return stop;
}
