-- PG3 follow-up: product_collections.album_id references product_albums(id) ON DELETE SET NULL. Deleting an album makes PostgreSQL look up the
-- rows of product_collections with that album_id; the existing indexes lead with account_id (product_collections_album, product_collections_owner)
-- or are partial on publication_id / work_id, so none can serve album_id = $1 alone and each album delete scanned the whole table.
-- The runner executes this file inside the component transaction, so CONCURRENTLY is not allowed. The build scans product_collections once and
-- holds a SHARE lock on it (blocks writes, not reads) until it finishes. Run the migration before serving traffic.
CREATE INDEX product_collections_album_id ON product_collections (album_id);
