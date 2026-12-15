import { createHash } from "node:crypto";
import type { AuditRecord } from "../ports/security-audit.js";
export interface ModerationInput {
  operation_id: string;
  request_id: string;
  tenant_id: string;
  account_id: string;
  model_id: string;
  model_version: string;
  policy_ref: string;
  direction: "input" | "output";
  input_attribution?: "current_user" | "mixed_context" | "model_output";
  content_source?: "inference_context" | "model_output" | "current_user";
  text: string;
}
export interface ModerationResult {
  suggestion: "pass" | "block" | "watch" | "mask" | "unconfirmed";
  request_id: string | null;
  labels: string[];
  risk_level: string | null;
}
export interface ModerationPolicy {
  ref: string;
  mode: "enforce" | "observe" | "off";
}
export interface ModerationStore {
  save(record: AuditRecord): Promise<void>;
  claim?(
    id: string,
    digest: string,
  ): Promise<{ fresh: boolean; allowed: boolean; digest: string }>;
  complete?(id: string, allowed: boolean): Promise<void>;
}
export interface TextDetector {
  check(input: ModerationInput): Promise<ModerationResult>;
  configured?(): boolean;
}
export class ModerationService {
  constructor(
    private policies: ModerationPolicy[],
    private detector: TextDetector,
    private store: ModerationStore,
  ) {
    if (
      !Array.isArray(policies) ||
      policies.some(
        (p) =>
          !p ||
          typeof p.ref !== "string" ||
          !p.ref.trim() ||
          !["enforce", "observe", "off"].includes(p.mode),
      ) ||
      new Set(policies.map((p) => p.ref)).size !== policies.length
    )
      throw Error("invalid_guardrail_policies");
  }
  policy(ref: string) {
    return this.policies.find(
      (p) =>
        p.ref === ref &&
        p.mode !== "off" &&
        this.detector.configured?.() !== false,
    );
  }
  async check(input: ModerationInput) {
    const policy = this.policy(input.policy_ref);
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          input.tenant_id,
          input.account_id,
          input.request_id,
          input.operation_id,
          input.model_id,
          input.model_version,
          input.direction,
          input.policy_ref,
          policy?.mode ?? "missing",
          input.direction === "input"
            ? (input.input_attribution ?? "mixed_context")
            : "model_output",
        ]),
      )
      .digest("hex");
    const digest = createHash("sha256").update(input.text).digest("hex");
    const prior = await this.store.claim?.(id, digest);
    if (prior && !prior.fresh)
      return {
        allowed: Boolean(policy) && prior.digest === digest && prior.allowed,
        operation_id: input.operation_id,
        direction: input.direction,
      };
    let failure: string | null = !policy
      ? "policy_unavailable"
      : Array.from(input.text).length > 2000
        ? "text_too_long"
        : null;
    let result: ModerationResult = {
      suggestion: "unconfirmed",
      request_id: null,
      labels: [],
      risk_level: null,
    };
    if (
      policy &&
      policy.mode !== "off" &&
      Array.from(input.text).length <= 2000
    ) {
      try {
        result = await this.detector.check(input);
      } catch (error) {
        failure =
          error instanceof Error &&
          [
            "moderation_not_configured",
            "moderation_upstream_failed",
            "moderation_invalid_response",
          ].includes(error.message)
            ? error.message
            : "moderation_transport_failed";
      }
    }
    if (result.risk_level === "R4") result.suggestion = "block";
    const allowed = Boolean(
      policy &&
      result.suggestion !== "unconfirmed" &&
      (policy.mode === "observe" || result.suggestion === "pass"),
    );
    await this.store.save({
      id: "guardrail:" + id,
      detection_request_id: result.request_id ?? "local:" + id,
      service_code:
        input.direction === "input"
          ? "query_security_check_pro"
          : "response_security_check_pro",
      bailian_request_id: null,
      data_id: input.operation_id,
      provider_account_id: null,
      request_time: new Date().toISOString(),
      risk_level: result.risk_level,
      labels: JSON.stringify(result.labels),
      suggestion: result.suggestion,
      content: null,
      scan_result: null,
      account_id:
        input.direction === "input" &&
        input.input_attribution !== "current_user"
          ? null
          : input.account_id,
      tenant_id: input.tenant_id,
      card_id: null,
      conversation_id: null,
      link_evidence: {
        operation_id: input.operation_id,
        direction: input.direction,
      },
      raw: {
        source: "realtime_guardrail",
        content_source:
          input.direction === "output"
            ? "model_output"
            : input.input_attribution === "current_user"
              ? "current_user"
              : "inference_context",
        user_violation_confirmed: false,
        input_attribution:
          input.direction === "input"
            ? (input.input_attribution ?? "mixed_context")
            : "model_output",
        related_account_id: input.account_id,
        operation_id: input.operation_id,
        request_id: input.request_id,
        model_id: input.model_id,
        model_version: input.model_version,
        policy_ref: input.policy_ref,
        mode: policy?.mode ?? "missing",
        direction: input.direction,
        allowed,
        content_sha256: createHash("sha256").update(input.text).digest("hex"),
        failure_reason: failure,
        status:
          result.suggestion === "unconfirmed" ? "unconfirmed" : "detected",
      },
    });
    await this.store.complete?.(id, allowed);
    return {
      allowed,
      operation_id: input.operation_id,
      direction: input.direction,
    };
  }
}
