import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Database } from "../data/database.js";
import { importModerationProviderCharges } from "../data/security-audit/provider-charges.js";
import type { ModerationProviderCharge } from "../business/ports/moderation-provider-charges.js";

const ids = ["account_id","region","service_code","request_id","statement_id","line_id"] as const;
export function readModerationProviderCharges(input: unknown): ModerationProviderCharge[] {
  if (!Array.isArray(input) || !input.length || input.length>10000)
    throw Error("expected_1_to_10000_provider_statement_lines");
  const keys = new Set<string>();
  return input.map((value: unknown,index) => {
    if (!value || typeof value!=="object" || Array.isArray(value)) throw Error(`invalid_statement_line_${index+1}`);
    const row = value as Record<string,unknown>;
    if (Object.keys(row).length!==9 ||
        ids.some(key=>typeof row[key]!=="string" || !/^[A-Za-z0-9_.:-]{1,200}$/.test(row[key])) ||
        typeof row.currency!=="string" || !/^[A-Z]{3}$/.test(row.currency) ||
        typeof row.amount!=="string" || !/^(?:0|[1-9]\d{0,14})(?:\.\d{1,9})?$/.test(row.amount) ||
        typeof row.billed_at!=="string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(row.billed_at) ||
        !Number.isFinite(Date.parse(row.billed_at)) ||
        new Date(row.billed_at).toISOString().replace(".000Z","Z")!==row.billed_at.replace(".000Z","Z"))
      throw Error(`invalid_statement_line_${index+1}`);
    const identity = JSON.stringify([row.account_id,row.statement_id,row.line_id]);
    if (keys.has(identity)) throw Error(`duplicate_statement_line_${index+1}`);
    keys.add(identity);
    return row as unknown as ModerationProviderCharge;
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2], connection = process.env.BUSINESS_ADMIN_DATABASE_URL;
  if (process.argv.length!==3 || !path || !connection)
    throw Error("Usage: BUSINESS_ADMIN_DATABASE_URL=<Business database> bun src/runtime/moderation-provider-charges.ts <statement.json>");
  const charges = readModerationProviderCharges(JSON.parse(await readFile(path,"utf8")));
  const db = new Database(connection,"public");
  try {
    await importModerationProviderCharges(db,charges);
    console.log(JSON.stringify({schema_version:1,checks:[{id:"billing_statement_import",status:"pass",evidence:{lines:charges.length}}],summary:{pass:1}}));
  } finally { await db.close(); }
}
