import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../supabase/migrations/20261225230000_finance_connections_and_receipt_later.sql", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const body = (name) => {
  const start = migration.search(new RegExp(`create or replace function ${name.replace(".", "\\.")}\\(`, "i"));
  assert.ok(start >= 0, name);
  const from = migration.slice(start);
  const tag = from.match(/\bas (\$\w*\$)/i)[1];
  const open = from.indexOf(tag) + tag.length;
  return from.slice(open, from.indexOf(tag, open));
};

test("a finished Production job is found through the quotation", () => {
  assert.match(body("private.finance_revised_project_completed"), /job\.quotation_id = fund\.quotation_id/);
});

test("commissions read the Finance ledger and only show officers their own share", () => {
  const rows = body("public.commission_summary_rows_v3");
  assert.match(rows, /finance_revised_ledger_entries/);
  assert.doesNotMatch(rows, /quotation_payment_records|production_confirmed/);
  assert.match(rows, /access\.can_view_all\s+or allocation\.recipient_user_id = \(select auth\.uid\(\)\)/);
});

test("every payment going out accepts a later receipt, and only with a note", () => {
  for (const name of ["create_finance_revised_cash_out_with_receipt", "create_finance_revised_commission_payout_with_receipt", "cashout_production_box_maker_payments", "resubmit_finance_revised_transaction_with_receipt"]) {
    assert.match(body(`public.${name}`), /finance_revised_check_outgoing_receipt/, name);
  }
  assert.match(body("private.finance_revised_check_outgoing_receipt"), /Add a note saying why there is no receipt yet/);
});

test("a receipt is locked after approval, and only the sender cancels a pending entry", () => {
  const add = body("public.add_finance_revised_receipt");
  assert.match(add, /finance_revised_is_accountant/);
  assert.match(add, /status = 'approved' and v_transaction\.receipt_storage_path is not null/);
  const cancel = body("public.cancel_finance_revised_entry");
  assert.match(cancel, /v_sender is distinct from v_actor/);
  assert.match(cancel, /v_status <> 'pending'/);
  assert.match(migration, /revoke all on function public\.add_finance_revised_receipt[^;]+anon/);
  assert.match(migration, /revoke all on function public\.cancel_finance_revised_entry[^;]+anon/);
});

test("rejecting an entry needs a reason", () => {
  assert.match(body("public.review_finance_revised_transaction"), /A reason is required when rejecting an entry/);
});
