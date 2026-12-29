// Runs only inside the dedicated presentation document.
function createOverlayRegistry(child, packet, { send, resize, schedule, ready, failed, mediaChanged }) {
  const author = child.contentWindow, doc = child.contentDocument;
  const entries = new Map(), originalChildren = new Set(document.body.children);
  const idAllowed = id => typeof id === 'string' && id.length > 0 && id.length <= 128 && id.trim() === id;
  const warn = code => { console.warn(code); send({ type: 'warning', code }); };
  let disposed = false, mounted = false, timeout, lastBounds = '', lastRegistry = '';

  // Rehydrated HTML is data. Only explicit author scripts from init.scripts run.
  function fragment(source) {
    const template = doc.createElement('template');
    template.innerHTML = source;
    function clean(parent) {
      for (const el of Array.from(parent.children)) {
        if (/^(script|iframe|object|embed|base|meta|link|noscript|foreignobject|set|animate.*|discard)$/i.test(el.localName)) { el.remove(); continue; }
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase(), value = attr.value.replace(/[\u0000-\u0020]/g, '').toLowerCase();
          if (name.startsWith('on') || ['srcdoc', 'action', 'formaction', 'autoplay', 'is', 'srcset'].includes(name) ||
              (['href', 'xlink:href', 'src', 'data'].includes(name) && !/^(https:\/\/|#|data:image\/(png|gif|jpeg|webp);)/.test(value))) el.removeAttribute(attr.name);
        }
        clean(el.content?.nodeType === 11 ? el.content : el);
      }
    }
    clean(template.content);
    return template.content;
  }
  const markup = fragment(typeof packet.markup === 'string' ? packet.markup : '');
  const css = [typeof packet.css === 'string' ? packet.css : '', ...Array.from(markup.querySelectorAll('style'), el => el.textContent)].join('\n');
  doc.body.append(markup);
  const expectedChildren = new Set(document.body.children);

  // Parent-scoped callbacks would otherwise outlive the author iframe.
  let resources = new Set();
  const groups = new Set([resources]);
  const nativeDelay = window.setTimeout.bind(window), nativeCancel = window.clearTimeout.bind(window);
  const nextFrame = window.requestAnimationFrame.bind(window);
  const undo = [];
  const patch = (target, key, value) => {
    const prior = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
    undo.push(() => { if (prior) Object.defineProperty(target, key, prior); else delete target[key]; });
  };
  for (const target of new Set([author, window])) {
    for (const [start, stop, repeating] of [['setInterval','clearInterval',true], ['setTimeout','clearTimeout',false], ['requestAnimationFrame','cancelAnimationFrame',false]]) {
      const clock = start === 'requestAnimationFrame' ? window : author;
      const scheduleInChild = clock[start].bind(clock), cancel = clock[stop].bind(clock), handles = new Map();
      // Both realms route timers to the short-lived author window.
      if (target === window && author !== window) {
        patch(target, start, author[start]); patch(target, stop, author[stop]);
        continue;
      }
      patch(target, start, (callback, ...args) => {
        if (typeof callback !== 'function') throw new TypeError('The callback must be a function.');
        let handle;
        const group = resources;
        const release = () => { cancel(handle); handles.delete(handle); group.delete(release); };
        handle = scheduleInChild((...values) => {
          if (!repeating) { handles.delete(handle); group.delete(release); }
          const previous = resources;
          try { resources = group; callback.apply(author, values); } finally { resources = previous; }
        }, ...args);
        handles.set(handle, release); resources.add(release);
        return handle;
      });
      patch(target, stop, handle => { const release = handles.get(handle); if (release) release(); else cancel(handle); });
    }
  }
  // Registrations on detached overlay nodes die with the nodes; global
  // document and window listeners must also be removed on explicit unmount.
  for (const target of new Set([window, document, document.body, author, doc, doc.body])) {
    const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
    patch(target, 'addEventListener', (type, fn, options) => {
      add(type, fn, options);
      resources.add(() => remove(type, fn, options));
    });
  }
  const clearGroup = group => { for (const release of group) release(); group.clear(); };
  function remove(entry) {
    resize.unobserve(entry.node);
    entry.observer.disconnect();
    for (const observer of entry.mediaObservers || []) observer.disconnect();
    entry.surface.remove();
    entries.delete(entry.id);
    if (entry.group) { clearGroup(entry.group); groups.delete(entry.group); }
    mediaChanged?.();
  }
  function publish() {
    let length = 0;
    const items = [];
    for (const entry of entries.values()) {
      if (entry.restored) continue;
      const { id, source, shadow, safeArea } = entry;
      length += source.length;
      if (length <= 128 * 1024) items.push({ id, source, shadow, safeArea });
    }
    const text = JSON.stringify(items);
    if (lastRegistry !== text) { lastRegistry = text; send({ type: 'registry', items }); }
  }
  function register(node, options = {}, restored = false) {
    const { id, shadow = true, safeArea = true } = options;
    if (disposed || !idAllowed(id) || node?.nodeType !== 1 || ![doc, document].includes(node.ownerDocument) ||
        [document.body, doc.body, document.documentElement, doc.documentElement, child].includes(node)) {
      warn('OVERLAY_FALLBACK'); return null;
    }
    const previous = entries.get(id);
    if (previous && !previous.restored) { resources = previous.group; return previous.node; }
    if (!previous && entries.size >= 32) { warn('OVERLAY_FALLBACK'); return null; }
    if (previous) remove(previous);
    if (!restored && [...entries.values()].some(entry => entry.group === resources)) resources = new Set();
    if (!restored) groups.add(resources);
    const source = node.outerHTML, surface = document.createElement('div');
    surface.dataset.overlayId = id;
    surface.style.cssText = 'display:contents;--xyuno-layer-overlay:9000;--xyuno-layer-critical:100000';
    surface.style.setProperty('--xyuno-safe-top', safeArea ? '56px' : '0px');
    surface.style.setProperty('--xyuno-safe-bottom', safeArea ? '96px' : '0px');
    const root = shadow ? surface.attachShadow({ mode: 'open' }) : surface;
    if (shadow) {
      const style = document.createElement('style');
      style.textContent = ':host{font:normal 16px sans-serif;color:initial}' + css;
      root.append(style);
    }
    root.append(node);
    document.body.append(surface);
    const observer = new MutationObserver(() => { mediaChanged?.(); schedule(); });
    observer.observe(root, { childList: true, subtree: true, attributes: true });
    const mediaObservers = [];
    const watchedRoots = new Set();
    const watchShadowRoots = current => {
      if (!current || watchedRoots.has(current)) return;
      watchedRoots.add(current);
      const shadowObserver = new MutationObserver(() => { watchShadowRoots(current); mediaChanged?.(); schedule(); });
      shadowObserver.observe(current, { childList: true, subtree: true, attributes: true });
      mediaObservers.push(shadowObserver);
      for (const element of current.querySelectorAll('*')) if (element.shadowRoot) watchShadowRoots(element.shadowRoot);
    };
    watchShadowRoots(node.shadowRoot);
    entries.set(id, { id, node, surface, observer, mediaObservers, source, shadow: !!shadow, safeArea: !!safeArea, restored, group: restored ? null : resources });
    resize.observe(node);
    mediaChanged?.();
    if (!restored) { nativeCancel(timeout); publish(); }
    // An initially clipped frame can have its animation frames throttled.
    // Publish the initial hit region before asking the host to reveal it.
    measure();
    schedule();
    if (!restored && !mounted) { mounted = true; ready(); }
    return node;
  }
  function unmount(id) {
    const entry = entries.get(id);
    if (!entry) return false;
    remove(entry); publish(); measure(); schedule();
    return true;
  }
  const api = Object.freeze({ mount: (node, options) => register(node, options), unmount });
  author.xyuno = Object.freeze({ overlay: api });

  function measure() {
    const rects = [];
    for (const {node} of entries.values()) {
      for (const r of node.getClientRects()) {
        const rect = { left: Math.max(0, Math.floor(r.left)), top: Math.max(0, Math.floor(r.top)),
          right: Math.min(innerWidth, Math.ceil(r.right)), bottom: Math.min(innerHeight, Math.ceil(r.bottom)) };
        if (rect.left < rect.right && rect.top < rect.bottom) rects.push(rect);
      }
    }
    const key = JSON.stringify(rects);
    if (lastBounds !== key) { lastBounds = key; send({ type: 'rects', rects }); }
  }
  function start(scripts) {
    let length = 0;
    for (const item of Array.isArray(packet.registry) ? packet.registry.slice(0, 32) : []) {
      if (!item || typeof item.source !== 'string' || (length += item.source.length) > 128 * 1024) continue;
      const node = fragment(item.source).firstElementChild;
      if (node && idAllowed(item.id)) register(doc.adoptNode(node), item, true);
    }
    const run = () => {
      if (disposed) return;
      for (const source of scripts) {
        if (disposed) return;
        resources = new Set();
        groups.add(resources);
        const script = doc.createElement('script');
        script.textContent = source;
        doc.body.append(script);
        if (doc === document) expectedChildren.add(script);
      }
      for (const entry of [...entries.values()]) if (entry.restored) remove(entry);
      measure();
    };
    timeout = nativeDelay(() => failed('CARD_TIMEOUT'), 3000);
    if (entries.size) { measure(); nextFrame(() => nextFrame(run)); }
    else run();
  }
  function dispose() {
    if (disposed) return;
    disposed = true; nativeCancel(timeout);
    for (const entry of entries.values()) remove(entry);
    for (const node of Array.from(document.body.children)) {
      if (originalChildren.has(node)) continue;
      if (!expectedChildren.has(node)) warn('OVERLAY_UNTRACKED');
      node.remove();
    }
    for (const group of groups) clearGroup(group);
    groups.clear();
    for (const restore of undo.reverse()) restore();
  }
  return { start, measure, dispose };
}
