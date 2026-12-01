import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import net from "node:net";
import { temporaryPostgres } from "../../xyuno-backend/services/xinyuzhou-api/dist/tests/helpers/postgres.mjs";
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
test("one command migrates isolated development DB, starts four processes, checks readiness and stops owned children", async (t) => {
  const sharedCluster = process.env.XYUNO_TEST_LOCAL_PG === "1";
  const pg = sharedCluster ? {config:{host:"/tmp",user:userInfo().username}, close() {}} : temporaryPostgres();
  const created = [];
  function dbTool(name, database) {
    execFileSync(join(process.env.XINYUZHOU_TEST_PG_BIN, name), ["-h", pg.config.host, "-U", pg.config.user, database]);
  }
  function createDatabase() {
    const name = "xyuno_start_" + randomUUID().replaceAll("-", "");
    dbTool("createdb", name);
    created.push(name);
    return "postgresql://" + encodeURIComponent(pg.config.user) + "@localhost/" + name + "?host=" + encodeURIComponent(pg.config.host);
  }
  const dir = mkdtempSync(join(tmpdir(), "xyuno-startup-"));
  let child, management;
  t.after(async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    if (management && management.exitCode === null && management.signalCode === null) {
      management.kill("SIGTERM");
      await new Promise(resolve => management.once("exit", resolve));
    }
    for (const database of created) dbTool("dropdb", database);
    pg.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const clientDatabase = createDatabase(), adminDatabase = createDatabase();
  const ports = await Promise.all([freePort(), freePort(), freePort(), freePort()]);
  const managementPort = await freePort(), origin = "http://127.0.0.1:" + managementPort;
  const credential = join(dir, "service.token");
  writeFileSync(credential, "e".repeat(64), { mode: 0o600 });
  const config = join(dir, "development.env");
  writeFileSync(
    config,
    [
      `WEBAPP2_DATABASE_URL='${clientDatabase}'`,
      `BUSINESS_ADMIN_DATABASE_URL='${adminDatabase}'`,
      `ADMIN_AUTH_ORIGIN='${origin}'`,
      `WEBAPP2_MANAGEMENT_URL='http://127.0.0.1:1'`,
      `ADMIN_INTERNAL_PORT='${ports[3]}'`,
      `WEBAPP2_SERVICE_TOKEN_FILE='${credential}'`,
      `XINYUZHOU_SCHEMA='startup_acceptance'`,
      `XINYUZHOU_LEGACY_MODE='none'`,
      `CLIENT_SERVER_PORT='${ports[0]}'`,
      `BUSINESS_ADMIN_SERVER_PORT='${ports[1]}'`,
      `BUSINESS_ADMIN_UI_PORT='${ports[2]}'`,
    ].join("\n"),
    { mode: 0o600 },
  );
  child = spawn("bash", ["scripts/start-business.sh", config, "--migrate"], {
    cwd: new URL("../..", import.meta.url),
    env: { ...process.env, XINYUZHOU_LEGACY_DATABASE: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("startup timeout: " + output)),
      60000,
    );
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("唯一 worker 已启动")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => (output += chunk));
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(Error("early exit " + code + ": " + output));
    });
  });
  for (const port of ports.slice(0, 2))
    assert.equal((await fetch(`http://127.0.0.1:${port}/readyz`)).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${ports[2]}/`)).status, 200);
  assert.equal(
    (await fetch(`http://127.0.0.1:${ports[2]}/admin/v1/product/overview`))
      .status,
    401,
    "Vite really proxies admin API",
  );
  // A real session must work through the UI proxy, business-admin ingress and Node technical APIs.
  const platformUrl = createDatabase();
  const managementRoot = randomUUID();
  const cfgPath = join(dir, "management.json");
  writeFileSync(cfgPath, JSON.stringify({
    postgres: {connectionString: platformUrl}, rootToken: managementRoot, secrets: [],
    bootstrap: {settings:{}, voices:[], clientUrl:"", promptVariable:"", configuredSnCount:0},
    technical: {schema:"startup_acceptance", assetStorage:null, config:{
      postgres:clientDatabase, upstream:"http://127.0.0.1:1", management:"http://127.0.0.1:1",
      adminAuthOrigin:origin, credentialFile:credential, legacyMode:"none", emailAuth:null,
    }},
  }), {mode:0o600});
  execFileSync(join(process.env.XINYUZHOU_TEST_PG_BIN, "psql"), ["-X", "-d", platformUrl, "-v", "ON_ERROR_STOP=1", "-c", `
    CREATE SCHEMA platform;
    CREATE TABLE platform.accounts(id text PRIMARY KEY,name text,role text,disabled integer NOT NULL DEFAULT 0);
    CREATE TABLE platform.access_keys(id text PRIMARY KEY,account_id text,digest text,revoked integer,expires_at bigint);
    CREATE TABLE platform.access_audit(actor_id text,action text,target text);
    INSERT INTO platform.accounts(id,name,role) VALUES('root','Root','superadmin');
  `], {stdio:"pipe"});
  const managementOptions = {
    cwd: new URL("../../xyuno-backend/services/service-admin-server/", import.meta.url),
    env: {...process.env, SERVICE_ADMIN_CONFIG:cfgPath, SERVICE_ADMIN_READONLY_SLICE:"1", PORT:String(managementPort)},
  };
  execFileSync("bun", ["run", "admin-auth", "migrate"], {...managementOptions, stdio:"pipe"});
  management = spawn("bun", ["run", "src/runtime/main.ts"], {...managementOptions, stdio:"pipe"});
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error("management startup timeout")), 10000);
    management.stdout.on("data", data => { if (String(data).includes(String(managementPort))) {clearTimeout(timer);resolve();} });
    management.once("exit", code => {clearTimeout(timer);reject(Error("management exited " + code));});
  });
  const uiOrigin = "http://127.0.0.1:" + ports[2];
  const login = await fetch(uiOrigin + "/api/admin-auth/login/token", {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({token:managementRoot}),
  });
  assert.equal(login.status, 200, "real Node Token exchange through Vite");
  const {session_token} = await login.json();
  assert.match(session_token, /^ams-/);
  const headers = {Authorization:"Bearer " + session_token};
  const routes = [uiOrigin + "/api/admin-auth/me", uiOrigin + "/admin/v1/product/overview",
    uiOrigin + "/admin/v1/capabilities", origin + "/admin/v1/providers", origin + "/admin/v1/models"];
  for (const url of routes) assert.equal((await fetch(url, {headers})).status, 200, url);
  assert.equal((await fetch(uiOrigin + "/api/admin-auth/logout", {method:"POST",headers})).status, 200);
  for (const url of routes) assert.equal((await fetch(url, {headers})).status, 401, url);
  const duplicate = spawn(
    "bash",
    ["scripts/start-business.sh", config, "--check"],
    { cwd: new URL("../..", import.meta.url), stdio: "ignore" },
  );
  assert.equal(
    await new Promise((resolve) => duplicate.once("exit", resolve)),
    1,
    "occupied ports rejected without touching current processes",
  );
  child.kill("SIGTERM");
  assert.equal(await new Promise((resolve) => child.once("exit", resolve)), 0);
  for (const port of ports)
    await assert.rejects(fetch(`http://127.0.0.1:${port}/readyz`));
  console.log(
    "Startup script: migrate + worker + two HTTP servers + UI + proxy + duplicate-port refusal + Ctrl-C/SIGTERM cleanup passed.",
  );
});
