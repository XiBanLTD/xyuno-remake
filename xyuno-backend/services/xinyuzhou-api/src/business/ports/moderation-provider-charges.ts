export interface ModerationProviderCharge {
  account_id: string;
  region: string;
  service_code: string;
  request_id: string;
  billed_at: string;
  statement_id: string;
  line_id: string;
  currency: string;
  amount: string;
}
