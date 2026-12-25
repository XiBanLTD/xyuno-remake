import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { emailAuthConfig } from '../infrastructure/auth/email-config.js';
import { moderationConnectConfig } from './inference-moderation.js';
function integerSetting(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number) {
    const text = env[name];
    if (!text) return fallback;
    const value = Number(text);
    if (!/^\d+$/.test(text) || value < min || value > max)
        throw new Error(`${name} must be an integer from ${min} to ${max}`);
    return value;
}
// Detail-list total cap: 0 turns the cap off, otherwise 1,000 to 1,000,000; unset keeps 10,000.
function totalCapSetting(env: NodeJS.ProcessEnv) {
    const text = env.AUDIT_DASHBOARD_TOTAL_CAP;
    if (!text) return 10000;
    const value = Number(text);
    if (!/^\d+$/.test(text) || (value !== 0 && (value < 1000 || value > 1000000)))
        throw new Error('AUDIT_DASHBOARD_TOTAL_CAP must be 0 or an integer from 1000 to 1000000');
    return value;
}
// User audit list and export: 1 reads the audit table directly (the direct read of PG9 U5), 0 or unset reads the pre-aggregation.
function forceLegacySetting(env: NodeJS.ProcessEnv) {
    const text = env.AUDIT_USERS_FORCE_LEGACY;
    if (!text) return false;
    if (text !== '0' && text !== '1')
        throw new Error('AUDIT_USERS_FORCE_LEGACY must be 0 or 1');
    return text === '1';
}
/** Production service configuration is explicit; gateway env files are never read implicitly. */
export function serviceConfig(env: NodeJS.ProcessEnv = process.env, businessAdmin = false) {
    const postgres = businessAdmin ? env.BUSINESS_ADMIN_DATABASE_URL : env.WEBAPP2_DATABASE_URL;
    if (!postgres) {
        throw new Error(businessAdmin ? 'BUSINESS_ADMIN_DATABASE_URL is required by business-admin' : 'WEBAPP2_DATABASE_URL is required by xinyuzhou-api');
    }
    const tokenFile = env.WEBAPP2_SERVICE_TOKEN_FILE;
    if (!businessAdmin && (!tokenFile || !isAbsolute(tokenFile)))
        throw new Error('WEBAPP2_SERVICE_TOKEN_FILE must be an explicit absolute path to the existing key');
    if (!businessAdmin && tokenFile && !existsSync(tokenFile))
        throw new Error(`WEBAPP2_SERVICE_TOKEN_FILE does not exist: ${tokenFile}`);
    if (env.XINYUZHOU_LEGACY_MODE && env.XINYUZHOU_LEGACY_MODE !== 'none')
        throw new Error('XINYUZHOU_LEGACY_MODE must be none or unset');
    if (env.XINYUZHOU_LEGACY_DATABASE && env.XINYUZHOU_LEGACY_MODE === 'none')
        throw new Error('Choose a legacy database or legacy mode none, not both');
    // Business admin pool size within the total connection budget; unset keeps the default of 4.
    const poolText = businessAdmin ? env.BUSINESS_ADMIN_DB_POOL_MAX : undefined;
    const poolMax = poolText ? Number(poolText) : undefined;
    if (poolText && (!/^\d+$/.test(poolText) || poolMax! < 1 || poolMax! > 32))
        throw new Error('BUSINESS_ADMIN_DB_POOL_MAX must be an integer from 1 to 32');
    // Statement timeout for business-admin read-only queries; unset keeps 8 seconds.
    const readTimeoutText = businessAdmin ? env.BUSINESS_ADMIN_READ_TIMEOUT_MS : undefined;
    const readTimeoutMs = businessAdmin ? (readTimeoutText ? Number(readTimeoutText) : 8000) : undefined;
    if (readTimeoutText && (!/^\d+$/.test(readTimeoutText) || readTimeoutMs! < 1000 || readTimeoutMs! > 60000))
        throw new Error('BUSINESS_ADMIN_READ_TIMEOUT_MS must be an integer from 1000 to 60000');
    // Dedicated pool for guardrail checks; unset keeps 4 connections.
    const guardrailPoolText = businessAdmin ? env.BUSINESS_ADMIN_GUARDRAIL_POOL_MAX : undefined;
    const guardrailPoolMax = businessAdmin ? (guardrailPoolText ? Number(guardrailPoolText) : 4) : undefined;
    if (guardrailPoolText && (!/^\d+$/.test(guardrailPoolText) || guardrailPoolMax! < 1 || guardrailPoolMax! > 32))
        throw new Error('BUSINESS_ADMIN_GUARDRAIL_POOL_MAX must be an integer from 1 to 32');
    // Case relay settings are read by the client runtime only; unset keeps 32 events per claim and 4 concurrent sends.
    const caseDeliveryBatch = businessAdmin ? undefined : integerSetting(env, 'CASE_DELIVERY_BATCH', 32, 1, 100);
    const caseDeliveryConcurrency = businessAdmin ? undefined : integerSetting(env, 'CASE_DELIVERY_CONCURRENCY', 4, 1, 16);
    // Optional Moderation_Client peer addresses and connect-failure retry, read by the client runtime only; unset keeps the single peer and no retry.
    const inferenceModerationConnect = businessAdmin ? undefined : moderationConnectConfig(env);
    // User data sync rate is read by business-admin only; unset keeps 20 accounts per round, 3 concurrent reads and a 5 second timer.
    const userSync = businessAdmin ? {
        batch: integerSetting(env, 'USER_SYNC_BATCH', 20, 1, 200),
        concurrency: integerSetting(env, 'USER_SYNC_CONCURRENCY', 3, 1, 16),
        intervalMs: integerSetting(env, 'USER_SYNC_INTERVAL_MS', 5000, 1000, 60000),
    } : undefined;
    // Retention periods in days are read by business-admin only; unset keeps 180 days for audit records and 7 days for moderation requests.
    const retention = businessAdmin ? {
        auditDays: integerSetting(env, 'AUDIT_RETENTION_DAYS', 180, 1, 3650),
        moderationRequestDays: integerSetting(env, 'MODERATION_REQUEST_RETENTION_DAYS', 7, 1, 3650),
    } : undefined;
    // Audit dashboard detail total cap is read by business-admin only.
    const dashboardTotalCap = businessAdmin ? totalCapSetting(env) : undefined;
    // Projector speed-up while nobody is on the dashboard, read by business-admin only: idle after 5 to 3,600 seconds, then up to 2,000 to 50,000 records per trigger.
    const projectorIdle = businessAdmin ? {
        seconds: integerSetting(env, 'AUDIT_DASHBOARD_PROJECTOR_IDLE_SECONDS', 60, 5, 3600),
        max: integerSetting(env, 'AUDIT_DASHBOARD_PROJECTOR_IDLE_MAX', 10000, 2000, 50000),
    } : undefined;
    // Forces the direct read of the user audit list and export instead of the pre-aggregation, read by business-admin only; takes effect on restart.
    const auditUsersForceLegacy = businessAdmin ? forceLegacySetting(env) : undefined;
    const registrationAppId = env.BUSINESS_ADMIN_REGISTRATION_APP_ID || undefined;
    if (registrationAppId && !/^pa_[a-zA-Z0-9_-]+$/.test(registrationAppId))
        throw new Error('BUSINESS_ADMIN_REGISTRATION_APP_ID must be a registration application ID');
    return {
        postgres,
        poolMax,
        readTimeoutMs,
        guardrailPoolMax,
        userSync,
        retention,
        dashboardTotalCap,
        projectorIdle,
        auditUsersForceLegacy,
        emailAuth: businessAdmin ? null : emailAuthConfig(env),
        registrationAppId,
        caseDeliveryBatch,
        caseDeliveryConcurrency,
        inferenceModerationConnect,
        browserSession: env.WEBAPP2_PUBLIC_ORIGIN ? { publicOrigin: env.WEBAPP2_PUBLIC_ORIGIN } : undefined,
        upstream: env.WEBAPP2_UPSTREAM || 'http://127.0.0.1:18081',
        adminAuthOrigin: env.ADMIN_AUTH_ORIGIN,
        management: env.WEBAPP2_MANAGEMENT_URL || 'http://127.0.0.1:19090',
        credentialFile: tokenFile || '',
        legacyDatabase: env.XINYUZHOU_LEGACY_DATABASE || undefined,
        legacyMode: env.XINYUZHOU_LEGACY_MODE || undefined,
        host: env.XINYUZHOU_API_HOST || '127.0.0.1',
        port: Number(env.XINYUZHOU_API_PORT || 18085),
    };
}
