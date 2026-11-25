import type { Binding } from './service-connections.js';

export interface ConnectionTarget {
  address: string;
  port: number;
  servername: string;
  expectedFingerprint?: string;
  connect_timeout_ms?: number;
  request_timeout_ms?: number;
}
export interface DiagnosticLayer {
  status: 'passed' | 'failed' | 'unavailable' | 'skipped';
  code: string;
  message: string;
  duration_ms?: number;
}
export interface DiagnosticResult {
  layers: { icmp: DiagnosticLayer; tcp: DiagnosticLayer; tls: DiagnosticLayer; application: DiagnosticLayer };
}
export interface PublicCertificate {
  certificate_pem: string;
  chain_pem: string;
  ca_pem: string;
  certificate: NonNullable<Binding['certificate']>;
  public_key_fingerprint?: string;
  certificate_ref: string;
  trust_ref: string;
}
export interface ConnectionOnboardingAdapter {
  capabilities(): { diagnostics: boolean; certificate_issuing: boolean; certificate_import: boolean; allow_loopback: boolean; reason?: string; ca_name?: string };
  validateTarget(input: ConnectionTarget): ConnectionTarget;
  diagnose(input: ConnectionTarget): Promise<DiagnosticResult>;
  certificate(input: { action: 'issue' | 'import'; pem: string; node_id: string; environment: string; servername: string; address?: string }): Promise<PublicCertificate>;
}
export interface ConnectionAsset {
  id: string;
  kind: 'diagnostic' | 'certificate' | 'client';
  environment: string;
  node_id: string;
  actor: string;
  created_at: string;
  state: Record<string, unknown>;
}
