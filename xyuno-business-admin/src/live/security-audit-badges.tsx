import { Badge } from '@/components/ui/badge';
import type { BadgeTone } from '@xinyuzhou/admin-ui';

const risks: Record<string, { label: string; tone: BadgeTone }> = {
  none: { label: '无风险', tone: 'success' },
  low: { label: '低风险', tone: 'info' },
  medium: { label: '中风险', tone: 'warning' },
  high: { label: '高风险', tone: 'danger' },
};
export function AuditRiskTag({ value, className }: { value: unknown; className?: string }) {
  const risk = typeof value === 'string' && Object.hasOwn(risks, value) ? risks[value] : undefined;
  return <Badge tone={risk?.tone ?? 'neutral'} className={className}>{risk?.label ?? '风险未确认'}</Badge>;
}

/** Only persisted provenance declares a local sample; identifiers do not. */
export function auditRecordSource(record:Record<string,unknown>) {
 const raw=record.raw as Record<string,unknown>|undefined;
 const provenance=raw?.provenance as Record<string,unknown>|undefined;
 return provenance?.kind==='synthetic'?'脱敏模拟':provenance?.kind==='historical_snapshot'?'历史快照':'未声明来源';
}
