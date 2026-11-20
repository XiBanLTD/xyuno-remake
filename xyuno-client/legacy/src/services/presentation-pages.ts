/** Display-only pages. Keep text in the DOM for find, selection and assistive
 * technology; let the browser skip layout/paint outside the reading window.
 * Self-contained because the same code runs inside an opaque author frame. */
export function mountPresentationPages(root: HTMLElement, plainShowcase = false): () => void {
  const doc = root.ownerDocument, view = doc.defaultView!;
  // In srcdoc, a fragment URL can resolve against the host URL and navigate
  // away from the card. Keep local anchors in this document, including pages
  // the browser has not laid out yet. Respect author click handlers first.
  const anchor = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element | null)?.closest?.('a[href]');
    const href = link?.getAttribute('href');
    if (!href?.startsWith('#') || link?.hasAttribute('download') || (link?.getAttribute('target') && link.getAttribute('target') !== '_self')) return;
    let id; try { id = decodeURIComponent(href.slice(1)); } catch { return; }
    event.preventDefault();
    // Assign on the srcdoc window instead of resolving against the host's
    // base URL. This retains :target, hashchange and same-document history.
    view.location.hash = href;
    const target = id ? doc.getElementById(id) : root;
    target?.scrollIntoView({ block: 'start' });
    target?.focus({ preventScroll: true });
  };
  view.addEventListener('click', anchor);
  const detach = () => view.removeEventListener('click', anchor);
  if (!view.CSS?.supports('content-visibility', 'auto') || (root.textContent?.length || 0) < 24000) return detach;
  // Arbitrary scripts can depend on every descendant's layout at any time.
  // Embedded author CSS can observe the style attributes added below, unlike
  // the separately validated CSS field (e.g. p[style]{display:none}). Keep these
  // templates intact and use only the host's offscreen rendering boundary.
  if (root.querySelector('script,style,link[rel="stylesheet"]')) return detach;
  const originals = new Map<HTMLElement, string | null>();
  const plain = plainShowcase ? root.querySelector<HTMLElement>('.xyuno-showcase') : null;
  let originalText: string | undefined;
  // Only a text-only showcase may acquire page containers. Never reparent or
  // split authored HTML: selectors, event handlers and node identity survive.
  if (plain && !plain.children.length) {
    const text = plain.textContent || '', chunks: string[] = [];
    let offset = 0;
    while (offset < text.length) {
      let end = text.indexOf('\n', offset + 6000);
      if (end < 0) end = text.length; else end++;
      chunks.push(text.slice(offset, end)); offset = end;
    }
    // A single unbroken paragraph stays intact; no artificial line breaks.
    if (chunks.length > 1) {
      originalText = text;
      plain.replaceChildren(...chunks.map(text => {
        const page = doc.createElement('div');
        page.textContent = text;
        page.style.whiteSpace = 'pre-wrap';
        return page;
      }));
    }
  }
  const inlineTags = new Set(['SPAN','STRONG','EM','B','I','U','S','SMALL','MARK','BR','SUB','SUP','ABBR','TIME','CODE']);
  const flow = (element: Element) => {
    const style = view.getComputedStyle(element);
    return style.display === 'block' && style.position === 'static' && style.float === 'none' &&
      style.writingMode === 'horizontal-tb' && style.columnCount === 'auto' &&
      style.overflowX === 'visible' && style.overflowY === 'visible' && style.transform === 'none';
  };
  const eligible = (element: HTMLElement) => {
    if ((originalText === undefined && (element.textContent?.length || 0) < 240) || element.closest('details,button,a,[contenteditable],[aria-live]') || !flow(element)) return false;
    const style = view.getComputedStyle(element);
    if (style.contentVisibility !== 'visible' || style.contain !== 'none' || style.boxShadow !== 'none' || style.textShadow !== 'none' || style.filter !== 'none' || style.animationName !== 'none') return false;
    if (['::before','::after'].some(pseudo => !['none','normal','""'].includes(view.getComputedStyle(element, pseudo).content))) return false;
    // Containment must not change fixed/absolute positioning, floating
    // decorations, grids, columns, nested scrollers or active controls.
    for (let parent = element.parentElement; parent && parent !== root; parent = parent.parentElement) if (!flow(parent)) return false;
    for (const child of element.querySelectorAll('*')) {
      if (!inlineTags.has(child.tagName)) return false;
      const style = view.getComputedStyle(child);
      if (style.display !== 'inline' || style.position !== 'static' || style.float !== 'none' || style.transform !== 'none' || style.animationName !== 'none') return false;
    }
    return true;
  };
  const candidates = originalText !== undefined ? Array.from(plain!.children) as HTMLElement[]
    : Array.from(root.querySelectorAll<HTMLElement>('.xyuno-showcase p, .xyuno-showcase pre, .xyuno-showcase blockquote, .xyuno-scene-bar p, .xyuno-state-bar p'));
  const pages = candidates.filter(eligible);
  if (!pages.length) return detach;
  for (const element of pages) originals.set(element, element.getAttribute('style'));
  let active = true, printing = false, scheduled = 0, width = root.clientWidth;
  const measure = () => {
    if (!active || printing) return;
    // Measure once at the current width. Guessed text heights shift anchors
    // when unread pages appear. This deliberately pays one initial layout;
    // subsequent scrolling skips offscreen layout/paint with exact spacers.
    for (const element of pages) element.style.setProperty('content-visibility', 'visible');
    const sizes = pages.map(element => {
      const style = view.getComputedStyle(element);
      // Intrinsic size substitutes the content box, regardless of box-sizing.
      // Padding and borders still participate in layout while a page is skipped.
      return Math.max(0, element.getBoundingClientRect().height -
        parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) -
        parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth));
    });
    pages.forEach((element, index) => {
      element.style.setProperty('contain-intrinsic-size', `${sizes[index]}px`);
      element.style.setProperty('content-visibility', 'auto');
    });
    width = root.clientWidth;
  };
  const refresh = () => {
    if (!active || printing || scheduled) return;
    scheduled = requestAnimationFrame(() => { scheduled = 0; measure(); });
  };
  measure();
  const resize = new ResizeObserver(() => { if (root.clientWidth !== width) refresh(); });
  resize.observe(root);
  doc.fonts.addEventListener('loadingdone', refresh);
  // Printing is a complete document operation, not a viewport operation.
  const print = () => { printing = true; for (const element of pages) element.style.setProperty('content-visibility', 'visible'); };
  const afterPrint = () => { printing = false; refresh(); };
  view.addEventListener('beforeprint', print);
  view.addEventListener('afterprint', afterPrint);
  return () => {
    detach();
    active = false; resize.disconnect(); cancelAnimationFrame(scheduled);
    doc.fonts.removeEventListener('loadingdone', refresh);
    view.removeEventListener('beforeprint', print); view.removeEventListener('afterprint', afterPrint);
    for (const [element, style] of originals) {
      if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style);
    }
    if (originalText !== undefined && plain) plain.textContent = originalText;
  };
}

export function presentationPagesScript(nonce: string, plainShowcase: boolean) {
  return `<script nonce="${nonce}">document.addEventListener('DOMContentLoaded',()=>{const root=document.querySelector('[data-card-root]');if(root)(${mountPresentationPages.toString()})(root,${JSON.stringify(plainShowcase)});},{once:true});</script>`;
}
