import { useBackSearch } from '../back-link';
import { Link } from '@tanstack/react-router';
import { str, type Row } from '../../infra/api';

export function ReportIdentities({ row }: { row: Row }) {
  const target = str(row.target_account_id);
  const reporter = str(row.account_id);
  const back = useBackSearch('举报处理');
  return <div className="grid gap-1 text-sm">
    {([['被举报账号', target], ['举报人', reporter]] as const).map(([role, id]) => <div key={role}>
      <span className="text-muted-foreground">{role}：</span>
      {id ? <Link className="text-primary underline-offset-4 hover:underline" to="/$module" params={{ module: 'accounts' }} search={{ record: id, ...(row.tenant_id ? { tenant_id: str(row.tenant_id) } : {}), ...back }}>{id}</Link> : <span>未提供</span>}
    </div>)}
  </div>;
}
