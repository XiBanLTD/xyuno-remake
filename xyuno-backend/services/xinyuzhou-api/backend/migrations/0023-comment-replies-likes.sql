-- Batch 4 (G1): a comment can answer a main comment, and readers can like a comment. Existing comments have no parent, so they stay main comments.
ALTER TABLE product_comments ADD COLUMN parent_id text REFERENCES product_comments(id);
CREATE INDEX product_comment_parent ON product_comments(parent_id) WHERE parent_id IS NOT NULL;
-- Comments are read newest first, so the page order needs the creation time (ids are random).
CREATE INDEX product_comments_timeline ON product_comments(target_type,target_id,created_at DESC,id DESC);
CREATE TABLE product_comment_likes (
  comment_id text NOT NULL REFERENCES product_comments(id), account_id text NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(comment_id,account_id)
);
CREATE INDEX product_comment_likes_account ON product_comment_likes(account_id);
