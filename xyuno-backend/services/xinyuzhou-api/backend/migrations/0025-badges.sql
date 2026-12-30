-- Batch 4 (F3): badges operators create and give out; a player wears up to three of the badges held.
CREATE TABLE product_badges (
  id text PRIMARY KEY, tenant_id text, name text NOT NULL,
  icon text NOT NULL CHECK(icon IN ('crown','puzzle','feather','star','heart','gem')),
  color text NOT NULL CHECK(color IN ('gold','mint','pink','blue','violet')),
  revision integer NOT NULL DEFAULT 1, created_by text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT(tenant_id,name)
);
CREATE TABLE product_badge_grants (
  account_id text NOT NULL REFERENCES accounts(id), badge_id text NOT NULL REFERENCES product_badges(id) ON DELETE CASCADE,
  slot smallint CHECK(slot BETWEEN 1 AND 3), granted_by text NOT NULL DEFAULT '', granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,badge_id), UNIQUE(account_id,slot)
);
CREATE INDEX product_badges_holders ON product_badge_grants(badge_id);
