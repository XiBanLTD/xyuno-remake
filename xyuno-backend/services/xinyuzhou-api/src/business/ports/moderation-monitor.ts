export interface ModerationProviderCall {
  account_id: string;
  region: string;
  service_code: string;
  action: string;
  lane: "realtime" | "async_work";
  data_id?: string | null;
  request_id?: string | null;
  task_id?: string | null;
  duration_ms: number;
  failure_reason?: string | null;
}

export interface ModerationNodeSnapshot {
  requests: number;
  request_failures: number;
  request_p95_ms: number | null;
  request_p99_ms: number | null;
  pool_acquisitions: number;
  pool_waiting: number;
  pool_wait_p95_ms: number | null;
  retries: number;
  worker_failures: number;
  dropped_provider_events: number;
}
