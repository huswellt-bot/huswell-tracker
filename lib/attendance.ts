// Dates, names and wording for Attendance and Salary. Pay itself is calculated
// in the database (private.attendance_pay), so it is never worked out here.

export type DayStatus =
  | "working" | "incomplete" | "late" | "present" | "leave" | "absence" | "holiday"
  | "day_off" | "upcoming" | "not_started" | "not_in" | "absent";

export type DayRequest = {
  id: string;
  request_no: string;
  type: string;
  leave_type: string | null;
  status: "approved" | "pending";
  overtime_minutes: number | null;
};

export type AttendanceDay = {
  user_id: string;
  full_name: string;
  work_date: string;
  record_id: string | null;
  time_in: string | null;
  time_out: string | null;
  time_in_photo_path: string | null;
  time_out_photo_path: string | null;
  is_manual: boolean;
  day_status: DayStatus;
  requests: DayRequest[];
  late_minutes: number;
  regular_minutes: number;
  overtime_minutes: number;
  regular_pay: number;
  overtime_pay: number;
  is_paid: boolean;
};

export type SalaryRow = {
  user_id: string;
  full_name: string;
  period_end: string;
  days_worked: number;
  incomplete_days: number;
  late_minutes: number;
  regular_minutes: number;
  overtime_minutes: number;
  regular_pay: number;
  overtime_pay: number;
  total_pay: number;
  payment_id: string | null;
  paid_on: string | null;
  paid_by_name: string | null;
};

type SalaryTotalKey = "days_worked" | "incomplete_days" | "regular_minutes" | "overtime_minutes" | "regular_pay" | "overtime_pay" | "total_pay";

/** Adds one column of the salary list. Rounded to centavos, so decimals do not drift. */
export const salaryTotal = (rows: SalaryRow[], key: SalaryTotalKey) =>
  Math.round(rows.reduce((sum, row) => sum + Number(row[key]), 0) * 100) / 100;

const TIME_ZONE = "Asia/Manila";
const pad = (value: number) => String(value).padStart(2, "0");
/** Calendar days are handled in UTC, so the computer's own time zone never moves them. */
const utc = (date: string) => new Date(`${date}T00:00:00Z`);

export const manilaDate = (at: Date | number | string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date(at));

export const addDays = (date: string, days: number) => {
  const next = utc(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
};

/** Pay periods are 1 to 15, and 16 to the end of the month. */
export const periodStart = (date: string) => `${date.slice(0, 8)}${Number(date.slice(8)) <= 15 ? "01" : "16"}`;

export const periodEnd = (start: string) => {
  if (start.endsWith("-01")) return `${start.slice(0, 8)}15`;
  const [year, month] = start.split("-").map(Number);
  return `${start.slice(0, 8)}${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
};

export const shiftPeriod = (start: string, by: 1 | -1) =>
  by === 1 ? addDays(periodEnd(start), 1) : periodStart(addDays(start, -1));

export const formatDay = (date: string, weekday = false) =>
  new Intl.DateTimeFormat("en-PH", {
    timeZone: "UTC", month: "short", day: "numeric", year: "numeric", ...(weekday ? { weekday: "short" } : {}),
  }).format(utc(date));

export const formatRange = (start: string, end: string) => {
  if (start.slice(0, 7) !== end.slice(0, 7)) return `${formatDay(start)} – ${formatDay(end)}`;
  const month = new Intl.DateTimeFormat("en-PH", { timeZone: "UTC", month: "long" }).format(utc(start));
  return `${month} ${Number(start.slice(8))}–${Number(end.slice(8))}, ${start.slice(0, 4)}`;
};

export const formatPeriod = (start: string) => formatRange(start, periodEnd(start));

/* The calendar */

export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** 0 is Sunday. */
export const weekday = (date: string) => utc(date).getUTCDay();
export const weekStart = (date: string) => addDays(date, -weekday(date));
export const monthStart = (date: string) => `${date.slice(0, 8)}01`;
export const monthEnd = (date: string) => periodEnd(`${date.slice(0, 8)}16`);
/** The first day of the month before or after. */
export const shiftMonth = (date: string, by: 1 | -1) => by === 1 ? addDays(monthEnd(date), 1) : monthStart(addDays(monthStart(date), -1));

export const formatTime = (at: string | number | null, seconds = false) =>
  at === null
    ? "—"
    : new Intl.DateTimeFormat("en-US", {
        timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}),
      }).format(new Date(at));

/** For a time field: "08:05". */
export const timeInputValue = (at: string | null) =>
  at === null
    ? ""
    : new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit" }).format(new Date(at));

export const formatMinutes = (minutes: number) => {
  if (!minutes) return "0h";
  const hours = Math.floor(minutes / 60);
  return [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`].filter(Boolean).join(" ");
};

export const formatPeso = (amount: number) =>
  new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(Number(amount) || 0);

const STATUS: Record<DayStatus, { label: string; tone: "default" | "success" | "warning" | "muted" }> = {
  working: { label: "Working", tone: "success" },
  present: { label: "Present", tone: "success" },
  late: { label: "Late", tone: "warning" },
  incomplete: { label: "Incomplete", tone: "warning" },
  absent: { label: "Absent", tone: "warning" },
  absence: { label: "Approved absence", tone: "muted" },
  leave: { label: "On leave", tone: "muted" },
  holiday: { label: "Holiday", tone: "muted" },
  day_off: { label: "Day off", tone: "muted" },
  not_in: { label: "Not timed in", tone: "muted" },
  upcoming: { label: "Upcoming", tone: "muted" },
  not_started: { label: "No record", tone: "muted" },
};
export const dayStatus = (status: DayStatus) => STATUS[status] ?? STATUS.not_started;

const REQUEST_TYPES: Record<string, string> = {
  work_from_home: "Work From Home",
  leave_of_absence: "Leave of Absence",
  absence: "Absence",
  holiday: "Holiday",
  overtime: "Overtime",
};
export const requestTypeLabel = (type: unknown) => REQUEST_TYPES[String(type)] ?? "Letter Request";

export const dayRequestLabel = (request: DayRequest) =>
  `${requestTypeLabel(request.type)}${request.overtime_minutes ? ` ${formatMinutes(request.overtime_minutes)}` : ""}${request.status === "pending" ? " (pending)" : ""}`;

/** The dot is green only while "working". */
export const clockState = (today: { time_in: string | null; time_out: string | null }) =>
  !today.time_in ? "out" : today.time_out ? "done" : "working";

export const PHOTO_SIZE = 320;
export const MAX_PHOTO_BYTES = 50 * 1024;

/** The middle square of the camera picture. */
export const photoCrop = (width: number, height: number) => {
  const size = Math.min(width, height);
  return { x: Math.round((width - size) / 2), y: Math.round((height - size) / 2), size };
};

/** What the days on the calendar add up to. */
export const dayTotals = (days: AttendanceDay[]) => {
  const sum = (value: (day: AttendanceDay) => number) => days.reduce((total, day) => total + value(day), 0);
  return {
    worked: days.filter((day) => day.record_id).length,
    late: sum((day) => day.late_minutes),
    regular: sum((day) => day.regular_minutes),
    overtime: sum((day) => day.overtime_minutes),
    pay: Math.round(sum(dayPay) * 100) / 100,
  };
};

export const dayPay = (day: AttendanceDay) => Number(day.regular_pay) + Number(day.overtime_pay);

const STATUS_REQUEST: Partial<Record<DayStatus, string>> = { leave: "leave_of_absence", absence: "absence", holiday: "holiday" };

/** The requests of a day, without the one its status already names. */
export const dayNotes = (day: AttendanceDay) =>
  day.requests.filter((request) => request.status === "pending" || request.type !== STATUS_REQUEST[day.day_status]).map(dayRequestLabel);
