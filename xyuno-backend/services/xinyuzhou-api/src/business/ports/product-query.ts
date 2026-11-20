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
}
