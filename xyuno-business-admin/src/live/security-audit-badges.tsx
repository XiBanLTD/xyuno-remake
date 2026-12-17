import { StatusBadge } from './shared/status-badge';
import type { BadgeTone } from '@xinyuzhou/admin-ui';

const risks: Record<string, { label: string; tone: BadgeTone }> = {
  R0: { label: 'R0', tone: 'success' },
  R1: { label: 'R1', tone: 'info' },
  R2: { label: 'R2', tone: 'warning' },
  R3: { label: 'R3', tone: 'danger' },
  R4: { label: 'R4', tone: 'danger' },
  none: { label: '无风险', tone: 'success' },
  low: { label: '低风险', tone: 'info' },
  medium: { label: '中风险', tone: 'warning' },
  high: { label: '高风险', tone: 'danger' },
};
export function AuditRiskTag({ value, className }: { value: unknown; className?: string }) {
  const risk = typeof value === 'string' && Object.hasOwn(risks, value) ? risks[value] : undefined;
  return <StatusBadge tone={risk?.tone ?? 'neutral'} className={className} label={risk?.label ?? '风险未确认'} />;
}

/** Only persisted provenance declares a local sample; identifiers do not. */
export function auditRecordSource(record:Record<string,unknown>) {
 const raw=record.raw as Record<string,unknown>|undefined;
 const provenance=raw?.provenance as Record<string,unknown>|undefined;
 if(raw?.source==='realtime_guardrail') return '实时安全护栏';
 return provenance?.kind==='synthetic'?'脱敏模拟':provenance?.kind==='historical_snapshot'?'历史快照':'未声明来源';
}

export function RiskReviewStateBadge({ value }: { value: unknown }) {
  const known = value === 'pending' || value === 'confirmed' || value === 'dismissed';
  return <StatusBadge label={value === 'pending' ? '待人工复核' : known ? '已复核' : '状态未确认'}
    tone={value === 'pending' ? 'warning' : known ? 'info' : 'neutral'} />;
}

export function RiskReviewConclusionBadge({ value }: { value: unknown }) {
  return <StatusBadge label={value === 'confirmed' ? '已确认风险' : value === 'dismissed' ? '已驳回' : value === 'pending' ? '尚未决定' : '结论未确认'}
    tone={value === 'confirmed' ? 'danger' : value === 'dismissed' ? 'success' : 'neutral'} />;
}
