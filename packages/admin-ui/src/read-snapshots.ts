// Short-lived, in-memory list snapshots. Reads still revalidate on every visit.
let generation = 0;
export const readSnapshotGeneration = () => generation;
export function invalidateReadSnapshots() { generation++; }

export class ReadSnapshots<T> {
  private entries = new Map<string, { data: T; at: number; generation: number }>();
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.generation !== generation || Date.now() - entry.at >= 30_000) {
      this.entries.delete(key);
      return;
    }
    return entry.data;
  }
  set(key: string, data: T, started = generation) {
    // A response started before a write must not repopulate the snapshots.
    if (started !== generation) return;
    this.entries.delete(key);
    this.entries.set(key, { data, at: Date.now(), generation });
    if (this.entries.size > 40) this.entries.delete(this.entries.keys().next().value!);
  }
  delete(key: string) { this.entries.delete(key); }
}
