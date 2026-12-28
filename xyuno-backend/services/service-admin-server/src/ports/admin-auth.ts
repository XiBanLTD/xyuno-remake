import type { Principal } from './bootstrap.js';
export const adminSortFields = ['id','name','username','role','disabled','last_login_at'] as const;
export type AdminOrder = { field: typeof adminSortFields[number]; direction: 'asc' | 'desc'; after?: { value: string | null; id: string } };
export interface AdminUser extends Principal {
  disabled: boolean;
  username: string | null;
  revision: number;
  phone_masked: string | null;
  phone_verified: boolean;
  password_enabled: boolean;
  token_enabled: boolean;
  last_login_at: Date | null;
}
export interface AdminProfile extends Pick<AdminUser, 'id' | 'name' | 'role' | 'username' | 'revision' | 'phone_masked' | 'phone_verified' | 'last_login_at' | 'password_enabled'> {
  email: string | null;
  phone: string | null;
  avatar: string | null;
}
export type ProfileValues = Pick<AdminProfile, 'username' | 'email' | 'avatar'>;
export interface SessionRecord extends Principal {
  session_id: string;
  expires_at: Date;
  verified_at: Date;
  login_method: string;
  credential_verified: boolean;
}
export interface SessionSummary {
  id: string;
  login_method: string;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}
export type SmsDelivery = 'sent' | 'failed' | 'unknown' | 'suppressed';
export interface SmsReservationInput {
  id: string;
  requestId: string;
  phoneLookup: string;
  phoneMasked: string;
  codeHash: string;
  purpose: string;
  actor: string | null;
  sessionId: string | null;
  target: string | null;
  revision: number | null;
  ipBucket: string;
  budget: number;
}
export interface SmsProof { id: string; codeHash: string }
export interface SmsChallenge {
  id: string;
  phone_lookup: string;
  phone_masked: string;
  purpose: string;
  actor_id: string | null;
  session_id: string | null;
  account_id: string | null;
  revision: number | null;
}
export interface SmsReservation {
  retry_after: number;
  id: string;
  expires_at: Date;
  fresh: boolean;
  state: 'pending' | SmsDelivery;
}
export interface AdminAuthStore {
  profile(id: string, lock?: boolean): Promise<AdminProfile | undefined>;
  saveProfile(id: string, values: ProfileValues, changedName?: string, passwordHash?: string): Promise<void>;
  setPhone(owner: string, phone: string | null, lookup: string | null, masked: string | null, canCheckLegacy: boolean): Promise<void>;
  revokeAfterPhoneChange(owner: string, currentSession: string): Promise<void>;
  phoneOwner(lookup: string): Promise<string | undefined>;
  reserveSms(input: SmsReservationInput): Promise<SmsReservation>;
  smsChallenge(id: string): Promise<SmsChallenge | undefined>;
  finishSms(id: string, state: SmsDelivery): Promise<void>;
  consumeSms(id: string, codeHash: string): Promise<boolean>;
  consumeSmsPair(old: SmsProof, next: SmsProof): Promise<boolean>;
  smsBindingStatus(id: string, actorId: string, target: string): Promise<{ bound: boolean; expired: boolean } | undefined>;
  bindPhone(owner: string, phone: string | null, lookup: string, masked: string, challengeId: string): Promise<void>;
  list(
    query: string,
    status: string,
    cursor: string,
    limit: number,
    actor: Principal,
    reviewerTenant?: string,
    order?: AdminOrder,
    filters?: { roles: string[]; methods: string[] },
    offset?: number,
  ): Promise<{ rows: (AdminUser & { sort_value?: string | null })[]; total: number }>;
  user(id: string, lock?: boolean): Promise<AdminUser | undefined>;
  passwordHash(owner: string): Promise<string | undefined>;
  password(
    username: string | null, phone?: string, lookup?: string,
  ): Promise<{ account_id: string; password_hash: string } | undefined>;
  session(
    digest: string,
    rootDigest: string,
  ): Promise<SessionRecord | undefined>;
  issueSession(
    id: string,
    digest: string,
    owner: string,
    method: string,
    source: string | null,
    root: boolean,
  ): Promise<Date>;
  logout(digest: string): Promise<void>;
  sessions(owner: string, limit?: number): Promise<SessionSummary[]>;
  revoke(owner: string, id?: string): Promise<void>;
  verifySession(id: string): Promise<void>;
  createDealer(id: string, name: string): Promise<void>;
  rename(owner: string, username: string): Promise<void>;
  createSetup(
    owner: string,
    actor: string,
    request: string,
    digest: string,
  ): Promise<Date>;
  setupStatus(
    id: string,
    request: string,
  ): Promise<
    { issued: boolean; expires_at: Date; consumed: boolean } | undefined
  >;
  setupOwner(digest: string): Promise<string | undefined>;
  consumeSetup(digest: string): Promise<boolean>;
  setPassword(owner: string, hash: string): Promise<void>;
  audit(actor: string, action: string, target: string): Promise<void>;
  limit(bucket: string, max: number): Promise<boolean>;
}
export interface AuthRepository extends AdminAuthStore {
  transaction<T>(run: (tx: AdminAuthStore) => Promise<T>): Promise<T>;
}
