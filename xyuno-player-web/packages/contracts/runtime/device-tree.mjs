// An ordered forest of immutable, content-addressed pages. The authenticated
// peaks are sufficient to append: joining two peaks never reads their children.
// A changed row copies only the path to its leaf. Nodes contain no plaintext.
export const relations = ['messages','conversation_memory_blocks','conversation_memories',
  'conversation_saves','message_candidates','generation_jobs','generation_steps'];

export function totals(peaks, key) {
  return peaks.reduce((n,p) => n + (p[key] || 0),0);
}

function bounds(nodes) {
  const group = {};
  for (const k of ['count','users','branches','turns','emitted','rejected','pairs','images','short','long','pending','size']) {
    const n = totals(nodes,k);
    if (n) group[k] = n;
  }
  for (const [key,fn] of [['from',Math.min],['to',Math.max],['lo',Math.min],['hi',Math.max],['through',Math.max],['revision',Math.max]]) {
    const values = nodes.map(n=>n[key]).filter(Number.isFinite);
    if (values.length) group[key] = fn(...values);
  }
  if (nodes.some(n=>n.unsafe)) group.unsafe=true;
  const parts=nodes.filter(n=>n.short);
  if (parts.length && parts.every((n,i)=>n.span && (!i || n.span[0]===parts[i-1].span[1]+1)))
    group.span=[parts[0].span[0],parts.at(-1).span[1],parts[0].span[2],parts.at(-1).span[3]];
  return group;
}

function stats(name,row) {
  if (name === 'messages') {
    if (!row.active) return {from:row.seq,to:row.seq};
    const assistant = row.role === 'assistant' && row.seq > 1;
    return {from:row.seq,to:row.seq,lo:row.seq,hi:row.seq,count:1,branches:+!!row.branch,users:+(row.role==='user'),pairs:+!!row.pair,
      turns:+assistant,emitted:+!!(assistant && row.inner),rejected:+!!(assistant && row.rejected),images:+!!row.image};
  }
  if (name === 'conversation_memory_blocks') {
    const short = row.active && row.kind==='short';
    return {count:1,from:row.start_seq,to:row.end_seq,lo:row.start_turn,hi:row.end_turn,through:short ? row.end_turn : 0,
      unsafe:row.unsafe,span:short ? [row.start_turn,row.end_turn,row.start_seq,row.end_seq] : null,
      short:+short,long:+!!(row.active && row.kind==='long' && !row.stale),
      pending:+!!(short && !row.parent),size:short ? row.width : 0};
  }
  if (name === 'message_candidates') return {count:1,lo:row.seq,hi:row.seq};
  if (name === 'generation_steps') return {count:1,revision:row.answer ? -1 : row.revision};
  return {count:1};
}

// Only the server writes pages. The caller supplies the SHA-256 implementation.
export function updateTree(name, roots, visited, changes, added, put, retire) {
  function page(node,level) {
    const statsList = level ? node.children : node.rows.map(row=>stats(name,row));
    return {hash:put(node),level,...bounds(statsList)};
  }
  function update(p) {
    const node = visited.get(p.hash);
    if (!node || !changes.size) return p;
    let value;
    if (p.level) {
      const children = node.children.map(update);
      if (children.every((c,i)=>c===node.children[i])) return p;
      value = {children};
    } else {
      if (!node.rows.some(r=>changes.has(r.id))) return p;
      value = {rows:node.rows.flatMap(r=>changes.has(r.id) ? changes.get(r.id) || [] : r)};
    }
    const next = page(value,p.level);
    if (next.hash !== p.hash) retire(p.hash);
    return next;
  }
  const peaks = roots.map(update);
  for (let i=0; i<added.length; i+=8) {
    let p = page({rows:added.slice(i,i+8)},0);
    while (peaks.at(-1)?.level === p.level) p = page({children:[peaks.pop(),p]},p.level+1);
    peaks.push(p);
  }
  return peaks;
}

// The same traversal runs against IndexedDB on the device and against the
// authenticated roots in the request. Never take a client-provided row count,
// ordering, branch flag or proof boundary at face value.
export function reader(roots, load) {
  const visited = new Map(), found = Object.fromEntries(relations.map(name=>[name,new Map()]));
  async function scan(name, {allow=()=>true, pick=()=>true, limit=Infinity, reverse=false, inactive=false}={}) {
    const out = [];
    async function walk(peaks) {
      for (const p of reverse ? [...peaks].reverse() : peaks) {
        if (out.length >= limit) break;
        if ((!inactive && !p.count) || !allow(p)) continue;
        if (!visited.has(p.hash)) visited.set(p.hash,await load(p.hash));
        const node = visited.get(p.hash);
        if (p.level) await walk(node.children);
        else for (const row of reverse ? [...node.rows].reverse() : node.rows) {
          found[name].set(row.id,row);
          if (pick(row)) out.push(row);
          if (out.length >= limit) break;
        }
      }
    }
    await walk(roots[name]);
    return out;
  }
  return {scan,found,visited};
}
