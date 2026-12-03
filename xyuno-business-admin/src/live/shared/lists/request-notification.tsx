import { useEffect, useId, useRef } from 'react';
import { toast } from 'sonner';

// Keep request feedback in the app notification surface, outside list content.
export function RequestNotification({ message, title, retained = false, tone = 'error', onRetry }: {
  message?: string; title?: string; retained?: boolean; tone?: 'error' | 'warning'; onRetry?: () => void;
}) {
  const id = useId();
  const reported = useRef('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => { if (!mounted.current) toast.dismiss(id); });
    };
  }, [id]);
  useEffect(() => {
    if (!message) {
      reported.current = '';
      toast.dismiss(id);
      return;
    }
    if (reported.current === message) return;
    reported.current = message;
    toast[tone](title ? `${title}：${message}` : message, {
      id,
      ...(retained ? { description: '已保留上次成功读取的内容，可能不是最新结果。' } : {}),
      ...(onRetry ? { action: { label: '重试', onClick: onRetry } } : {}),
    });
  }, [id, message, title, retained, tone, onRetry]);
  return null;
}
