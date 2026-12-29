// The browser and the server use these same Main history boundaries. Selection
// only needs identities and sequence numbers. It never needs a provider key,
// the private role prompt, or plaintext hidden behind a sealed record.
export function historyFloor(conversation, summary) {
  return Math.max(summary?.covered_through_seq || 0,
    ['qwen3.7-plus','bluecatfree'].includes(conversation.model) ? conversation.chat_options?.lingxin_history_floor || 0 : 0);
}

export function recentMessages(rows, policy, forSummary = false) {
  return policy.recentMessages === undefined || forSummary ? rows : rows.slice(-policy.recentMessages);
}

export function completeMemoryTurns(messages) {
  const turns = [];
  let user;
  for (const message of messages) {
    if (message.role === 'user') user = message;
    else if (user && ['assistant','narrator'].includes(message.role)) {
      turns.push({ user, assistant:message });
      user = undefined;
    }
  }
  return turns;
}

export function sourceIds(turns, start, end) {
  return turns.slice(start - 1,end).flatMap(({user,assistant}) => [user.id,assistant.id]);
}

export function sameSourceIds(a,b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i) => v === b[i]);
}

export function bindMemoryBlocks(turns, blocks) {
  const byId = new Map(blocks.map(b => [b.id,b]));
  for (const b of blocks) {
    b.active = b.end_turn <= turns.length && sameSourceIds(b.source_message_ids,sourceIds(turns,b.start_turn,b.end_turn));
    b.needs_regeneration = b.source_block_ids.some((bid,i) => byId.get(bid)?.revision !== b.source_block_revisions[i]);
  }
  return blocks;
}

// A short archive is a historical aid, never a replacement for the live FREE window.
export const FREE_RECENT_TURNS = 5;
export function projectedRaw(turns, blocks, coveredThroughSeq) {
  const covered = new Set(blocks.filter(b => b.kind === 'short' && b.active && b.start_seq > coveredThroughSeq)
    .flatMap(b => b.source_message_ids));
  return new Map(turns.filter(t => t.assistant.seq > coveredThroughSeq)
    .flatMap(t => [t.user,t.assistant]).filter(m => !covered.has(m.id)).map(m => [m.id,m]));
}

export function nextShortRange(timeline, turnCount = timeline.totalTurns ?? timeline.turns.length, pressure = false) {
  const archived = timeline.blocks.filter(block => block.active && block.kind === 'short');
  const end = archived.reduce((last, block) => Math.max(last, block.end_turn), Math.max(timeline.shortEnd || 0,timeline.archive_start_turn || 0));
  const through = end + timeline.settings.short_interval;
  if (turnCount <= end || (!pressure && turnCount < through)) return null;
  return {start_turn:end + 1, end_turn:Math.min(through,turnCount)};
}

// A range is evaluated against the pre-answer branch. Rewriting or generating
// a candidate must not include the old answer or a block that crosses the cut.
export function selectHistory(index, rows, before, operation, value) {
  const summary = index.covered && index.covered < before ? index.covered : 0;
  const floor = index.floor < before ? Math.max(summary, index.floor) : summary;
  const history = rows.filter(m => m.seq < before);
  const eligible = history.filter(m => m.seq > floor);
  if (!index.memory && !value.memory_block_id) {
    // Rolling summaries consume the unsummarized prefix too. A display limit
    // must never throw away text needed by the compression step.
    return { raw: eligible, blocks: [] };
  }
  const turns = completeMemoryTurns(history);
  const blocks = bindMemoryBlocks(turns, index.conversation_memory_blocks.map(b => ({...b})))
    .filter(b => b.active && (index.external || b.kind === 'short'));
  const opening = eligible.filter(m => m.seq < (turns[0]?.user.seq ?? Infinity));
  const raw = index.external === false
    ? turns.slice(-FREE_RECENT_TURNS).flatMap(t => [t.user,t.assistant]).filter(m => m.seq > floor)
    : [...projectedRaw(turns, blocks, summary).values()];
  const selected = new Set();
  const maintenance = operation === 'close' || operation === 'summaries';
  if (value.memory_block_id) {
    const block = blocks.find(b => b.id === value.memory_block_id);
    if (block?.kind === 'short') for (const id of block.source_message_ids) selected.add(id);
  } else {
    // The Agent projection can use at most 32 pairs. Short-memory maintenance
    // can use older unarchived turns, independently of the answer window.
    const window = index.external
      ? (raw.length >= 2 * AGENT_TURN_LIMIT ? raw.slice(-2 * AGENT_TURN_LIMIT) : [...opening,...raw])
      : recentMessages([...opening,...raw], index);
    for (const m of window) selected.add(m.id);
    // Re-enabling memory starts a fresh interval. Only a new turn can
    // run scheduled foreground archiving. Candidates never write archives.
    if (maintenance || (operation === 'turns' && !index.external)) {
      const timeline = {turns,blocks,settings:{short_interval:index.interval},
        archive_start_turn:turns.filter(t => t.assistant.seq <= index.archiveStart).length};
      const range = nextShortRange(timeline, turns.length, maintenance);
      if (range) for (const id of sourceIds(turns,range.start_turn,turns.length)) selected.add(id);
    }
  }
  return { raw: history.filter(m => selected.has(m.id)), blocks };
}

export const AGENT_TURN_LIMIT = 32;

function page(rows, params) {
  const limit = Math.min(100,Number(params.get('limit') || 50));
  if (params.has('before_seq') || params.get('latest') === 'true')
    return rows.filter(m => m.seq < Number(params.get('before_seq') || Infinity)).slice(-limit);
  return rows.filter(m => m.seq > Number(params.get('after_seq') || 0)).slice(0,limit);
}

// Return only opaque part references. The signed server copy of the index
// provides the identical check before any part is opened or a model is called.
export function selectMaterial(index, path, method = 'GET', value = {}) {
  const [url, query] = path.split('?');
  const [, , , op = '', item, action] = url.split('/');
  const params = new URLSearchParams(query);
  const refs = new Set();
  const add = rows => { for (const row of rows) if (row) refs.add(row.ref); };
  const rows = index.messages.filter(m => m.active);
  const jobs = index.generation_jobs;
  const byJob = new Map(jobs.map(j => [j.id,j]));
  const latest = rows.at(-2);
  const resay = op === 'candidates' && method === 'POST' && !item;
  const generating = method === 'POST' && (['turns','close','summaries'].includes(op) || resay);
  const replacement = op === 'turns' && value.replace_message_id;
  const to = replacement || (op === 'rollback' && value.message_id);
  const target = to && rows.find(m => m.id === to);
  if (target) add([target,rows[rows.indexOf(target)-1]]);
  if (generating || op === 'context') {
    const before = (resay ? latest?.seq : target?.seq) ?? Infinity;
    const selected = selectHistory(index, rows, before, op, value);
    add(selected.raw);
    add(selected.blocks);
    if (resay) add(rows.slice(-2));
    if (op === 'close' && index.extractProfile)
      add(rows.filter(m => m.role === 'user' && m.seq > index.watermark));
    if (op === 'context' && params.get('include') === 'prompt') {
      const turn = jobs.find(j => j.kind === 'turn' && j.answer);
      if (turn) add([turn]);
    }
  } else if (op === 'messages') {
    add(page(rows,params));
  } else if (op === 'view') {
    add(rows.slice(-50));
  } else if (op === 'shares' && Array.isArray(value.message_ids)) {
    const ids = new Set(value.message_ids);
    add(rows.filter(m => ids.has(m.id)));
  } else if (op === 'memory-blocks') {
    add(index.conversation_memory_blocks);
  } else if (op === 'saves') {
    add(index.conversation_saves.filter(s => !item || s.id === item));
    if (method === 'POST' && !item) add(rows.filter(m => m.image));
  } else if (op === 'candidates' && item) {
    add(rows.slice(-2));
    const candidate = index.message_candidates.find(m => m.id === item);
    if (candidate?.job) add(jobs.filter(j => j.id === candidate.job));
  } else if (!op && method === 'DELETE') {
    add(index.conversation_saves); // Release the saved image references too.
  } else if (!op && method === 'PATCH' && value.model) {
    add(rows.slice(-201));
  }
  // Only prompt inspection needs historical answer requests.
  for (const step of index.generation_steps) {
    if (step.answer && op === 'context' &&
        refs.has(byJob.get(step.job)?.ref)) add([step]);
    if (!step.answer && generating && step.revision === index.revision) {
      add([step,byJob.get(step.job)]);
    }
  }
  if (op === 'candidates' || op === 'view' || (op === 'saves' && (method === 'GET' || action === 'restore')) || op === 'rollback') {
    const anchors = new Set([latest?.id]);
    if (target) anchors.add(rows[rows.indexOf(target)-2]?.id);
    if (action === 'restore') anchors.add(index.conversation_saves.find(s => s.id === item)?.anchor);
    const all = (op === 'candidates' && method === 'GET') || (op === 'saves' && method === 'GET') ||
      (op === 'view' && params.get('candidates') !== 'latest');
    add(index.message_candidates.filter(m => all || anchors.has(m.anchor)));
  }
  if (op === 'memories' || op === 'saves' || op === 'rollback' || replacement)
    add(index.conversation_memories);
  else if (generating || op === 'context' || method === 'PATCH')
    add(index.conversation_memories.filter(m => m.enabled));
  return refs;
}
