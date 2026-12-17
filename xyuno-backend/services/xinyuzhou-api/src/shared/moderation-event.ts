import { createHash } from "node:crypto";

interface Identity {
    tenant_id: string;
    account_id: string;
    request_id: string;
    operation_id: string;
    direction: string;
    model_id: string;
    model_version: string;
    policy_ref: string;
}
export function moderationEventId(input: Identity) {
    return createHash("sha256").update(JSON.stringify([
        input.tenant_id, input.account_id, input.request_id, input.operation_id,
        input.direction, input.model_id, input.model_version, input.policy_ref,
    ])).digest("hex");
}
