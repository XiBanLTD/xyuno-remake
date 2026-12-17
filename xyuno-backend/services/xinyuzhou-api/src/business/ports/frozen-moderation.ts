import type { CaseArchiveEvent } from "../../shared/case-archive.js";
import type { ModerationAssessment } from "./moderation-routing.js";
import type { JsonObject } from "./case-archive.js";

export type FrozenScene = "public_work" | "external_delivery";
export type FrozenPolicy = { version: string; mode: "observe" | "enforce"; timeout_ms: number; requests_per_minute:number };
export type FrozenPolicyReader = (tenant: string, scene: FrozenScene) => Promise<FrozenPolicy | undefined>;
export type FrozenJob = {
  id: string;
  case_id: string;
  attempt_id: string;
  tenant_id: string;
  account_id: string;
  source_version: string;
  submitted_at: string;
  evidence: JsonObject;
  policy: FrozenPolicy;
  claim_token: string;
  stale: boolean;
  results: FrozenCheck[] | null;
  checked_at: string | null;
  active: boolean;
  audio_tasks:Record<string,string>;
};
export type FrozenCheck = {
  item: string;
  modality: "text" | "image" | "audio" | "unsupported";
  service_code: string | null;
  assessment: ModerationAssessment | null;
  result?: {
    suggestion: string; request_id: string | null; risk_level: string | null; labels: string[];
    provider?:string; provider_account_id?:string; region?:string; failure_reason?:string;
  };
  reason?: string;
  taskId?:string;
};
export type FrozenMedia = { url: string; bytes: number; mime: string };
export interface FrozenModerationStore {
  take(): Promise<FrozenJob | undefined>;
  record(job: FrozenJob, checks: FrozenCheck[]): Promise<string | undefined>;
  saveAudioTask(job:FrozenJob,item:string,taskId:string):Promise<void>;
  defer(job:FrozenJob,checks:FrozenCheck[]):Promise<void>;
  finalizeChecks(job:FrozenJob,checks:FrozenCheck[]):Promise<boolean>;
  finish(job: FrozenJob, event: CaseArchiveEvent | null, checks: FrozenCheck[]): Promise<void>;
}
