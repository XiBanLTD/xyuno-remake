import type { Principal } from '../ports/bootstrap.js';
import type { UpstreamJournal } from '../ports/synchronization.js';
import { VoicesService, REGISTRATION_MODELS, voiceModel } from './voices.js';
import type { VoicePreviewService } from './voice-preview.js';
export class VoiceCatalogService {
    constructor(private readonly registry: VoicesService, private readonly preview: VoicePreviewService, private readonly snapshots: UpstreamJournal, private readonly sns: string[], private readonly appCode: string, private readonly voices: string[]) {}
    async view(actor: Principal, jobId?: string) {
        const reply: Record<string, unknown> = await this.registry.view(actor, jobId);
        if ('voices' in reply) {
            reply.preview = await this.preview.capability(actor);
            reply.registration_models = [...REGISTRATION_MODELS];
            let recommended: unknown = null;
            for (const sn of this.sns) {
                const snapshot = await this.snapshots.get('app', sn + ':' + this.appCode);
                if (snapshot) { recommended = snapshot.data.tts_model || voiceModel(snapshot.data.timbre_code); if (recommended) break; }
            }
            reply.recommended_model = recommended || this.voices.map(voiceModel).find(Boolean) || null;
        }
        return reply;
    }
}
