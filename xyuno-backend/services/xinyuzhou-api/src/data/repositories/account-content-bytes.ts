import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

const childCategories = sql`('messages','message_candidates','conversation_memories','conversation_summaries','conversation_saves','conversation_states')`;
// Conversation-owned rows resolve their current account through the parent.
// Assets use their unique owner/object record, independent of reference count.
export const contentFacts = sql`SELECT a.id AS account_id,m.category,m.dimension,m.structured_bytes,0::bigint AS asset_bytes
    FROM scoped a JOIN content_measurements m ON m.owner_id=a.id WHERE m.category NOT IN ${childCategories}
    UNION ALL SELECT a.id,m.category,m.dimension,m.structured_bytes,0::bigint
    FROM scoped a JOIN conversations c ON c.account_id=a.id JOIN content_measurements m ON m.owner_id=c.id
    WHERE m.category IN ${childCategories}
    UNION ALL SELECT a.id,'assets',s.status,0::bigint,CASE WHEN s.status='ready' THEN s.bytes ELSE 0 END
    FROM scoped a JOIN assets s ON s.account_id=a.id WHERE s.status IN ('ready','pending','deleting')`;

const measurementsReady = sql`NOT EXISTS (SELECT 1 FROM content_measurement_backfills WHERE NOT ready)`;

// Only measure accounts returned by the filtered, paginated customer list.
export function accountContentBytes(accountId: SQLWrapper) {
    return sql<string | null>`CASE WHEN ${measurementsReady}
        THEN (WITH scoped AS (SELECT ${accountId} AS id), facts AS (${contentFacts})
              SELECT COALESCE(sum(structured_bytes + asset_bytes), 0)::text FROM facts)
        END`;
}

// For a size sort, aggregate once over the filtered accounts before applying the cursor.
// During backfill the derived table is empty, so its left join yields unknown sizes.
export function accountContentSizes(filteredAccounts: SQL) {
    return sql`(WITH scoped AS (
        SELECT id FROM (${filteredAccounts}) AS candidates WHERE ${measurementsReady}
    ), facts AS (${contentFacts}), totals AS (
        SELECT account_id, sum(structured_bytes + asset_bytes) AS bytes FROM facts GROUP BY account_id
    )
    SELECT scoped.id, COALESCE(totals.bytes, 0) AS bytes
    FROM scoped LEFT JOIN totals ON totals.account_id = scoped.id) AS account_sizes`;
}
