// Only the shelf shares motion. Keep sensor events independent of UI rendering.
export function mountShelfHolo(root: HTMLElement) {
  const interval = 1000 / 15;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const visible = new Set<HTMLElement>();
  const orientationApi = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
    requestPermission?: () => Promise<string>;
  };
  let permitted = !orientationApi?.requestPermission, requested = false;
  let running = false, frame = 0, previous = 0, speed = 0, x = 0, y = 0;
  let last: { beta: number; gamma: number } | undefined, base = 0;
  let pointerCard: HTMLElement | null = null;

  function reset(layer: HTMLElement) {
    for (const key of ['--flash', '--hx', '--hy']) layer.style.removeProperty(key);
  }
  const viewport = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const layer = entry.target as HTMLElement;
      if (entry.isIntersecting && root.contains(layer)) visible.add(layer);
      else if (visible.delete(layer)) reset(layer);
    }
  });
  function track(node: Node, add: boolean) {
    if (!(node instanceof Element)) return;
    const layers = node.matches('.holo') ? [node as HTMLElement] : node.querySelectorAll<HTMLElement>('.holo');
    for (const layer of layers) {
      if (add) viewport.observe(layer);
      else { viewport.unobserve(layer); visible.delete(layer); }
    }
  }
  const cards = new MutationObserver(records => {
    for (const record of records) {
      record.removedNodes.forEach(node => track(node, false));
      record.addedNodes.forEach(node => track(node, true));
    }
  });
  cards.observe(root, { childList: true, subtree: true });
  track(root, true);

  function paint(now: number) {
    frame = 0;
    if (now - previous >= interval - 0.5) {
      previous = now;
      if (speed < 0.02) speed = 0;
      for (const layer of visible) {
        if (!speed || (pointerCard && !pointerCard.contains(layer))) { reset(layer); continue; }
        layer.style.setProperty('--flash', Math.min(1, speed / 5).toFixed(3));
        layer.style.setProperty('--hx', x.toFixed(1));
        layer.style.setProperty('--hy', y.toFixed(1));
      }
      // Match the former 60 Hz fade over four frames.
      speed *= 0.9 ** 4;
    }
    if (speed && visible.size) frame = requestAnimationFrame(paint);
    else speed = 0;
  }
  function trigger(beta: number, gamma: number, delta: number) {
    if (!visible.size || (delta < 0.02 && !speed)) return;
    speed = speed * 0.72 + Math.min(30, delta) * 0.28;
    x = Math.max(-60, Math.min(60, gamma * 2));
    y = Math.max(-60, Math.min(60, beta * 2.4));
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function orient({ beta, gamma }: DeviceOrientationEvent) {
    if (beta == null || gamma == null) return;
    if (!last) base = beta;
    else {
      pointerCard = null;
      trigger(beta - base, gamma, Math.abs(beta - last.beta) + Math.abs(gamma - last.gamma));
    }
    last = { beta, gamma };
  }
  function pointer(event: PointerEvent) {
    const card = (event.target as Element).closest<HTMLElement>('.role-card');
    if (!card) return;
    pointerCard = card;
    const rect = card.getBoundingClientRect();
    const u = (event.clientX - rect.left) / rect.width * 2 - 1;
    const v = (event.clientY - rect.top) / rect.height * 2 - 1;
    trigger(v * 25, u * 30, (Math.abs(u) + Math.abs(v)) * 3);
  }
  async function permission(event: PointerEvent) {
    if (requested || permitted || !(event.target as Element).closest('.role-card')) return;
    requested = true;
    try {
      permitted = await orientationApi.requestPermission!() === 'granted';
      if (permitted && running) window.addEventListener('deviceorientation', orient);
    } catch { /* Pointer effects remain available. */ }
  }
  function stop() {
    running = false;
    window.removeEventListener('deviceorientation', orient);
    root.removeEventListener('pointerdown', permission);
    root.removeEventListener('pointermove', pointer);
    cancelAnimationFrame(frame);
    frame = speed = 0;
    last = undefined;
    pointerCard = null;
    visible.forEach(reset);
  }
  function sync() {
    const enabled = !document.hidden && !motion.matches && !document.querySelector('dialog[open], [aria-modal="true"]');
    if (enabled === running) return;
    if (!enabled) return stop();
    running = true;
    if (permitted) window.addEventListener('deviceorientation', orient);
    else root.addEventListener('pointerdown', permission);
    root.addEventListener('pointermove', pointer, { passive: true });
  }
  const overlays = new MutationObserver(sync);
  overlays.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'aria-modal'] });
  document.addEventListener('visibilitychange', sync);
  motion.addEventListener('change', sync);
  sync();
  return () => {
    stop();
    motion.removeEventListener('change', sync);
    document.removeEventListener('visibilitychange', sync);
    overlays.disconnect();
    cards.disconnect();
    viewport.disconnect();
  };
}
