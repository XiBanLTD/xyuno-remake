-- Partial indexes on the five platform.* audit sources for the audit range read (data/audit-range-repository.ts).
--
-- 上线检查项 / RELEASE CHECK (not done yet; this migration was only exercised on local databases):
--   The indexes assume platform.*.created_at is TEXT, as the Python control plane and the PG translation layer create it
--   (default 'YYYY-MM-DDTHH:MM:SSZ'). Before running this on a production database, confirm the column type of
--   access_audit, sync_jobs, voice_registrations, voice_deletions and voice_previews:
--       SELECT table_name, data_type FROM information_schema.columns
--       WHERE table_schema='platform' AND column_name='created_at'
--         AND table_name IN ('access_audit','sync_jobs','voice_registrations','voice_deletions','voice_previews');
--   Every row must say 'text'. On any other type the `created_at ~ ...` predicate below is an error, so this script fails
--   instead of creating a wrong index; the audit range query rewritten against these indexes has the same assumption and
--   must not be deployed ahead of this check.
--
-- Not part of `bun run migrate:service-connections` (006-009): those scripts only touch tables owned by this service,
-- these indexes sit on tables the Python control plane owns. Apply once with psql, after the check above. The script is
-- repeatable. CREATE INDEX takes a write lock per table while it builds; for a large table run the statements one by one
-- with CREATE INDEX CONCURRENTLY outside a transaction instead.
--
-- Predicate contract: the text between the single quotes of `created_at ~ '...'` is the canonical shape and must stay
-- byte-identical to CANONICAL_CREATED_AT in data/audit-range-repository.ts; PostgreSQL only picks a partial index when the
-- query repeats the index predicate. Canonical means exactly what the Python control plane and the PG default write:
-- fixed-width UTC seconds, 'T' and 'Z', with a real wall-clock time (hour 00-23, minute and second 00-59). Texts such as
-- '...T24:00:00Z' or '...T23:59:60Z' are accepted by timestamptz input but do not sort like the instant they denote, so they
-- are left to the non-canonical index.
--
-- Per table, three indexes:
--   *_created_canonical_idx        (created_at COLLATE "C") over canonical rows: the super administrator's range.
--   *_owner_created_canonical_idx  (owner, created_at COLLATE "C") over canonical rows: a dealer's range.
--   *_created_other_idx            (id) over rows that are neither empty, NULL nor canonical: expected to stay near empty.

CREATE INDEX IF NOT EXISTS access_audit_created_canonical_idx ON platform.access_audit ((created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS access_audit_owner_created_canonical_idx ON platform.access_audit (actor_id, (created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS access_audit_created_other_idx ON platform.access_audit (id)
    WHERE created_at <> '' AND created_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';

CREATE INDEX IF NOT EXISTS sync_jobs_created_canonical_idx ON platform.sync_jobs ((created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS sync_jobs_owner_created_canonical_idx ON platform.sync_jobs (actor_id, (created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS sync_jobs_created_other_idx ON platform.sync_jobs (id)
    WHERE created_at <> '' AND created_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';

CREATE INDEX IF NOT EXISTS voice_registrations_created_canonical_idx ON platform.voice_registrations ((created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS voice_registrations_owner_created_canonical_idx ON platform.voice_registrations (creator_id, (created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS voice_registrations_created_other_idx ON platform.voice_registrations (id)
    WHERE created_at <> '' AND created_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';

CREATE INDEX IF NOT EXISTS voice_deletions_created_canonical_idx ON platform.voice_deletions ((created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS voice_deletions_owner_created_canonical_idx ON platform.voice_deletions (creator_id, (created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS voice_deletions_created_other_idx ON platform.voice_deletions (id)
    WHERE created_at <> '' AND created_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';

CREATE INDEX IF NOT EXISTS voice_previews_created_canonical_idx ON platform.voice_previews ((created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS voice_previews_owner_created_canonical_idx ON platform.voice_previews (creator_id, (created_at COLLATE "C"))
    WHERE created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
CREATE INDEX IF NOT EXISTS voice_previews_created_other_idx ON platform.voice_previews (id)
    WHERE created_at <> '' AND created_at !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$';
