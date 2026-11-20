export type SmsDelivery = 'sent' | 'rejected' | 'unknown';

export interface AdminSms {
  readonly budget: number;
  phoneHash(phoneE164: string): string;
  codeHash(challengeId: string, code: string): string;
  send(phoneE164: string, code: string, challengeId: string): Promise<SmsDelivery>;
}
