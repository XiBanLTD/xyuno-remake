import { useRevalidatingRead } from '@xinyuzhou/admin-ui';
import { getActiveTarget, getTargetEpoch } from './target';
import { adminRequest, type Row } from './api';

export function useListRead<T = Row>(token: string, path: string, version = 0, enabled = true,
  request?: (signal: AbortSignal) => Promise<T>) {
  const key = enabled ? JSON.stringify(['business-list', getActiveTarget().id, getTargetEpoch(), token, path]) : '';
  const read = useRevalidatingRead<T>(key, signal => request ? request(signal) : adminRequest(token, path, "GET") as Promise<T>, [version]);
  return { ...read, error: read.error?.message ?? '' };
}
