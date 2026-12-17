import type { ModerationProviderCharge } from "../../business/ports/moderation-provider-charges.js";
import type { Database } from "../database.js";

export function importModerationProviderCharges(db: Database, charges: ModerationProviderCharge[]) {
  return db.transaction(async client => {
    const result = await client.query(`INSERT INTO business_archive.moderation_provider_charges AS saved
      (account_id,region,service_code,request_id,billed_at,statement_id,line_id,currency,amount)
      SELECT account_id,region,service_code,request_id,billed_at,statement_id,line_id,currency,amount
      FROM jsonb_to_recordset($1::jsonb) AS row(account_id text,region text,service_code text,request_id text,
        billed_at timestamptz,statement_id text,line_id text,currency text,amount numeric)
      ON CONFLICT(account_id,statement_id,line_id) DO UPDATE SET amount=saved.amount
      WHERE (saved.region,saved.service_code,saved.request_id,saved.billed_at,saved.currency,saved.amount)
        = (excluded.region,excluded.service_code,excluded.request_id,excluded.billed_at,excluded.currency,excluded.amount)`,
      [JSON.stringify(charges)]);
    if (result.rowCount!==charges.length) throw Error("provider_statement_line_conflict");
  });
}
