import type { WorkspaceUnit, ExportMessage } from '../ports/workspace.js';
// One MVCC snapshot: edits, rollback and new messages cannot produce a mixed
// export. No credentials, inactive/deleted messages or other accounts' data.
export async function exportWorkspace(db: WorkspaceUnit, accountId: string) {
    return db.transaction(async (c) => {
        await c.snapshotRead();
        const account = (await c.exportAccount([accountId])).rows[0];
        const works = (await c.exportWorks([accountId])).rows;
        const personas = (await c.exportPersonas([accountId])).rows;
        const conversations = (await c.exportConversations([accountId])).rows;
        const byId = new Map(conversations.map(row => [row.id, { ...row, recent_messages: [] as ExportMessage[], memories: [] as ExportMessage[] }]));
        const messages = (await c.exportMessages([accountId])).rows;
        const memories = (await c.exportMemories([accountId])).rows;
        for (const row of messages)
            byId.get(row.conversation_id)!.recent_messages.push(row);
        for (const row of memories)
            byId.get(row.conversation_id)!.memories.push(row);
        return { account, works, personas, conversations: [...byId.values()] };
    });
}
