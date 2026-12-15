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
  async check(input: ModerationInput): Promise<ModerationResult> {
    if (!this.configured()) throw Error("moderation_not_configured");
    const response = await this.fetcher(this.endpoint!, {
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
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error("moderation_upstream_failed");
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
    const suggestion = body.Data.Suggestion.toLowerCase();
    if (
      body.Code !== 200 ||
      !body.RequestId ||
      !["pass", "block", "watch", "mask"].includes(suggestion ?? "")
    )
      throw Error("moderation_invalid_response");
    return {
      suggestion: suggestion as ModerationResult["suggestion"],
      request_id: body.RequestId,
      labels: Array.isArray(body.Data?.Labels)
        ? body.Data.Labels.filter((x) => typeof x === "string")
        : [],
      risk_level: body.Data?.RiskLevel ?? null,
    };
  }
}
