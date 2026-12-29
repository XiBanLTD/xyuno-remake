// Input is the output of renderPresentation's assistant-only body renderer.
// Share this implementation with the opaque sandbox, which cannot expose its DOM.
export function patchReply(root: Element, html: string) {
  const incoming = root.ownerDocument.createElement('template');
  incoming.innerHTML = html;
  const key = (node: Node) => {
    if (node.nodeType !== 1) return String(node.nodeType);
    const el = node as Element;
    return [el.localName, el.id, el.getAttribute('data-slot'), el.getAttribute('data-slot-index'),
      el.classList.contains('xyuno-scene-bar'), el.classList.contains('xyuno-state-bar')].join('|');
  };
  const update = (parent: Node, next: Node) => {
    let cursor = parent.firstChild;
    for (const child of Array.from(next.childNodes)) {
      let match = cursor;
      const wanted = key(child);
      while (match && key(match) !== wanted) match = match.nextSibling;
      if (!match) {
        parent.insertBefore(child.cloneNode(true), cursor);
        continue;
      }
      if (match !== cursor) parent.insertBefore(match, cursor);
      if (match.nodeType !== 1) {
        if (match.nodeValue !== child.nodeValue) match.nodeValue = child.nodeValue;
      } else {
        const current = match as Element, fresh = child as Element;
        // A native disclosure may already have been toggled by the reader.
        const keep = (name: string) => current.localName === 'details' && name === 'open';
        for (const name of current.getAttributeNames())
          if (!keep(name) && !fresh.hasAttribute(name)) current.removeAttribute(name);
        for (const name of fresh.getAttributeNames()) {
          const value = fresh.getAttribute(name)!;
          if (!keep(name) && current.getAttribute(name) !== value) current.setAttribute(name, value);
        }
        update(current, fresh);
      }
      cursor = match.nextSibling;
    }
    while (cursor) { const remove = cursor; cursor = cursor.nextSibling; parent.removeChild(remove); }
  };
  update(root, incoming.content);
}

// Serialized into the opaque sandbox too. Check only sanitized assistant
// prose, never the surrounding panels, avatars or disclosure controls.
export function readableReply(root:Element) {
  const doc=root.ownerDocument;
  const prose=root.matches('.xyuno-prose') ? root :
    root.querySelector('.xyuno-prose[data-xyuno-role="assistant"]');
  if (!prose || !prose.isConnected) return false;
  const walker=doc.createTreeWalker(prose,5);
  for (let node=walker.nextNode();node;node=walker.nextNode()) {
    const image=node.nodeName==='IMG' && (node as HTMLImageElement).naturalWidth>0;
    if (!image && (node.nodeType!==3 || !node.nodeValue?.replace(/[\s\u200B-\u200D\uFEFF]/g,''))) continue;
    const el=image ? node as Element : node.parentElement;
    if (!el || el.closest('[hidden],[aria-hidden=true],button,.xyuno-os-panel,.xyuno-scene-bar,.xyuno-state-bar,.xyuno-default-avatar,.xyuno-pure-avatar')) continue;
    if (el.checkVisibility && !el.checkVisibility({opacityProperty:true,visibilityProperty:true})) continue;
    const range=doc.createRange();
    if (image) range.selectNode(node); else range.selectNodeContents(node);
    if ([...range.getClientRects()].some(r=>r.width>0 && r.height>0)) return true;
  }
  return false;
}

// Called in both frame types after the authored DOM has been patched.
export function replyLayout(root: HTMLElement, before: boolean, readable: typeof readableReply) {
  const panel = before && root.querySelector<HTMLElement>('.xyuno-scene-bar');
  const body = readable(root);
  const visiblePanel = panel && panel.getBoundingClientRect().height > 0 &&
    (panel.innerText.replace(/[\s\u200B-\u200D\uFEFF]/g, '') ||
      [...panel.querySelectorAll('img')].some(image => image.naturalWidth > 0));
  return {
    body,
    visible: body || !!visiblePanel,
    height: Math.ceil(Math.max(root.getBoundingClientRect().height, root.scrollHeight)),
  };
}

export function liveReplyScript(nonce: string, channel: string) {
  return `<script nonce="${nonce}">((host)=>{
    const readable=${readableReply.toString()}, patch=${patchReply.toString()}, layout=${replyLayout.toString()};
    let latest;
    const report=()=>{
      const root=document.querySelector('[data-card-root]');
      if(!root||!latest?.probe)return;
      const revision=Number(document.querySelector('meta[name="xyuno-layout-revision"]')?.content);
      host.postMessage({type:'reply-layout',channel:latest.channel,revision,probe:latest.probe,
        ...layout(root,latest.before,readable)},'*');
    };
    addEventListener('message',e=>{
      if(e.source!==host||e.data?.channel!==${JSON.stringify(channel)}||e.data.type!=='reply-body'||typeof e.data.html!=='string')return;
      const root=document.querySelector('[data-card-root]');if(!root)return;
      latest=e.data;
      root.dispatchEvent(new Event('xyuno-before-reply'));
      patch(root,latest.html);
      report();
      if(latest.final)root.dispatchEvent(new CustomEvent('xyuno-final-reply',{detail:{speech:latest.speech}}));
    });
    document.addEventListener('load',report,true);
    document.addEventListener('DOMContentLoaded',()=>host.postMessage({type:'reply-ready',channel:${JSON.stringify(channel)}},'*'),{once:true});
  })(window.parent);<\/script>`;
}
