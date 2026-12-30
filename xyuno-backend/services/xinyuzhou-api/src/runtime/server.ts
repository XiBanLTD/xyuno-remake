import {modelPoller} from './model-sync.js';
import { credentialFromToken } from '../infrastructure/inference/credentials.js';
import {generationIngress} from '../api/cases/generation.js';
import {generationNotificationsPeer} from '../infrastructure/case-delivery/generation-notifications.js';
import {createCaseEnrichment} from './case-enrichment.js';
import type {CasePeer} from '../infrastructure/case-delivery/http.js';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { adminListener, type AdminPeer } from '../api/review-http.js';
import http from 'node:http';
import type { PoolConfig } from 'pg';
import { pathToFileURL } from 'node:url';
import { createBusinessAdmin } from './business-admin.js';
import { createBusinessApi } from './application.js';
import { createModerationRole } from './moderation-role.js';
import { BusinessError } from '../api/errors.js';
import { assetStorageFromConfig } from './asset-storage.js';
import { serviceConfig } from './config.js';
import { legacyWorkspaceSource } from './legacy-workspace.js';
import { createHttpApp } from '../api/http-app.js';
import { ownsWebSocketPath, type HttpRole } from '../api/route-policy.js';
type RuntimeConfig = ReturnType<typeof serviceConfig>;
type Config = Omit<RuntimeConfig, 'registrationAppId' | 'adminAuthOrigin'> & { registrationAppId?: string; adminAuthOrigin?: string };
type BusinessOptions = Parameters<typeof createBusinessApi>[0];
export interface ServerOptions {
    modelSync?: ReturnType<typeof modelPoller>;
    caseArchivePeer?: CasePeer;
    inferenceModerationPeer?: CasePeer;
    caseArchiveToken?: string;
    generationSubmissionTokens?:import('../api/cases/generation.js').GenerationCredentials | (()=>import('../api/cases/generation.js').GenerationCredentials|Promise<import('../api/cases/generation.js').GenerationCredentials>);
    role?: HttpRole;
    drainTimeoutMs?: number;
    adminPeer?: AdminPeer;
    adminToken?: string;
    reviewPeer?: AdminPeer;
    reviewToken?: string;
    config?: Config;
    schema?: string;
    inference?: BusinessOptions['inference'];
    frozenModeration?: Parameters<typeof createBusinessAdmin>[6];
    assetStorage?: BusinessOptions['assetStorage'];
    /** The image provider for images made in a conversation (batch 6, C7). */
    visual?: BusinessOptions['visual'];
}
const IDLE_IN_TRANSACTION_OPTION = '-c idle_in_transaction_session_timeout=30000';
/**
 * Business-admin connection settings: pool size plus a 30 second idle-in-transaction timeout,
 * appended to any startup `options` the caller already supplied.
 * pg lets query parameters in a connection string override object fields, so a URL's own
 * `options` parameter has to be merged inside the URL.
 */
export function businessAdminPostgres(postgres: string | PoolConfig, poolMax?: number): string | PoolConfig {
    const join = (existing?: string | null) => existing ? `${existing} ${IDLE_IN_TRANSACTION_OPTION}` : IDLE_IN_TRANSACTION_OPTION;
    if (typeof postgres !== 'string')
        return { ...postgres, ...(poolMax ? { max: poolMax } : {}), options: join(postgres.options) };
    const url = /^postgres(?:ql)?:\/\/([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(postgres);
    if (!url)
        throw new Error('Business-admin database URL must be a postgres:// URL');
    const query = new URLSearchParams(url[2]);
    query.set('options', join(query.get('options')));
    const connectionString = `${postgres.slice(0, postgres.indexOf('://') + 3)}${url[1]}?${query}${url[3] ?? ''}`;
    return poolMax ? { connectionString, max: poolMax } : connectionString;
}
export function createXinyuzhouServer(options: ServerOptions = {}) {
    const role = options.role ?? 'legacy';
    const config = options.config || serviceConfig(process.env, role === 'business-admin' || role === 'moderation');
    if (role !== 'legacy' && config.legacyDatabase) {
        throw Error('Split servers require completed offline workspace import; XINYUZHOU_LEGACY_DATABASE is not allowed');
    }
    const drainTimeoutMs = options.drainTimeoutMs ?? 30000;
    if (!Number.isSafeInteger(drainTimeoutMs) || drainTimeoutMs < 1) throw Error('Invalid HTTP drain timeout');
    const archiveToken = options.caseArchivePeer?.token ?? options.caseArchiveToken;
    if (archiveToken && (archiveToken===options.adminToken || archiveToken===options.adminPeer?.token || archiveToken===options.reviewPeer?.token || archiveToken===options.reviewToken))
        throw Error('Case archive and admin delegation require separate credentials');
    const legacy = legacyWorkspaceSource(config);
    let clientRuntime: ReturnType<typeof createBusinessApi> | undefined;
    let business: ReturnType<typeof createBusinessApi> | ReturnType<typeof createBusinessAdmin> | ReturnType<typeof createModerationRole>;
    try {
        if (role === 'moderation') {
            // Guardrail routes only: the business-admin database settings, one Guardrail_Pool, no timers and no migrations.
            if (!options.caseArchiveToken) throw Error('Moderation role requires the case archive token');
            business = createModerationRole(businessAdminPostgres(config.postgres), config.guardrailPoolMax!, options.caseArchiveToken);
        } else if (role === 'business-admin') {
            const deliveryToken=config.credentialFile?readFileSync(config.credentialFile,'utf8').trim():options.adminToken??options.adminPeer?.token;
            const postgres = businessAdminPostgres(config.postgres, config.poolMax);
            business = createBusinessAdmin(postgres, config.adminAuthOrigin || config.management, options.adminPeer ?? options.reviewPeer,
                config.registrationAppId ?? config.emailAuth?.appId, options.caseArchiveToken,
                deliveryToken?{credential:credentialFromToken(deliveryToken)}:undefined,options.frozenModeration,config.guardrailPoolMax,config.readTimeoutMs,config.userSync,config.retention,config.dashboardTotalCap,config.projectorIdle,config.auditUsersForceLegacy);
        } else {
            clientRuntime = createBusinessApi({
                role, modelTarget: options.modelSync?.target, caseArchivePeer:options.caseArchivePeer, inferenceModerationPeer:options.inferenceModerationPeer, inferenceModerationConnect:config.inferenceModerationConnect,
                caseDelivery: config.caseDeliveryBatch!==undefined&&config.caseDeliveryConcurrency!==undefined?{batch:config.caseDeliveryBatch,concurrency:config.caseDeliveryConcurrency}:undefined, postgres: config.postgres, upstream: config.upstream,
                schema: options.schema || process.env.XINYUZHOU_SCHEMA || 'webapp2',
                credentialFile: config.credentialFile, management: config.management, adminAuthOrigin: config.adminAuthOrigin, emailAuth: config.emailAuth, registrationAppId: config.registrationAppId,
                browserSession: config.browserSession, inference: options.inference, visual: options.visual,
                readLegacy: legacy.read ? async hash => legacy.read!(hash) : undefined, legacyAbsent: legacy.absent,
                assetStorage: options.assetStorage === undefined ? assetStorageFromConfig({ allowLegacyFiles: false }) : options.assetStorage,
            });
            business = clientRuntime;
        }
    }
    catch (error) {
        legacy.close();
        throw error;
    }
    let draining = false;
    const app = createHttpApp(business, error => error instanceof BusinessError
        ? { status: error.status, code: error.code, message: error.message, details: error.extra || error.details }
        : undefined, role, () => draining, role==='client'?clientRuntime?.observeCaseExposure:undefined, clientRuntime?.paymentNotify);
    const token = options.adminToken ?? options.reviewToken;
    const dispatcher = clientRuntime;
    const intake = dispatcher && options.caseArchivePeer && options.generationSubmissionTokens
        ? generationIngress(options.generationSubmissionTokens,[token,archiveToken],async (tenant,body)=>{
            await dispatcher.ready;
            return dispatcher.submitGeneration(tenant,body);
        },async(tenant,account,key,data,audio)=>{
            await dispatcher.ready;
            return dispatcher.assets.stageGeneration(tenant,account,key,data,audio);
        },async(tenant,ids)=>{ await dispatcher.ready; return dispatcher.lookupGeneration(tenant,ids); },
        generationNotificationsPeer(options.caseArchivePeer)) : undefined;
    const internal = role === 'client' && token && dispatcher ? adminListener(token, async input => {
        await dispatcher.ready;
        return dispatcher.dispatchAdmin(input);
    }, Boolean(options.caseArchivePeer), options.caseArchivePeer ? createCaseEnrichment(dispatcher) : undefined,intake,archiveToken,dispatcher.supportEventsForToken,(model,reference)=>dispatcher.billing.releasePrice(model,reference))
      : role==='moderation' && 'listener' in business ? business.listener
      : options.caseArchiveToken && 'caseListener' in business ? business.caseListener(options.caseArchiveToken) : undefined;
    const stopModelSync=role==='client' && dispatcher
        ? options.modelSync?.start(dispatcher.db.pool,dispatcher.db.schema,dispatcher.ready) : undefined;
    let closing: Promise<void> | undefined;
    async function drain(listener: http.Server) {
        if (!listener.listening) return;
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => listener.closeAllConnections(), drainTimeoutMs);
            timer.unref();
            listener.close(error => { clearTimeout(timer); error ? reject(error) : resolve(); });
            listener.closeIdleConnections();
        });
    }
    const closeRuntime = () => closing ??= (async () => {
        try { await stopModelSync?.(); if (internal) await drain(internal); }
        finally { await business.close().finally(() => legacy.close()); }
    })();
    let shutdownPromise: Promise<void> | undefined;
    const shutdown = () => shutdownPromise ??= (async () => {
        draining = true;
        clientRuntime?.closeSockets();
        if('closeSupportSockets' in business) business.closeSupportSockets();
        await drain(server);
        await closeRuntime();
    })();
    const server = Object.assign(http.createServer(app), { app, internal, business, closeRuntime, shutdown, businessClosed: undefined as Promise<void> | undefined });
    server.on('upgrade', (req, socket, head) => {
        const path = new URL(req.url || '/', 'http://127.0.0.1').pathname;
        if (!ownsWebSocketPath(role, path)) {
            socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
            return;
        }
        if(path==='/admin/v1/product/tickets/events/ws' && 'upgradeSupport' in business) {business.upgradeSupport(req,socket,head);return;}
        if (path === '/api/v1/ws') {
            clientRuntime?.upgrade(req, socket, head);
            return;
        }
        if (path === '/api/v1/social/ws') {
            clientRuntime?.upgradeSocial(req, socket, head);
            return;
        }
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    });
    server.on('close', () => {
        clientRuntime?.closeSockets();
        server.businessClosed = closeRuntime().catch(() => { });
    });
    return server;
}
export function main(role: HttpRole = 'legacy', assetStorage?: ServerOptions['assetStorage']) {
    const databaseUrl=role==='client'?process.env.CLIENT_DATABASE_URL:
        role==='business-admin'||role==='moderation'?process.env.BUSINESS_ADMIN_DATABASE_URL:undefined;
    const config = serviceConfig(databaseUrl?{...process.env, WEBAPP2_DATABASE_URL:databaseUrl}:process.env, role === 'business-admin' || role === 'moderation');
    if (role !== 'legacy') {
        const prefix = role.replace(/-/g, '_').toUpperCase();
        config.port = Number(process.env[prefix + '_SERVER_PORT'] || (role === 'business-admin' ? 18087 : role === 'moderation' ? 18092 : 18085));
        config.host = process.env[prefix + '_SERVER_HOST'] || config.host;
    }
    if (!Number.isSafeInteger(config.port) || config.port < 1 || config.port > 65535) throw Error('Invalid server port');
    const tokenFile=process.env.ADMIN_SERVICE_TOKEN_FILE || process.env.REVIEW_SERVICE_TOKEN_FILE;
    const token=tokenFile?readFileSync(tokenFile,'utf8').trim():undefined;
    const origin=process.env.ADMIN_CLIENT_ORIGIN || process.env.REVIEW_CLIENT_ORIGIN;
    if(tokenFile && (!token || Buffer.byteLength(token)<32))throw Error('Invalid operations service token');
    if(role==='business-admin' && origin){
        const url=new URL(origin);
        if(!token || (url.protocol!=='https:' && !(url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))))throw Error('Operations peer requires credentials and HTTPS or loopback');
    }
    const caseTokenFile=process.env.CASE_ARCHIVE_TOKEN_FILE;
    const caseToken=caseTokenFile?readFileSync(caseTokenFile,'utf8').trim():undefined;
    const caseOrigin=process.env.CASE_ARCHIVE_BUSINESS_ORIGIN;
    if (role==='client' && Boolean(caseOrigin)!==Boolean(caseToken)) throw Error('Incomplete case archive peer configuration');
    const generationFile=role==='client'?process.env.GENERATION_SUBMISSION_TOKENS_FILE:undefined;
    const generationSubmissionTokens=generationFile?JSON.parse(readFileSync(generationFile,'utf8')):undefined;
    if(generationFile && (!generationSubmissionTokens || Array.isArray(generationSubmissionTokens) || typeof generationSubmissionTokens!=='object'
        || !Object.keys(generationSubmissionTokens).length || !token || !caseOrigin)) throw Error('Incomplete generation submission configuration');
    const syncFile=role==='client'?process.env.MODEL_SYNC_CONFIG_FILE:undefined;
    const syncConfig=syncFile?JSON.parse(readFileSync(syncFile,'utf8')):undefined;
    const modelSync=syncFile?modelPoller(syncConfig):undefined;
    if(modelSync && [token,caseToken].includes(syncConfig.token)) throw Error('Model sync requires separate credentials');
    const server = createXinyuzhouServer({ role, config, modelSync, assetStorage, generationSubmissionTokens:generationFile?async()=>JSON.parse(await readFile(generationFile,'utf8')):generationSubmissionTokens, adminToken:token, adminPeer:origin&&token?{origin,token}:undefined,
        caseArchiveToken:role==='business-admin'||role==='moderation'?caseToken:undefined,
        caseArchivePeer:role==='client'&&caseOrigin&&caseToken?{origin:caseOrigin,token:caseToken}:undefined });
    if(server.internal && role==='moderation')server.internal.listen(Number(process.env.MODERATION_INTERNAL_PORT||18091),process.env.MODERATION_INTERNAL_HOST||'127.0.0.1');
    else if(server.internal && role==='business-admin')server.internal.listen(Number(process.env.CASE_ARCHIVE_INTERNAL_PORT||18090),process.env.CASE_ARCHIVE_INTERNAL_HOST||'127.0.0.1');
    else if(server.internal)server.internal.listen(Number(process.env.ADMIN_INTERNAL_PORT||process.env.REVIEW_INTERNAL_PORT||18089),process.env.ADMIN_INTERNAL_HOST||process.env.REVIEW_INTERNAL_HOST||'127.0.0.1');
    server.listen(config.port, config.host, () => console.log(`${role === 'legacy' ? 'xinyuzhou-api' : role + '-server'} listening on ${config.host}:${config.port}`));
    for (const signal of ['SIGINT', 'SIGTERM'])
        process.once(signal, () => { void server.shutdown().catch(() => { console.error('Server shutdown failed'); process.exitCode = 1; }); });
    return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    main();
