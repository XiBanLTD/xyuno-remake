/** Batch 6 (C7): an image made inside a conversation, and what the worker needs to make it. */
export type MediaPhase = 'queued' | 'generating' | 'saving' | 'submitting' | 'in_review' | 'failed' | 'unknown';
export interface MediaJobRow extends Record<string, unknown> {
    id: string;
    account_id: string;
    conversation_id: string;
    request_key: string;
    fingerprint: string;
    operation: 'image.generate' | 'image.edit';
    prompt: string;
    reference_ids: string[];
    model: string;
    configuration_id: string;
    phase: MediaPhase;
    credential: string | null;
    result_url: string | null;
    asset_id: string | null;
    review_id: string | null;
    error_code: string;
    error_message: string;
    created_at: string;
    updated_at: string;
}
/** A job as the player sees it, joined with its review: the asset is only reported once the review is approved. */
export interface MediaJobView extends MediaJobRow {
    review_status: 'pending' | 'approved' | 'rejected' | 'cancelled' | null;
    /** The object key of the image, set only when the review is approved. */
    approved_key: string | null;
}
export interface MovePatch { result_url?: string; asset_id?: string; review_id?: string; error_code?: string; error_message?: string; delaySeconds?: number; keep?: boolean; leaseSeconds?: number }
export interface MediaJobsRepository {
    /** The account's own conversation, locked; `undefined` when it is not theirs. */
    lockConversation(account: string, conversation: string): Promise<{ id: string; configuration_id: string } | undefined>;
    findByKey(account: string, key: string): Promise<MediaJobRow | undefined>;
    /** Jobs of the account that are not finished (queued, generating, saving or submitting). */
    countActive(account: string): Promise<number>;
    /** Registers the job, or returns nothing when the key was already used (the caller reads it back). */
    insert(row: Pick<MediaJobRow, 'id' | 'account_id' | 'conversation_id' | 'request_key' | 'fingerprint' | 'operation' | 'prompt' | 'reference_ids' | 'model' | 'configuration_id'> & { credential: string }): Promise<MediaJobRow | undefined>;
    view(account: string, conversation: string, id: string): Promise<MediaJobView | undefined>;
    list(account: string, conversation: string, limit: number): Promise<MediaJobView[]>;
    /** Claims due jobs for `owner` for `leaseSeconds`. A job found in `generating` is one whose worker died after (maybe) asking the provider. */
    claim(owner: string, limit: number, leaseSeconds: number): Promise<MediaJobRow[]>;
    /** Marks the moment before the provider is asked; from here a lost claim means the outcome is unknown. */
    begin(id: string, owner: string): Promise<boolean>;
    /**
     * Moves a claimed job to a phase; only the claim holder can. `keep` holds the claim (and extends its lease) so the same worker goes on;
     * without it the claim is released, and `delaySeconds` says when the job is due again. Returns false when the claim was lost.
     */
    move(id: string, owner: string, phase: MediaPhase, patch?: MovePatch): Promise<boolean>;
}
/** The image provider. The runtime wires none by default: the gateway's image protocol is not part of this repository. */
export interface VisualProvider {
    /** A fixed `requestId` per job lets the provider recognise a repeated request. Returns where the finished image can be read. */
    generate(request: { operation: string; model: string; prompt: string; references: string[]; requestId: string; signal: AbortSignal }): Promise<{ url: string }>;
    /** Reads the finished image; the adapter decides which sources it trusts. */
    download(url: string, signal: AbortSignal): Promise<Buffer>;
}
export interface MediaAccount { id: string; tenant_id: string; credential: string; grants: string[]; [key: string]: unknown }
/** What the worker asks of the rest of the Client. */
export interface MediaServices {
    /** The model Platform names for images, when the snapshot grants it to the account; null when no model is available. */
    model(account: MediaAccount, configuration: string): Promise<string | null>;
    /** Runs the guardrail's input check over the prompt; throws when it is not allowed or cannot be confirmed. */
    checkPrompt(account: MediaAccount, model: string, text: string, options: { requestId: string; configuration: string; signal: AbortSignal; conversationId?: string }): Promise<void>;
    /** A signed, short-lived address of one of the account's own images. */
    reference(account: MediaAccount, assetId: string): Promise<string>;
    /** Stages generated image bytes privately for the account (not readable by any other route) and returns the asset id. */
    stage(account: MediaAccount, key: string, bytes: Buffer): Promise<{ id: string }>;
    /** Sends the staged image to generation review; the same call again returns the same review. */
    submitForReview(account: MediaAccount, input: { source: string; prompt: string; references: string[]; asset: string }): Promise<{ id: string }>;
    /** Signs the object key of an approved image. */
    sign(key: string): Promise<string>;
    /** The account for a sealed credential, or throws when it is no longer valid. */
    authenticate(sealed: string): Promise<MediaAccount>;
    seal(credential: string): string;
}
