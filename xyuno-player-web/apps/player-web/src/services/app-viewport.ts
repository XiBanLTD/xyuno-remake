/** Shared layout viewport for platform pages and body-teleported overlays.
 * Pinch zoom stays browser-controlled; it must not be mistaken for a keyboard. */
export function mountAppViewport(view: Window = window) {
  const root = view.document.documentElement, surface = view.document.body, viewport = view.visualViewport;
  const properties = ['--app-viewport-height', '--app-viewport-width', '--app-viewport-top', '--app-viewport-left'];
  let frame = 0;
  function update() {
    frame = 0;
    const unzoomed = !viewport || Math.abs(viewport.scale - 1) < .01;
    const height = unzoomed && viewport ? viewport.height : view.innerHeight;
    const width = unzoomed && viewport ? viewport.width : root.clientWidth;
    const values = [height, width, unzoomed ? viewport?.offsetTop || 0 : 0, unzoomed ? viewport?.offsetLeft || 0 : 0];
    // Author contrast guards observe root theme changes. Geometry belongs on
    // body so keyboard animation does not trigger a recolour of every bubble.
    properties.forEach((name, index) => {
      const value = values[index] + 'px';
      if (surface.style.getPropertyValue(name) !== value) surface.style.setProperty(name, value);
    });
    root.dataset.keyboardOpen = String(unzoomed && !!viewport && view.innerHeight - viewport.height > 100 &&
      (view.innerWidth <= 760 || view.matchMedia('(pointer: coarse)').matches));
  }
  function schedule() { if (!frame) frame = view.requestAnimationFrame(update); }
  update();
  view.addEventListener('resize', schedule);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  return () => {
    view.cancelAnimationFrame(frame);
    view.removeEventListener('resize', schedule);
    viewport?.removeEventListener('resize', schedule);
    viewport?.removeEventListener('scroll', schedule);
    properties.forEach(name => surface.style.removeProperty(name));
    delete root.dataset.keyboardOpen;
  };
}
