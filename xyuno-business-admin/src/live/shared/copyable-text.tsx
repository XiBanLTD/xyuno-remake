import { CopyableTextLayout } from '@xinyuzhou/admin-ui';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

export function CopyableText({ value, label }: { value: string; label: string }) {
  return <CopyableTextLayout value={value} label={label}
    renderButton={props => <Button type="button" variant="ghost" size="sm" className="h-6 px-2" {...props}>复制</Button>}
    onCopied={() => toast.success(`已复制${label}`)} onCopyError={() => toast.error('复制失败，请手动复制')} />;
}
