import { completeMemoryTurns } from './device-material.mjs';
import { reader, updateTree } from './device-tree.mjs';

export const MEMORY_VERSION=1;
const B='conversation_memory_blocks';

export function needsRebind(head) {
  return head.memoryVersion===undefined && head.roots[B].length>0;
}

// A long memory can match the restored messages and still describe an older
// revision of a child. Rebuild links only after all source flags are final.
// An untouched parent on a partially visited page keeps its signed verdict.
export function bindParents(blocks,prior) {
  for (const b of blocks.values()) {
    if (b.kind!=='long') continue;
    const old=prior?.get(b.id);
    b.stale=b.source_block_ids.some((id,i)=>{
      const child=blocks.get(id);
      if (child) return child.revision!==b.source_block_revisions[i];
      return !old || old.ref!==b.ref || old.active!==b.active || old.stale;
    });
    for (const id of b.source_block_ids) {
      const child=blocks.get(id);
      if (!child) continue;
      if (b.active && !b.stale && child.active) {
        child.parent=b.id;
        child.parentEnd=b.end_turn;
      } else if (child.parent===b.id) {
        delete child.parent;
        delete child.parentEnd;
      }
    }
  }
}

export async function digest(bytes) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(bytes));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

// Only proof pages intersecting a memory source are needed. The active message
// bounds and turn ordinals come from the signed message tree, never from blocks.
export async function readMemorySources(head,load) {
  const {scan,visited,found}=reader(head.roots,load);
  const blocks=await scan(B);
  const spans=[];
  for (const b of blocks.sort((a,b)=>a.start_seq-b.start_seq)) {
    const span=spans.at(-1);
    if (span && b.start_seq<=span.end+1) span.end=Math.max(span.end,b.end_seq);
    else spans.push({start:b.start_seq,end:b.end_seq});
  }
  let i=0;
  const messages=await scan('messages',{allow:p=>{
    while (i<spans.length && spans[i].end<p.lo) i++;
    return i<spans.length && spans[i].start<=p.hi;
  },pick:m=>m.active});
  return {original:found[B],messages,visited};
}

export async function rebindMemory(head,load) {
  const {original,messages,visited}=await readMemorySources(head,load);
  // A restored branch can include messages that were inactive during the v2
  // conversion and have no cached turn ordinal. Match actual pairs by source.
  const turns=completeMemoryTurns(messages),blocks=new Map();
  const starts=new Map(turns.map(({user},i)=>[user.seq,i]));
  for (const row of original.values()) {
    const first=starts.get(row.start_seq);
    const count=row.end_turn-row.start_turn+1;
    const source=first===undefined ? [] : turns.slice(first,first+count);
    const active=source.length===count && source.at(-1).assistant.seq===row.end_seq &&
      source.every(({assistant},i)=>!assistant.turn || assistant.turn===row.start_turn+i) &&
      await digest(JSON.stringify(source.flatMap(t=>[t.user.id,t.assistant.id])))===row.source;
    const block={...row,active,stale:false};
    delete block.parent;
    delete block.parentEnd;
    blocks.set(row.id,block);
  }
  bindParents(blocks);
  return {original,blocks,visited};
}

// Direct reads and writes without a prior upgrade must use corrected aggregates
// too. Temporary keys stay inside this traversal. Only original proofs go on wire.
export async function reboundWindow(select,head,body,load) {
  const rebound=await rebindMemory(head,load);
  const view=new Map();
  const roots=updateTree(B,head.roots[B],rebound.visited,rebound.blocks,[],node=>{
    const key=Symbol();
    view.set(key,node);
    return key;
  },()=>{});
  const next={...head,memoryVersion:MEMORY_VERSION,roots:{...head.roots,[B]:roots}};
  const result=await select(next,body,h=>view.get(h) ?? rebound.visited.get(h) ?? load(h));
  for (const key of view.keys()) result.visited.delete(key);
  for (const [h,node] of rebound.visited) result.visited.set(h,node);
  result.found[B]=rebound.blocks;
  result.rebound=rebound;
  return result;
}
