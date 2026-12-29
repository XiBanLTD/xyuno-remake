// Embedded in the isolated player document before the author's script runs.
((host, channel) => {
  document.addEventListener('DOMContentLoaded', () => {
    const island = document.getElementById('censy-dynamic-island');
    if (!island) return;
    let x, y = 45, drag, suppressClick = false, lastBounds;
    function place() {
      const width = island.offsetWidth, height = island.offsetHeight;
      const left = Math.max(0, Math.min(x ?? (innerWidth-width)/2, innerWidth-width));
      const top = Math.max(0, Math.min(y, innerHeight-height));
      island.style.setProperty('left', left+'px', 'important');
      island.style.setProperty('top', top+'px', 'important');
      const bounds = [top,Math.max(0,innerWidth-left-width),Math.max(0,innerHeight-top-height),left];
      const key = bounds.join(',');
      if (lastBounds !== key) host.postMessage({channel,type:'island-bounds',bounds},'*');
      lastBounds = key;
    }
    const handle = island.querySelector('#cen-trigger') || island;
    handle.style.touchAction = 'none';
    handle.addEventListener('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) return;
      const rect = island.getBoundingClientRect();
      drag = {id:e.pointerId,startX:e.clientX,startY:e.clientY,left:rect.left,top:rect.top};
      suppressClick = false;
    });
    handle.addEventListener('pointermove', e => {
      if (drag?.id !== e.pointerId) return;
      const dx=e.clientX-drag.startX, dy=e.clientY-drag.startY;
      if (!suppressClick && Math.hypot(dx,dy)<5) return;
      if (!suppressClick) handle.setPointerCapture(e.pointerId);
      suppressClick = true;
      x=Math.max(0,Math.min(drag.left+dx,innerWidth-island.offsetWidth));
      y=Math.max(0,Math.min(drag.top+dy,innerHeight-island.offsetHeight));
      place();
    });
    handle.addEventListener('pointercancel', () => { drag=undefined; });
    handle.addEventListener('pointerup', e => {
      if (drag?.id !== e.pointerId) return;
      drag=undefined;
      if (e.pointerType==='touch' && !suppressClick) {
        handle.click();
        suppressClick=true;
      }
    });
    handle.addEventListener('click', e => {
      if (suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); suppressClick=false; }
    },true);
    const observer=new ResizeObserver(place);
    observer.observe(island);
    window.addEventListener('resize',place);
    window.addEventListener('pagehide',()=>{ observer.disconnect();window.removeEventListener('resize',place); },{once:true});
    place();
  },{once:true});
})(window.parent, XYUNO_CHANNEL);
