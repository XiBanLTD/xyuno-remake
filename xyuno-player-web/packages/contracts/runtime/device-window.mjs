import { needsRebind, reboundWindow } from './device-memory.mjs';
import { reader, totals } from './device-tree.mjs';
import { AGENT_TURN_LIMIT, FREE_RECENT_TURNS } from './device-material.mjs';

export function operation(path,method,value={}) {
  const [url,query] = path.split('?');
  const [,,,op='',item,action] = url.split('/');
  const params = new URLSearchParams(query);
  const resay = op==='candidates' && method==='POST' && !item;
  const replacement = op==='turns' && value.replace_message_id;
  const cut = replacement || (op==='rollback' && value.message_id);
  const generating = method==='POST' && (['turns','summaries','close'].includes(op) || resay);
  return {op,item,params,resay,cut,generating,restore:action==='restore',
    context:generating || op==='context',write:method!=='GET'};
}

const maxThrough = peaks => Math.max(0,...peaks.map(p=>p.through || 0));
const reversed = {reverse:true};

// Scan only ranges whose authenticated aggregates intersect the operation.
// Hints from the local ID lookup are accelerators, never proof of membership.
export async function selectWindow(head, body, load) {
  if (needsRebind(head)) return reboundWindow(selectWindow,head,body,load);
  const {roots} = head;
  const {path,method,value={},seek={}} = body;
  const {op,item,params,resay,cut,generating,restore,context,write} = operation(path,method,value);
  const {scan,visited,found} = reader(roots,load);
  const M='messages', B='conversation_memory_blocks', C='message_candidates';
  const selected = new Map();
  const add = (name,rows) => {
    for (const row of rows) if (row?.ref) selected.set(row.ref,{name,row});
  };
  // The full frozen work is needed for rendering, comparing/altering the
  // snapshot and validating a restored save. Do not send both representations.
  const saved=restore && head.attached?.['save:'+item];
  const complete=op==='view' || op==='work-preview' || (!op && (method==='GET' ||
    value.apply_work || Object.hasOwn(value,'context_policy'))) || saved && saved===head.attached.work;
  for (const [kind,ref] of Object.entries(head.attached || {})) {
    if (kind.startsWith('save:') || kind==='chatWork') continue;
    if ((write && (kind!=='saves' || op==='saves' || cut)) || op==='view' || (!op && ['work','persona'].includes(kind)) ||
        (context && kind!=='saves') || op==='work-preview' && kind==='work' ||
        op==='state' && kind==='state' || op==='saves' && kind==='saves' ||
        op==='summaries' && kind==='summary' || op==='memory-blocks' && kind==='work')
      add('attached',[kind==='work' && !complete && head.attached.chatWork ?
        {ref:head.attached.chatWork,kind:'chatWork'} : {ref,kind}]);
  }
  if (saved && saved!==head.attached.work) add('attached',[{ref:saved,kind:'savedWork'}]);
  const messages = ({lo=0,hi=Infinity,limit,reverse=true,allow=()=>true,pick=()=>true}={}) =>
    scan(M,{allow:p=>p.hi>lo && p.lo<hi && allow(p),pick:m=>m.active && m.seq>lo && m.seq<hi && pick(m),limit,reverse});
  async function find(id) {
    const seq = seek[id];
    const [m] = await messages({...(Number.isSafeInteger(seq)?{lo:seq-1,hi:seq+1}:{}),pick:m=>m.id===id,limit:1});
    if (!m) throw new Error('device_target_missing');
    return m;
  }
  const target = cut ? await find(cut) : null;
  const latest = resay || op==='candidates' || op==='view' || (op==='saves' && write && !item)
    ? await messages({limit:2}) : [];
  const before = target?.seq ?? (resay ? latest[1]?.seq : undefined) ?? Infinity;
  let tail = latest, pending=[],moreProfile=false,profileThrough;
  if (cut) {
    tail = await messages({hi:before,limit:2});
    add(M,[target,...tail]);
    await messages({lo:before-1}); // Only the invalidated suffix is rewritten.
  }
  const branchChange = cut || restore || (op==='candidates' && item && write);
  const memoryPage = op==='memory-blocks';
  const fullBlocks = memoryPage || !!value.memory_block_id;
  const turnCount = totals(roots.messages,'pairs');
  let turns = turnCount;
  if (before!==Infinity) turns = (await messages({hi:before,pick:m=>m.pair,limit:1}))[0]?.turn || 0;
  // A short answer window may not load the last archive before a cut.
  // Use the signed aggregate for complete subtrees, then inspect the edge.
  let shortEnd=maxThrough(roots[B]);
  if (shortEnd>turns) {
    shortEnd=0;
    await scan(B,{allow:p=>{
      if (p.through>turns) return p.lo<=turns;
      shortEnd=Math.max(shortEnd,p.through || 0);
      return false;
    },pick:b=>{
      if (b.active && b.kind==='short' && b.end_turn<=turns) shortEnd=Math.max(shortEnd,b.end_turn);
      return false;
    }});
  }
  const cooldown=context && head.external
    ? (await messages({hi:before,pick:m=>m.role==='assistant',limit:2})).some(m=>m.inner) : false;
  const high = head.covered < before ? head.covered : 0;
  const floor = Math.max(high,head.floor < before ? head.floor : 0);
  let restoredArchive=0;
  if (restore) {
    await scan('conversation_saves');
    const save=found.conversation_saves.get(item);
    const ranges=save?.ranges || [];
    const member=seq=>ranges.some(([a,b])=>a<=seq && seq<=b);
    // A run in a signed save denotes every sequence in that interval.
    // Skip subtrees that already have exactly the desired active set.
    const changed=await scan(M,{inactive:true,allow:p=>{
      const wanted=ranges.reduce((count,[a,b])=>count+Math.max(0,Math.min(p.to,b)-Math.max(p.from,a)+1),0);
      return wanted!==(p.count || 0) || wanted>0 && !ranges.some(([a,b])=>a<=p.lo && p.hi<=b);
    },pick:m=>member(m.seq)!==m.active});
    const page=await scan(M,{inactive:true,reverse:true,limit:50,
      allow:p=>ranges.some(([a,b])=>a<=p.to && p.from<=b),pick:m=>member(m.seq)});
    add(M,page);
    if (head.archiveStart) restoredArchive=(await scan(M,{inactive:true,reverse:true,limit:1,
      allow:p=>p.from<=head.archiveStart && ranges.some(([a,b])=>a<=p.to && p.from<=b),
      pick:m=>m.pair && m.seq<=head.archiveStart && member(m.seq)}))[0]?.turn || 0;
    if (save?.covered) await scan(M,{inactive:true,allow:p=>p.from<=save.covered && p.to>=save.covered});
    if (changed.length) {
      const lo=changed[0].seq,hi=changed.at(-1).seq;
      const affected=await scan(B,{allow:p=>p.to>=lo && p.from<=hi,pick:b=>b.end_seq>=lo && b.start_seq<=hi});
      for (const b of affected) {
        await scan(M,{inactive:true,allow:p=>p.to>=b.start_seq && p.from<=b.end_seq});
        if (b.kind==='long') await scan(B,{allow:p=>p.hi>=b.start_turn && p.lo<=b.end_turn});
      }
    }
  }
  if (fullBlocks) {
    const all = await scan(B);
    if (memoryPage) add(B,all);
    if (value.memory_block_id) {
      const b = all.find(b=>b.id===value.memory_block_id && b.active);
      if (b) {
        add(B,[b,...all.filter(m=>b.source_block_ids.includes(m.id) || m.source_block_ids.includes(b.id))]);
        add(M,await messages({lo:b.start_seq-1,hi:b.end_seq+1}));
      }
    }
  } else if (branchChange && !restore) {
    const first=cut ? turns+1 : turns;
    const crossing=await scan(B,{allow:p=>p.hi>=first,
      pick:b=>b.active && b.kind==='long' && b.start_turn<first && b.end_turn>=first});
    // The earlier children can live on other pages. They must become
    // eligible for regrouping even when their original parent is cut.
    if (crossing.length) {
      const start=Math.min(...crossing.map(b=>b.start_turn));
      await scan(B,{allow:p=>p.hi>=start && p.lo<first});
    }
  }
  if (context && !value.memory_block_id) {
    if (!head.memory) {
      add(M,await messages({lo:floor,hi:before}));
    } else {
      // Read the most recent *usable* archive suffix. The signed cost bound
      // comes from the configured model, not a fixed number of blocks.
      const blockFits = b=>b.active && b.end_turn<=turns && b.start_seq>high;
      let width=0;
      const blocks = await scan(B,{...reversed, allow:p=>p.lo<=turns && (p.short || p.long) &&
        (width < (head.capacity ?? Infinity) || !!p.unsafe),pick:b=>{
          if (!blockFits(b) || b.stale || (!head.external && b.kind==='long') ||
              (head.external && b.parent && b.parentEnd<=turns)) return false;
          width+=b.width || 0;
          return true;
        }});
      add(B,blocks);
      // Locate unarchived intervals separately. Re-enabling memory may have
      // left gaps between old short blocks, so a single end watermark is not
      // enough to decide which raw turns remain visible.
      const limit = head.external ? AGENT_TURN_LIMIT*2 : head.recentMessages && 2*Math.ceil(head.recentMessages/2);
      let remaining = limit ?? Infinity, top = before;
      const fill = async lo=>{
        if (remaining<=0 || top<=lo) return;
        const rows = await messages({lo:Math.max(high,lo),hi:top,limit:remaining});
        add(M,rows);
        remaining-=rows.length;
      };
      const end = Math.max(shortEnd,Math.min(head.archiveTurn,turns));
      // A contiguous subtree can be skipped in one step, even when all of
      // its text fell outside the answer budget.
      async function gap(peaks) {
        for (const p of [...peaks].reverse()) {
          if (remaining<=0 || !p.short || p.lo>turns) continue;
          if (p.span && p.span[1]<=turns && p.span[2]>high && p.span[3]<top) {
            await fill(p.span[3]);
            top=p.span[2];
            continue;
          }
          if (!visited.has(p.hash)) visited.set(p.hash,await load(p.hash));
          const node=visited.get(p.hash);
          if (p.level) await gap(node.children);
          else for (const b of [...node.rows].reverse()) {
            found[B].set(b.id,b);
            if (b.kind!=='short' || !blockFits(b) || b.start_seq>=top) continue;
            await fill(b.end_seq);
            top=b.start_seq;
          }
        }
      }
      if (head.external) {
        await gap(roots[B]);
        await fill(0);
      } else {
        // Select by recency even when the newest pair already has a short block.
        add(M,await messages({lo:floor,hi:before,limit:Math.min(remaining,2*FREE_RECENT_TURNS)}));
      }
      const maintenance = op==='close' || op==='summaries';
      if ((maintenance || (op==='turns' && !head.external && turns-end>=head.interval)) && turns>end)
        add(M,await messages({hi:before,allow:p=>p.hi>head.archiveStart,pick:m=>m.turn>end && m.turn<=turns}));
      if (head.external) {
        const pendingAfter = async after => {
          pending=[];
          await scan(B,{allow:p=>p.pending && (!after || p.hi>after) && p.lo<=turns && pending.length<3,pick:b=>{
            if (b.start_turn<=after) return false;
            if (pending.length===3 || !b.active || b.kind!=='short' || b.parent && b.parentEnd<=turns ||
                b.end_turn>turns) return false;
            if (pending.length && pending.at(-1).end_turn+1!==b.start_turn) pending=[];
            pending.push(b);
            return false;
          }});
          if (maintenance) {
            add(B,pending);
            const start=pending[0]?.start_turn;
            if (start) add(B,await scan(B,{allow:p=>p.lo<=start && p.hi>=start,
              pick:b=>b.kind==='long' && b.stale && b.start_turn===start}));
          }
        };
        // Keep the original selection as an ordered subset for older clients.
        // The server can request additional authenticated pages via supplements.
        await pendingAfter(0);
        if (op!=='summaries' && head.skipLong>0 && head.skipLong<=turns &&
            pending.some(b=>b.start_turn<=head.skipLong)) await pendingAfter(head.skipLong);
      }
    }
    if (resay) add(M,latest);
    if (op==='close' && head.extractProfile) {
      const batch=await messages({lo:head.watermark,pick:m=>m.role==='user',allow:p=>p.users,reverse:false,limit:101});
      moreProfile=batch.length>100;
      if (moreProfile) batch.pop();
      profileThrough=batch.at(-1)?.seq;
      add(M,batch);
    }
    if (op==='context' && params.get('include')==='prompt' && head.prompt) {
      add('generation_jobs',[head.prompt.job]);
      add('generation_steps',[head.prompt.step]);
    }
  }
  if (op==='messages' || op==='view') {
    const reverse=op==='view' || params.has('before_seq') || params.get('latest')==='true';
    const limit=op==='view'?50:Math.min(100,Math.max(1,Number(params.get('limit')||50)));
    add(M,await messages({reverse,hi:Number(params.get('before_seq')||Infinity),
      lo:Number(params.get('after_seq')||0),limit:limit+1}));
  }
  if (op==='shares' && Array.isArray(value.message_ids))
    for (const id of value.message_ids) add(M,[await find(id)]);
  if (op==='read' && value.message_id) add(M,[await find(value.message_id)]);
  if (!op && method==='PATCH' && value.model) add(M,await messages({limit:201}));
  let ranges;
  if (op==='saves' && write && !item) {
    ranges=[];
    const include=(lo,hi)=>{
      if (ranges.at(-1)?.[1]===lo-1) ranges.at(-1)[1]=hi;
      else ranges.push([lo,hi]);
    };
    async function branch(peaks) {
      for (const p of peaks) {
        if (!p.count) continue;
        if (p.hi-p.lo+1===p.count) { include(p.lo,p.hi); continue; }
        if (!visited.has(p.hash)) visited.set(p.hash,await load(p.hash));
        const node=visited.get(p.hash);
        if (p.level) await branch(node.children);
        else for (const row of node.rows) if (row.active) include(row.seq,row.seq);
      }
    }
    await branch(roots[M]);
  }
  if (cut) await scan('conversation_saves');
  if (op==='saves' || (!op && method==='DELETE')) {
    const saves=await scan('conversation_saves');
    if (restore || method==='DELETE') add('conversation_saves',saves.filter(s=>!item || s.id===item));
    if (op==='saves' && write && !item) add(M,await messages({allow:p=>p.images,pick:m=>m.image}));
  }
  if (op==='candidates' || op==='view' || restore || op==='rollback') {
    const all = (op==='candidates' && !write) || (op==='view' && params.get('candidates')!=='latest');
    const anchor = restore ? found.conversation_saves.get(item)?.anchor : tail[1]?.id;
    const seq = restore ? found.messages.get(anchor)?.seq : tail[1]?.seq;
    const list=await scan(C,{allow:p=>all || (seq>=p.lo && seq<=p.hi),pick:c=>all || c.anchor===anchor});
    add(C,list);
    if (all) for (const c of list) {
      const anchor=await scan(M,{inactive:true,pick:m=>m.id===c.anchor,limit:1});
      add(M,anchor);
    }
    if (op==='candidates' && write) {
      add(M,latest);
      add('generation_jobs',[list.find(m=>m.id===item)?.source]);
    }
  }
  if (op==='memories' || op==='saves' && write || (op==='candidates' && item) || cut || context || method==='PATCH') {
    const all=op==='memories' || op==='saves' || cut || (op==='candidates' && item);
    add('conversation_memories',await scan('conversation_memories',{pick:m=>all || m.enabled}));
  }
  if (op==='memories' && write && Array.isArray(value.source_message_ids))
    for (const id of value.source_message_ids) add(M,[await find(id)]);
  if (generating) {
    const reusable=await scan('generation_steps',{allow:p=>p.revision>=head.revision,
      pick:s=>!s.answer && s.revision===head.revision});
    add('generation_steps',reusable);
    add('generation_jobs',reusable.map(s=>s.source));
  }
  return {selected,visited,found,turns,shortEnd,before,target,tail,ranges,cooldown,restoredArchive,pending,moreProfile,profileThrough};
}
