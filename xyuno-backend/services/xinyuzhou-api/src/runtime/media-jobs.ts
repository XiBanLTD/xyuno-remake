import type { Database } from '../data/database.js';
import { PgMediaJobsRepository } from '../data/repositories/media-jobs.js';
import { MediaJobs } from '../business/media/jobs.js';
import { executionModel, type ModelAdmission } from '../business/inference/model-admission.js';
import { requireValue } from '../business/rules.js';
import type { MediaAccount, MediaServices, VisualProvider } from '../business/ports/media-jobs.js';
import type { GenerationReviews } from '../business/product/generation-reviews.js';
import type { RuntimeInference } from './application.js';
/** The capability a snapshot grants a model for making images; Platform grants it in the model's permissions. */
export const IMAGE_CAPABILITY = 'image';
/**
 * Images made inside a conversation (batch 6, C7), composed from what the Client already has: the snapshot decides the model (`purposes`),
 * the guardrail's input check reads the prompt, the staged image goes through generation review, and nothing is shown before it is approved.
 * `visual` is the provider; none is wired by default, so a deployment without one answers 503 instead of guessing at a protocol.
 */
export function createMediaJobs({ db, admission, executor, assets, generation, identity, credential, product, visual }: {
    db: Database;
    admission?: ModelAdmission;
    executor: RuntimeInference;
    assets: {
        resolve(account: { id: string }, id: string): Promise<{ url: string }>;
        stageGeneration(tenant: string, account: string, key: unknown, data: unknown): Promise<{ id: string }>;
        storage: { sign(key: string): Promise<string> | string } | null;
    };
    generation: Pick<GenerationReviews, 'submit'>;
    identity: { authenticate(request: { headers: { authorization: string } }): Promise<unknown> };
    credential: { seal(value: string): string; open(value: string | null): string };
    product: { enforce(account: never, options: { kind: string }): Promise<unknown> };
    visual?: VisualProvider;
}) {
    const services: MediaServices = {
        async model(account, configuration) {
            const snapshot = await admission?.current();
            const named = admission ? await executionModel(admission, 'image', null) : null;
            const row = named ? snapshot?.models.find(model => model.id === named) : undefined;
            if (!admission || !row || !await admission.allows(account as never, { id: row.id, provider_id: row.provider_id, upstream_model: row.upstream_model, provider_revision: row.local_binding?.provider_revision, base_url: row.local_binding?.base_url }, configuration, [IMAGE_CAPABILITY])) return null;
            return row.id;
        },
        async checkPrompt(account, model, text, options) {
            requireValue(executor.moderate, 'guardrail_unavailable', '内容安全检查暂不可用。', 'unavailable');
            await executor.moderate(account, { model }, text, options);
        },
        reference: async (account, id) => (await assets.resolve(account, id)).url,
        stage: async (account, key, bytes) => assets.stageGeneration(account.tenant_id, account.id, key, bytes.toString('base64')),
        async submitForReview(account, { source, prompt, references, asset }) {
            const review = await generation.submit(account.tenant_id, { tenant_id: account.tenant_id, account_id: account.id, source_id: source, source_version: 1, input_text: prompt, input_images: references, generated_images: [asset] }) as { id: string };
            return { id: review.id };
        },
        sign: async key => {
            requireValue(assets.storage, 'assets_unavailable', '暂时无法加载图片。', 'unavailable');
            return assets.storage.sign(key);
        },
        async authenticate(sealed) {
            const account = await identity.authenticate({ headers: { authorization: `Bearer ${credential.open(sealed)}` } }) as MediaAccount;
            await product.enforce(account as never, { kind: 'chat' });
            return account;
        },
        seal: value => credential.seal(value),
    };
    return new MediaJobs({
        repository: new PgMediaJobsRepository(db),
        transaction: run => db.transaction(client => run(new PgMediaJobsRepository(client))),
    }, services, visual);
}
