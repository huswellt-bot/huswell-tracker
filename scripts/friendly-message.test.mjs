import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { friendlyMessage, messageTitle } from "../lib/friendly-message.ts";

const generic = "Something went wrong. Please try again, or contact your administrator.";
const cases = {
  "JWT expired": "Please log in again to continue.",
  'new row violates row-level security policy for table "leads"': "You don't have permission to do this.",
  "permission denied for table quotations": "You don't have permission to do this.",
  'duplicate key value violates unique constraint "leads_pkey"': "This already exists. Please use a different name or number.",
  'update or delete on table "a" violates foreign key constraint "b" on table "c"': "This can't be removed because other records are using it.",
  'null value in column "name" of relation "x" violates not-null constraint': "Some information is missing or not correct. Please check the form.",
  'invalid input syntax for type uuid: ""': "Some information is missing or not correct. Please check the form.",
  "canceling statement due to statement timeout": "The system is taking too long to respond. Please wait a moment and try again.",
  "TypeError: Failed to fetch": "Can't connect. Please check your internet and try again.",
  "Could not find the function public.x(a) in the schema cache": generic,
  "Cannot read properties of undefined (reading 'id')": generic,
  "Not authorized to verify this accomplishment": "You don't have permission to do this.",
  "The selected Production Job does not belong to this organization": "This record couldn't be found. Please refresh the page.",
  "Delivery proof file extension does not match its storage path": "The file couldn't be saved. Please choose it again.",
  "Operating cost values are invalid": "Some values are not correct. Please check the form.",
  "Use the Box Maker transfer workflow to move remaining work": "Use Transfer to move the remaining work.",
};

test("technical and database messages become plain English", () => {
  for (const [raw, plain] of Object.entries(cases)) assert.equal(friendlyMessage(raw), plain, raw);
});

test("clear messages are left exactly as written", () => {
  for (const clear of [
    "Box progress updated.",
    "Enter the box name.",
    "This box can't be deleted because it has a payment or advance record.",
    "Only an authorized Lead Coordinator can create a printing quotation draft",
    "Upload a JSON or spreadsheet file.",
    "Invalid login credentials",
  ]) assert.equal(friendlyMessage(clear), clear);
});

test("a technical reason after a plain prefix keeps the prefix", () => {
  assert.equal(
    friendlyMessage("Transferred leads could not load: TypeError: Failed to fetch"),
    "Transferred leads could not load. Can't connect. Please check your internet and try again.",
  );
});

test("popup titles say what happened", () => {
  assert.equal(messageTitle("Box progress updated.", "info"), "Done");
  assert.equal(messageTitle('"Box A" was deleted.', "info"), "Done");
  assert.equal(messageTitle("The boxes could not be added.", "info"), "Something went wrong");
  assert.equal(messageTitle("Enter the box name.", "info"), "Please check");
  assert.equal(messageTitle("Anything", "error"), "Something went wrong");
  assert.equal(messageTitle("Anything", "success"), "Done");
  assert.equal(messageTitle("Anything", "warning"), "Please check");
});

test("popups and confirmations use the plain wording", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const dialog = read("components/ui/notification-dialog.tsx");
  assert.match(dialog, /friendlyMessage\(/);
  assert.doesNotMatch(dialog, /title = "Notification"/);
  assert.doesNotMatch(read("components/huswell-workspace.tsx"), /"Confirm action"/);
});

test("table actions share one color per meaning", async () => {
  const { actionTone, isDestructive } = await import("../lib/action-tone.ts");
  const expected = {
    "View revision note": "blue", "Print Price Quotation": "blue", Transfer: "blue",
    "Edit record": "amber", "Return for revision": "amber", "Request lead unendorsement": "amber",
    "Approve budget": "green", Verify: "green", "Pay commission for QTN-1": "green",
    "Delete supplier": "red", "Reject budget": "red", "Cancel Letter Request": "red", "Ban Juan": "red",
  };
  for (const [label, tone] of Object.entries(expected)) assert.equal(actionTone(label), tone, label);
  const { actionRank } = await import("../lib/action-tone.ts");
  assert.equal(isDestructive("Delete record"), true);
  assert.equal(isDestructive("Reject budget"), false);
  const row = ["Delete record", "View", "History", "Approve request", "Reject request"];
  assert.deepEqual(
    row.toSorted((a, b) => actionRank(a) - actionRank(b)),
    ["Approve request", "Reject request", "View", "History", "Delete record"],
  );
});
