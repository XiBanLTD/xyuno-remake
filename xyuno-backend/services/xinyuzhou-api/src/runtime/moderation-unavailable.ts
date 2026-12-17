import type { CasePeer } from "../infrastructure/case-delivery/http.js";
import type { Database } from "../data/database.js";
import { PgModerationUnavailableOutbox } from "../data/security-audit/unavailable-outbox.js";

export class ModerationUnavailableDelivery {
    readonly outbox: PgModerationUnavailableOutbox;
    private readonly endpoint: URL;
    private timer?: NodeJS.Timeout;
    private pending?: Promise<void>;
    constructor(db: Database, private readonly peer: CasePeer) {
        this.endpoint = new URL("/internal/v1/inference-moderation/unavailable", peer.origin);
        if (Buffer.byteLength(peer.token) < 32 || this.endpoint.username || this.endpoint.password ||
            !(this.endpoint.protocol === "https:" || this.endpoint.protocol === "http:" &&
                ["localhost", "127.0.0.1", "[::1]"].includes(this.endpoint.hostname)))
            throw Error("Invalid Business moderation delivery peer");
        this.outbox = new PgModerationUnavailableOutbox(db);
    }
    async resume() {
        const rows = await this.outbox.claim();
        const results = await Promise.allSettled(rows.map(async ({id, payload}) => {
            const response = await fetch(payload.failure_reason === "moderation_blocked" ? new URL("./blocked",this.endpoint) : this.endpoint, {
                method: "POST", redirect: "error",
                headers: {Authorization: "Bearer " + this.peer.token, "Content-Type": "application/json"},
                body: JSON.stringify(payload), signal: AbortSignal.timeout(this.peer.timeoutMs ?? 5000),
            });
            await response.body?.cancel();
            if (response.status !== 204) throw Error("moderation_unavailable_delivery_failed");
            await this.outbox.acknowledge(id);
        }));
        if (results.some(result => result.status === "rejected")) throw Error("moderation_unavailable_delivery_pending");
    }
    start() {
        this.timer = setInterval(() => {
            if (this.pending) return;
            this.pending = this.resume().catch(() => console.error("Unavailable moderation audit delivery pending"))
                .finally(() => { this.pending = undefined; });
        }, 2000);
        this.timer.unref();
    }
    async close() {
        clearInterval(this.timer);
        await this.pending;
    }
}
