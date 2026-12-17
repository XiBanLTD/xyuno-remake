export type ModerationLane = "realtime" | "async_work";

export interface ModerationQuotaScope {
  accountId: string;
  region: string;
  serviceCode: string;
  lane: ModerationLane;
}

export interface ModerationQuota {
  claim(
    scope: ModerationQuotaScope, ticket: string, waitMs: number, signal: AbortSignal,
  ): Promise<"admitted" | "pending" | "full" | "cooldown" | "unconfigured" | "timeout">;
  finish(scope: ModerationQuotaScope, ticket: string, retryAfterMs?: number): Promise<void>;
}
