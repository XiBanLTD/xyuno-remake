/** First query values; undefined distinguishes an absent parameter from an empty one. */
export interface ProductQuery {
    limit?: string;
    cursor?: string;
    q?: string;
    author_id?: string;
    following?: string;
    after?: string;
    before?: string;
    category?: string;
    /** Batch 4: a main comment whose replies are listed, one comment to locate, and the inbox summary view. */
    parent?: string;
    focus?: string;
    view?: string;
}
