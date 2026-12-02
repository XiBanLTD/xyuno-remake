import type { Row } from '../../live/infra/api';
export const demoRecords: Row[] = [
  { id:'demo-provenance-text-001', produce_id:'DEMO-TEXT-001', content_name:'演示：春日问候', content_type:'text', user_id:'演示用户', created_at:'2026-12-02T02:30:00Z', producer_name:'南京芯伴智能科技有限公司', content_producer:null, algorithm_name:'演示模型（未验证）', text_content:'你好，愿今天的每一步都充满发现。', explicit_label_status:'pending', implicit_label_status:'pending', metadata:{Label:'1',ContentProducer:null,ProduceID:'DEMO-TEXT-001',ReservedCode1:null,ContentPropagator:null,PropagateID:null,ReservedCode2:null}, sha1:null, sha256:null, task_id:null },
];

export const demoUsers: Record<string, { phone: string; email: string; nickname: string }> = {
  "演示用户": { phone: "13800000000", email: "demo@example.invalid", nickname: "演示小伴" },
};
