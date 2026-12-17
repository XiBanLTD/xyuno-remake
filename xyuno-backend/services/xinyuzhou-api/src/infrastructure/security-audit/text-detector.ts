import type {
  ModerationInput,
  ModerationResult,
  TextDetector,
} from "../../business/moderation/service.js";
// The controlled internal gateway owns cloud signing and credentials; model routes never receive them.
export class GatewayTextDetector implements TextDetector {
  constructor(
    private endpoint: string | undefined,
    private token: string | undefined,
    private fetcher: typeof fetch = fetch,
  ) {}
  configured() {
    if (!this.endpoint || !this.token) return false;
    try {
      const u = new URL(this.endpoint);
      return (
        !u.username &&
        !u.password &&
        (u.protocol === "https:" ||
          (u.protocol === "http:" &&
            ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
      );
    } catch {
      return false;
    }
  }
  async check(input: ModerationInput, signal?: AbortSignal): Promise<ModerationResult> {
    if (!this.configured()) throw Error("moderation_not_configured");
    const timeout = AbortSignal.timeout(10000);
    let response: Response;
    try {
      response = await this.fetcher(this.endpoint!, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + this.token,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        service:
          input.direction === "input"
            ? "query_security_check_pro"
            : "response_security_check_pro",
        data_id: input.operation_id,
        text: input.text,
      }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (timeout.aborted || signal?.aborted)
        return {suggestion: "unconfirmed", request_id: null, labels: [], risk_level: null,
          provider: "moderation_gateway", failure_reason: "moderation_timeout"};
      throw error;
    }
    if (!response.ok) {
      await response.body?.cancel();
      return {suggestion: "unconfirmed", request_id: null, labels: [], risk_level: null, provider: "moderation_gateway",
        failure_reason: response.status === 429 ? "moderation_rate_limited"
          : response.status === 401 || response.status === 403 ? "moderation_permission_denied" : "moderation_upstream_failed"};
    }
    const body = (await response.json()) as {
      Code?: number;
      RequestId?: string;
      Data?: { Suggestion?: string; RiskLevel?: string; Labels?: string[] };
    };
    if (
      !body ||
      typeof body !== "object" ||
      !body.Data ||
      typeof body.Data.Suggestion !== "string" ||
      typeof body.RequestId !== "string" ||
      !body.RequestId.trim() ||
      (body.Data.RiskLevel != null &&
        typeof body.Data.RiskLevel !== "string") ||
      (body.Data.Labels != null &&
        (!Array.isArray(body.Data.Labels) ||
          body.Data.Labels.some((x) => typeof x !== "string")))
    )
      throw Error("moderation_invalid_response");
    if (body.Code !== 200) throw Error("moderation_invalid_response");
    const suggestion = body.Data.Suggestion.toLowerCase();
    const knownSuggestion = ["pass", "block", "watch", "mask"].includes(suggestion);
    return {
      suggestion: knownSuggestion ? suggestion as ModerationResult["suggestion"] : "unconfirmed",
      provider: "moderation_gateway",
      original_suggestion: body.Data.Suggestion,
      ...(!knownSuggestion && { failure_reason: "moderation_invalid_response" }),
      request_id: body.RequestId,
      labels: body.Data.Labels ?? [],
      risk_level: body.Data.RiskLevel ?? null,
    };
  }
}
