import { Badge } from '@/components/ui/badge';
import type { BadgeTone } from '@xinyuzhou/admin-ui';
import { cn } from '@/lib/utils';

export function StatusBadge({ label, tone, className, title }: {
  label: string;
  tone: BadgeTone;
  className?: string;
  title?: string;
}) {
  return <Badge tone={label.trim() ? tone : 'neutral'} title={title}
    className={cn('max-w-full whitespace-normal break-words text-left [overflow-wrap:anywhere]', className)}>
    {label.trim() || '未提供'}
  </Badge>;
}
