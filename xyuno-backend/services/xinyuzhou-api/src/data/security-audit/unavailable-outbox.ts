import type { ModerationObservedInput } from "../../business/ports/moderation.js";
import type { Database } from "../database.js";
import { moderationEventId } from "../../shared/moderation-event.js";

export class PgModerationUnavailableOutbox {
    constructor(private readonly db: Database) {}
    async record(event: ModerationObservedInput) {
        await this.db.query("INSERT INTO moderation_unavailable_outbox(id,payload) VALUES($1,$2) ON CONFLICT(id) DO NOTHING",
            [event.failure_reason + ":" + moderationEventId(event), event]);
    }
    async claim() {
        return (await this.db.query<{id: string; payload: ModerationObservedInput}>(`
            WITH due AS (
                SELECT id FROM moderation_unavailable_outbox WHERE retry_after<=statement_timestamp()
                ORDER BY retry_after,id LIMIT 8 FOR UPDATE SKIP LOCKED
            )
            UPDATE moderation_unavailable_outbox AS o SET retry_after=clock_timestamp()+interval '30 seconds'
            FROM due WHERE o.id=due.id RETURNING o.id,o.payload`)).rows;
    }
    async acknowledge(id: string) {
        await this.db.query("DELETE FROM moderation_unavailable_outbox WHERE id=$1", [id]);
    }
}
