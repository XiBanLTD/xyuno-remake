import { playReply } from '../../../contracts/runtime/stream-playout.mjs';
import playoutSource from '../../../contracts/runtime/stream-playout.mjs?raw';
export const revealReply = playReply;

export function replyRevealScript(nonce: string, reduced: boolean) {
  return `<script nonce="${nonce}">(()=>{${playoutSource.replace('export function playReply','function playReply')}
  document.addEventListener('DOMContentLoaded',()=>{
    const root=document.querySelector('[data-card-root]');
    if(root)playReply(root,${JSON.stringify(reduced)});
  },{once:true});})();</script>`;
}
