import { type Row, rows, str, object } from '../../infra/api';
import { Panel } from '../../shared/panel';
import { ReportTable } from '../../shared/lists/report-table';
import { useReportSort } from '../../shared/lists/report-sort';
import { priceText } from './billing-display';

export function auditValue(value: unknown) {
  return value === null || value === undefined ? '未知' : str(value);
}

export function supplierMoney(value: unknown, currency: unknown) {
  if (value === null || value === undefined || !currency) return '未知';
  return `${str(value)} ${str(currency)}`;
}

export function PricingAudit({ data }: { data: Row }) {
  const sort = useReportSort();
  return <Panel title="发布版本与价格快照核对">
    <ReportTable<Row> id="pricing-audit" label="发布版本与价格快照核对" sort={sort} rows={rows(data.daily_pricing)} rowKey={(_, index) => String(index)} columns={[
      { id: 'date', header: '日期', cell: row => auditValue(row.date) },
      { id: 'model', header: '模型 / 发布版本', cell: row => <span>{auditValue(row.model_id)}<br />{row.model_version == null ? '历史版本未知' : `v${str(row.model_version)}`}</span> },
      { id: 'price', header: '调用时用户价格', cell: row => <span>{priceText(object(row.price_snapshot))}<br />价格版本 {str(row.price_revision) || '未知'}<br />{str(row.pricing_ref) || '价格引用未知'}</span> },
      { id: 'calls', header: '调用次数', align: 'end', cell: row => auditValue(row.calls) },
      { id: 'usage', header: '实际 Token（输入 / 输出）', align: 'end', cell: row => `${auditValue(row.input_tokens)} / ${auditValue(row.output_tokens)}` },
      { id: 'points', header: '用户实扣（积分）', align: 'end', cell: row => auditValue(row.charged_points) },
      { id: 'cost', header: '供应商预估成本（货币）', align: 'end', cell: row => <span>{supplierMoney(row.supplier_cost, row.currency)}<br />已知 {auditValue(row.supplier_cost_known_calls)} / 未知 {auditValue(row.supplier_cost_unknown_calls)} 次</span> },
    ]} />
  </Panel>;
}
