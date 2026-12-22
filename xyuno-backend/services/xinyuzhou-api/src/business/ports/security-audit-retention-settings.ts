/** Retention periods in days, set from the audit settings page. */
export interface RetentionSettings {
  audit_days: number;
  moderation_request_days: number;
  revision: number;
  updated_by: string | null;
  updated_at: string | null;
}
export interface RetentionSettingsChange {
  revision: number;
  audit_days: number;
  moderation_request_days: number;
}
export interface RetentionSettingsStore {
  /** Writes the defaults as revision 0 (`system:initial`) only while the settings are uninitialized; otherwise changes nothing. */
  initialize(defaults: { auditDays: number; moderationRequestDays: number }): Promise<void>;
  /** Current settings; `undefined` while uninitialized. */
  read(): Promise<RetentionSettings | undefined>;
  /** Compare-and-set on `revision`, recording one revision row; `undefined` when the revision no longer matches. */
  change(input: RetentionSettingsChange, actor: string): Promise<RetentionSettings | undefined>;
}
