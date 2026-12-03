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
