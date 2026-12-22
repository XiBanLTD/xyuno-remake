-- Audit record raw must be a JSON object so the dashboard projector never stalls on one malformed row.
-- Existing violations abort the whole migration batch without touching data or registering the version.
DO $$
DECLARE n bigint; sample text;
BEGIN
  SELECT count(*), string_agg(id, ', ' ORDER BY id) FILTER (WHERE rn <= 5) INTO n, sample
  FROM (SELECT id, row_number() OVER (ORDER BY id) rn FROM business_archive.security_audit_records
        WHERE jsonb_typeof(raw) <> 'object') v;
  IF n > 0 THEN
    RAISE EXCEPTION 'security_audit_records 中有 % 条记录的 raw 不是 JSON 对象（示例 id：%）。迁移未做任何修改。请核对这些记录的来源并修正后重新运行迁移。', n, sample
      USING ERRCODE = 'check_violation';
  END IF;
END $$;
ALTER TABLE business_archive.security_audit_records
  ADD CONSTRAINT security_audit_records_raw_object CHECK (jsonb_typeof(raw) = 'object');
