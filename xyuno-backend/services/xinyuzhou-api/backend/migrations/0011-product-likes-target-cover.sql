CREATE INDEX product_likes_target_cover
    ON product_likes (target_type, target_id) INCLUDE (like_count);
