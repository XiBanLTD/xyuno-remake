import { ActionDialog } from '../../shared/action-dialog';
import { customerForm } from './forms';
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { adminRequest, object, str, type Row } from '../../infra/api';
import { useQuery } from '../../infra/query';
import { useAdmin } from '../../auth/session';

import { RiskSourceContext, canSuspendRiskAccount } from './risk-context';
export function AccountRiskSummary({row, onRefresh}: {row: Row; onRefresh?: () => void}) {
  const [open, setOpen] = useState(false);
  const {profile,target} = useAdmin();
  const query = useContext(RiskSourceContext);
  if (!query || str(row.id) !== query.record || str(row.tenant_id) !== query.tenant_id) return null;
  return <section aria-label="已核实风险来源" className="grid gap-2 rounded-lg border p-3 text-sm">
    <p>人工复核已确认 · 当前用户输入</p>
    <RiskSourceLinks query={query} />
    {canSuspendRiskAccount(query,row,profile.role,target.version) && onRefresh && <Button variant="outline" onClick={() => setOpen(true)}>停用账号</Button>}
    {open && <ActionDialog spec={customerForm('accounts','停用账号',row)} onClose={() => setOpen(false)} onSaved={() => {setOpen(false); onRefresh?.();}} />}
    <details><summary>查看来源编号</summary><p className="break-all">复核工单：{query.risk_review_id}；审计记录：{query.audit_record_id}</p></details>
  </section>;
}
function RiskSourceLinks({query}: {query: Record<string,string>}) {
  const dates: Record<string,string> = {};
  for (const name of ['start_date','end_date']) { const value = query[name]; if (/^\d{4}-\d{2}-\d{2}$/.test(value || '') && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value) dates[name] = value; }
  if (dates.start_date && dates.end_date && dates.start_date > dates.end_date) { delete dates.start_date; delete dates.end_date; }
  return <div className="flex flex-wrap gap-2">
    {query.risk_review_id && <Button variant="outline" asChild><Link to="/$module" params={{module:'content-audits'}} search={{tab:'risk',risk_review_id:query.risk_review_id}}>查看复核工单</Link></Button>}
    {query.record && query.tenant_id && <Button variant="outline" asChild><Link to="/$module" params={{module:'user-safety'}} search={{account_id:query.record,tenant_id:query.tenant_id,...dates}}>返回用户画像</Link></Button>}
  </div>;
}
export function accountRiskReason(query: Record<string,string>, account: Row, review: Row): string {
  if (!query.record || !query.tenant_id || !query.risk_review_id || !query.audit_record_id) return '风险来源参数不完整。';
  if (str(account.id) !== query.record || str(account.tenant_id) !== query.tenant_id) return '账号档案与来源账号或租户不符。';
  if (str(review.id) !== query.risk_review_id || str(review.account_id) !== query.record || str(review.tenant_id) !== query.tenant_id || str(review.audit_record_id) !== query.audit_record_id) return '复核工单与账号、租户或审计记录不符。';
  if (review.state !== 'confirmed' || review.direction !== 'input' || object(review.evidence).input_attribution !== 'current_user' || review.counts_as_user_violation !== true) return '该工单尚未确认属于当前用户输入违规，不能作为账号处置来源。';
  return '';
}
export function AccountRiskSource({ query, children }: { query: Record<string,string>; children: ReactNode }) {
  const { token, profile, target } = useAdmin();
  const [, patchQuery] = useQuery();
  useEffect(() => { if (!query.record) patchQuery({risk_review_id:undefined,audit_record_id:undefined}); }, [query.record]);
  const key = JSON.stringify([target.id, token, query.record, query.tenant_id, query.risk_review_id, query.audit_record_id]);
  const [result, setResult] = useState<{key:string; reason:string}>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setResult(undefined);
    if (profile.role !== 'superadmin') return;
    if (!query.record || !query.tenant_id || !query.risk_review_id || !query.audit_record_id) { setResult({key,reason:'风险来源参数不完整。'}); return; }
    Promise.all([
      adminRequest(token, 'product/accounts/' + encodeURIComponent(query.record), 'GET', undefined, undefined, target),
      adminRequest(token, 'product/security-audit/risk-reviews/' + encodeURIComponent(query.risk_review_id), 'GET', undefined, undefined, target),
    ]).then(([account, review]) => { if (current) setResult({key,reason:accountRiskReason(query, account, review)}); })
      .catch((error: Error) => { if (current) setResult({key,reason:'风险来源读取失败：' + error.message}); });
    return () => { current = false; };
  }, [key, attempt, profile.role]);
  const reason = query.account_type === 'admin' ? '风险来源仅适用于客户账号，请返回客户账号管理。' : profile.role !== 'superadmin' ? '仅超级管理员可核实风险来源。' : result?.key === key ? result.reason : '正在核实风险来源…';
  return <div className="grid gap-4"><section aria-label="风险来源" className="grid gap-2 rounded-lg border p-3 text-sm">
    {reason ? <p role="status">{reason}</p> : <><p>已核实风险来源：当前用户输入违规；人工复核已确认。</p><p className="break-all">复核工单：{query.risk_review_id}；审计记录：{query.audit_record_id}</p></>}
    <div className="flex flex-wrap gap-2"><Button variant="outline" asChild><Link to="/$module" params={{module:'accounts'}} search={{}}>独立管理账号</Link></Button><Button variant="outline" onClick={() => setAttempt(n => n + 1)}>重新核实来源</Button>
      <RiskSourceLinks query={query} />
    </div></section>{!reason && <RiskSourceContext.Provider value={query}>{children}</RiskSourceContext.Provider>}</div>;
}
