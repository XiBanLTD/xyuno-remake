type Row = Record<string, any>;

const taskSummary = (task?: Row) => task ? {
  id: task.id, request_id: task.request_id, kind: task.kind, status: task.status,
} : null;

// Match the lightweight conversation list, never copy the prompt, full history or job result.
function projectRoom(owner: string, id: string, room: Row, batch?: Row) {
  const c = room?.screen?.conversation;
  const items = room?.screen?.messages?.items;
  const work = c?.work_snapshot;
  if (typeof room?.snapshot !== 'string' || !room.snapshot.trim() ||
      c?.account_id !== owner || c.id !== id || !Number.isSafeInteger(c.revision) ||
      !work?.content || !c.persona_snapshot || !Array.isArray(items) ||
      (room.head?.revision != null && room.head.revision !== c.revision)) return;
  const last = items.at(-1);
  const content: Row = {};
  for (const key of ['subtitle','introduction','tags','categories','cover','imageId','artwork',
    'allowStories','identity','personality','storyTitle','pureChat']) {
    if (Object.hasOwn(work.content, key)) content[key] = work.content[key];
  }
  if (Array.isArray(work.content.stories)) content.storyCount = work.content.stories.length;
  return {
    directory: true, id, client_ref: c.client_ref, work_id: c.work_id, kind: c.kind, title: c.title,
    revision: c.revision, configuration_id: c.configuration_id, model: c.model, updated_at: c.updated_at,
    chat_options: c.chat_options, persona_snapshot: c.persona_snapshot,
    work_snapshot: { id: work.id, name: work.name, storyId: work.storyId,
      source_publication_id: work.source_publication_id, content },
    recent_messages: last ? [{ id: last.id, seq: last.seq, role: last.role, content: last.content,
      created_at: last.created_at, request_id: last.request_id }] : [],
    last_task: taskSummary(c.last_task), active_task: taskSummary(c.active_task), summary: null,
    productCode: room.productCode, maintenance: room.maintenance, memoryUntil: room.memoryUntil,
    unread: false, readSeq: 0,
    ...(batch?.ids?.includes(id) && { pendingImport: batch.id }),
  };
}

// Compare keys without loading every conversation. Use one transaction so a concurrent
// delete or import cannot race a repair. Queue dependent reads inside success handlers
// for the native storage adapter as well as IndexedDB.
export function readDirectory(db: IDBDatabase, owner: string): Promise<{rows: Row[], incomplete: boolean}> {
  const range = IDBKeyRange.bound([owner, ''], [owner, '\uffff']);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['directory', 'rooms', 'profiles'], 'readwrite');
    const directory = tx.objectStore('directory'), rooms = tx.objectStore('rooms');
    const rows = new Map<string, Row>();
    let incomplete = false;
    function keep(row: Row, id: string) {
      if (typeof id !== 'string' || !id || row?.id !== id) {
        incomplete = true;
        return;
      }
      rows.set(id, row);
    }
    tx.onabort = () => reject(tx.error ?? new Error('无法读取本机会话目录，请重试。'));
    tx.oncomplete = () => resolve({ rows: [...rows.values()], incomplete });
    const entries = directory.getAll(range);
    const keys = rooms.getAllKeys(range);
    keys.onsuccess = () => {
      for (const row of entries.result) keep(row, row?.id);
      const missing: string[] = [];
      for (const key of keys.result) {
        if (!Array.isArray(key) || key[0] !== owner || typeof key[1] !== 'string') continue;
        if (!rows.has(key[1])) missing.push(key[1]);
      }
      if (rows.size + missing.length !== keys.result.length) incomplete = true;
      if (!missing.length) return;
      const pending = tx.objectStore('profiles').get([owner, 'pendingImport']);
      for (const id of missing) {
        const key = [owner, id];
        const existing = directory.get(key);
        existing.onsuccess = () => {
          // A range read can be incomplete. Prefer the original row, including read state.
          if (existing.result !== undefined) {
            keep(existing.result, id);
            return;
          }
          const room = rooms.get(key);
          room.onsuccess = () => {
            const row = projectRoom(owner, id, room.result, pending.result);
            if (!row) { incomplete = true; return; }
            directory.add(row, key);
            rows.set(id, row);
          };
        };
      }
    };
  });
}
