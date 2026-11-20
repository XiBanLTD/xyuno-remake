export interface FeaturedWeight extends Record<string, unknown> {
    publication_id: string;
    expires_at: Date | null;
}
export interface FeaturedRepository {
    activeWeights(ids: unknown[]): Promise<FeaturedWeight[]>;
}
