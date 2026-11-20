// Only counters returned by the model endpoint are evidence. Preserve partial
// observations and disagreeing totals so statistics can report their coverage.
export type TokenUsage = {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cached_tokens?: number;
    invalid_total?: true;
};

export function reportedTokenUsage(value: unknown): TokenUsage | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    const usage: TokenUsage = {};
    for (const field of ['prompt_tokens', 'completion_tokens', 'total_tokens'] as const) {
        const counter = raw[field];
        if (typeof counter === 'number' && Number.isSafeInteger(counter) && counter >= 0)
            usage[field] = counter;
    }
    if ('total_tokens' in raw && usage.total_tokens === undefined) usage.invalid_total = true;
    if (!Object.keys(usage).length) return null;
    const details = raw.prompt_tokens_details;
    const cached = raw.prompt_cache_hit_tokens ?? (details && typeof details === 'object' && 'cached_tokens' in details ? details.cached_tokens : undefined);
    if (usage.prompt_tokens !== undefined && typeof cached === 'number' && Number.isSafeInteger(cached) && cached >= 0 && cached <= usage.prompt_tokens)
        usage.cached_tokens = cached;
    return usage;
}
