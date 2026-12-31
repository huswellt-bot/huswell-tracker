import type ExcelJS from "exceljs";
import { dayRequestLabel, dayStatus, formatPeriod, formatTime, salaryTotal, type AttendanceDay, type SalaryRow } from "@/lib/attendance";

const PESO = '"₱"#,##0.00';
const HOURS = "0.00";
const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;
/** A name that starts like a formula stays text. */
const safeText = (value: string) => (/^[=+\-@]/.test(value) ? `'${value}` : value);

const addSheet = (book: ExcelJS.Workbook, name: string, columns: { header: string; width: number; numFmt?: string }[], rows: (string | number)[][]) => {
  const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = columns.map(({ header, width, numFmt }) => ({ header, width, style: numFmt ? { numFmt } : {} }));
  sheet.getRow(1).font = { bold: true };
  rows.forEach((row) => sheet.addRow(row));
  return sheet;
};

/** One sheet with each officer's total, and one with every day behind it. */
export async function buildSalaryWorkbook(periodStart: string, salaries: SalaryRow[], days: AttendanceDay[]) {
  const { default: Excel } = await import("exceljs");
  const book = new Excel.Workbook();
  const salary = addSheet(book, "Salary", [
    { header: "Officer", width: 30 }, { header: "Days worked", width: 13 }, { header: "Incomplete days", width: 16 },
    { header: "Regular hours", width: 15, numFmt: HOURS }, { header: "Overtime hours", width: 15, numFmt: HOURS },
    { header: "Regular pay", width: 15, numFmt: PESO }, { header: "Overtime pay", width: 15, numFmt: PESO },
    { header: "Total salary", width: 16, numFmt: PESO }, { header: "Status", width: 11 }, { header: "Date paid", width: 13 },
  ], salaries.map((row) => [
    safeText(row.full_name), row.days_worked, row.incomplete_days, hours(row.regular_minutes), hours(row.overtime_minutes),
    Number(row.regular_pay), Number(row.overtime_pay), Number(row.total_pay), row.payment_id ? "Paid" : "Unpaid", row.paid_on ?? "",
  ]));
  const sum = (key: Parameters<typeof salaryTotal>[1]) => salaryTotal(salaries, key);
  salary.addRow([
    "Total", sum("days_worked"), sum("incomplete_days"), hours(sum("regular_minutes")), hours(sum("overtime_minutes")),
    sum("regular_pay"), sum("overtime_pay"), sum("total_pay"),
  ]).font = { bold: true };

  addSheet(book, "Daily attendance", [
    { header: "Officer", width: 30 }, { header: "Date", width: 13 }, { header: "Time In", width: 12 }, { header: "Time Out", width: 12 },
    { header: "Status", width: 18 }, { header: "Requests", width: 32 }, { header: "Late minutes", width: 14 },
    { header: "Regular hours", width: 15, numFmt: HOURS }, { header: "Overtime hours", width: 15, numFmt: HOURS },
    { header: "Pay", width: 15, numFmt: PESO }, { header: "Entry", width: 10 },
  ], days.map((day) => [
    safeText(day.full_name), day.work_date, day.time_in ? formatTime(day.time_in) : "", day.time_out ? formatTime(day.time_out) : "",
    dayStatus(day.day_status).label, day.requests.map(dayRequestLabel).join(", "), day.late_minutes,
    hours(day.regular_minutes), hours(day.overtime_minutes), Number(day.regular_pay) + Number(day.overtime_pay),
    day.record_id ? (day.is_manual ? "Manual" : "Photo") : "",
  ]));
  book.title = `Salary ${formatPeriod(periodStart)}`;
  return book.xlsx.writeBuffer();
}
