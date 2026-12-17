import type { AuditLink } from './security-audit.js';

export interface LateAuditLinkCandidate {
  id: string;
  bailian_request_id: string;
  detection_request_id: string;
  provider_account_id: string;
  service_code: string;
}

export interface LateAuditLinkStore {
  claim(supplierAccounts: string[]): Promise<LateAuditLinkCandidate[]>;
  apply(record: LateAuditLinkCandidate, link: AuditLink): Promise<void>;
}

