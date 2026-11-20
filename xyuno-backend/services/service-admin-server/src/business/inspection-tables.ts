// Frozen public column allowlist from the original inspector; no arbitrary SQL input.
export const inspectionTables: Record<string, Record<string, readonly [string, string, string, string]>> = {
  "platform": {
    "accounts": [
      "管理员帐号",
      "id name role parent_id disabled",
      "id",
      "account"
    ],
    "dealer_plans": [
      "帐号权益",
      "dealer_id expires_at max_apps max_devices concurrency concurrency_max concurrency_editable request_quota",
      "dealer_id",
      ""
    ],
    "access_keys": [
      "管理口令状态",
      "id account_id expires_at revoked",
      "id",
      ""
    ],
    "managed_apps": [
      "应用配置",
      "id dealer_id name config version disabled deleted_at",
      "id",
      ""
    ],
    "devices": [
      "SK / 设备",
      "id dealer_id app_id name overrides disabled expires_at request_quota concurrency assignment_version legacy",
      "id",
      "device"
    ],
    "device_keys": [
      "SK 授权状态",
      "id device_id expires_at revoked",
      "id",
      "device_key"
    ],
    "device_deletions": [
      "已删除 SK",
      "device_id deleted_at",
      "device_id",
      "device_key"
    ],
    "app_owners": [
      "上游子应用归属",
      "code sn creator_id user_id config",
      "code sn",
      ""
    ],
    "application_routes": [
      "应用映射",
      "app_id sn code synced_version",
      "app_id sn",
      ""
    ],
    "application_voice_routes": [
      "音色映射",
      "app_id voice_code sn code synced_version",
      "app_id voice_code sn",
      ""
    ],
    "application_releases": [
      "已发布应用配置",
      "app_id version config",
      "app_id",
      ""
    ],
    "app_drafts": [
      "待同步配置",
      "namespace sn code revision fields actor_id state message",
      "namespace sn code",
      ""
    ],
    "gw_users": [
      "用户画像",
      "tenant_id user_id profile profile_version",
      "tenant_id user_id",
      ""
    ],
    "gw_conversations": [
      "会话与摘要",
      "id tenant_id user_id model instructions revision status summary covered_through_turn created_at application_binding session_prompt",
      "id",
      ""
    ],
    "gw_turns": [
      "对话内容",
      "conversation_id turn_id request_id user_text assistant_text profile_eligible created_at",
      "conversation_id turn_id",
      ""
    ],
    "gw_webapp_state": [
      "WebApp 角色与进度",
      "tenant_id user_id revision state updated_at",
      "tenant_id user_id",
      ""
    ],
    "role_images": [
      "角色图片",
      "id device_id status size width height created_at",
      "id",
      ""
    ],
    "gw_usage": [
      "用量",
      "tenant_id user_id completed",
      "tenant_id user_id",
      ""
    ]
  },
  "upstream": {
    "cloud_snapshots": [
      "上游数据快照",
      "namespace kind identity data checked_at",
      "namespace kind identity",
      ""
    ],
    "voice_preview_routes": [
      "试听应用映射",
      "sn code state voice_code",
      "sn",
      ""
    ]
  }
};
