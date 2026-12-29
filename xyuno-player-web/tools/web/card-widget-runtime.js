// This page lives on a dedicated, credential-free presentation site. The
// author frame can manipulate this site's document for legacy card support.
(() => {
  'use strict';
  const appOrigin = document.documentElement.dataset.appOrigin;
  const previewInit = window.__xyunoPreviewInit;
  const lifecycle = new AbortController();
  let port, child, observer, resize, root, overlays, muted = true, initialized = false, disposed = false;
  let frame = 0, bounds = '', lastState = '', playing;
  const queueFrame = window.requestAnimationFrame.bind(window), cancelFrame = window.cancelAnimationFrame.bind(window);
  const send = packet => previewInit
    ? window.parent.postMessage(packet, '*')
    : port?.postMessage(packet);
  const on = (target, name, handler, capture = false) =>
    target.addEventListener(name, handler, { capture, signal: lifecycle.signal });
  const media = () => {
    const result = [], seen = new Set();
    const scan = root => {
      for (const element of root.querySelectorAll('audio,video')) {
        if (!seen.has(element)) { seen.add(element); result.push(element); }
      }
      for (const element of root.querySelectorAll('*')) if (element.shadowRoot) scan(element.shadowRoot);
    };
    scan(document);
    return result;
  };
  const publishMedia = () => {
    const active = media().some(el => !el.paused && !el.ended);
    if (playing !== active) { playing = active; send({ type:'media', playing }); }
  };
  const mediaListeners = new Map();
  function syncMedia() {
    const current = new Set(media());
    for (const [element, remove] of mediaListeners) {
      if (!current.has(element)) { remove(); mediaListeners.delete(element); }
    }
    for (const element of current) if (!mediaListeners.has(element)) {
      const update = () => { applyMute(); publishMedia(); };
      element.addEventListener('play', update, { signal: lifecycle.signal });
      element.addEventListener('pause', update, { signal: lifecycle.signal });
      element.addEventListener('ended', update, { signal: lifecycle.signal });
      mediaListeners.set(element, () => {
        element.removeEventListener('play', update);
        element.removeEventListener('pause', update);
        element.removeEventListener('ended', update);
      });
    }
    for (const element of current) element.muted = muted;
  }
  function applyMute() {
    for (const el of media()) el.muted = muted;
    syncMedia();
  }
  const queryAll = selector => {
    const result = [], seen = new Set();
    const scan = root => {
      for (const element of root.querySelectorAll(selector)) {
        if (!seen.has(element)) { seen.add(element); result.push(element); }
      }
      for (const element of root.querySelectorAll('*')) if (element.shadowRoot) scan(element.shadowRoot);
    };
    scan(document);
    return result;
  };
  function pause() {
    const toggle = queryAll('#btn-play:has(#icon-pause)')[0];
    if (toggle) toggle.click();
    for (const el of media()) el.pause();
    publishMedia();
  }
  function measure() {
    frame = 0;
    if (overlays) { overlays.measure(); return; }
    const island = document.getElementById('censy-dynamic-island');
    if (!island) return;
    if (root !== island) { if (root) resize.unobserve(root); root = island; resize.observe(root); }
    const rect = island.getBoundingClientRect();
    const edges = {
      top: Math.max(0, Math.floor(rect.top)), left: Math.max(0, Math.floor(rect.left)),
      right: Math.min(innerWidth, Math.ceil(rect.right)), bottom: Math.min(innerHeight, Math.ceil(rect.bottom)),
    };
    const serialized = JSON.stringify(edges);
    if (bounds !== serialized) { bounds = serialized; send({ type:'rect', ...edges }); }
    const tabs = Array.from(island.querySelectorAll('.cen-tab-btn'));
    const songs = Array.from(island.querySelectorAll('.cen-song-item'));
    const state = { expanded: island.classList.contains('cen-expanded'),
      tab: Math.max(0,tabs.findIndex(el => el.classList.contains('active'))),
      track: Math.max(0,songs.findIndex(el => el.classList.contains('playing-now'))) };
    const key = JSON.stringify(state);
    if (lastState !== key) { lastState = key; send({ type:'state', state }); }
  }
  const schedule = () => { if (!disposed && !frame) frame = queueFrame(measure); };
  function restore(state) {
    const island = document.getElementById('censy-dynamic-island');
    if (!island || !state) return;
    if (typeof state.expanded === 'boolean') island.classList.toggle('cen-expanded', state.expanded);
    const tabs = island.querySelectorAll('.cen-tab-btn');
    if (Number.isSafeInteger(state.tab) && state.tab >= 0 && state.tab < tabs.length) tabs[state.tab].click();
    const tracks = island.querySelectorAll('.cen-song-item');
    if (Number.isSafeInteger(state.track) && state.track > 0 && state.track < tracks.length) {
      // The exporter starts playback in two synchronous handlers while selecting
      // a track. Restore the original handler's selection without requesting audio.
      const players = Array.from(media(), el => [el, Object.getOwnPropertyDescriptor(el, 'play')]);
      try {
        for (const [el] of players) Object.defineProperty(el, 'play', { configurable:true, value:() => Promise.resolve() });
        tracks[state.track].click();
        pause();
      } finally {
        for (const [el, previous] of players) {
          if (previous) Object.defineProperty(el, 'play', previous);
          else delete el.play;
        }
      }
    }
    applyMute();
  }
  function recognizedDynamic(packet) {
    return packet.kind === 'censy-dynamic-island' &&
      /(?:window\.)?parent\.document/.test(packet.script) &&
      packet.script.includes('censy-dynamic-island');
  }
  function previewStorage() {
    return Object.freeze({
      get length() { return 0; },
      key: () => null,
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
      clear: () => undefined,
    });
  }
  function authorFacade(storage) {
    let facade;
    facade = new Proxy(window, {
      get(target, key) {
        if (key === 'parent' || key === 'top' || key === 'opener' || key === 'window' || key === 'self') return facade;
        if (key === 'localStorage' || key === 'sessionStorage') return storage;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, key, value) {
        if (key === 'parent' || key === 'top' || key === 'opener' || key === 'window' || key === 'self') return false;
        return Reflect.set(target, key, value, target);
      },
    });
    return facade;
  }
  function dynamicSource(source) {
    if (!previewInit || !recognizedDynamic({ kind: 'censy-dynamic-island', script: source })) return source;
    const storage = previewStorage();
    const facade = authorFacade(storage);
    const key = '__xyunoPreviewAuthor', storageKey = '__xyunoPreviewStorage';
    window[key] = facade;
    window[storageKey] = storage;
    return `(function(parent,window,self,localStorage,sessionStorage){try{\n${source}\n}finally{delete globalThis.${key};delete globalThis.${storageKey};}}).call(null,globalThis.${key},globalThis.${key},globalThis.${key},globalThis.${storageKey},globalThis.${storageKey});`;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    pause();
    overlays?.dispose();
    lifecycle.abort();
    for (const remove of mediaListeners.values()) remove();
    mediaListeners.clear();
    observer?.disconnect();
    resize?.disconnect();
    cancelFrame(frame);
    child?.remove?.();
    root?.remove();
    send({type:'disposed'});
    port?.close();
  }
  function init(packet) {
    if (initialized || typeof packet.script !== 'string' || !packet.script.length || packet.script.length > 256 * 1024) {
      send({ type:'error', code:'invalid_widget_init' }); return;
    }
    initialized = true;
    muted = packet.muted !== false;
    if (previewInit && packet.kind === 'censy-dynamic-island' && !recognizedDynamic(packet)) {
      send({ type: 'error', code: 'unsupported_widget' }); dispose(); return;
    }
    for (const event of ['play', 'pause', 'ended']) on(document, event, () => { applyMute(); publishMedia(); }, true);
    on(window, 'resize', schedule);
    on(document, 'transitionend', schedule, true);
    resize = new ResizeObserver(schedule);
    observer = new MutationObserver(records => {
      if (records.some(record => record.addedNodes.length)) applyMute();
      schedule();
    });
    observer.observe(document.body, { childList:true, subtree:true, attributes:true, attributeFilter:['class','style','hidden'] });
    // A sandboxed srcdoc has an opaque origin. A nested same-origin author
    // iframe would therefore be cross-origin to this runtime and expose no
    // contentDocument. Run preview authors in the already opaque document. A
    // formal presentation still gets the dedicated child realm below.
    if (previewInit) {
      child = { contentWindow: window, contentDocument: document };
    } else {
      child = document.createElement('iframe');
      child.hidden = true;
      child.title = 'Card script';
      child.sandbox = 'allow-scripts allow-same-origin';
      child.referrerPolicy = 'no-referrer';
      document.body.appendChild(child);
    }
    window.xyunoPrepareAuthor(child.contentWindow);
    if (packet.kind === 'registered-overlay') {
      const scripts = packet.scripts ?? [packet.script];
      const failed = code => { send({type:'error',code}); dispose(); };
      if (!Array.isArray(scripts) || !scripts.length || scripts.length > 32 ||
          scripts.some(s => typeof s !== 'string') || scripts.reduce((sum,s) => sum + s.length,0) > 256 * 1024 ||
          (packet.markup?.length || 0) > 512 * 1024 || (packet.css?.length || 0) > 256 * 1024) {
        failed('OVERLAY_FALLBACK'); return;
      }
      try {
        overlays = createOverlayRegistry(child, packet, {
          send, resize, schedule, failed, mediaChanged: applyMute, ready: () => send({type:'mounted'}),
        });
        on(child.contentWindow, 'error', () => failed('CARD_SCRIPT_ERROR'));
        overlays.start(scripts);
      } catch { failed('OVERLAY_FALLBACK'); }
      return;
    }
    const script = child.contentDocument.createElement('script');
    script.textContent = dynamicSource(packet.script);
    child.contentDocument.body.appendChild(script);
    if (!document.getElementById('censy-dynamic-island')) {
      send({type:'error', code:'widget_mount_failed'}); dispose(); return;
    }
    restore(packet.state);
    applyMute();
    measure();
    send({type:'mounted'});
  }
  function connectParent(event) {
    if (port || event.source !== window.parent || event.origin !== appOrigin ||
        event.data?.type !== 'xyuno.widget.connect' || event.ports.length !== 1) return;
    port = event.ports[0];
    port.onmessage = ({data}) => {
      if (data?.type === 'init') init(data);
      if (data?.type === 'pause') pause();
      if (data?.type === 'mute' && typeof data.muted === 'boolean') { muted = data.muted; applyMute(); }
      if (data?.type === 'dispose') dispose();
    };
    send({type:'ready'});
  }
  if (previewInit) {
    on(window, 'message', event => {
      if (event.source !== window.parent || !event.data || typeof event.data !== 'object') return;
      if (event.data.type === 'pause') pause();
      if (event.data.type === 'mute' && typeof event.data.muted === 'boolean') { muted = event.data.muted; applyMute(); }
      if (event.data.type === 'dispose') dispose();
    });
    init(previewInit);
  } else on(window, 'message', connectParent);
  on(window, 'pagehide', dispose);
})();
