BEGIN;
DO $seed$
BEGIN
  IF current_database() <> 'xyuno_service_admin_local' THEN
    RAISE EXCEPTION 'Demo seed requires xyuno_service_admin_local';
  END IF;
  IF EXISTS (SELECT FROM platform.local_fixture_versions WHERE version = 1) THEN RETURN; END IF;

  INSERT INTO platform.accounts(id, name, role, parent_id, disabled) VALUES
    ('demo_north', '北辰体验中心', 'dealer', 'root', 0),
    ('demo_south', '南山测试中心', 'dealer', 'root', 0),
    ('demo_archived', '已停用演示中心', 'dealer', 'root', 1);
  INSERT INTO platform.dealer_plans(dealer_id, expires_at, max_apps, concurrency, concurrency_max) VALUES
    ('demo_north', 0, 12, 8, 12), ('demo_south', 0, 8, 4, 8), ('demo_archived', 0, 2, 1, 2);
  INSERT INTO platform.admin_login_profiles(account_id, username, email) VALUES
    ('demo_north', 'demo.north', 'north@example.invalid'),
    ('demo_south', 'demo.south', 'south@example.invalid'),
    ('demo_archived', 'demo.archived', 'archived@example.invalid');
  INSERT INTO platform.managed_apps(id, dealer_id, name) VALUES
    ('pa_xyuno_admin_local', 'root', '本地注册应用'),
    ('pa_demo_story', 'demo_north', '演示故事屋'),
    ('pa_demo_travel', 'demo_south', '演示旅行助手');
  INSERT INTO platform.devices(id, dealer_id, app_id, name, expires_at, disabled) VALUES
    ('dev_demo_story_1', 'demo_north', 'pa_demo_story', '故事屋一号机', 0, 0),
    ('dev_demo_story_2', 'demo_north', 'pa_demo_story', '故事屋备用机', 0, 1),
    ('dev_demo_travel_1', 'demo_south', 'pa_demo_travel', '旅行助手一号机', 0, 0);
  INSERT INTO platform.app_owners(code, sn, creator_id) VALUES
    ('app_u_demo_story', 'DEMO-SN-001', 'demo_north'),
    ('app_u_demo_travel', 'DEMO-SN-002', 'demo_south');
  INSERT INTO platform.application_routes(app_id, sn, code, synced_version) VALUES
    ('pa_demo_story', 'DEMO-SN-001', 'app_u_demo_story', 1),
    ('pa_demo_travel', 'DEMO-SN-002', 'app_u_demo_travel', 1);
  INSERT INTO platform.access_audit(actor_id, action, target) VALUES
    ('root', 'create_dealer', 'demo_north'), ('root', 'create_dealer', 'demo_south'),
    ('demo_north', 'create_application', 'pa_demo_story'), ('demo_south', 'create_application', 'pa_demo_travel');
  INSERT INTO platform.local_fixture_versions VALUES (1);
END
$seed$;
COMMIT;
