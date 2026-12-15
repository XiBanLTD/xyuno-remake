import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelCatalogItem } from "../src/ports/model-catalog.js";
import {
  builtinRehearsalRoute,
  migrationDraft,
  withMigrationDatabase,
} from "./helpers/model-migration.js";

test("actual entry point isolates read-only and model catalog modes", async () => {
  await withMigrationDatabase(async (pool) => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-mode-"));
    const config = join(dir, "config.json");
    writeFileSync(
      config,
      JSON.stringify({
        postgres: pool.options,
        rootToken: "synthetic-entry-root",
        secrets: [],
        bootstrap: {
          settings: {},
          voices: [],
          clientUrl: "",
          promptVariable: "",
          configuredSnCount: 0,
        },
      }),
    );
    const start = async (readonly: boolean, catalog: boolean) => {
      const socket = createServer();
      socket.listen(0, "127.0.0.1");
      await once(socket, "listening");
      const port = (socket.address() as { port: number }).port;
      await new Promise<void>((resolve) => socket.close(() => resolve()));
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        SERVICE_ADMIN_CONFIG: config,
        SERVICE_ADMIN_HOST: "127.0.0.1",
        PORT: String(port),
        SERVICE_ADMIN_READONLY_SLICE: readonly ? "1" : "0",
        SERVICE_ADMIN_MODEL_CATALOG_MODE: catalog ? "1" : "0",
      };
      delete env.MODEL_SYNC_NODES_FILE;
      delete env.XYUNO_LOCAL_DIRECT_AUTHORIZATION_SYNC;
      const child = spawn(
        "bun",
        ["--no-env-file", "run", "src/runtime/main.ts"],
        {
          cwd: new URL("..", import.meta.url),
          env,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      let finished = false;
      const exited = new Promise<void>((resolve) => {
        child.once("exit", () => {
          finished = true;
          resolve();
        });
        child.once("error", () => {
          finished = true;
          resolve();
        });
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(Error(output || "startup timed out")),
            15000,
          );
          const done = (error?: Error) => {
            clearTimeout(timeout);
            error ? reject(error) : resolve();
          };
          const collect = (chunk: Buffer) => {
            output += chunk;
            if (output.includes(" on 127.0.0.1:")) done();
          };
          child.stdout.on("data", collect);
          child.stderr.on("data", collect);
          child.once("exit", () => done());
          child.once("error", (error) => done(error));
        });
      } catch (error) {
        if (!finished) child.kill("SIGKILL");
        await exited;
        throw error;
      }
      return {
        child,
        output: () => output,
        origin: `http://127.0.0.1:${port}`,
        stop: async () => {
          if (!finished) child.kill("SIGKILL");
          await exited;
        },
      };
    };
    try {
      const ro = await start(true, false);
      try {
        assert.match(ro.output(), /read-only slice on/);
        assert.equal(
          (
            await fetch(ro.origin + "/api/model-catalog", {
              headers: { authorization: "Bearer synthetic-entry-root" },
            })
          ).status,
          503,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT to_regclass('platform_model_catalog') AS name",
            )
          ).rows[0].name,
          null,
        );
      } finally {
        await ro.stop();
      }
      const runtime = await start(false, true);
      try {
        assert.match(runtime.output(), /model catalog mode on/);

        const headers = {
          authorization: "Bearer synthetic-entry-root",
          "Content-Type": "application/json",
        };
        assert.equal(
          (await fetch(runtime.origin + "/api/model-catalog", { headers }))
            .status,
          200,
        );
        const model = migrationDraft(builtinRehearsalRoute);
        const created = await fetch(
          runtime.origin + "/api/model-catalog/qwen3.7-plus/draft",
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              revision: 0,
              reason: "entry point draft",
              model,
            }),
          },
        );
        assert.equal(created.status, 200, await created.text());
        const detail = await fetch(
          runtime.origin + "/api/model-catalog/qwen3.7-plus",
          { headers },
        );
        assert.equal(detail.status, 200);
        const row = ((await detail.json()) as { item: ModelCatalogItem }).item;
        assert.deepEqual(row.draft, model);
        const response = await fetch(
          runtime.origin + "/api/model-catalog/qwen3.7-plus/draft",
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              revision: row.revision,
              reason: "reject route replacement",
              model: { ...row.draft, provider_id: "other" },
            }),
          },
        );
        assert.equal(response.status, 400);
      } finally {
        await runtime.stop();
      }
      const conflict = await start(true, true);
      try {
        assert.notEqual(conflict.child.exitCode, 0);
        assert.match(
          conflict.output(),
          /Read-only mode cannot enable model catalog writes/,
        );
      } finally {
        await conflict.stop();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
