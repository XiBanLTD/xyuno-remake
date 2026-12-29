-- Batch 2 (D2, H3): operator-published benefit policy versions. Append only; the latest revision is in force.
-- daily_plan switches on the daily FREE count and the daily check-in reward. Without any row nothing changes.
CREATE TABLE IF NOT EXISTS billing.benefit_policies (
  revision integer PRIMARY KEY CHECK(revision>0),
  daily_plan boolean NOT NULL DEFAULT false,
  opening integer NOT NULL CHECK(opening BETWEEN 0 AND 1000000),
  daily integer NOT NULL CHECK(daily BETWEEN 0 AND 1000000),
  free_rounds integer NOT NULL CHECK(free_rounds BETWEEN 1 AND 9999),
  tiers jsonb NOT NULL CHECK(jsonb_typeof(tiers)='array'),
  rewards jsonb NOT NULL CHECK(jsonb_typeof(rewards)='object'),
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DROP TRIGGER IF EXISTS benefit_policies_immutable ON billing.benefit_policies;
CREATE TRIGGER benefit_policies_immutable BEFORE UPDATE OR DELETE ON billing.benefit_policies
FOR EACH ROW EXECUTE FUNCTION billing.immutable_price_version();
