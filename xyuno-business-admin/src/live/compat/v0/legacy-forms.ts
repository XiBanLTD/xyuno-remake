import { decimal, decimalUnits, str, type Row } from '../../infra/api';
import { createFormSpec, field, type FormSpec } from '../../shared/forms/model';

/** The fixed old product API has no policy records or provider/channel selection. */
export function legacyConfigForm(module: string, action: string, row: Row = {}): FormSpec {
  const spec = createFormSpec(module, action, row);
  spec.conflictRequiresRefresh = true;
  if (module === 'registration-invites') {
    if (action === '生成邀请码') {
      spec.fields = [field('count', '生成数量（1–100）', 'number', undefined, true)];
      spec.initial = { count: '10' };
      spec.body = v => ({ count: Number(v.count) });
      spec.validate = body => { if (!Number.isInteger(body.count) || Number(body.count) < 1 || Number(body.count) > 100) throw Error('请输入 1–100 的整数。'); };
    } else {
      spec.method = action === '删除邀请码' ? 'DELETE' : 'PATCH';
      spec.confirm = true;
      spec.description = '暂停或删除后不能用于新注册，已注册账号不受影响；删除后保留使用记录。';
      spec.body = () => ({ revision: row.revision, ...(spec.method === 'PATCH' ? { state: row.state === 'paused' ? 'active' : 'paused' } : {}) });
    }
  } else if (module === 'invite-policy') {
    spec.path = 'product/invite-policy';
    spec.fields = [field('tenant', '租户 ID'), field('bind', '绑定奖励（积分）', 'text', undefined, true), field('conversation', '首次对话奖励（积分）', 'text', undefined, true), field('enabled', '启用', 'checkbox')];
    spec.initial = { tenant: str(row.tenant_id), bind: decimal(row.bind_reward), conversation: decimal(row.conversation_reward), enabled: String(row.enabled === true) };
    spec.body = v => ({ ...(v.tenant.trim() ? { tenant_id: v.tenant.trim() } : {}), bind_reward: decimalUnits(v.bind), conversation_reward: decimalUnits(v.conversation), enabled: v.enabled === 'true' });
  } else if (module === 'prices') {
    spec.path = spec.statusPath = 'product/prices';
    spec.fields = [field('model', '模型', 'text', undefined, true), field('mode', '计价模式', 'select', [['per_success', '每次成功'], ['characters', '按字符'], ['tokens', '按 Token'], ['free', '免费']]), field('unit', '单次价格（积分）'), field('input', '每千输入单位积分'), field('output', '每千输出单位积分'), field('maximum', '单次扣费上限（积分）'), field('enabled', '启用', 'checkbox')];
    spec.initial = { model: str(row.model), mode: str(row.mode) || 'per_success', unit: decimal(row.unit_price), input: decimal(row.input_price), output: decimal(row.output_price), maximum: decimal(row.max_charge ?? 100000000), enabled: String(row.enabled === true) };
    spec.body = v => ({ model: v.model.trim(), mode: v.mode, enabled: v.enabled === 'true', unit_price: v.mode === 'per_success' ? decimalUnits(v.unit) : 0, input_price: ['characters', 'tokens'].includes(v.mode) ? decimalUnits(v.input) : 0, output_price: ['characters', 'tokens'].includes(v.mode) ? decimalUnits(v.output) : 0, max_charge: v.mode === 'free' ? 0 : decimalUnits(v.maximum), revision: row.revision || 0 });
  } else if (module === 'cdk') {
    spec.statusPath = 'product/overview';
    spec.fields = [field('amount', '兑换积分', 'text', undefined, true)]; spec.initial = { amount: '100' };
    spec.body = v => ({ amount: decimalUnits(v.amount), max_uses: 1 });
  }
  return spec;
}
