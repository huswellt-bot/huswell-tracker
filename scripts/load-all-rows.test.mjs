import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

import { loadAllRows } from "../lib/load-all-rows.ts";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const rowsOf = (count) => Array.from({ length: count }, (_, index) => ({ id: `row-${index}` }));
/** Answers like the database: never more than 1,000 rows at a time. */
const database = (rows, ranges = []) => async (from, to) => {
  ranges.push([from, to]);
  return { data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null };
};

test("every row is loaded when a table passes 1,000 rows", async () => {
  const { data, error } = await loadAllRows(database(rowsOf(2445)));
  assert.equal(error, null);
  assert.equal(data.length, 2445);
  assert.equal(data.at(-1).id, "row-2444");
});

test("a small table still needs one request, and exactly 1,000 rows end cleanly", async () => {
  const small = [];
  assert.equal((await loadAllRows(database(rowsOf(999), small))).data.length, 999);
  assert.deepEqual(small, [[0, 999]]);
  assert.equal((await loadAllRows(database(rowsOf(1000)))).data.length, 1000);
  assert.deepEqual((await loadAllRows(database([]))).data, []);
});

test("a row that moves to the next page while loading is not listed twice", async () => {
  const rows = rowsOf(1500);
  const { data } = await loadAllRows(async (from, to) => {
    const page = rows.slice(from, to + 1);
    if (from === 0) rows.unshift({ id: "new" });
    return { data: page, error: null };
  });
  assert.equal(data.length, new Set(data.map((row) => row.id)).size);
});

test("rows without an id are all kept", async () => {
  const members = [{ user_id: "a" }, { user_id: "b" }];
  assert.deepEqual((await loadAllRows(database(members))).data, members);
});

test("a failed page reports the error and never passes off part of the list as complete", async () => {
  const failure = { message: "canceling statement due to statement timeout" };
  const result = await loadAllRows(async (from) =>
    from === 0 ? { data: rowsOf(1000), error: null } : { data: null, error: failure });
  assert.deepEqual(result, { data: null, error: failure });
});

test("the workspace and the Print Request lead picker load every row", async () => {
  const workspace = await read("components/huswell-workspace.tsx");
  const fetchTable = workspace.slice(workspace.indexOf("const fetchTable = useCallback("), workspace.indexOf("const refreshTables = useCallback("));
  assert.match(fetchTable, /loadAllRows\(/);
  assert.match(fetchTable, /\.range\(from, to\)/);
  const printing = await read("components/printing-workspace.tsx");
  const leads = printing.slice(printing.indexOf('.from("leads")') - 120, printing.indexOf('.from("leads")') + 500);
  assert.match(leads, /loadAllRows\(/);
  assert.match(leads, /\.range\(from, to\)/);
});

test("no route turns page content sent by the browser into a PDF", async () => {
  await assert.rejects(access(new URL("../app/api/quotation-pdf/route.ts", import.meta.url)));
});
