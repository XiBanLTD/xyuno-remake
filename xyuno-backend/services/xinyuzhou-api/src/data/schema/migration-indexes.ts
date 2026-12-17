import { productLikes } from './tables.js';

// Drizzle cannot represent PostgreSQL INCLUDE columns. The versioned SQL owns this index.
export const productLikesTargetCover = {
  table: productLikes,
  name: 'product_likes_target_cover',
  method: 'btree',
  columns: [productLikes.target_type, productLikes.target_id],
  include: [productLikes.like_count],
} as const;
