import { moderationEventId } from "../../shared/moderation-event.js";
import type { ModerationBlockedInput, ModerationUnavailableInput } from "../ports/moderation.js";
import { createHash } from "node:crypto";
import type { GuardrailContext, GuardrailPoliciesStore } from "../ports/guardrail-policies.js";
import type { ModerationStore } from "../ports/moderation.js";
import { assessGuardrail, guardrailLabelMappingVersion, moderationRoutingVersion, routeModeration } from "./routing.js";
export type { ModerationStore } from "../ports/moderation.js";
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
  expected_policy_version?: string | null;
  channel?: GuardrailContext["channel"];
  scene?: GuardrailContext["scene"];
  conversation_id?: string;
  message_id?: string;
  role_card_version?: string;
  client_failure?: "text_too_long" | "empty_text" | "unsupported_content";
  text: string;
}
export type ModerationFailure =
  | "moderation_invalid_response" | "moderation_permission_denied"
  | "moderation_rate_limited" | "moderation_timeout" | "moderation_upstream_failed"
  | "moderation_transport_failed" | "moderation_not_configured"
  | "moderation_context_not_authorized";

export interface ModerationResult {
  suggestion: "pass" | "block" | "watch" | "mask" | "unconfirmed";
  original_suggestion?: string;
  request_id: string | null;
  labels: string[];
  risk_level: string | null;
  failure_reason?: ModerationFailure;
  provider?: "aliyun_green" | "moderation_gateway";
  provider_account_id?: string;
  region?: string;
  service_code?: string;
  provider_data_id?: string;
}
type ActiveMode = "enforce" | "observe";
export interface ModerationPolicy {
  ref: string;
  version?: string;
  mode: ActiveMode | "off";
}
export interface TextDetector {
  check(input: ModerationInput, signal?: AbortSignal): Promise<ModerationResult>;
  configured?(): boolean;
}
/** An unfinished detection record older than this is claimed again by the next retry. */
export const staleModerationRequestSeconds = 30;
export class ModerationService {
  constructor(
    private policies: ModerationPolicy[],
    private detector: TextDetector,
    private store: ModerationStore,
    private policiesStore?: GuardrailPoliciesStore,
    private onReclaimed?: () => void,
  ) {
    if (
      !Array.isArray(policies) ||
      policies.some(
        (p) =>
          !p ||
          typeof p.ref !== "string" ||
          !p.ref.trim() ||
          !["enforce", "observe", "off"].includes(p.mode) ||
          (p.version !== undefined && (typeof p.version !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(p.version))),
      ) ||
      new Set(policies.map((p) => p.ref)).size !== policies.length
    )
      throw Error("invalid_guardrail_policies");
  }
  describe(ref: string) {
    const configured = this.policies.find(p => p.ref === ref);
    return {ref, configured: Boolean(configured), available: Boolean(this.policy(ref)),
      mode: configured?.mode ?? null, ...(configured?.version === undefined ? {} : {version: configured.version}),
      source: 'business_configuration' as const};
  }
  policy(ref: string) {
    return this.policies.find(
      (p): p is ModerationPolicy & { mode: ActiveMode } =>
        p.ref === ref &&
        p.mode !== "off" &&
        this.detector.configured?.() !== false,
    );
  }
  async recordBlock(event: ModerationBlockedInput) {
    await this.store.recordBlock?.(moderationEventId(event),event.occurred_at);
  }
  async recordUnavailable(event: ModerationUnavailableInput) {
    const correlation = moderationEventId(event);
    const attribution = event.direction === "input" ? event.input_attribution ?? "mixed_context" : "model_output";
    return this.store.save({
      id: "guardrail-unavailable:" + correlation, request_time: event.occurred_at,
      detection_request_id: "local:" + correlation, data_id: event.operation_id, provider_account_id: null,
      service_code: event.direction === "input" ? "query_security_check_pro" : "response_security_check_pro",
      risk_level: null, labels: "[]", suggestion: "unconfirmed", content: null, scan_result: null,
      bailian_request_id: null, account_id: attribution === "mixed_context" ? null : event.account_id,
      tenant_id: event.tenant_id, card_id: null, conversation_id: event.conversation_id ?? null,
      link_evidence: {operation_id: event.operation_id, direction: event.direction,
        ...(event.message_id && {message_id: event.message_id})},
      raw: {source: "realtime_guardrail", status: "unconfirmed", detector_called: null, allowed: false,
        failure_reason: event.failure_reason, moderation_disposition: "unconfirmed", moderation_correlation: correlation,
        request_id: event.request_id, operation_id: event.operation_id, model_id: event.model_id,
        model_version: event.model_version, policy_ref: event.policy_ref, channel: event.channel, scene: event.scene, role_card_version: event.role_card_version,
        related_account_id: event.account_id, input_attribution: attribution, direction: event.direction},
    });
  }
  async check(input: ModerationInput) {
    const context = {tenant_id: input.tenant_id, policy_ref: input.policy_ref,
      channel: input.channel ?? "direct", scene: input.scene ?? "private_chat"} as const;
    const overrides = await this.policiesStore?.current(context) ?? [];
    const override = overrides.find(row => row.direction === input.direction);
    const baseline = this.policies.find(p => p.ref === input.policy_ref);
    const off = override?.mode === "off" && !input.client_failure;
    const policy = override ? (override.mode !== "off" && this.detector.configured?.() !== false ? override : undefined)
      : this.policy(input.policy_ref);
    const policyVersion = overrides.length ? "scope-" + createHash("sha256")
      .update(JSON.stringify([context.channel, context.scene, baseline?.version, baseline?.mode,
        overrides.map(row => [row.direction, row.revision])])).digest("hex") : baseline?.version;
    const serviceCode = input.direction === "input"
      ? "query_security_check_pro"
      : "response_security_check_pro";
    const route = (assessment: Parameters<typeof assessGuardrail>[0]) => routeModeration({
      scene: "private_chat",
      assessments: [assessGuardrail(assessment, serviceCode)],
      mode: policy?.mode === "observe" ? "observe" : "enforce",
    });
    if (input.expected_policy_version !== undefined && input.expected_policy_version !== (policyVersion ?? null))
      return {allowed: false, operation_id: input.operation_id, direction: input.direction, policy_version: policyVersion ?? null};
    if ((policy || off) && this.store.bindRequest && !(await this.store.bindRequest(
      input.tenant_id, input.account_id, input.request_id,
      JSON.stringify([input.policy_ref, policyVersion ?? null, overrides.length ? "scoped" : policy?.mode, input.model_id, input.model_version]),
    ))) return {allowed: false, operation_id: input.operation_id, direction: input.direction, policy_version: policyVersion ?? null};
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
          policyVersion ?? null,
          off ? "off" : policy?.mode ?? "missing",
          input.direction === "input"
            ? (input.input_attribution ?? "mixed_context")
            : "model_output",
          ...(input.client_failure ? [input.client_failure] : []),
        ]),
      )
      .digest("hex");
    const digest = createHash("sha256").update(input.text).digest("hex");
    const prior = await this.store.claim?.(id, digest, staleModerationRequestSeconds);
    if (prior?.reclaimed) {
      console.warn(JSON.stringify({event: "guardrail.request_reclaimed", id: id.slice(0, 12), operation_id: input.operation_id}));
      this.onReclaimed?.();
    }
    if (prior && !prior.fresh)
      return {
        allowed: prior.completed !== false && Boolean(policy || off) && prior.digest === digest && prior.allowed &&
          (!prior.previousAssessment || route(prior.previousAssessment).action === "allow"),
        status: prior.completed === false ? "pending" : "completed",
        operation_id: input.operation_id,
        direction: input.direction,
        policy_version: policyVersion ?? null,
      };
    const withinLimit = !input.client_failure && Array.from(input.text).length <= 2000;
    const rateLimited = policy && override && withinLimit && !await this.policiesStore!.reserve({...context, direction: input.direction}, override.requests_per_minute);
    let failure: string | null = input.client_failure ?? (off
      ? "policy_off"
      : rateLimited ? "moderation_rate_limited"
      : !policy ? "policy_unavailable"
      : !withinLimit
        ? "text_too_long"
        : null);
    let detectorCalled = false;
    let detectionDurationMs: number | null = null;
    let result: ModerationResult = {
      suggestion: "unconfirmed",
      request_id: null,
      labels: [],
      risk_level: null,
    };
    if (policy && withinLimit && !rateLimited) {
      const started = performance.now();
      detectorCalled = true;
      const signal = override && AbortSignal.timeout(override.timeout_ms);
      try {
        result = await this.detector.check(input, signal);
        failure = result.failure_reason ?? null;
        if (failure === "moderation_context_not_authorized") detectorCalled = false;
      } catch (error) {
        failure = signal?.aborted ? "moderation_timeout" :
          error instanceof Error &&
          [
            "moderation_not_configured",
            "moderation_upstream_failed",
            "moderation_invalid_response",
            "moderation_rate_limited",
            "moderation_timeout",
          ].includes(error.message)
            ? error.message
            : "moderation_transport_failed";
      } finally {
        if (detectorCalled) detectionDurationMs = performance.now() - started;
      }
    }
    const decision = route(result);
    const declinedByRisk = decision.level !== null && ["block", "isolate", "safe_response"].includes(decision.action);
    const allowed = !input.client_failure && (off || decision.action === "allow");
    const unconfirmed = decision.level === null;
    await this.store.save({
      id: "guardrail:" + id,
      detection_request_id: result.request_id ?? "local:" + id,
      service_code: result.service_code ?? serviceCode,
      bailian_request_id: null,
      data_id: input.operation_id,
      provider_account_id: result.provider_account_id ?? null,
      request_time: new Date().toISOString(),
      risk_level: decision.level === "R4" ? "R4" : result.risk_level,
      labels: JSON.stringify(result.labels),
      suggestion: decision.level === "R4" ? "block" : result.suggestion,
      content: null,
      scan_result: null,
      account_id:
        input.direction === "input" &&
        input.input_attribution !== "current_user"
          ? null
          : input.account_id,
      tenant_id: input.tenant_id,
      card_id: null,
      conversation_id: input.conversation_id ?? null,
      link_evidence: {
        operation_id: input.operation_id,
        ...(input.message_id && {message_id: input.message_id}),
        direction: input.direction,
      },
      raw: {
        source: "realtime_guardrail",
        moderation_correlation: moderationEventId(input),
        channel: context.channel,
        scene: context.scene,
        role_card_version: input.role_card_version,
        provider: result.provider ?? null,
        provider_region: result.region ?? null,
        provider_request_id: result.request_id,
        provider_data_id: result.provider_data_id ?? null,
        detector_called: detectorCalled,
        detection_duration_ms: detectionDurationMs,
        moderation_disposition: unconfirmed ? "unconfirmed" : allowed ? "allowed" : "denied",
        provider_suggestion: result.original_suggestion ?? result.suggestion,
        provider_risk_level: result.risk_level,
        routing_version: moderationRoutingVersion,
        label_mapping_version: guardrailLabelMappingVersion,
        routing_level: decision.level,
        routing_coverage: decision.coverage,
        routing_categories: decision.categories,
        routing_action: off ? "allow" : decision.action,
        routing_review: decision.review,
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
          ...(input.client_failure ? [input.client_failure] : []),
        related_account_id: input.account_id,
        operation_id: input.operation_id,
        request_id: input.request_id,
        model_id: input.model_id,
        model_version: input.model_version,
        policy_ref: input.policy_ref,
        ...(policyVersion === undefined ? {} : {policy_version: policyVersion}),
        mode: off ? "off" : policy?.mode ?? "missing",
        direction: input.direction,
        allowed,
        content_sha256: digest,
        failure_reason: failure,
        status: off ? "not_checked" : unconfirmed ? "unconfirmed" : "detected",
      },
    });
    await this.store.complete?.(id, allowed);
    return {
      status: unconfirmed ? "unconfirmed" : "completed",
      blocked_by_risk: declinedByRisk,
      policy_version: policyVersion ?? null,
      allowed,
      operation_id: input.operation_id,
      direction: input.direction,
      // The labels the detector named in the player's own passing input (batch 6, C3): the node adds the operator's prompts for them.
      // Only this detection says so; nothing the client sends reaches here. A replay of the same operation reports none.
      ...(allowed && !off && input.direction === "input" && input.input_attribution === "current_user" && result.labels.length ? {labels: result.labels} : {}),
    };
  }
}
