import type { PublicCertificate } from './connection-onboarding.js';

export interface CertificateDeliveryRequest {
  id: string;
  actor: string;
  client_id: string;
  node_id: string;
  environment: string;
  address: string;
  servername: string;
}
export interface PreparedCertificateDelivery {
  id: string;
  expires_at: string;
  data: PublicCertificate;
  control: PublicCertificate;
}
export interface CertificateDeliveryStore {
  prepare(request: CertificateDeliveryRequest): Promise<PreparedCertificateDelivery>;
  inspect(id: string, actor: string, clientId: string): Promise<PreparedCertificateDelivery | undefined>;
  archive(id: string, actor: string, clientId: string, publicFiles: Record<string,string>): Promise<Uint8Array>;
}
