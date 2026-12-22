import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { ModerationProviderCall } from "../business/ports/moderation-monitor.js";
import type { Database } from "../data/database.js";
import { PgModerationMonitor, type ProviderSample } from "../data/security-audit/monitor.js";

const bounds = [1,2,5,10,20,50,100,200,500,1000,2000,5000,10000,20000,60000];
const overflow = bounds[bounds.length-1]+1;
const minutes = 15;
const eventCapacity = 10000;
type Bucket = {
  http: number[];
  pool: number[];
  guardPool: number[];
  requestFailures: number;
  retries: number;
  workerFailures: number;
  dropped: number;
};
const bins = () => Array<number>(bounds.length+1).fill(0);
const total = (histogram: number[]) => histogram.reduce((sum,count) => sum+count,0);

function observe(histogram: number[], elapsed: number) {
  const index = bounds.findIndex(limit => elapsed<=limit);
  histogram[index < 0 ? bounds.length : index]++;
}

function percentile(histogram: number[], fraction: number) {
  let remaining = Math.ceil(total(histogram)*fraction);
  if (!remaining) return null;
  const index = histogram.findIndex(count => (remaining-=count)<=0);
  return bounds[index] ?? overflow;
}

export const moderationNode = () => `audit:${hostname().replace(/[^a-zA-Z0-9_.-]/g,"_").slice(0,33)}:${randomUUID().slice(0,12)}`;

export class ModerationMonitor {
  readonly store: PgModerationMonitor;
  private readonly buckets = new Map<number,Bucket>();
  private readonly events: ProviderSample[] = [];
  private lastExpiry = 0;

  private guardDb?: Database;

  constructor(private readonly db: Database, private readonly node: string, guardDb?: Database) {
    this.store = new PgModerationMonitor(db);
    db.observeAcquisition = elapsed => observe(this.bucket().pool,elapsed);
    if (guardDb) this.watchGuardrail(guardDb);
  }

  /** The guardrail pool is recorded as its own node row named `<node>:guardrail`. */
  watchGuardrail(guardDb: Database) {
    this.guardDb = guardDb;
    guardDb.observeAcquisition = elapsed => observe(this.bucket().guardPool,elapsed);
  }

  private minute() { return Math.floor(Date.now()/60000); }

  private prune(minute: number) {
    for (const key of this.buckets.keys()) if (key<=minute-minutes) this.buckets.delete(key);
  }

  private bucket() {
    const minute = this.minute();
    let bucket = this.buckets.get(minute);
    if (!bucket) {
      this.prune(minute);
      bucket = {http:bins(),pool:bins(),guardPool:bins(),requestFailures:0,retries:0,workerFailures:0,dropped:0};
      this.buckets.set(minute,bucket);
    }
    return bucket;
  }

  readonly request = (milliseconds: number, failed: boolean) => {
    const entry = this.bucket();
    observe(entry.http,milliseconds);
    if (failed) entry.requestFailures++;
  };

  readonly retry = () => { this.bucket().retries++; };
  readonly workerFailure = () => { this.bucket().workerFailures++; };

  readonly provider = (event: ModerationProviderCall) => {
    if (this.events.length>=eventCapacity) {
      this.bucket().dropped++;
      return;
    }
    this.events.push({...event,id:randomUUID(),occurred_at:new Date().toISOString()});
  };

  async flush() {
    this.prune(this.minute());
    const http = bins(), pool = bins(), guardPool = bins();
    let requestFailures=0,retries=0,workerFailures=0,dropped=0;
    for (const bucket of this.buckets.values()) {
      for (let i=0;i<http.length;i++) {
        http[i]+=bucket.http[i];
        pool[i]+=bucket.pool[i];
        guardPool[i]+=bucket.guardPool[i];
      }
      requestFailures+=bucket.requestFailures;
      retries+=bucket.retries;
      workerFailures+=bucket.workerFailures;
      dropped+=bucket.dropped;
    }
    const events = this.events.slice();
    await this.store.save(this.node,{
      requests:total(http),request_failures:requestFailures,
      request_p95_ms:percentile(http,.95),request_p99_ms:percentile(http,.99),
      pool_acquisitions:total(pool),pool_waiting:this.db.pool.waitingCount,pool_wait_p95_ms:percentile(pool,.95),
      retries,worker_failures:workerFailures,dropped_provider_events:dropped,
    },events);
    this.events.splice(0,events.length);
    if (this.guardDb) await this.store.save(this.node+":guardrail",{
      requests:0,request_failures:0,request_p95_ms:null,request_p99_ms:null,
      pool_acquisitions:total(guardPool),pool_waiting:this.guardDb.pool.waitingCount,pool_wait_p95_ms:percentile(guardPool,.95),
      retries:0,worker_failures:0,dropped_provider_events:0,
    },[]);
    if (Date.now()-this.lastExpiry>=3600000) {
      await this.store.expire();
      this.lastExpiry=Date.now();
    }
  }
}
