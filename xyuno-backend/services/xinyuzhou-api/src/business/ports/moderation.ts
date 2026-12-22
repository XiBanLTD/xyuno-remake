import type { AuditRecord } from "./security-audit.js";

export interface ModerationStore {
  bindRequest?(tenant: string, account: string, request: string, binding: string): Promise<boolean>;
  save(record: AuditRecord): Promise<void>;
  recordBlock?(correlation: string, occurredAt: string): Promise<void>;
  claim?(
    id: string,
    digest: string,
    staleAfterSeconds: number,
  ): Promise<{
    fresh: boolean;
    /** True when an unfinished record older than the threshold was claimed again. */
    reclaimed?: boolean;
    allowed: boolean;
    digest: string;
    completed?: boolean;
    previousAssessment?: {
      suggestion: string | null;
      risk_level: string | null;
      labels: string[];
    };
  }>;
  complete?(id: string, allowed: boolean): Promise<void>;
}

export interface ModerationUnavailableInput {
    operation_id: string;
    request_id: string;
    tenant_id: string;
    account_id: string;
    model_id: string;
    model_version: string;
    policy_ref: string;
    direction: "input" | "output";
    input_attribution?: "current_user" | "mixed_context" | "model_output";
    channel?: import("./guardrail-policies.js").GuardrailContext["channel"];
    scene?: import("./guardrail-policies.js").GuardrailContext["scene"];
    conversation_id?: string;
    message_id?: string;
    role_card_version?: string;
    failure_reason: "moderation_peer_unavailable";
    occurred_at: string;
}

export type ModerationBlockedInput = Omit<ModerationUnavailableInput, "failure_reason"> & {
    failure_reason: "moderation_blocked";
};
export type ModerationObservedInput = ModerationUnavailableInput | ModerationBlockedInput;
