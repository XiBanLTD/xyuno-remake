import { scheduleLayout } from './frame-resources.mjs';
import resourcesSource from './frame-resources.mjs?raw';

export async function initialFrameHeight(root: HTMLElement, ready:Promise<unknown>) {
  const doc = root.ownerDocument, view = doc.defaultView!;
  root.getBoundingClientRect();
  await ready;
  await new Promise<void>(resolve=>scheduleLayout(view,resolve));
  return Math.min(12000,Math.max(32,Math.ceil(Math.max(root.scrollHeight,root.getBoundingClientRect().height))));
}

export function initialFrameLayoutScript(nonce: string, channel: string, revision: number, origins:string[], opening=false) {
  return `<script nonce="${nonce}">((host)=>{
    ${resourcesSource.replaceAll('export function ','function ')}
    const measure=async()=>{
      const root=document.querySelector('[data-card-root]');
      if(!root)return;
      const palette=messagePalette(root);
      if(palette.length)host.postMessage({type:'reply-palette',channel:${JSON.stringify(channel)},revision:${revision},palette},'*');
      if (${opening}) observeOpeningProgress(root,(pixels,complete)=>host.postMessage({
        type:'opening-progress',channel:${JSON.stringify(channel)},revision:${revision},pixels,complete},'*'));
      root.getBoundingClientRect();
      await observeFrameResources(root,${JSON.stringify(origins).replaceAll('<','\\u003c')},info=>
        host.postMessage({type:'external-asset-slow',channel:${JSON.stringify(channel)},revision:${revision},info},'*'),
        ()=>host.postMessage({type:'external-settled',channel:${JSON.stringify(channel)},revision:${revision}},'*')).ready;
      await new Promise(resolve=>scheduleLayout(window,resolve));
      const height=Math.min(12000,Math.max(32,Math.ceil(Math.max(root.scrollHeight,root.getBoundingClientRect().height))));
      host.postMessage({type:'layout-ready',channel:${JSON.stringify(channel)},revision:${revision},height},'*');
    };
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',measure,{once:true});else measure();
  })(window.parent);</script>`;
}
