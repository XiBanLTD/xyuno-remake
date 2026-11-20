/** Presentation only. This self-contained function also runs inside the opaque
 * author iframe; it receives no account data and never edits message text. */
export function revealReply(root: HTMLElement, reduced = false): () => void {
  const doc = root.ownerDocument, view = doc.defaultView!;
  const motion = view.matchMedia('(prefers-reduced-motion: reduce)');
  if (reduced || motion.matches || doc.hidden) return () => {};
  const blocks = Array.from(root.children).flatMap(node =>
    node.classList.contains('xyuno-prose') ? Array.from(node.children) : [node],
  ).filter((node): node is HTMLElement => node instanceof view.HTMLElement &&
    !['STYLE', 'SCRIPT'].includes(node.tagName) && view.getComputedStyle(node).display !== 'none');
  if (!blocks.length) return () => {};
  const originals = blocks.map(node => [node.style.getPropertyValue('display'), node.style.getPropertyPriority('display')]);
  const animations: Animation[] = [], timers: ReturnType<typeof setTimeout>[] = [];
  let finished = false;
  const restore = (index: number) => {
    const [value, priority] = originals[index];
    if (value) blocks[index].style.setProperty('display', value, priority);
    else blocks[index].style.removeProperty('display');
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    timers.forEach(timer => clearTimeout(timer));
    blocks.forEach((_, index) => restore(index));
    animations.forEach(animation => animation.cancel());
    root.removeAttribute('data-reply-revealing');
    motion.removeEventListener('change', finish);
    doc.removeEventListener('visibilitychange', finish);
  };
  root.setAttribute('data-reply-revealing', 'true');
  blocks.forEach(node => node.style.setProperty('display', 'none', 'important'));
  // Long replies finish within three seconds; never delay reading indefinitely.
  const interval = Math.min(260, 2400 / Math.max(1, blocks.length - 1));
  blocks.forEach((node, index) => {
    const show = () => {
      if (finished) return;
      restore(index);
      animations.push(node.animate([
        { opacity: 0, transform: 'translateY(.65em)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: 360, easing: 'cubic-bezier(.2,.65,.3,1)' }));
    };
    // Static frames forbid their own timers; trusted host calls use the host
    // scheduler. Serialized isolated calls naturally use the child scheduler.
    if (!index) show(); else timers.push(setTimeout(show, index * interval));
  });
  timers.push(setTimeout(finish, (blocks.length - 1) * interval + 380));
  motion.addEventListener('change', finish);
  doc.addEventListener('visibilitychange', finish);
  return finish;
}

export function replyRevealScript(nonce: string, reduced: boolean) {
  // Only trusted function source and a boolean are serialized, never model HTML.
  return `<script nonce="${nonce}">document.addEventListener('DOMContentLoaded',()=>{const root=document.querySelector('[data-card-root]');if(root)(${revealReply.toString()})(root,${JSON.stringify(reduced)});},{once:true});</script>`;
}
