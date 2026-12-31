import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MAX_PHOTO_BYTES, addDays, clockState, dayNotes, dayRequestLabel, dayStatus, dayTotals, formatRange, monthEnd, monthStart, shiftMonth, weekStart, formatMinutes, formatPeriod, formatTime,
  manilaDate, periodEnd, periodStart, photoCrop, requestTypeLabel, salaryTotal, shiftPeriod, timeInputValue,
} from "../lib/attendance.ts";
import { friendlyMessage, messageTitle } from "../lib/friendly-message.ts";
import { workspacePageView } from "../lib/workspace-pages.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const migration = read("supabase/migrations/20261231090000_attendance_and_hr.sql");
const workspace = read("components/huswell-workspace.tsx");
const screens = read("components/attendance-workspace.tsx");

test("pay periods are 1 to 15 and 16 to the end of the month", () => {
  assert.equal(periodStart("2026-12-15"), "2026-12-01");
  assert.equal(periodStart("2026-12-16"), "2026-12-16");
  for (const [start, end] of [["2026-12-01", "2026-12-15"], ["2026-12-16", "2026-12-31"], ["2027-02-16", "2027-02-28"], ["2028-02-16", "2028-02-29"], ["2026-11-16", "2026-11-30"]])
    assert.equal(periodEnd(start), end);
  assert.equal(shiftPeriod("2026-12-16", 1), "2027-01-01");
  assert.equal(shiftPeriod("2027-01-01", -1), "2026-12-16");
  assert.equal(shiftPeriod("2026-12-16", -1), "2026-12-01");
  assert.equal(formatPeriod("2027-02-16"), "February 16–28, 2027");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("times are always shown in Manila time", () => {
  assert.equal(manilaDate("2026-12-31T16:30:00Z"), "2027-01-01");
  assert.match(formatTime("2026-12-31T00:05:00Z"), /^8:05\sAM$/);
  assert.equal(timeInputValue("2026-12-31T09:00:00Z"), "17:00");
  assert.equal(timeInputValue("2026-12-30T16:10:00Z"), "00:10");
  assert.equal(formatTime(null), "—");
});

test("wording", () => {
  assert.equal(formatMinutes(465), "7h 45m");
  assert.equal(formatMinutes(480), "8h");
  assert.equal(formatMinutes(5), "5m");
  assert.equal(formatMinutes(0), "0h");
  assert.equal(dayStatus("incomplete").label, "Incomplete");
  assert.equal(requestTypeLabel("absence"), "Absence");
  assert.equal(dayRequestLabel({ type: "overtime", overtime_minutes: 90, status: "pending" }), "Overtime 1h 30m (pending)");
});

test("attendance messages are not mistaken for a network timeout", () => {
  const own = migration.slice(0, migration.indexOf("function public.save_employee_request("));
  const messages = [...own.matchAll(/raise exception '((?:[^']|'')+)'/g)].map((match) => match[1].replaceAll("''", "'"));
  assert.ok(messages.length > 25);
  for (const message of [...messages, "Time In recorded at 8:01 AM.", "Time Out recorded at 5:02 PM.", "Attendance time saved."])
    assert.equal(friendlyMessage(message), message);
  assert.equal(messageTitle("Time Out recorded at 5:02 PM.", "info"), "Done");
  for (const technical of ["The operation timed out", "Request timeout", "connection timed out", "TypeError: Failed to fetch"])
    assert.match(friendlyMessage(technical), /check your internet/, technical);
});

test("the day goes from not timed in, to working, to done", () => {
  assert.equal(clockState({ time_in: null, time_out: null }), "out");
  assert.equal(clockState({ time_in: "x", time_out: null }), "working");
  assert.equal(clockState({ time_in: "x", time_out: "y" }), "done");
});

test("the photo is a small square, and storage refuses more than 50 KB", () => {
  assert.deepEqual(photoCrop(640, 480), { x: 80, y: 0, size: 480 });
  assert.deepEqual(photoCrop(480, 640), { x: 0, y: 80, size: 480 });
  assert.equal(MAX_PHOTO_BYTES, 51200);
  assert.match(migration, /'attendance-photos', 'attendance-photos', false, 51200, array\['image\/jpeg'\]/);
});

test("the calendar covers whole months and Sunday to Saturday weeks", () => {
  assert.equal(monthStart("2028-02-29"), "2028-02-01");
  for (const [date, end] of [["2027-02-10", "2027-02-28"], ["2028-02-01", "2028-02-29"], ["2026-12-31", "2026-12-31"]]) assert.equal(monthEnd(date), end);
  assert.equal(shiftMonth("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftMonth("2027-01-31", 1), "2027-02-01");
  assert.equal(shiftMonth("2027-03-31", -1), "2027-02-01");
  assert.equal(shiftMonth("2027-01-05", -1), "2026-12-01");
  for (const date of ["2026-12-27", "2026-12-31", "2027-01-02"]) assert.equal(weekStart(date), "2026-12-27");
  assert.equal(formatRange("2026-12-06", "2026-12-12"), "December 6–12, 2026");
  assert.equal(formatRange("2026-12-27", "2027-01-02"), "Dec 27, 2026 – Jan 2, 2027");
});

test("calendar totals add the days, and a status is not named twice", () => {
  const day = (values) => ({ record_id: "a", late_minutes: 0, regular_minutes: 0, overtime_minutes: 0, regular_pay: 0, overtime_pay: 0, requests: [], day_status: "present", ...values });
  assert.deepEqual(dayTotals([
    day({ late_minutes: 20, regular_minutes: 460, regular_pay: "690.10" }),
    day({ regular_minutes: 480, overtime_minutes: 60, regular_pay: "720.20", overtime_pay: "90" }),
    day({ record_id: null, day_status: "absent" }),
  ]), { worked: 2, late: 20, regular: 940, overtime: 60, pay: 1500.3 });
  const leave = { id: "1", type: "leave_of_absence", status: "approved", overtime_minutes: null };
  assert.deepEqual(dayNotes(day({ day_status: "leave", requests: [leave] })), []);
  assert.deepEqual(dayNotes(day({ day_status: "present", requests: [leave] })), ["Leave of Absence"]);
  assert.deepEqual(dayNotes(day({ day_status: "leave", requests: [{ ...leave, status: "pending" }] })), ["Leave of Absence (pending)"]);
});

test("salary totals add every column, and pay does not drift by a centavo", () => {
  const rows = [
    { days_worked: 2, incomplete_days: 1, regular_minutes: 510, overtime_minutes: 45, regular_pay: "0.10", overtime_pay: 0, total_pay: 0.1 },
    { days_worked: 1, incomplete_days: 0, regular_minutes: 45, overtime_minutes: 30, regular_pay: "0.20", overtime_pay: 0, total_pay: 0.2 },
  ];
  assert.equal(salaryTotal(rows, "days_worked"), 3);
  assert.equal(salaryTotal(rows, "incomplete_days"), 1);
  assert.equal(formatMinutes(salaryTotal(rows, "regular_minutes")), "9h 15m");
  assert.equal(formatMinutes(salaryTotal(rows, "overtime_minutes")), "1h 15m");
  assert.equal(salaryTotal(rows, "regular_pay"), 0.3);
  assert.equal(salaryTotal([], "total_pay"), 0);
});

test("the camera opens in a dialog, not on a page of its own", () => {
  assert.equal(workspacePageView("/attendance"), "Attendance");
  for (const action of ["in", "out"]) assert.equal(workspacePageView(`/attendance/time-${action}`), undefined);
  assert.match(screens, /<CameraDialog/);
});

test("nobody writes attendance tables directly, and the server decides the time", () => {
  assert.doesNotMatch(migration, /grant (insert|update|delete|all)[^;]*attendance_/i);
  const clock = migration.slice(migration.indexOf("function public.attendance_clock("), migration.indexOf("function public.attendance_set_time("));
  assert.match(clock, /v_now := clock_timestamp\(\)/);
  assert.doesNotMatch(clock.slice(0, clock.indexOf("returns")), /time/i);
  assert.match(screens, /p_action: action,\s*p_photo_path: path,\s*\}/);
});

test("only officers get the circle, and HR gets only HR pages", () => {
  assert.match(workspace, /role === "sales_pricing_officer" && \(\s*<TimeClockButton/);
  assert.match(workspace, /hr: \["Attendance", "Salary", "Letter Request", "Announcements", "Policy"\]/);
  assert.match(workspace, /if \(role === "hr"\) return \[\];/);
  const access = read("lib/supabase/workspace-access.ts");
  assert.match(access, /membership\.role === "hr"/);
});
