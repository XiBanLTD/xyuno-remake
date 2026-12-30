import type { ManagedSkRepository } from './managed-account-sk.js';
export type Empty = Record<string, unknown>;
export interface AccountStatus extends Record<string, unknown> {
    product_status: string;
    suspension_reason?: string;
}
export interface EmailAccount extends Record<string, unknown> {
    email: string;
    account_id: string;
    password_hash: string;
    credential: string | null;
    invitation: string;
}
export interface LimitRow extends Record<string, unknown> {
    hits: number;
    until_at: Date;
}
export interface Challenge extends Record<string, unknown> {
    state: string;
    expires_at: Date;
    attempts: number;
    generation: string;
    digest: string;
}
export interface Invitation extends Record<string, unknown> {
    policy_tenant_id: string | null;
    id: string;
    state: string;
    used_by: string | null;
}
export interface AllocatedAccount extends AccountStatus {
    id: string;
}
export interface EmailCredential {
    token: string;
    seal(value: string): string;
    open(value: string): string;
}
export interface EmailPolicy {
    appId: string;
    legalVersion: string;
    loginOnly?: boolean;
    publicOrigin: string;
    trustedProxyAddresses?: string[];
}
export type EmailMailer = (input: {
    email: string;
    code: string;
    /** What the code is for; the mail says so. A mailer that does not know it sends the registration text. */
    purpose?: 'register' | 'reset';
}) => Promise<unknown>;
export type EmailProvisioner = (subject: string) => Promise<{
    app_id: string;
    tenant_id: string;
    device_id: string;
    issued_sk: string;
    key_id: string;
}>;
export interface RotationBinding {
    account_id: string;
    credential: string | null;
    allocation_subject: string | null;
    tenant_id: string;
    upstream_user_id: string | null;
    product_status: string;
}
export interface RotationIntent {
    operation_id: string;
    old_key_id: string;
    completed_at: Date | null;
}
export interface LoginDevice {
    key_id: string;
    tenant_id: string;
    device_id: string;
}
export type VerifyLoginDevice = (binding: LoginDevice) => Promise<void>;
export interface RotationRequest {
    app_id?: string;
    subject: string;
    device_id: string;
    tenant_id: string;
    key_id: string;
    operation_id: string;
}
export type EmailKeyRotator = (request: RotationRequest) => ReturnType<EmailProvisioner>;
/**
 * What else happens when an account is registered, in the registration's own transaction. The handle names that transaction and
 * means nothing here; whatever is thrown rolls the registration back, so nobody is registered without their gift or friend binding.
 */
export interface RegistrationEffects {
    registered(handle: unknown, account: { id: string; tenant_id: string; upstream_user_id: string }, friendCode: string | undefined): Promise<void>;
}
export interface EmailUnit {
    namespace: string;
    repository: EmailRepository;
    transaction<T>(run: (repository: EmailRepository) => Promise<T>): Promise<T>;
}
export interface AdminCustomerCreation {
    accountId: string;
    tenant: string;
    actorId: string;
    requestId: string;
    fingerprint: string;
    display: { name: string; bio?: string; avatar?: string };
    phone?: string;
    xiaohongshu?: string;
    beta: boolean;
}
export interface EmailRepository extends ManagedSkRepository {
    /** The transaction this repository runs in, to be handed back to `RegistrationEffects` unread. */
    handle(): unknown;
    loginDevice(accountId: string, keyDigest: string): Promise<LoginDevice | undefined>;
    rotationBinding(accountId: string): Promise<RotationBinding | undefined>;
    rotation(accountId: string, operationId?: string): Promise<RotationIntent | undefined>;
    rotationSession(accountId: string, sessionDigest: string): Promise<boolean>;
    rotationToken(accountId: string, skDigest: string): Promise<string | undefined>;
    startRotation(accountId: string, operationId: string, oldKey: string): Promise<void>;
    finishRotation(accountId: string, operationId: string, credential: string): Promise<void>;
    accountCreationReplay(actorId: string, key: string): Promise<{ fingerprint: string; result: Record<string, unknown> } | undefined>;
    finishAdminCreation(input: AdminCustomerCreation): Promise<{ id: string }>;
    collectLimits(values: [
    ]): Promise<{
        rows: Empty[];
    }>;
    collectChallenges(values: [
    ]): Promise<{
        rows: Empty[];
    }>;
    lockEmail(values: [
        key: string
    ]): Promise<{
        rows: Empty[];
    }>;
    accountStatus(values: [
        accountId: string
    ]): Promise<{
        rows: AccountStatus[];
    }>;
    consumeLimit(values: [
        bucket: string,
        until: Date,
        now: Date
    ]): Promise<{
        rows: LimitRow[];
    }>;
    challengeResend(values: [
        emailKey: string
    ]): Promise<{
        rows: {
            resend_at: Date;
        }[];
    }>;
    reserveChallenge(values: [
        emailKey: string,
        generation: string,
        digest: string,
        issued: Date,
        expires: Date,
        resend: Date
    ]): Promise<{
        rows: Empty[];
    }>;
    markSent(values: [
        emailKey: string,
        generation: string,
        state: string
    ]): Promise<{
        rows: Empty[];
    }>;
    markFailed(values: [
        emailKey: string,
        generation: string
    ]): Promise<{
        rows: Empty[];
    }>;
    allocationExists(subject: string): Promise<boolean>;
    /** One row per send attempt, written after the provider has answered (or failed to). */
    recordAttempt(input: { emailKey: string; purpose: 'register' | 'reset'; generation: string; issued: Date; state: 'accepted' | 'failed'; requestId?: string; error?: string }): Promise<void>;
    updatePassword(email: string, passwordHash: string): Promise<void>;
    /** Every browser session of the account ends; open pages notice on their next check. */
    revokeSessions(accountId: string): Promise<void>;
    findEmail(values: [
        email: string
    ]): Promise<{
        rows: EmailAccount[];
    }>;
    registrationIdentity(values: [
        id: string
    ]): Promise<{
        rows: {
            xiaohongshu_id: string | null;
        }[];
    }>;
    lockChallenge(values: [
        emailKey: string
    ]): Promise<{
        rows: Challenge[];
    }>;
    recordBadCode(values: [
        emailKey: string
    ]): Promise<{
        rows: Empty[];
    }>;
    policyEnabled(tenant: string): Promise<boolean>;
    lockInvitation(values: [
        code: string,
        appId: string
    ]): Promise<{
        rows: Invitation[];
    }>;
    insertLocalAccount(id: string, tenant: string): Promise<void>;
    allocateAccount(values: [
        id: string,
        tenant: string,
        user: string
    ]): Promise<{
        rows: AllocatedAccount[];
    }>;
    saveRegistrationIdentity(values: [
        id: string,
        xiaohongshu: string | null,
        source: string
    ]): Promise<{
        rows: Empty[];
    }>;
    insertIdentity(values: [
        provider: string,
        subject: string,
        id: string
    ]): Promise<{
        rows: Empty[];
    }>;
    bindToken(values: [
        digest: string,
        id: string,
        tokenId: string
    ]): Promise<{
        rows: {
            account_id: string;
        }[];
    }>;
    saveEmail(values: [
        email: string,
        id: string,
        passwordHash: string,
        credential: string | null,
        allocation: string | null,
        consent: string,
        invitation: string
    ]): Promise<{
        rows: EmailAccount[];
    }>;
    consumeChallenge(values: [
        emailKey: string
    ]): Promise<{
        rows: Empty[];
    }>;
    consumeInvitation(values: [
        id: string,
        accountId: string,
        now: Date
    ]): Promise<{
        rows: Empty[];
    }>;
    refundIpAttempt(values: [
        bucket: string
    ]): Promise<{
        rows: Empty[];
    }>;
    clearEmailAttempts(values: [
        bucket: string
    ]): Promise<{
        rows: Empty[];
    }>;
    lockRegistrationIdentity(value: string): Promise<void>;
    findRegistrationOwner(value: string): Promise<AccountStatus | undefined>;
}
