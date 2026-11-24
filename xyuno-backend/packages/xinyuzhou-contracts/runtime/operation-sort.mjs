// Public list sort fields and their cursor value types. Compound display cells use their named scalar.
export const operationSortFields = {
  reviews: {total_known_bytes:'number',structured_bytes:'number',referenced_asset_bytes:'number',name:'text',status:'text',requested_visibility:'text',created_at:'time'},
  creators: {status:'text',created_at:'time'},
  reports: {target_type:'text',status:'text',created_at:'time'},
  withdrawals: {account_id:'text',amount:'number',status:'text'},
  participations: {activity_id:'text',review_status:'text'},
  publications: {total_known_bytes:'number',structured_bytes:'number',referenced_asset_bytes:'number',name:'text',account_name:'text',age_rating:'text',revision:'number'},
  tickets: {name:'text',account_name:'text',status:'text',is_read:'bool',updated_at:'time'},
  catalog: {name:'text',kind:'text',price:'number',enabled:'bool'},
  activities: {name:'text',primary_reward:'number',secondary_reward:'number',starts_at:'time',ends_at:'time',enabled:'bool'},
  earnings: {account_id:'text',amount:'number',available_at:'time',status:'text'},
  'registration-invites': {created_at:'time',used_at:'time',policy_tenant_id:'text',state:'text'},
  'invite-policy': {rule:'text',status:'bool',bind_reward:'number',conversation_reward:'number',updated_at:'time'},
  'work-orders': {state:'text',conclusion:'text',created_at:'time'},
};

export const operationColumnFilters = {
  publications: { age_rating: [['unrated','未分级'],['general','适龄'],['adult','成人']] },
  tickets: { is_read: [['true','已读'],['false','未读']] },
  reports: { target_type: [['account','账号'],['post','帖子'],['publication','作品'],['comment','评论'],['message','消息']] },
  catalog: { enabled: [['true','已启用'],['false','已停用']], kind: [['credits','积分包'],['membership','会员'],['decoration','装扮']] },
  activities: { enabled: [['true','已启用'],['false','已停用']] },
};
