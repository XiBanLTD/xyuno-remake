import { useEffect, useState, type DependencyList } from 'react';
import { ReadSnapshots, readSnapshotGeneration } from './read-snapshots';

const snapshots = new ReadSnapshots<unknown>();
/** The key includes the session, target and every server-side query condition. */
export function useRevalidatingRead<T>(key: string, read: (signal: AbortSignal) => Promise<T>, dependencies: DependencyList = []) {
  const [result, setResult] = useState<{ key: string; data?: T; error?: Error; pending: boolean }>();
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController(), started = readSnapshotGeneration();
    setResult(previous => ({ key, data: previous?.key === key ? previous.data : snapshots.get(key) as T | undefined, pending: true }));
    void read(abort.signal).then(data => {
      if (abort.signal.aborted) return;
      snapshots.set(key, data, started);
      setResult({ key, data, pending: false });
    }).catch((error: Error & { status?: number }) => {
      if (abort.signal.aborted) return;
      snapshots.delete(key);
      setResult(previous => ({ key, error, pending: false,
        data: (!error.status || error.status >= 500 || error.status === 429) && previous?.key === key ? previous.data : undefined }));
    });
    return () => abort.abort();
  }, [key, ...dependencies]);
  const current = result?.key === key ? result : undefined;
  return { data: key ? current?.data ?? (current?.error ? undefined : snapshots.get(key) as T | undefined) : undefined,
    error: current?.error, loading: !!key && (current?.pending ?? true) };
}
