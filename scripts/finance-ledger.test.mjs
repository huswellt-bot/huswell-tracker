import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  commissionPayoutStatus,
  commissionTotals,
  entryMovement,
  fundRunningBalances,
  entryStatus,
  financeStatusLabel,
  ledgerTotals,
  canAddReceipt,
  missingReceipt,
  movesLedger,
  projectMoney, commissionRoleLabel } from "../lib/finance-ledger.ts";

const row = (transaction_kind, amount, status = "approved", extra = {}) => ({ transaction_kind, amount, status, ...extra });

test("only posted entries count in totals", () => {
  const rows = [
    row("project_cash_in", 100),
    row("project_cash_in", 40, "pending"),
    row("project_cash_out", 30),
    row("project_cash_out", 7, "rejected"),
    row("operating_cash_out", 5, "revision_requested"),
  ];
  assert.deepEqual(ledgerTotals(rows, "cash"), { in: 100, out: 30, transfer: 0, net: 70 });
});

test("a reversed entry and its reversal cancel out", () => {
  const rows = [
    row("project_cash_out", 900, "voided"),
    row("adjustment", 900, "approved", { original_kind: "project_cash_out" }),
  ];
  assert.deepEqual(ledgerTotals(rows, "cash"), { in: 0, out: 0, transfer: 0, net: 0 });
  // Like the ledger, the original month keeps the entry and the reversal month carries the opposite.
  assert.equal(ledgerTotals(rows.slice(0, 1), "cash").out, 900);
  assert.equal(ledgerTotals(rows.slice(1), "cash").out, -900);
});

test("moving money between funds is not Cash In or Cash Out", () => {
  assert.deepEqual(entryMovement(row("capital_to_working", 50), "cash"), { in: 0, out: 0, transfer: 50 });
  assert.deepEqual(entryMovement(row("capital_to_working", 50), "capital"), { in: 0, out: 50, transfer: 0 });
  assert.deepEqual(entryMovement(row("capital_to_working", 50), "working"), { in: 50, out: 0, transfer: 0 });
  assert.deepEqual(entryMovement(row("daily_fund_return", 8), "daily"), { in: 0, out: 8, transfer: 0 });
  assert.deepEqual(entryMovement(row("daily_fund_return", 8), "working"), { in: 8, out: 0, transfer: 0 });
});

test("project entries include Working Fund support and repayment", () => {
  const rows = [row("project_cash_in", 90), row("working_fund_support", 20), row("project_cash_out", 60), row("commission_payout", 5), row("working_fund_repayment", 10)];
  assert.equal(ledgerTotals(rows, "project").net, 35);
});

test("totals do not drift by fractions of a centavo", () => {
  assert.equal(ledgerTotals([row("project_cash_in", 0.1), row("project_cash_in", 0.2)], "cash").in, 0.3);
});

test("project money shows what is still to collect", () => {
  assert.deepEqual(projectMoney({ total_quotation: 180, client_cash_in: 90 }), { toCollect: 90, overpaid: 0 });
  assert.deepEqual(projectMoney({ total_quotation: 100, client_cash_in: 120 }), { toCollect: 0, overpaid: 20 });
});

test("statuses use plain words", () => {
  assert.equal(financeStatusLabel("revision_requested"), "Needs correction");
  assert.equal(financeStatusLabel("voided"), "Reversed");
  assert.equal(financeStatusLabel("partially_repaid"), "Partly repaid");
  assert.equal(financeStatusLabel("awaiting_finance"), "Awaiting Finance");
  assert.equal(movesLedger(row("project_cash_in", 1, "voided")), true);
  assert.equal(movesLedger(row("project_cash_in", 1, "pending")), false);
});

test("fund notes and rejection reasons are enforced by the database", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261224120000_finance_fund_notes_and_rejection_reasons.sql", import.meta.url), "utf8");
  assert.equal(sql.match(/A note is required so this fund movement can be traced/g)?.length, 3);
  assert.equal(sql.match(/A reason is required when rejecting a request/g)?.length, 2);
  assert.match(sql, /drop function public\.create_finance_revised_working_to_capital\(uuid, numeric\)/);
  assert.match(sql, /revoke all on function public\.create_finance_revised_working_to_capital\(uuid, numeric, text, text\) from public, anon/);
});

test("commission shares use the words shown in the CRM", () => {
  assert.equal(commissionRoleLabel("originating_se"), "Sales Origin");
  assert.equal(commissionRoleLabel("costing_se"), "Co-Worker");
  assert.equal(commissionRoleLabel("team_main_se"), "Pricing team (main)");
  assert.equal(commissionRoleLabel("team_se"), "Pricing team");
  assert.equal(commissionRoleLabel("self_handled_se"), "Sales Origin (self-handled)");
});

test("repayments and returns take an optional receipt without a missing warning", () => {
  for (const kind of ["working_fund_repayment", "daily_fund_return"]) {
    for (const status of ["pending", "approved"]) {
      assert.equal(canAddReceipt(row(kind, 1, status)), true);
      assert.equal(missingReceipt(row(kind, 1, status)), false);
    }
    assert.equal(canAddReceipt(row(kind, 1, "rejected")), false);
    assert.equal(canAddReceipt(row(kind, 1, "approved", { receipt_storage_path: "a.png" })), false);
  }
  assert.equal(canAddReceipt(row("project_cash_out", 1)), true);
  assert.equal(canAddReceipt(row("capital_to_working", 1)), false);
});

test("only money going out can still be missing its receipt", () => {
  for (const kind of ["project_cash_out", "operating_cash_out", "commission_payout"]) {
    assert.equal(missingReceipt(row(kind, 1)), true);
    assert.equal(missingReceipt(row(kind, 1, "pending")), true);
    assert.equal(missingReceipt(row(kind, 1, "approved", { receipt_storage_path: "a.png" })), false);
  }
  assert.equal(missingReceipt(row("project_cash_in", 1)), false);
  assert.equal(missingReceipt(row("project_cash_out", 1, "rejected")), false);
  assert.equal(missingReceipt(row("project_cash_out", 1, "revision_requested")), false);
});

test("cancelled and corrected entries are told apart from rejected and returned ones", () => {
  assert.equal(entryStatus(row("project_cash_out", 1, "rejected")), "rejected");
  assert.equal(entryStatus(row("project_cash_out", 1, "rejected", { cancelled_at: "2026-12-25" })), "cancelled");
  assert.equal(entryStatus(row("project_cash_out", 1, "revision_requested")), "revision_requested");
  assert.equal(entryStatus(row("project_cash_out", 1, "revision_requested", { has_active_revision_child: true })), "corrected");
  for (const status of ["cancelled", "corrected"]) assert.notEqual(financeStatusLabel(status), status);
});

test("commission totals follow whether the client has paid in full", () => {
  const share = (payout_state, amount) => ({ payout_state, amount });
  assert.deepEqual(commissionTotals([
    share("paid", 100),
    share("ready", 10.1),
    share("pending_approval", 20.2),
    share("needs_correction", 1),
    share("insufficient_balance", 2),
    share("waiting_client", 500),
    share("not_applicable", 9),
  ]), { paid: 100, ready: 33.3, waiting: 500 });
  assert.equal(commissionPayoutStatus("waiting_client", "₱42,000").label, "Client still owes ₱42,000");
  assert.equal(commissionPayoutStatus("pending_approval", "").label, "Waiting for GM approval");
  assert.equal(commissionPayoutStatus("ready", "").label, "Ready to pay");
});

test("company money changes when the GM adds money, not when it moves between funds", () => {
  const rows = [row("capital_contribution", 500), row("project_cash_in", 100), row("operating_cash_out", 30), row("capital_to_working", 200), row("daily_fund_allocation", 50)];
  assert.deepEqual(ledgerTotals(rows, "company"), { in: 600, out: 30, transfer: 250, net: 570 });
});

test("a fund's running balance ends at its current balance", () => {
  // Newest first, the way the lists load.
  const rows = [
    { id: "wait", transaction_kind: "operating_cash_out", status: "pending", amount: 999 },
    { id: "pay", transaction_kind: "operating_cash_out", status: "approved", amount: 1200 },
    { id: "undo", transaction_kind: "adjustment", original_kind: "operating_cash_out", status: "approved", amount: 300 },
    { id: "wrong", transaction_kind: "operating_cash_out", status: "voided", amount: 300 },
    { id: "refill", transaction_kind: "daily_fund_allocation", status: "approved", amount: 10000 },
  ];
  const result = fundRunningBalances(rows, "daily", 18800);
  assert.equal(result.start, 10000);
  assert.equal(result.end, 18800);
  assert.deepEqual(Object.fromEntries(result.after), { pay: 18800, undo: 20000, wrong: 19700, refill: 20000 });
});

test("an older month ends where the later entries begin", () => {
  const month = [{ id: "a", transaction_kind: "capital_to_working", status: "approved", amount: 500 }];
  const later = [{ id: "b", transaction_kind: "working_fund_support", status: "approved", amount: 200.1 }];
  const result = fundRunningBalances(month, "working", 299.9, later);
  assert.equal(result.start, 0);
  assert.equal(result.end, 500);
  assert.equal(result.after.get("a"), 500);
});

test("returned purchase money lowers what was spent and is never client money", () => {
  const rows = [row("project_cash_in", 500), row("project_cash_out", 300), row("project_cash_out_return", 50), row("project_cash_out_return", 20, "pending")];
  for (const view of ["company", "cash", "project"]) {
    const totals = ledgerTotals(rows, view);
    assert.equal(totals.in, 500, view);
    assert.equal(totals.out, 250, view);
    assert.equal(totals.net, 250, view);
  }
});
