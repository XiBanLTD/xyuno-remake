-- Per Beijing day, the users of the hourly pre-aggregation: the rows of security_audit_dashboard_rollup_users of the 24 hours of a day, merged
-- (the views bits of one user and cell are OR-ed). The summary reads this table for a day whose 24 hours are all available, so the
-- unique-user count reads one row per user and cell and day instead of one per hour. The Rollup_Builder rewrites the rows of a day inside the
-- transaction that rebuilds one of its hours, once all 24 hours have a built marker. The table holds nothing a rebuild cannot recreate.
CREATE TABLE business_archive.security_audit_dashboard_user_days (
  day date NOT NULL,                   -- the Beijing (Asia/Shanghai) calendar day
  tenant_id text NOT NULL, account_id text NOT NULL,
  r4 boolean NOT NULL, source text NOT NULL,
  match_model_id text NOT NULL, match_model_version text NOT NULL,
  match_policy_ref text NOT NULL, match_policy_version text NOT NULL,
  views integer NOT NULL               -- same bits as security_audit_dashboard_rollup_users.views
);
CREATE INDEX security_audit_dashboard_user_days_day ON business_archive.security_audit_dashboard_user_days (day);
CREATE INDEX security_audit_dashboard_user_days_tenant ON business_archive.security_audit_dashboard_user_days (tenant_id, day);
-- Days whose 24 hours all have a built marker, from the user rows that exist now.
INSERT INTO business_archive.security_audit_dashboard_user_days(day,tenant_id,account_id,r4,source,match_model_id,match_model_version,match_policy_ref,match_policy_version,views)
SELECT (u.hour AT TIME ZONE 'Asia/Shanghai')::date,u.tenant_id,u.account_id,u.r4,u.source,u.match_model_id,u.match_model_version,u.match_policy_ref,u.match_policy_version,bit_or(u.views)
FROM business_archive.security_audit_dashboard_rollup_users u
WHERE (u.hour AT TIME ZONE 'Asia/Shanghai')::date IN (
  SELECT (h.hour AT TIME ZONE 'Asia/Shanghai')::date FROM business_archive.security_audit_dashboard_rollup_hours h GROUP BY 1 HAVING count(*) = 24)
GROUP BY 1,2,3,4,5,6,7,8,9;
