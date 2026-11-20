import type { FeaturedRepository } from '../ports/product-featured.js';
export async function withFeatured<T extends {
    id?: unknown;
    available?: unknown;
}>(repository: FeaturedRepository, rows: T[], getId: (row: T) => unknown = row => row.id) {
    const ids = [...new Set(rows.map(getId).filter(Boolean))];
    if (!ids.length)
        return rows.map(row => ({ ...row, featured: false, featured_until: null as Date | null }));
    const weights = await repository.activeWeights(ids);
    const active = new Map<unknown, typeof weights[number]>(weights.map(row => [row.publication_id, row]));
    return rows.map(row => ({ ...row, featured: row.available !== false && active.has(getId(row)), featured_until: row.available !== false ? active.get(getId(row))?.expires_at || null : null }));
}
