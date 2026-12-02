import { useRevalidatingRead } from '@xinyuzhou/admin-ui';
import type { AdminClient, RecordValue } from './client';
const identities = new WeakMap<AdminClient, number>();
let identity = 0;
export function useClientList<T = RecordValue>(client: AdminClient | null, path: string, version = 0, enabled = true, request?: (signal: AbortSignal) => Promise<T>) {
  if (client && !identities.has(client)) identities.set(client, ++identity);
  return useRevalidatingRead<T>(client && enabled ? JSON.stringify(['service-list', identities.get(client), path]) : '',
    signal => request ? request(signal) : client!.request<T>(path, undefined, signal), [version]);
}
