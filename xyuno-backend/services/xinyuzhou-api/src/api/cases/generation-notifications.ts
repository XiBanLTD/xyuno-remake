import express from 'express';
import {generationNotificationRequest} from '../../business/cases/generation-notifications.js';
import {generationNotificationsPath, type GenerationNotificationExchange} from '../../shared/generation-notifications.js';
import {fields, text} from '../errors.js';
import {legacyAsync} from '../failures.js';
import {sendEnvelope} from '../internal-envelope.js';

export function registerGenerationNotifications(app: express.Express, exchange: GenerationNotificationExchange, ready: () => Promise<void>) {
    app.post(generationNotificationsPath, express.json({limit: '64kb'}), async (req, res) => {
        await ready();
        fields(req.body, ['tenant_id', 'node_id', 'request']);
        const tenant = text(req.body.tenant_id, 'tenant_id', 160, true);
        const node = text(req.body.node_id, 'node_id', 160, true);
        const data = await legacyAsync(async () => exchange(tenant, node, generationNotificationRequest(req.body.request)));
        sendEnvelope(res.set('Cache-Control', 'no-store'), data);
    });
}
