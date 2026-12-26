import express from 'express';
// registerModeration owns the four guardrail routes: check, blocked, unavailable and policy lookup.
import { createServer } from 'node:http';
import type { ModerationService } from '../../business/moderation/service.js';
import { internalListenerErrors, peerNode, peerNodeHeader } from '../cases/archive-listener.js';
import { directAuthorization } from '../direct-authorization.js';
import { sendEnvelopeFailure } from '../internal-envelope.js';
import { accessLog } from '../middleware/access-log.js';
import { internalTokenAuth } from '../middleware/internal-token-auth.js';
import { registerModeration } from './moderation.js';

/** Dedicated listener for the guardrail routes only; every other path answers 404. */
export function moderationListener(
    token: string,
    service: ModerationService,
    ready: () => Promise<void>,
    observe?: (milliseconds: number, failed: boolean) => void,
) {
    if (Buffer.byteLength(token) < 32) throw Error('Moderation token must contain at least 32 bytes');
    const app = express();
    app.disable('x-powered-by'); app.disable('etag'); app.use(accessLog('business-admin'));
    app.use(internalTokenAuth(token));
    app.use((req, res, next) => { res.set('X-Xyuno-Verified-Peer-Node', peerNode(req.get(peerNodeHeader)) ?? 'local'); next(); });
    app.use(directAuthorization('client-to-business'));
    registerModeration(app, service, ready, observe);
    app.use((_req, res) => { sendEnvelopeFailure(res, 404, 'not_found', '接口不存在。'); });
    app.use(internalListenerErrors);
    return createServer(app);
}
