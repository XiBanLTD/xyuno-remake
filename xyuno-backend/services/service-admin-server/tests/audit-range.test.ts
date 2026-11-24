import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { Database } = createRequire(import.meta.url)("bun:sqlite");
import pg from "pg";
import { temporaryPostgres } from "./helpers/postgres.js";
import { PgAndSqliteAuditRangeRepository } from "../src/data/audit-range-repository.js";
import { AuditRangeService } from "../src/business/audit-range.js";

test("date aggregates and cursor details include all sources beyond 100 rows with role isolation", async (t) => {
  const temp = temporaryPostgres(),
    pool = new pg.Pool(temp.config),
    sqlite = new Database(":memory:");
  t.after(async () => {
    sqlite.close();
    await pool.end();
    temp.close();
  });
  await pool.query(`CREATE SCHEMA platform;
        CREATE TABLE platform.access_audit(id bigserial PRIMARY KEY,actor_id text,action text,target text,created_at text);
        CREATE TABLE platform.sync_jobs(id text PRIMARY KEY,actor_id text,target text,state text,message text,created_at text);
        CREATE TABLE platform.voice_registrations(id text,creator_id text,name text,voice_code text,state text,message text,request_id text,created_at text);
        CREATE TABLE platform.voice_deletions(id text,creator_id text,voice_code text,state text,message text,request_id text,created_at text);
        CREATE TABLE platform.voice_previews(id text,creator_id text,voice_code text,state text,message text,request_id text,created_at text);`);
  sqlite.exec(
    "CREATE TABLE operations(id text PRIMARY KEY,action text,app_code text,sn text,status text,created_at text,result text,actor_id text)",
  );
  const service = new AuditRangeService(
    new PgAndSqliteAuditRangeRepository(pool, sqlite),
  );
  const actors = [
    { id: "root", name: "root", role: "superadmin" },
    { id: "a", name: "a", role: "dealer" },
    { id: "b", name: "b", role: "dealer" },
  ] as const;
  const expected: {
    actor: string;
    target: string;
    status: string;
    date: string;
  }[] = [];
  for (let i = 0; i < 420; i++) {
    const owner = i % 2 ? "a" : "b",
      target = i % 5 ? "app-alpha" : "app-beta",
      status = i % 3 === 0 ? "failed" : "completed";
    const date =
      i % 4 === 0 ? "2026-11-18T16:00:00.000Z" : "2026-11-17T16:00:00.000Z";
    if (i < 210)
      await pool.query(
        "INSERT INTO platform.access_audit(actor_id,action,target,created_at) VALUES($1,$2,$3,$4)",
        [owner, "configure", target, date],
      );
    else if (i < 350)
      sqlite
        .query("INSERT INTO operations VALUES(?,?,?,?,?,?,?,?)")
        .run("op-" + i, "update", target, "", status, date, "{}", owner);
    else
      await pool.query(
        "INSERT INTO platform.sync_jobs VALUES($1,$2,$3,$4,$5,$6)",
        [
          "job-" + i,
          owner,
          JSON.stringify({ action: "provision", app_id: target }),
          status,
          "test",
          date,
        ],
      );
    expected.push({
      actor: owner,
      target,
      status: i < 210 ? "completed" : status,
      date: date.startsWith("2026-11-18") ? "2026-11-19" : "2026-11-18",
    });
  }
  for (const owner of ["a", "b"]) {
    await pool.query(
      "INSERT INTO platform.voice_registrations VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        "voice-" + owner,
        owner,
        "Voice",
        null,
        "uncertain",
        "test",
        "request",
        "2026-11-18T00:00:00+08:00",
      ],
    );
    await pool.query(
      "INSERT INTO platform.voice_deletions VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        "delete-" + owner,
        owner,
        "voice-code",
        "completed",
        "test",
        "request",
        "2026-11-17T16:00:00Z",
      ],
    );
    await pool.query(
      "INSERT INTO platform.voice_previews VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        "preview-" + owner,
        owner,
        "voice-code",
        "failed",
        "test",
        "request",
        "2026-11-17T16:00:00.000Z",
      ],
    );
    expected.push(
      {
        actor: owner,
        target: "Voice",
        status: "uncertain",
        date: "2026-11-18",
      },
      {
        actor: owner,
        target: "voice-code",
        status: "completed",
        date: "2026-11-18",
      },
      {
        actor: owner,
        target: "voice-code",
        status: "failed",
        date: "2026-11-18",
      },
    );
  }
  await pool.query(
    "INSERT INTO platform.access_audit(actor_id,action,target,created_at) VALUES('a','before','boundary','2026-11-17T15:59:59.999Z'),('a','after','boundary','2026-11-19T16:00:00Z')",
  );
  // Pin a read instant after this fixed fixture's date interval.
  const now = Date.now;
  Date.now = () => Date.parse("2026-11-20T00:00:00Z");
  t.after(() => {
    Date.now = now;
  });
  for (const actor of actors) {
    const visible = expected.filter(
      (row) => actor.role === "superadmin" || row.actor === actor.id,
    );
    const params = new Map([
      ["from", "2026-11-18"],
      ["to", "2026-11-19"],
      ["mode", "summary"],
    ]);
    const summary = (await service.read(actor, params)) as any;
    assert.equal(summary.total, visible.length);
    assert.equal(summary.complete, true);
    assert.equal(
      summary.ranking.reduce((n: number, r: any) => n + r.count, 0),
      visible.length,
    );
    for (const row of summary.ranking)
      assert.equal(
        row.count,
        visible.filter((r) => r.target === row.target).length,
      );
    for (const row of summary.series)
      assert.equal(
        row.count,
        visible.filter((r) => r.date === row.date).length,
      );
    assert.equal(summary.previous_total, actor.id === "b" ? 0 : 1);
    params.delete("mode");
    params.set("limit", "17");
    params.set("as_of", summary.as_of);
    const ids = new Set<string>();
    let pages = 0;
    while (true) {
      const page = (await service.read(actor, params)) as any;
      assert.equal(page.total, visible.length);
      for (const row of page.items) {
        assert.ok(!ids.has(row.id), "duplicate cursor row " + row.id);
        ids.add(row.id);
        if (actor.role === "dealer") assert.equal(row.actor_id, actor.id);
      }
      pages++;
      if (!page.has_more) break;
      assert.equal(page.items.length, 17);
      params.set("cursor", page.next_cursor);
      assert.ok(pages < 40);
    }
    assert.equal(ids.size, visible.length);
    assert.ok(pages > 6);
    params.delete("cursor");
    params.set("sort","target:asc");
    const sorted: {id:string;target:string}[] = [];
    do {
      const page = await service.read(actor,params) as any;
      sorted.push(...page.items);
      if (!page.next_cursor) break;
      params.set("cursor",page.next_cursor);
      assert.ok(sorted.length <= visible.length);
    } while(true);
    assert.equal(new Set(sorted.map(row=>row.id)).size,visible.length);
    assert.deepEqual(sorted.map(row=>row.target),sorted.map(row=>row.target).sort());
    params.delete("cursor"); params.delete("sort");
    params.set("with_filter_options","1");
    params.set("statuses","uncertain,failed");
    const union = (await service.read(actor,params)) as any;
    assert.equal(union.total,visible.filter(row => ["uncertain","failed"].includes(row.status)).length);
    assert.deepEqual(union.statuses,[...new Set(visible.map(row => row.status))].sort());
    assert.ok(union.items.every((row:any) => ["uncertain","failed"].includes(row.status)));
    if (union.next_cursor) {
      params.set("cursor",union.next_cursor); params.set("statuses","completed");
      await assert.rejects(service.read(actor,params),{kind:"invalid"});
      params.delete("cursor");
    }
    params.delete("statuses");
    params.set("target", "app-beta");
    params.set("status", "failed");
    const filtered = (await service.read(actor, params)) as any;
    assert.equal(
      filtered.total,
      visible.filter((r) => r.target === "app-beta" && r.status === "failed")
        .length,
    );
    for (const row of filtered.items) {
      assert.equal(row.target, "app-beta");
      assert.equal(row.status, "failed");
    }
    params.set("q", "%");
    assert.equal((await service.read(actor, params)).total, 0);
  }
  for (const query of [
    new Map([
      ["from", "2026-02-30"],
      ["to", "2026-03-01"],
    ]),
    new Map([
      ["from", "2026-11-19"],
      ["to", "2026-11-18"],
    ]),
    new Map([
      ["from", "2026-11-18"],
      ["to", "2026-11-19"],
      ["cursor", "bad"],
    ]),
  ])
    await assert.rejects(service.read(actors[0], query), { kind: "invalid" });
  const empty = (await service.read(
    actors[1],
    new Map([
      ["from", "2026-11-01"],
      ["to", "2026-11-02"],
      ["mode", "summary"],
    ]),
  )) as any;
  assert.equal(empty.total, 0);
  assert.deepEqual(
    empty.series.map((r: any) => r.count),
    [0, 0],
  );
});
