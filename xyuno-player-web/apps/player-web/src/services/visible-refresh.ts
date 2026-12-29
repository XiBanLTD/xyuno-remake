export const socialRefreshInterval = 30_000;

// One deadline after completion. Resume events often arrive together, e.g.
// visibilitychange, pageshow and online when restoring a suspended tab.
export function watchVisibleRefresh(
  refresh: () => Promise<void>,
  interval?: number,
  repeat = () => true,
  joinPending?: () => boolean,
) {
  let stopped = false, away = false, busy = false, queued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const visible = () => !stopped && !away && !document.hidden && navigator.onLine !== false;
  const run = async () => {
    if (!visible()) return;
    if (busy) { queued = true; return; }
    busy = true;
    try {
      await refresh();
    } finally {
      busy = false;
      if (queued) {
        queued = false;
        schedule();
      } else if (visible() && interval && !timer && repeat()) {
        schedule(true);
      }
    }
  };
  function schedule(periodic = false) {
    clearTimeout(timer);
    timer = undefined;
    if (visible()) timer = setTimeout(() => {
      timer = undefined;
      if (!periodic || repeat()) void run();
    }, periodic ? interval : 60);
  }
  const wake = () => {
    // Let a shared reader absorb the signal before its current snapshot settles.
    // Other refreshes (notifications, tickets) still queue a complete pass.
    if (busy && visible() && joinPending?.()) return;
    schedule();
  };
  const hide = () => { away = true; wake(); };
  const show = (event: PageTransitionEvent) => {
    if (away || event.persisted) { away = false; wake(); }
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  window.addEventListener('offline', wake);
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', show);
    window.removeEventListener('focus', wake);
    window.removeEventListener('online', wake);
    window.removeEventListener('offline', wake);
  };
}

// Older servers ignore known_version and return the usual full detail.
export function ticketRefreshPath(ticket: { id?: string; ticket_version?: string }) {
  return '/support/tickets/' + encodeURIComponent(ticket.id || '') +
    (ticket.ticket_version ? '?known_version=' + encodeURIComponent(ticket.ticket_version) : '');
}
