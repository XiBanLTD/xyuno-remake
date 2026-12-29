// Runs in the host and in the card frame. Keep the function self-contained.
export function playReply(root, reduced = false) {
  const doc = root.ownerDocument, view = doc.defaultView;
  const motion = view.matchMedia('(prefers-reduced-motion: reduce)');
  if (doc.hidden) return () => {};
  const prose = root.matches('.xyuno-prose') ? root : root.querySelector('.xyuno-prose') || root;
  const before = root.querySelector('.xyuno-scene-bar');
  const after = root.querySelector('.xyuno-after-collapsed,.xyuno-state-bar');
  const parts = [...prose.children].filter(node=>node!==before && node!==after && !['STYLE','SCRIPT','BUTTON'].includes(node.tagName));
  const gap = Math.max(16,Math.min(90,380/Math.max(1,parts.length-1)));
  const stages = [];
  if (before) stages.push([before,0,200,-4]);
  parts.forEach((part,i)=>stages.push([part,Math.min(610,120+i*gap),220,6]));
  if (after) stages.push([after,parts.length ? stages.at(-1)[1]+400 : 0,240,6]);
  const animations = [];
  const events = ['pointerdown','wheel','touchmove','keydown','scroll'];
  const finish = () => {
    for (const animation of animations) animation.cancel();
    for (const event of events) doc.removeEventListener(event,finish,true);
    motion.removeEventListener('change',finish);
    root.removeAttribute('data-reply-revealing');
  };
  root.setAttribute('data-reply-revealing','true');
  for (const [node,start,duration,y] of stages) {
    const quiet = reduced || motion.matches;
    animations.push(node.animate(quiet ? [{opacity:0},{opacity:1}] :
      [{opacity:0,transform:'translateY('+y+'px)'},{opacity:1,transform:'translateY(0)'}],
      {duration:quiet?140:duration,delay:quiet?0:start,fill:'backwards',easing:'cubic-bezier(.2,.7,.2,1)'}));
  }
  for (const event of events) doc.addEventListener(event,finish,{passive:true,capture:true});
  motion.addEventListener('change',finish);
  Promise.allSettled(animations.map(animation=>animation.finished)).then(finish);
  return finish;
}
