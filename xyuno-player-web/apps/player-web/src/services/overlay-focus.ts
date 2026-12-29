/** Platform L2/L3 focus ownership. Does not descend into author documents. */
export function manageOverlayFocus(doc: Document) {
  const selector = '[aria-modal="true"],dialog[open]';
  const owners = new Map<HTMLElement, HTMLElement | null>();
  let top: HTMLElement | undefined;
  const focusables = (node: HTMLElement) => [...node.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])')]
    .filter(el => el.getClientRects().length && !el.closest('[hidden],[inert]'));
  function sync() {
    for (const [node, trigger] of owners) if (!node.isConnected || !node.matches(selector)) {
      owners.delete(node);
      if (node === top && trigger?.isConnected) trigger.focus({ preventScroll: true });
    }
    const nodes = [...doc.querySelectorAll<HTMLElement>(selector)];
    for (const node of nodes) if (!owners.has(node)) owners.set(node, doc.activeElement as HTMLElement | null);
    const next = nodes.at(-1);
    for (const node of nodes) {
      const suspended = node !== next && !node.contains(next || null);
      node.toggleAttribute('data-overlay-suspended', suspended);
      node.inert = suspended;
    }
    if (next && next !== top) {
      if (!next.contains(doc.activeElement)) (focusables(next)[0] || next).focus({ preventScroll: true });
    }
    top = next;
  }
  function keydown(event: KeyboardEvent) {
    if (!top || event.key !== 'Tab') return;
    const items = focusables(top), first = items[0], last = items.at(-1);
    if (!first) { event.preventDefault(); return; }
    if (!top.contains(doc.activeElement) || (event.shiftKey ? doc.activeElement === first : doc.activeElement === last)) {
      event.preventDefault(); (event.shiftKey ? last : first)?.focus({ preventScroll: true });
    }
  }
  function backdrop(event: MouseEvent) {
    // L3 decisions are dismissed through an explicit action, not an accidental
    // tap on the backdrop. L2 drawers retain their existing outside dismissal.
    const scrim = top?.closest('.modal-scrim,.support-chat-overlay,.crop-overlay');
    if ((scrim && event.target === scrim) || (top?.matches('dialog[open]') && event.target === top)) {
      event.preventDefault(); event.stopPropagation();
    }
  }
  const observer = new MutationObserver(sync);
  observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-modal','open'] });
  doc.addEventListener('keydown', keydown, true);
  doc.addEventListener('click', backdrop, true);
  sync();
  return () => { observer.disconnect(); doc.removeEventListener('keydown', keydown, true); doc.removeEventListener('click', backdrop, true); };
}
