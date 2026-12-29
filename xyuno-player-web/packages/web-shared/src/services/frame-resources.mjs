// Also embedded as literal source in the opaque card document.
export function scheduleLayout(view, callback) {
  // An opaque child document may be waiting for a paint that never arrives.
  const cancel = () => {
    view.clearTimeout(timer);
    view.cancelAnimationFrame(frame);
  };
  const run = () => { cancel(); callback(); };
  const frame = view.requestAnimationFrame(run);
  const timer = view.setTimeout(run, 100);
  return cancel;
}

export function observeOpeningProgress(root, notify) {
  const doc=root.ownerDocument,view=doc.defaultView;
  const retries = new Map(), attempted = new WeakMap();
  let last='',cancelSample,localPlaceholder=false;
  function retryExternal(img) {
    const src = img.getAttribute('src');
    if (!src || img.hasAttribute('data-asset-id') || img.hasAttribute('srcset') ||
        img.closest('picture') || !/^https:\/\//i.test(src) || attempted.get(img) === src) return;
    attempted.set(img, src);
    clearTimeout(retries.get(img));
    retries.set(img, setTimeout(() => {
      retries.delete(img);
      if (root.contains(img) && img.getAttribute('src') === src && img.complete && !img.naturalWidth)
        img.setAttribute('src', src);
    }, 2000));
  }
  function sample() {
    cancelSample=undefined;
    const rect=root.getBoundingClientRect();
    let pixels=Math.ceil(rect.height),complete=doc.readyState!=='loading' && doc.fonts.status!=='loading';
    for(const img of root.querySelectorAll('img')) {
      if (img.complete && img.naturalWidth) {
        delete img.dataset.openingPlaceholder;
        if (img.dataset.xyunoImageIssue === 'load_failed') {
          delete img.dataset.xyunoImageIssue;
          if (img.title === '图片未能加载，请检查外链或资源权限。') img.removeAttribute('title');
        }
        continue;
      }
      if (img.complete) {
        img.dataset.openingPlaceholder = 'failed';
        retryExternal(img);
      } else if (img.hasAttribute('data-xyuno-pending') || localPlaceholder) {
        img.dataset.openingPlaceholder = 'pending';
      }
      if (img.dataset.openingPlaceholder || !img.getClientRects().length) continue;
      complete=false;
      pixels=Math.min(pixels,Math.max(0,Math.floor(img.getBoundingClientRect().top-rect.top)));
    }
    const key=pixels+':'+complete;
    if(key!==last) { last=key;notify(pixels,complete); }
  }
  const schedule=()=>{cancelSample ??= scheduleLayout(view,sample);};
  const resize=new view.ResizeObserver(schedule);resize.observe(root);
  const changes=new view.MutationObserver(schedule);
  changes.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['src','srcset','hidden','data-xyuno-pending']});
  // Signed first-screen images use the same three-second layout deadline as
  // observeFrameResources. External images already get their slot at 1.2s.
  const localDeadline = setTimeout(() => { localPlaceholder = true; schedule(); },3000);
  for(const event of ['load','error'])doc.addEventListener(event,schedule,true);
  doc.fonts.addEventListener('loadingdone',schedule);doc.fonts.addEventListener('loadingerror',schedule);
  schedule();
  const dispose=()=>{
    cancelSample?.();resize.disconnect();changes.disconnect();
    clearTimeout(localDeadline);
    for (const timeout of retries.values()) clearTimeout(timeout);
    retries.clear();
    for(const event of ['load','error'])doc.removeEventListener(event,schedule,true);
    doc.fonts.removeEventListener('loadingdone',schedule);doc.fonts.removeEventListener('loadingerror',schedule);
    view.removeEventListener('pagehide',dispose);
  };
  view.addEventListener('pagehide',dispose,{once:true});
  return dispose;
}

export function observeFrameResources(root, origins, onSlow, settled = () => {}) {
  const doc = root.ownerDocument, view = doc.defaultView;
  const ownOrigins = new Set(origins), own = [], external = [];
  const fontFamilies = new Set();
  // Imported asset fonts have explicit signed URLs in a readable style sheet.
  // Cross-origin sheets (and their fonts) can finish after the first layout.
  function collectFonts(rules) {
    for (const rule of rules) {
      if (rule.type === view.CSSRule.FONT_FACE_RULE) {
        const sources=rule.style.getPropertyValue('src').matchAll(/url\(\s*["']?([^)"']+)/gi);
        for (const [,src] of sources) {
          try {
            if (ownOrigins.has(new URL(src,doc.baseURI).origin))
              fontFamilies.add(rule.style.fontFamily.replace(/^["']|["']$/g,''));
          } catch { /* Unusable URL. */ }
        }
      } else if (rule.cssRules) collectFonts(rule.cssRules);
    }
  }
  for (const sheet of doc.styleSheets) {
    try { collectFonts(sheet.cssRules); } catch { /* External stylesheet. */ }
  }
  const fonts=[...doc.fonts].filter(face=>face.status==='loading' && fontFamilies.has(face.family.replace(/^["']|["']$/g,'')));
  const started = view.performance.now();
  function classify(el) {
    let url;
    try { url = new URL(el.currentSrc || el.getAttribute('src') || '', doc.baseURI); } catch { /* no URL */ }
    if (el.matches('audio,video,source') || /\.(mp3|ogg|opus|m4a|wav|mp4|webm)$/i.test(url?.pathname || '')) return 'media';
    return el.hasAttribute('data-asset-id') || ownOrigins.has(url?.origin) ? 'own' : 'external';
  }
  for (const el of root.querySelectorAll('img,audio,video,source')) {
    const kind = classify(el);
    el.dataset.xyunoResource = kind;
    if (el.tagName !== 'IMG' || el.complete) continue;
    const box = el.getBoundingClientRect();
    if (kind === 'own' && box.top < view.innerHeight && box.bottom >= 0) own.push(el.decode().catch(() => {}));
    if (kind === 'external') external.push(el);
  }
  const pending = () => external.filter(el => el.isConnected && !el.complete);
  let notified=false;
  const complete = () => { if (!notified) { notified=true; settled(); } };
  if (!pending().length) complete();
  const placeholder = setTimeout(() => {
    for (const el of pending()) el.setAttribute('data-xyuno-pending','');
    complete();
  },1200);
  const log = setTimeout(() => {
    for (const el of pending()) {
      const box = el.getBoundingClientRect();
      onSlow({ host:new URL(el.src,doc.baseURI).hostname, elapsedMs:Math.round(view.performance.now()-started),
        firstScreen:box.bottom >= 0 && box.top < view.innerHeight });
    }
  },1500);
  const changed = event => {
    event.target?.removeAttribute?.('data-xyuno-pending');
    if (!pending().length) complete();
  };
  doc.addEventListener('load',changed,true);
  doc.addEventListener('error',changed,true);
  const dispose = () => {
    clearTimeout(placeholder); clearTimeout(log);
    doc.removeEventListener('load',changed,true); doc.removeEventListener('error',changed,true);
    view.removeEventListener('pagehide',dispose);
  };
  view.addEventListener('pagehide',dispose,{once:true});
  return { ready:Promise.all([
    Promise.race([Promise.allSettled(fonts.map(face=>face.loaded)),new Promise(resolve=>setTimeout(resolve,600))]),
    Promise.race([Promise.all(own),new Promise(resolve=>setTimeout(resolve,3000))])
  ]), dispose };
}

// Only computed paint values leave a reply frame. No author text or markup.
export function messagePalette(root) {
  const view = root.ownerDocument.defaultView;
  const prose = root.querySelector('.xyuno-prose[data-xyuno-role="assistant"]');
  if (!prose || !view) return [];
  const nodes = [prose.querySelector('.xyuno-narration'), prose.querySelector('.xyuno-dialogue, .xyuno-message')].filter(Boolean);
  if (!nodes.length) nodes.push(prose);
  return nodes.map(el => {
    const colors = [view.getComputedStyle(el).color];
    for (let node = el; node && node !== root && colors.length < 6; node = node.parentElement) {
      const color = view.getComputedStyle(node).backgroundColor;
      if (color !== 'rgba(0, 0, 0, 0)') colors.splice(1, 0, color);
    }
    return colors;
  });
}
