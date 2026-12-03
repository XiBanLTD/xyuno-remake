import { useEffect } from 'react';
import { toast } from 'sonner';
import { useRevalidatingRead } from '@xinyuzhou/admin-ui';
import type { AdminClient, RecordValue } from './client';
const identities = new WeakMap<AdminClient, number>();
let identity = 0;
export function useClientList<T = RecordValue>(client: AdminClient | null, path: string, version = 0, enabled = true, request?: (signal: AbortSignal) => Promise<T>) {
  if (client && !identities.has(client)) identities.set(client, ++identity);
  const result = useRevalidatingRead<T>(client && enabled ? JSON.stringify(['service-list', identities.get(client), path]) : '',
    signal => request ? request(signal) : client!.request<T>(path, undefined, signal), [version]);
  useEffect(() => {
    if (result.error) toast.error('读取列表失败', { description: result.error.message, id: 'service-list:' + identities.get(client!) + ':' + path });
  }, [result.error]);
  return result;
}
