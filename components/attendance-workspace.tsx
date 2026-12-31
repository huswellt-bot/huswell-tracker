"use client";

/* eslint-disable @next/next/no-img-element -- photos are private signed links and local previews */
import {
  Camera, Check, ChevronLeft, ChevronRight, Download, Eye, LoaderCircle, Pencil, RotateCcw, Settings2, Undo2, Wallet, X,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/loading-state";
import { LongText } from "@/components/ui/long-text";
import { RecordPage } from "@/components/ui/record-page";
import { ActionIcon, TableActions } from "@/components/ui/table-actions";
import { useMinuteClock } from "@/components/ui/use-minute-clock";
import {
  MAX_PHOTO_BYTES, PHOTO_SIZE, WEEKDAYS, addDays, clockState, dayNotes, dayPay, dayRequestLabel, dayStatus, dayTotals, formatDay, formatMinutes,
  formatPeriod, formatPeso, formatRange, formatTime, manilaDate, monthEnd, monthStart, periodEnd, periodStart, photoCrop, salaryTotal,
  shiftMonth, shiftPeriod, timeInputValue, weekStart, weekday,
  type AttendanceDay, type SalaryRow,
} from "@/lib/attendance";
import { createClient } from "@/lib/supabase/client";

const PHOTO_BUCKET = "attendance-photos";
/** Tells the circle and the open page that a time was recorded. */
const CHANGED = "attendance-changed";

type Today = { now: string; work_date: string; time_in: string | null; time_out: string | null };
type Notice = (message: string) => void;
type TimeClockAction = "in" | "out";
type DayChange = {
  id: string; old_time_in: string | null; old_time_out: string | null; new_time_in: string; new_time_out: string | null;
  reason: string; changed_by_name: string; created_at: string;
};
type PaySettings = { effective_from: string; hourly_rate: number; overtime_hourly_rate: number; grace_minutes: number };

const messageOf = (error: unknown, fallback: string) =>
  error && typeof error === "object" && "message" in error && error.message ? String(error.message) : fallback;

function Modal({ title, detail, close, busy = false, size = "max-w-sm", children }: {
  title: string; detail?: string; close: () => void; busy?: boolean; size?: "max-w-xs phone-landscape:max-w-lg" | "max-w-sm" | "max-w-lg"; children: ReactNode;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = busy ? () => {} : close;
  }, [busy, close]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") return closeRef.current();
      if (event.key !== "Tab" || !panelRef.current) return;
      const items = [...panelRef.current.querySelectorAll<HTMLElement>("button, input, textarea")].filter((item) => !item.matches(":disabled"));
      const edge = event.shiftKey ? items[0] : items.at(-1);
      const outside = !panelRef.current.contains(document.activeElement) || (event.shiftKey && document.activeElement === panelRef.current);
      if (outside || document.activeElement === edge) {
        event.preventDefault();
        (event.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKeyDown);
      opener?.focus?.({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-[var(--color-overlay)] p-4" role="presentation">
      <section
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`touch-fields w-full ${size} rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 outline-none`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[16px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
            {detail && <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">{detail}</p>}
          </div>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            aria-label={`Close ${title}`}
            className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-control)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {children}
      </section>
    </div>,
    document.body,
  );
}

function FormButtons({ busy, label, close }: { busy: boolean; label: string; close: () => void }) {
  return (
    <div className="mt-4 flex justify-end gap-2">
      <Button type="button" variant="outline" onClick={close} disabled={busy}><X size={14} aria-hidden="true" />Cancel</Button>
      <Button type="submit" disabled={busy}>
        {busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}
        {label}
      </Button>
    </div>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="mt-3 block text-[12px] font-medium text-[var(--color-text-primary)]">
    {label}<span className="ml-1 text-[var(--color-danger-text)]" aria-hidden="true">*</span>
    {children}
  </label>
);

/* ---------- The circle in the top bar ---------- */

// Green while timed in, red the rest of the time.
const CLOCK_STYLE = {
  out: { label: "Not timed in", color: "bg-[var(--color-danger)]" },
  working: { label: "Timed in", color: "bg-[var(--color-success)]" },
  done: { label: "Timed out", color: "bg-[var(--color-danger)]" },
  unknown: { label: "Time clock", color: "bg-[var(--color-border-strong)]" },
};

function useToday(organizationId: string) {
  const [today, setToday] = useState<Today | null>(null);
  const [error, setError] = useState<string | null>(null);
  // How far this device's clock is from the server's.
  const [offset, setOffset] = useState(0);
  const load = useCallback(async () => {
    const { data, error: failed } = await createClient().rpc("attendance_today", { p_organization_id: organizationId });
    if (failed || !data) {
      setError(messageOf(failed, "Your attendance could not load. Please try again."));
      return;
    }
    const next = data as Today;
    setOffset(Date.parse(next.now) - Date.now());
    setToday(next);
    setError(null);
  }, [organizationId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load());
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener(CHANGED, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(CHANGED, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);
  return { today, error, offset, load };
}

function CurrentTime({ offset }: { offset: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);
  const at = now + offset;
  return (
    <div className="mt-4 text-center">
      <p className="text-[28px] font-semibold tabular-nums text-[var(--color-text-primary)]">{formatTime(at, true)}</p>
      <p className="mt-0.5 text-[12px] text-[var(--color-text-secondary)]">{formatDay(manilaDate(at), true)}</p>
    </div>
  );
}

export function TimeClockButton({ organizationId, currentUserId, notice }: { organizationId: string; currentUserId: string | null; notice: Notice }) {
  const { today, error, offset, load } = useToday(organizationId);
  const [open, setOpen] = useState(false);
  const [camera, setCamera] = useState<TimeClockAction | null>(null);
  const now = useMinuteClock();
  // After midnight the circle starts again for the new day.
  const workDate = today?.work_date;
  const newDay = workDate !== undefined && manilaDate(now + offset) !== workDate;
  useEffect(() => {
    if (!newDay) return;
    const timer = window.setTimeout(() => void load());
    return () => window.clearTimeout(timer);
  }, [load, newDay]);
  const state = today ? clockState(today) : "unknown";
  const style = CLOCK_STYLE[state];
  const start = (action: TimeClockAction) => {
    setOpen(false);
    setCamera(action);
  };
  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); void load(); }}
        aria-label={`Time clock: ${style.label}`}
        title={style.label}
        className="relative grid size-6 shrink-0 place-items-center rounded-[50%]! transition-opacity before:absolute before:-inset-2.5 before:content-[''] hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
      >
        <span className={`size-3 rounded-[50%] ${style.color}`} aria-hidden="true" />
      </button>
      {open && (
        <Modal title="Time clock" close={() => setOpen(false)}>
          <CurrentTime offset={offset} />
          {today ? (
            <>
              <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-[var(--color-border)] pt-3 text-center text-[12px]">
                <div><dt className="text-[var(--color-text-secondary)]">Time In</dt><dd className="mt-0.5 font-medium text-[var(--color-text-primary)]">{formatTime(today.time_in)}</dd></div>
                <div><dt className="text-[var(--color-text-secondary)]">Time Out</dt><dd className="mt-0.5 font-medium text-[var(--color-text-primary)]">{formatTime(today.time_out)}</dd></div>
              </dl>
              {state === "done" ? (
                <p className="mt-4 text-center text-[13px] text-[var(--color-text-secondary)]">You are done for today.</p>
              ) : (
                <Button type="button" className="mt-4 w-full" onClick={() => start(state === "out" ? "in" : "out")}>
                  <Camera aria-hidden="true" />{state === "out" ? "Time In" : "Time Out"}
                </Button>
              )}
            </>
          ) : error ? (
            <div className="mt-4 text-center">
              <p role="alert" className="text-[13px] text-[var(--color-danger-text)]">Your attendance could not load.</p>
              <Button type="button" variant="outline" className="mt-3" onClick={() => void load()}><RotateCcw aria-hidden="true" />Try again</Button>
            </div>
          ) : <LoadingState variant="section" label="Loading your attendance..." />}
        </Modal>
      )}
      {camera && today && (
        <CameraDialog
          action={camera} today={today} offset={offset} load={load} organizationId={organizationId}
          currentUserId={currentUserId} close={() => setCamera(null)} notice={notice}
        />
      )}
    </>
  );
}

/* ---------- The camera ---------- */

const cameraMessage = (error: unknown) => {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "The camera is blocked. Allow the camera for this website in your browser settings, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found on this device. Please use a phone or a computer with a camera.";
  if (name === "NotReadableError") return "Another app is using the camera. Close it, then try again.";
  return "The camera could not open. Please try again.";
};

const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

function CameraDialog({ action, today, offset, load, organizationId, currentUserId, close, notice }: {
  action: TimeClockAction; today: Today; offset: number; load: () => Promise<void>; organizationId: string;
  currentUserId: string | null; close: () => void; notice: Notice;
}) {
  const label = action === "in" ? "Time In" : "Time Out";
  const videoRef = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const allowed = clockState(today) === (action === "in" ? "out" : "working");

  // The camera is on only while there is a photo to take.
  const cameraOn = allowed && !photo;
  useEffect(() => {
    if (!cameraOn) return;
    let stream: MediaStream | null = null;
    let active = true;
    const start = async () => {
      setReady(false);
      setCameraError(null);
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
        const opened = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 640 } }, audio: false,
        });
        if (!active) return opened.getTracks().forEach((track) => track.stop());
        stream = opened;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = opened;
        await video.play();
      } catch (error) {
        if (active) setCameraError(cameraMessage(error));
      }
    };
    const timer = window.setTimeout(() => void start());
    return () => {
      active = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [attempt, cameraOn]);
  const photoUrl = photo?.url;
  useEffect(() => () => {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
  }, [photoUrl]);

  const takePhoto = async () => {
    const video = videoRef.current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = PHOTO_SIZE;
    const crop = photoCrop(video.videoWidth, video.videoHeight);
    canvas.getContext("2d")?.drawImage(video, crop.x, crop.y, crop.size, crop.size, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
    for (const quality of [0.7, 0.5, 0.3]) {
      const blob = await toJpeg(canvas, quality);
      if (blob && blob.size <= MAX_PHOTO_BYTES) return setPhoto({ blob, url: URL.createObjectURL(blob) });
    }
    setCameraError("The photo could not be taken. Please try again.");
  };

  const submit = async () => {
    if (!photo || !currentUserId || saving) return;
    setSaving(true);
    const client = createClient();
    const path = `${organizationId}/${currentUserId}/${crypto.randomUUID()}.jpg`;
    try {
      const upload = await client.storage.from(PHOTO_BUCKET).upload(path, photo.blob, { contentType: "image/jpeg", upsert: false });
      if (upload.error) throw upload.error;
      const { data, error } = await client.rpc("attendance_clock", {
        p_organization_id: organizationId,
        p_action: action,
        p_photo_path: path,
      });
      let saved = data as Today | null;
      if (error) {
        // The answer can get lost on a weak connection after the time was saved.
        const { data: latest } = await client.rpc("attendance_today", { p_organization_id: organizationId });
        saved = latest as Today | null;
        if (!saved || clockState(saved) !== (action === "in" ? "working" : "done")) {
          await client.storage.from(PHOTO_BUCKET).remove([path]);
          throw error;
        }
      }
      if (!saved) throw new Error(`${label} could not be confirmed. Please check your attendance.`);
      window.dispatchEvent(new Event(CHANGED));
      notice(`${label} recorded at ${formatTime(action === "in" ? saved.time_in : saved.time_out)}.`);
      close();
    } catch (error) {
      notice(messageOf(error, `${label} could not be recorded. Please try again.`));
      setSaving(false);
      void load();
    }
  };

  const frame = "mt-4 phone-landscape:mt-2 aspect-square w-full phone-landscape:w-[max(150px,calc(100dvh-124px))] phone-landscape:col-start-1 phone-landscape:row-start-1 phone-landscape:row-span-2 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] object-cover";
  return (
    <Modal title={label} close={close} busy={saving} size="max-w-xs phone-landscape:max-w-lg">
      {/* Held sideways, the picture sits beside the time and the buttons, so nothing needs scrolling. */}
      <div className="phone-landscape:grid phone-landscape:grid-cols-[auto_1fr] phone-landscape:gap-x-4">
        <CurrentTime offset={offset} />
        {!allowed ? (
          <p className="py-8 text-center text-[13px] text-[var(--color-text-secondary)] phone-landscape:col-span-2">
            {!today.time_in ? "Time in first before you time out."
              : today.time_out ? `You already timed out today at ${formatTime(today.time_out)}.`
              : `You already timed in today at ${formatTime(today.time_in)}.`}
          </p>
        ) : photo ? (
          <>
            <img src={photo.url} alt="Your photo" className={frame} />
            <div className="mt-3 grid grid-cols-2 gap-2 phone-landscape:self-start">
              <Button type="button" variant="outline" onClick={() => setPhoto(null)} disabled={saving}><RotateCcw aria-hidden="true" />Retry</Button>
              <Button type="button" onClick={() => void submit()} disabled={saving || !currentUserId}>
                {saving ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}
                Submit
              </Button>
            </div>
          </>
        ) : cameraError ? (
          <div className="py-8 text-center">
            <p role="alert" className="text-[13px] text-[var(--color-danger-text)]">{cameraError}</p>
            <Button type="button" variant="outline" className="mt-3" onClick={() => setAttempt((count) => count + 1)}><RotateCcw aria-hidden="true" />Try again</Button>
          </div>
        ) : (
          <>
            <video ref={videoRef} muted playsInline onLoadedData={() => setReady(true)} aria-label="Camera preview" className={`${frame} -scale-x-100`} />
            <Button type="button" className="mt-3 w-full phone-landscape:self-start" onClick={() => void takePhoto()} disabled={!ready}>
              {ready ? <Camera aria-hidden="true" /> : <LoaderCircle className="animate-spin" aria-hidden="true" />}
              {ready ? "Take photo" : "Opening camera..."}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ---------- Days ---------- */

/** Loads again when a time, request or payment changes. */
function useAttendanceChanges(organizationId: string, load: () => Promise<void>) {
  useEffect(() => {
    let timer = window.setTimeout(() => void load());
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 300);
    };
    const client = createClient();
    const channel = client.channel(`attendance:${organizationId}:${crypto.randomUUID()}`);
    for (const table of ["attendance_records", "attendance_salary_payments", "employee_requests"])
      channel.on("postgres_changes", { event: "*", schema: "public", table }, refresh);
    channel.subscribe();
    window.addEventListener(CHANGED, refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(CHANGED, refresh);
      void client.removeChannel(channel);
    };
  }, [load, organizationId]);
}

const headRow = "border-b border-[var(--color-border)] text-[11px] uppercase tracking-[0.04em] text-[var(--color-text-tertiary)]";
const bodyRow = "border-b border-[var(--color-border)] last:border-0";

function DaysTable({ days, by, canManage, view, setTime }: {
  days: AttendanceDay[]; by: "date" | "officer"; canManage: boolean; view: (day: AttendanceDay) => void; setTime: (day: AttendanceDay) => void;
}) {
  const today = manilaDate(useMinuteClock());
  return (
    <div className="table-shell overflow-x-auto">
      <table className="app-table stack-table w-full min-w-[860px] text-left text-[12px]">
        <thead>
          <tr className={headRow}>
            <th className="px-4 py-3">{by === "date" ? "Date" : "Officer"}</th>
            <th className="px-4 py-3">Time In</th>
            <th className="px-4 py-3">Time Out</th>
            <th className="px-4 py-3">Status</th>
            <th className="px-4 py-3">Requests</th>
            <th className="px-4 py-3 text-right">Late</th>
            <th className="px-4 py-3 text-right">Regular</th>
            <th className="px-4 py-3 text-right">Overtime</th>
            <th className="px-4 py-3 text-right">Pay</th>
            <th className="px-4 py-3 text-center">Actions</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => {
            const canSet = canManage && !day.is_paid && day.work_date <= today;
            return (
              <tr key={`${day.user_id}-${day.work_date}`} className={bodyRow}>
                <td className="stack-title whitespace-nowrap px-4 py-3 font-medium text-[var(--color-text-primary)]">{by === "date" ? formatDay(day.work_date, true) : day.full_name}</td>
                <td data-label="Time In" className="whitespace-nowrap px-4 py-3">{formatTime(day.time_in)}</td>
                <td data-label="Time Out" className="whitespace-nowrap px-4 py-3">{formatTime(day.time_out)}</td>
                <td data-label="Status" className="px-4 py-3">
                  <DayBadges day={day} />
                </td>
                <td data-label="Requests" data-empty={day.requests.length ? undefined : true} className="px-4 py-3 text-[var(--color-text-secondary)]">
                  {day.requests.length ? day.requests.map((request) => <span key={request.id} className="block">{dayRequestLabel(request)}</span>) : "—"}
                </td>
                <td data-label="Late" data-empty={day.late_minutes ? undefined : true} className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{day.late_minutes ? formatMinutes(day.late_minutes) : "—"}</td>
                <td data-label="Regular" className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{day.record_id ? formatMinutes(day.regular_minutes) : "—"}</td>
                <td data-label="Overtime" data-empty={day.overtime_minutes ? undefined : true} className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{day.overtime_minutes ? formatMinutes(day.overtime_minutes) : "—"}</td>
                <td data-label="Pay" className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{formatPeso(dayPay(day))}</td>
                <td className="stack-actions px-4 py-3">
                  <TableActions>
                    {day.record_id && <ActionIcon label="View attendance" confirm={false} onClick={() => view(day)}><Eye size={15} aria-hidden="true" /></ActionIcon>}
                    {canSet && <ActionIcon label="Edit time" confirm={false} onClick={() => setTime(day)}><Pencil size={15} aria-hidden="true" /></ActionIcon>}
                  </TableActions>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const DayBadges = ({ day }: { day: AttendanceDay }) => {
  const status = dayStatus(day.day_status);
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Badge variant={status.tone}>{status.label}</Badge>
      {day.is_manual && <Badge variant="muted">Manual</Badge>}
    </span>
  );
};

const Total = ({ label, value }: { label: string; value: ReactNode }) => (
  <span className="whitespace-nowrap">{label} <b className="font-semibold tabular-nums text-[var(--color-text-primary)]">{value}</b></span>
);

function DayPhoto({ label, time, path, url }: { label: string; time: string | null; path: string | null; url?: string }) {
  return (
    <figure>
      <figcaption className="text-[12px] text-[var(--color-text-secondary)]">
        {label} <span className="font-medium text-[var(--color-text-primary)]">{formatTime(time)}</span>
      </figcaption>
      {path && url
        ? <img src={url} alt={`${label} photo`} className="mt-1.5 aspect-square w-full rounded-[var(--radius-card)] border border-[var(--color-border)] object-cover" />
        : <div className="mt-1.5 grid aspect-square w-full place-items-center rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[12px] text-[var(--color-text-tertiary)]">{path ? "Loading photo..." : "No photo"}</div>}
    </figure>
  );
}

function DayDialog({ day, close, edit }: { day: AttendanceDay; close: () => void; edit?: () => void }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [changes, setChanges] = useState<DayChange[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { record_id: recordId, time_in_photo_path: inPath, time_out_photo_path: outPath } = day;
  useEffect(() => {
    if (!recordId) return;
    let active = true;
    const load = async () => {
      const client = createClient();
      const paths = [inPath, outPath].filter((path): path is string => Boolean(path));
      const [photos, history] = await Promise.all([
        paths.length ? client.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 300) : { data: [], error: null },
        client.from("attendance_changes").select("*").eq("record_id", recordId).order("created_at"),
      ]);
      if (!active) return;
      setUrls(Object.fromEntries((photos.data ?? []).filter((photo) => photo.path && photo.signedUrl).map((photo) => [photo.path, photo.signedUrl])));
      setChanges((history.data ?? []) as DayChange[]);
      if (photos.error || history.error) setError("Some details could not load. Please close this and try again.");
    };
    void load();
    return () => {
      active = false;
    };
  }, [inPath, outPath, recordId]);
  return (
    <Modal title={day.full_name} detail={formatDay(day.work_date, true)} close={close} size="max-w-lg">
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--color-text-secondary)]">
        <DayBadges day={day} />
        {day.late_minutes > 0 && <Total label="Late" value={formatMinutes(day.late_minutes)} />}
        {day.record_id && <Total label="Regular" value={formatMinutes(day.regular_minutes)} />}
        {day.overtime_minutes > 0 && <Total label="Overtime" value={formatMinutes(day.overtime_minutes)} />}
        <Total label="Pay" value={formatPeso(dayPay(day))} />
      </div>
      {day.requests.length > 0 && <p className="mt-2 text-[12px] text-[var(--color-text-secondary)]">{day.requests.map(dayRequestLabel).join(", ")}</p>}
      <div className="mt-4 grid grid-cols-2 gap-3">
        <DayPhoto label="Time In" time={day.time_in} path={inPath} url={inPath ? urls[inPath] : undefined} />
        <DayPhoto label="Time Out" time={day.time_out} path={outPath} url={outPath ? urls[outPath] : undefined} />
      </div>
      {error && <p role="alert" className="mt-3 text-[12px] text-[var(--color-danger-text)]">{error}</p>}
      {changes.length > 0 && (
        <div className="mt-4 border-t border-[var(--color-border)] pt-3">
          <h3 className="text-[12px] font-semibold text-[var(--color-text-primary)]">Time changes</h3>
          <ol className="mt-2 max-h-44 space-y-2 overflow-y-auto text-[12px] text-[var(--color-text-secondary)]">
            {changes.map((change) => (
              <li key={change.id}>
                <span className="text-[var(--color-text-primary)]">
                  {change.old_time_in ? `${formatTime(change.old_time_in)} – ${formatTime(change.old_time_out)}` : "No record"} → {formatTime(change.new_time_in)} – {formatTime(change.new_time_out)}
                </span>
                <span className="block">{change.changed_by_name}, {formatDay(manilaDate(change.created_at))} {formatTime(change.created_at)}</span>
                <LongText text={change.reason} />
              </li>
            ))}
          </ol>
        </div>
      )}
      {edit && (
        <div className="mt-4 flex justify-end">
          <Button type="button" variant="outline" onClick={edit}><Pencil aria-hidden="true" />Edit time</Button>
        </div>
      )}
    </Modal>
  );
}

function SetTimeDialog({ day, organizationId, close, notice }: { day: AttendanceDay; organizationId: string; close: () => void; notice: Notice }) {
  const [timeIn, setTimeIn] = useState(timeInputValue(day.time_in));
  const [timeOut, setTimeOut] = useState(timeInputValue(day.time_out));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const { error } = await createClient().rpc("attendance_set_time", {
      p_organization_id: organizationId, p_user_id: day.user_id, p_work_date: day.work_date,
      p_time_in: timeIn, p_time_out: timeOut || null, p_reason: reason.trim(),
    });
    setSaving(false);
    if (error) return notice(error.message);
    window.dispatchEvent(new Event(CHANGED));
    close();
    notice("Attendance time saved.");
  };
  return (
    <Modal title="Edit time" detail={`${day.full_name}, ${formatDay(day.work_date, true)}`} close={close} busy={saving}>
      <form onSubmit={save}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Time In">
            <input type="time" className="input mt-1" value={timeIn} onChange={(event) => setTimeIn(event.target.value)} disabled={saving} required />
          </Field>
          <label className="mt-3 block text-[12px] font-medium text-[var(--color-text-primary)]">
            Time Out
            <input type="time" className="input mt-1" value={timeOut} onChange={(event) => setTimeOut(event.target.value)} disabled={saving} />
          </label>
        </div>
        <Field label="Reason">
          <textarea className="input mt-1 min-h-20 resize-y" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} disabled={saving} required placeholder="For example: forgot to time out." />
        </Field>
        <p className="mt-2 text-[11px] text-[var(--color-text-tertiary)]">The earlier times and photos stay in this day&apos;s history.</p>
        <FormButtons busy={saving} label="Save time" close={close} />
      </form>
    </Modal>
  );
}

function Stepper({ label, previous, next, nextDisabled = false, children }: {
  label: string; previous: () => void; next: () => void; nextDisabled?: boolean; children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Button type="button" variant="outline" size="icon" onClick={previous} aria-label={`Previous ${label}`}><ChevronLeft aria-hidden="true" /></Button>
      {children}
      <Button type="button" variant="outline" size="icon" onClick={next} disabled={nextDisabled} aria-label={`Next ${label}`}><ChevronRight aria-hidden="true" /></Button>
    </div>
  );
}

function PeriodStepper({ period, change }: { period: string; change: (period: string) => void }) {
  const current = periodStart(manilaDate(useMinuteClock()));
  return (
    <Stepper label="pay period" previous={() => change(shiftPeriod(period, -1))} next={() => change(shiftPeriod(period, 1))} nextDisabled={period >= current}>
      <span aria-live="polite" className="min-w-[150px] px-1 text-center text-[13px] font-medium text-[var(--color-text-primary)]">{formatPeriod(period)}</span>
    </Stepper>
  );
}

const Card = ({ title, detail, tools, summary, children }: { title: string; detail?: ReactNode; tools: ReactNode; summary?: ReactNode; children: ReactNode }) => (
  <section className="touch-fields overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)]">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border)] px-4 py-3">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
        {detail && <p className="mt-0.5 text-[12px] text-[var(--color-text-secondary)]">{detail}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{tools}</div>
      {summary && <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--color-text-secondary)]">{summary}</div>}
    </header>
    {children}
  </section>
);

function ListState({ error, loading, empty, retry, children }: { error: string | null; loading: boolean; empty: string | null; retry: () => void; children: ReactNode }) {
  if (error) return (
    <div className="px-4 py-10 text-center">
      <p role="alert" className="text-[13px] text-[var(--color-danger-text)]">{error}</p>
      <Button type="button" variant="outline" className="mt-3" onClick={retry}><RotateCcw aria-hidden="true" />Try again</Button>
    </div>
  );
  if (loading) return <LoadingState variant="section" label="Loading attendance..." />;
  if (empty) return <p className="px-4 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">{empty}</p>;
  return children;
}

/** Everyone's days for a null officer. Waits while the officer is undefined. */
function useDays(organizationId: string, start: string, end: string, userId: string | null | undefined) {
  const key = `${start}:${end}:${userId}`;
  const [result, setResult] = useState<{ key: string; days: AttendanceDay[]; error: string | null } | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    if (userId === undefined) return;
    const request = ++latest.current;
    const { data, error } = await createClient().rpc("attendance_days", {
      p_organization_id: organizationId, p_start: start, p_end: end, p_user_id: userId,
    });
    if (request !== latest.current) return;
    setResult({ key, days: (data ?? []) as AttendanceDay[], error: error ? "Attendance could not load. Please try again." : null });
  }, [end, key, organizationId, start, userId]);
  useAttendanceChanges(organizationId, load);
  const current = result?.key === key ? result : null;
  return { days: current?.days ?? [], error: current?.error ?? null, loading: !current, load };
}

/** The table of days with its two dialogs. */
function Days({ days, by, canManage, organizationId, notice }: {
  days: AttendanceDay[]; by: "date" | "officer"; canManage: boolean; organizationId: string; notice: Notice;
}) {
  const [viewed, setViewed] = useState<AttendanceDay | null>(null);
  const [edited, setEdited] = useState<AttendanceDay | null>(null);
  return (
    <>
      <DaysTable days={days} by={by} canManage={canManage} view={setViewed} setTime={setEdited} />
      {viewed && <DayDialog day={viewed} close={() => setViewed(null)} />}
      {edited && <SetTimeDialog day={edited} organizationId={organizationId} close={() => setEdited(null)} notice={notice} />}
    </>
  );
}

function TeamDay({ organizationId, date, setDate, viewSwitch, notice }: {
  organizationId: string; date: string; setDate: (date: string) => void; viewSwitch: ReactNode; notice: Notice;
}) {
  const { days, error, loading, load } = useDays(organizationId, date, date, null);
  const today = manilaDate(useMinuteClock());
  const timedIn = days.filter((day) => day.record_id).length;
  return (
    <Card
      title="Attendance"
      detail={loading || error ? formatDay(date, true) : `${formatDay(date, true)} · ${timedIn} of ${days.length} timed in`}
      tools={<>
        {viewSwitch}
        <Stepper label="day" previous={() => setDate(addDays(date, -1))} next={() => setDate(addDays(date, 1))} nextDisabled={date >= today}>
          <input type="date" aria-label="Attendance date" className="input mt-0 w-auto!" value={date} max={today} onChange={(event) => event.target.value && setDate(event.target.value)} />
        </Stepper>
      </>}
    >
      <ListState error={error} loading={loading} retry={() => void load()} empty={days.length ? null : "There are no Sales & Pricing Officers yet."}>
        <Days days={days} by="officer" canManage organizationId={organizationId} notice={notice} />
      </ListState>
    </Card>
  );
}

function useSalary(organizationId: string, period: string) {
  const [result, setResult] = useState<{ period: string; rows: SalaryRow[]; error: string | null } | null>(null);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    const { data, error } = await createClient().rpc("attendance_salary", { p_organization_id: organizationId, p_period_start: period });
    if (request !== latest.current) return;
    setResult({ period, rows: (data ?? []) as SalaryRow[], error: error ? "Salaries could not load. Please try again." : null });
  }, [organizationId, period]);
  useAttendanceChanges(organizationId, load);
  const current = result?.period === period ? result : null;
  return { rows: current?.rows ?? [], error: current?.error ?? null, loading: !current, load };
}

const PaidBadge = ({ row }: { row: SalaryRow }) =>
  row.payment_id
    ? <Badge variant="success">Paid {row.paid_on && formatDay(row.paid_on)}</Badge>
    : <Badge variant="warning">Unpaid</Badge>;

/* ---------- The calendar ---------- */

type AttendanceView = "month" | "week" | "day";
const VIEW_LABEL = { month: "Month", week: "Week", day: "Day" };

function ViewSwitch({ views, view, change }: { views: AttendanceView[]; view: AttendanceView; change: (view: AttendanceView) => void }) {
  return (
    <div role="group" aria-label="Attendance view" className="flex gap-0.5 rounded-[var(--radius-control)] border border-[var(--color-border)] p-0.5">
      {views.map((item) => (
        <Button key={item} type="button" size="sm" variant={item === view ? "default" : "ghost"} aria-pressed={item === view} onClick={() => change(item)}>
          {VIEW_LABEL[item]}
        </Button>
      ))}
    </div>
  );
}

/** Quiet statuses are plain text, so the days that matter stand out. */
const DayState = ({ day }: { day: AttendanceDay }) => {
  if (day.day_status === "upcoming") return null;
  if (day.day_status === "day_off" || day.day_status === "not_started")
    return <span className="text-[11px] text-[var(--color-text-tertiary)]">{dayStatus(day.day_status).label}</span>;
  return <Badge variant={dayStatus(day.day_status).tone}>{dayStatus(day.day_status).label}</Badge>;
};

const DayLine = ({ label, value }: { label: string; value: string }) => (
  <span className="flex flex-wrap justify-between gap-x-2 border-b border-[var(--color-border)] py-1">
    <span className="text-[var(--color-text-secondary)]">{label}</span><span className="whitespace-nowrap tabular-nums">{value}</span>
  </span>
);

/** One date: a box on a computer, a row on a phone. */
function CalendarDay({ day, detailed, today, open }: { day: AttendanceDay; detailed: boolean; today: string; open?: () => void }) {
  const notes = [...dayNotes(day), ...(day.is_manual ? ["Manual"] : [])];
  const isToday = day.work_date === today;
  const weekend = [0, 6].includes(weekday(day.work_date));
  const content = (
    <>
      <span className="flex min-h-6 flex-wrap items-center justify-between gap-1">
        <span className={`text-[12px] font-semibold ${detailed ? "lg:hidden" : ""} ${isToday ? "rounded-[var(--radius-control)] bg-[var(--color-accent)] px-1.5 py-0.5 text-white" : day.work_date > today || weekend ? "text-[var(--color-text-tertiary)]" : "text-[var(--color-text-primary)]"}`} aria-hidden="true">
          <span className="lg:hidden">{WEEKDAYS[weekday(day.work_date)]} </span>{Number(day.work_date.slice(8))}
        </span>
        <span className="sr-only">{formatDay(day.work_date, true)}{isToday ? ", today" : ""}</span>
        <DayState day={day} />
      </span>
      {day.record_id && (detailed ? (
        <span className="mt-1.5 block">
          <DayLine label="Time In" value={formatTime(day.time_in)} />
          <DayLine label="Time Out" value={formatTime(day.time_out)} />
          {day.late_minutes > 0 && <DayLine label="Late" value={formatMinutes(day.late_minutes)} />}
          <DayLine label="Regular" value={formatMinutes(day.regular_minutes)} />
          {day.overtime_minutes > 0 && <DayLine label="Overtime" value={formatMinutes(day.overtime_minutes)} />}
          <span className="mt-2 block text-right text-[13px] font-semibold tabular-nums">{formatPeso(dayPay(day))}</span>
        </span>
      ) : (
        <span className="mt-1.5 flex flex-wrap gap-x-1 tabular-nums">
          <span className="whitespace-nowrap">{formatTime(day.time_in)} –</span><span className="whitespace-nowrap">{day.time_out ? formatTime(day.time_out) : day.day_status === "working" ? "now" : "no Time Out"}</span>
        </span>
      ))}
      {notes.length > 0 && <span className="mt-1 block text-[11px] text-[var(--color-text-secondary)]">{notes.join(", ")}</span>}
    </>
  );
  // A phone list leaves out coming days that have nothing on them.
  const empty = day.day_status === "upcoming" && !notes.length;
  const box = `w-full p-2 text-left text-[12px] text-[var(--color-text-primary)] ${detailed ? "lg:min-h-56" : "lg:min-h-24"}`;
  return (
    <li className={`min-w-0 ${empty ? "hidden lg:flex" : "flex"} ${weekend ? "bg-[var(--color-surface-subtle)]" : "bg-[var(--color-surface)]"}`}>
      {open
        ? <button type="button" onClick={open} className={`${box} flex flex-col items-stretch justify-start rounded-none! hover:bg-[var(--color-accent-subtle)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-accent)]`}>{content}</button>
        : <div className={box}>{content}</div>}
    </li>
  );
}

function CalendarGrid({ days, detailed, canManage, organizationId, notice }: {
  days: AttendanceDay[]; detailed: boolean; canManage: boolean; organizationId: string; notice: Notice;
}) {
  const today = manilaDate(useMinuteClock());
  const [viewed, setViewed] = useState<AttendanceDay | null>(null);
  const [edited, setEdited] = useState<AttendanceDay | null>(null);
  const canSet = (day: AttendanceDay) => canManage && !day.is_paid && day.work_date <= today;
  const before = weekday(days[0].work_date);
  const after = 6 - weekday(days[days.length - 1].work_date);
  const blank = (key: string) => <li key={key} aria-hidden="true" className="hidden bg-[var(--color-surface-subtle)] lg:block" />;
  return (
    <>
      <div className="hidden grid-cols-7 bg-[#1F4E79] text-center text-[12px] font-semibold text-white lg:grid" aria-hidden="true">
        {WEEKDAYS.map((name, index) => (
          <span key={name} className="px-2 py-2.5">
            {name}{detailed && <span className={days[index].work_date === today ? "ml-1 rounded-[var(--radius-control)] bg-[var(--color-accent)] px-1.5 py-0.5" : "ml-1"}>{Number(days[index].work_date.slice(8))}</span>}
          </span>
        ))}
      </div>
      {/* The newest day is on top on a phone. */}
      <ol className="flex flex-col-reverse gap-px bg-[var(--color-border)] lg:grid lg:grid-cols-7">
        {Array.from({ length: before }, (_, index) => blank(`before-${index}`))}
        {days.map((day) => (
          <CalendarDay key={day.work_date} day={day} detailed={detailed} today={today} open={day.record_id || canSet(day) ? () => setViewed(day) : undefined} />
        ))}
        {Array.from({ length: after }, (_, index) => blank(`after-${index}`))}
      </ol>
      {viewed && (
        <DayDialog day={viewed} close={() => setViewed(null)} edit={canSet(viewed) ? () => { setEdited(viewed); setViewed(null); } : undefined} />
      )}
      {edited && <SetTimeDialog day={edited} organizationId={organizationId} close={() => setEdited(null)} notice={notice} />}
    </>
  );
}

/** One officer's month or week. Officers see their own; HR and the General Manager choose. */
function AttendanceCalendar({ organizationId, ownId, view, date, setDate, viewSwitch, notice }: {
  organizationId: string; ownId: string | null; view: "month" | "week"; date: string; setDate: (date: string) => void; viewSwitch: ReactNode; notice: Notice;
}) {
  const today = manilaDate(useMinuteClock());
  const month = monthStart(date);
  const periods = [useSalary(organizationId, month), useSalary(organizationId, addDays(month, 15))];
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  // Someone who left still shows in the months they worked.
  const officers = new Map(periods.flatMap((period) => period.rows).map((row) => [row.user_id, row.full_name]));
  if (picked) officers.set(picked.id, picked.name);
  const names = [...officers].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  const officer = picked ?? names[0];
  const userId = ownId ?? (picked || periods.every((period) => !period.loading) ? officer?.id : undefined);
  const [start, end] = view === "month" ? [month, monthEnd(date)] : [weekStart(date), addDays(weekStart(date), 6)];
  const { days, error: daysError, loading, load } = useDays(organizationId, start, end, userId);
  const error = daysError ?? periods.find((period) => period.error)?.error ?? null;
  const noOfficer = !ownId && !officer && periods.every((period) => !period.loading);

  const go = (next: string) => {
    // Stay on the same officer in the new month.
    if (!ownId && officer) setPicked(officer);
    setDate(view === "month" && monthStart(next) === monthStart(today) ? today : next);
  };
  const totals = dayTotals(days);
  const salaries = view === "month" ? periods.flatMap((period) => period.rows.filter((row) => row.user_id === userId)) : [];
  return (
    <Card
      title={ownId ? "My attendance" : "Attendance"}
      summary={!loading && !error && (
        <>
          <Total label="Days worked" value={totals.worked} />
          <Total label="Late" value={formatMinutes(totals.late)} />
          <Total label="Regular" value={formatMinutes(totals.regular)} />
          <Total label="Overtime" value={formatMinutes(totals.overtime)} />
          <Total label="Pay" value={formatPeso(totals.pay)} />
          {salaries.filter((row) => periodStart(row.period_end) <= today).map((row) => (
            <span key={row.period_end} className="flex items-center gap-1.5">
              <Total label={formatRange(periodStart(row.period_end), row.period_end)} value={formatPeso(row.total_pay)} /><PaidBadge row={row} />
            </span>
          ))}
        </>
      )}
      tools={<>
        {viewSwitch}
        {!ownId && names.length > 0 && (
          <select
            aria-label="Officer" className="input mt-0 w-auto! max-w-52" value={officer?.id}
            onChange={(event) => setPicked(names.find((item) => item.id === event.target.value) ?? null)}
          >
            {names.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        )}
        <Stepper
          label={view}
          previous={() => go(view === "month" ? shiftMonth(date, -1) : addDays(date, -7))}
          next={() => go(view === "month" ? shiftMonth(date, 1) : addDays(date, 7))}
        >
          {view === "month"
            ? <input type="month" aria-label="Attendance month" className="input mt-0 w-auto!" value={date.slice(0, 7)} onChange={(event) => /^2\d{3}-\d\d$/.test(event.target.value) && go(`${event.target.value}-01`)} />
            : <span aria-live="polite" className="min-w-[150px] px-1 text-center text-[13px] font-medium text-[var(--color-text-primary)]">{formatRange(start, end)}</span>}
        </Stepper>
      </>}
    >
      <ListState
        error={error} loading={loading && !noOfficer} retry={() => { void load(); periods.forEach((period) => void period.load()); }}
        empty={noOfficer ? "There are no Sales & Pricing Officers yet." : days.length ? null : "No attendance for these dates."}
      >
        <CalendarGrid days={days} detailed={view === "week"} canManage={!ownId} organizationId={organizationId} notice={notice} />
      </ListState>
    </Card>
  );
}

export function AttendanceWorkspace({ organizationId, role, currentUserId, notice }: {
  organizationId: string; role: string; currentUserId: string | null; notice: Notice;
}) {
  const isOfficer = role === "sales_pricing_officer";
  const [view, setView] = useState<AttendanceView>(isOfficer ? "month" : "day");
  // The views share the date, so switching stays on the same days.
  const [date, setDate] = useState(() => manilaDate(Date.now()));
  if (isOfficer && !currentUserId) return <LoadingState variant="section" label="Loading attendance..." />;
  const change = (next: AttendanceView) => {
    const today = manilaDate(Date.now());
    // The day list has no coming days.
    if (next === "day" && date > today) setDate(today);
    setView(next);
  };
  const viewSwitch = <ViewSwitch views={isOfficer ? ["month", "week"] : ["month", "week", "day"]} view={view} change={change} />;
  if (view === "day") return <TeamDay organizationId={organizationId} date={date} setDate={setDate} viewSwitch={viewSwitch} notice={notice} />;
  return (
    <AttendanceCalendar
      organizationId={organizationId} ownId={isOfficer ? currentUserId : null} view={view} date={date} setDate={setDate}
      viewSwitch={viewSwitch} notice={notice}
    />
  );
}

/* ---------- Salary ---------- */

function MarkPaidDialog({ row, period, organizationId, close, notice }: { row: SalaryRow; period: string; organizationId: string; close: () => void; notice: Notice }) {
  const today = manilaDate(useMinuteClock());
  const [paidOn, setPaidOn] = useState(today);
  const [saving, setSaving] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const { error } = await createClient().rpc("attendance_mark_paid", {
      p_organization_id: organizationId, p_user_id: row.user_id, p_period_start: period, p_paid_on: paidOn, p_expected_total: row.total_pay,
    });
    setSaving(false);
    window.dispatchEvent(new Event(CHANGED));
    close();
    notice(error ? error.message : `Salary recorded as paid for ${row.full_name}.`);
  };
  return (
    <Modal title="Mark as paid" detail={`${row.full_name}, ${formatPeriod(period)}`} close={close} busy={saving}>
      <form onSubmit={save}>
        <p className="mt-4 text-[22px] font-semibold tabular-nums text-[var(--color-text-primary)]">{formatPeso(row.total_pay)}</p>
        {row.incomplete_days > 0 && (
          <p className="mt-2 rounded-[var(--radius-control)] border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2 text-[12px] text-[var(--color-warning-text)]">
            {row.incomplete_days} {row.incomplete_days === 1 ? "day has" : "days have"} no Time Out and will not be paid.
          </p>
        )}
        <Field label="Date the salary was given">
          <input type="date" className="input mt-1" value={paidOn} min={period} max={today} onChange={(event) => setPaidOn(event.target.value)} disabled={saving} required />
        </Field>
        <p className="mt-2 text-[11px] text-[var(--color-text-tertiary)]">This locks the attendance of this period. You can reopen it with a reason.</p>
        <FormButtons busy={saving} label="Mark as paid" close={close} />
      </form>
    </Modal>
  );
}

function ReopenDialog({ row, period, close, notice }: { row: SalaryRow; period: string; close: () => void; notice: Notice }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const { error } = await createClient().rpc("attendance_reopen_salary", { p_payment_id: row.payment_id, p_reason: reason.trim() });
    setSaving(false);
    if (error) return notice(error.message);
    window.dispatchEvent(new Event(CHANGED));
    close();
    notice("Salary updated. It is unpaid again and its days can be changed.");
  };
  return (
    <Modal title="Reopen salary" detail={`${row.full_name}, ${formatPeriod(period)}`} close={close} busy={saving}>
      <form onSubmit={save}>
        <Field label="Reason">
          <textarea className="input mt-1 min-h-20 resize-y" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} disabled={saving} required />
        </Field>
        <FormButtons busy={saving} label="Reopen salary" close={close} />
      </form>
    </Modal>
  );
}

function PaySettingsDialog({ organizationId, close, notice }: { organizationId: string; close: () => void; notice: Notice }) {
  const [history, setHistory] = useState<PaySettings[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ from: "", hourly: "", overtime: "", grace: "" });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void createClient().from("attendance_settings").select("effective_from, hourly_rate, overtime_hourly_rate, grace_minutes")
      .eq("organization_id", organizationId).order("effective_from", { ascending: false })
      .then(({ data, error: failed }) => {
        if (!active) return;
        if (failed) return setError("Pay settings could not load. Please close this and try again.");
        const rows = (data ?? []) as PaySettings[];
        const today = manilaDate(Date.now());
        const current = rows.find((row) => row.effective_from <= today) ?? rows.at(-1);
        setHistory(rows);
        setForm({
          from: today, hourly: String(current?.hourly_rate ?? 90), overtime: String(current?.overtime_hourly_rate ?? 90), grace: String(current?.grace_minutes ?? 0),
        });
      });
    return () => {
      active = false;
    };
  }, [organizationId]);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const { error: failed } = await createClient().rpc("attendance_save_settings", {
      p_organization_id: organizationId, p_effective_from: form.from, p_hourly_rate: Number(form.hourly),
      p_overtime_hourly_rate: Number(form.overtime), p_grace_minutes: Number(form.grace),
    });
    setSaving(false);
    if (failed) return notice(failed.message);
    window.dispatchEvent(new Event(CHANGED));
    close();
    notice("Pay settings saved.");
  };
  const perMinute = (hourly: string) => `${formatPeso(Number(hourly) / 60)} per minute`;
  const hint = "mt-1 block text-[11px] font-normal text-[var(--color-text-tertiary)]";
  return (
    <Modal title="Pay settings" detail="For all Sales & Pricing Officers." close={close} busy={saving} size="max-w-lg">
      {error ? <p role="alert" className="py-8 text-center text-[13px] text-[var(--color-danger-text)]">{error}</p>
        : !history ? <LoadingState variant="section" label="Loading pay settings..." /> : (
        <form onSubmit={save}>
          <div className="grid gap-x-3 sm:grid-cols-2">
            <Field label="Hourly rate (₱)">
              <input type="number" className="input mt-1" min="1" max="100000" step="0.01" value={form.hourly} onChange={(event) => setForm({ ...form, hourly: event.target.value })} disabled={saving} required />
              <span className={hint}>{perMinute(form.hourly)}</span>
            </Field>
            <Field label="Overtime hourly rate (₱)">
              <input type="number" className="input mt-1" min="1" max="100000" step="0.01" value={form.overtime} onChange={(event) => setForm({ ...form, overtime: event.target.value })} disabled={saving} required />
              <span className={hint}>{perMinute(form.overtime)}</span>
            </Field>
            <Field label="Late grace period (minutes)">
              <input type="number" className="input mt-1" min="0" max="120" step="1" value={form.grace} onChange={(event) => setForm({ ...form, grace: event.target.value })} disabled={saving} required />
              <span className={hint}>After this, lateness counts from 8:00 AM.</span>
            </Field>
            <Field label="Starts on">
              <input type="date" className="input mt-1" value={form.from} onChange={(event) => setForm({ ...form, from: event.target.value })} disabled={saving} required />
              <span className={hint}>Pay before this date stays the same.</span>
            </Field>
          </div>
          {history.length > 0 && (
            <div className="mt-4 border-t border-[var(--color-border)] pt-3 text-[12px] text-[var(--color-text-secondary)]">
              <h3 className="font-semibold text-[var(--color-text-primary)]">Saved settings</h3>
              <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto">
                {history.map((row) => (
                  <li key={row.effective_from}>
                    From {formatDay(row.effective_from)}: {formatPeso(row.hourly_rate)} per hour, overtime {formatPeso(row.overtime_hourly_rate)}, grace {row.grace_minutes} min
                  </li>
                ))}
              </ul>
            </div>
          )}
          <FormButtons busy={saving} label="Save settings" close={close} />
        </form>
      )}
    </Modal>
  );
}

function OfficerDays({ row, period, organizationId, back, notice }: { row: SalaryRow; period: string; organizationId: string; back: () => void; notice: Notice }) {
  const { days, error, loading, load } = useDays(organizationId, period, periodEnd(period), row.user_id);
  return (
    <RecordPage backLabel="Salary" onBack={back}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-4 py-3">
        <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{row.full_name}</h2>
        <span className="flex items-center gap-2 text-[12px] text-[var(--color-text-secondary)]">
          {formatPeriod(period)} · <b className="font-semibold text-[var(--color-text-primary)]">{formatPeso(row.total_pay)}</b> <PaidBadge row={row} />
        </span>
      </header>
      <ListState error={error} loading={loading} retry={() => void load()} empty={days.length ? null : "No attendance for this period."}>
        <Days days={days} by="date" canManage organizationId={organizationId} notice={notice} />
      </ListState>
    </RecordPage>
  );
}

export function SalaryWorkspace({ organizationId, notice }: { organizationId: string; notice: Notice }) {
  const [period, setPeriod] = useState(() => periodStart(manilaDate(Date.now())));
  const { rows, error, loading, load } = useSalary(organizationId, period);
  const [dialog, setDialog] = useState<{ kind: "pay" | "reopen"; row: SalaryRow } | { kind: "settings" } | null>(null);
  const [officerId, setOfficerId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const officer = rows.find((row) => row.user_id === officerId);
  const ended = manilaDate(useMinuteClock()) >= periodEnd(period);

  const exportExcel = async () => {
    setExporting(true);
    try {
      const { data, error: failed } = await createClient().rpc("attendance_days", {
        p_organization_id: organizationId, p_start: period, p_end: periodEnd(period),
      });
      if (failed) throw failed;
      const { buildSalaryWorkbook } = await import("@/lib/salary-export");
      const days = (data as AttendanceDay[]).toSorted((a, b) => a.full_name.localeCompare(b.full_name) || a.work_date.localeCompare(b.work_date));
      const file = await buildSalaryWorkbook(period, rows, days);
      const url = URL.createObjectURL(new Blob([file], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `salary-${period}-to-${periodEnd(period)}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      notice("The Excel file could not be created. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  if (officer) return <OfficerDays row={officer} period={period} organizationId={organizationId} back={() => setOfficerId(null)} notice={notice} />;
  const number = "whitespace-nowrap px-4 py-3 text-right tabular-nums";
  return (
    <>
      <Card
        title="Salary"
        tools={(
          <>
            <PeriodStepper period={period} change={setPeriod} />
            <Button type="button" variant="outline" onClick={() => setDialog({ kind: "settings" })}><Settings2 aria-hidden="true" />Pay settings</Button>
            <Button type="button" variant="outline" onClick={() => void exportExcel()} disabled={exporting || loading || !rows.length}>
              {exporting ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}Export Excel
            </Button>
          </>
        )}
      >
        <ListState error={error} loading={loading} retry={() => void load()} empty={rows.length ? null : "There are no Sales & Pricing Officers yet."}>
          <div className="table-shell overflow-x-auto">
            <table className="app-table stack-table w-full min-w-[900px] text-left text-[12px]">
              <thead>
                <tr className={headRow}>
                  <th className="px-4 py-3">Officer</th>
                  <th className="px-4 py-3 text-right">Days worked</th>
                  <th className="px-4 py-3 text-right">Regular</th>
                  <th className="px-4 py-3 text-right">Overtime</th>
                  <th className="px-4 py-3 text-right">Regular pay</th>
                  <th className="px-4 py-3 text-right">Overtime pay</th>
                  <th className="px-4 py-3 text-right">Total salary</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.user_id} className={bodyRow}>
                    <td className="stack-title px-4 py-3 font-medium text-[var(--color-text-primary)]">{row.full_name}</td>
                    <td data-label="Days worked" className={number}>{row.days_worked}</td>
                    <td data-label="Regular" className={number}>{formatMinutes(row.regular_minutes)}</td>
                    <td data-label="Overtime" className={number}>{formatMinutes(row.overtime_minutes)}</td>
                    <td data-label="Regular pay" className={number}>{formatPeso(row.regular_pay)}</td>
                    <td data-label="Overtime pay" className={number}>{formatPeso(row.overtime_pay)}</td>
                    <td data-label="Total salary" className={`${number} font-semibold text-[var(--color-text-primary)]`}>{formatPeso(row.total_pay)}</td>
                    <td data-label="Status" className="px-4 py-3">
                      <span className="flex flex-wrap items-center gap-1">
                        <PaidBadge row={row} />
                        {row.incomplete_days > 0 && <Badge variant="warning">{row.incomplete_days} incomplete</Badge>}
                      </span>
                    </td>
                    <td className="stack-actions px-4 py-3">
                      <TableActions>
                        <ActionIcon label="View days" confirm={false} onClick={() => setOfficerId(row.user_id)}><Eye size={15} aria-hidden="true" /></ActionIcon>
                        {!row.payment_id && ended && Number(row.total_pay) > 0 && (
                          <ActionIcon label="Mark as paid" confirm={false} onClick={() => setDialog({ kind: "pay", row })}><Wallet size={15} aria-hidden="true" /></ActionIcon>
                        )}
                        {row.payment_id && (
                          <ActionIcon label="Reopen salary" tone="amber" confirm={false} onClick={() => setDialog({ kind: "reopen", row })}><Undo2 size={15} aria-hidden="true" /></ActionIcon>
                        )}
                      </TableActions>
                    </td>
                  </tr>
                ))}
                <tr className="font-semibold text-[var(--color-text-primary)]">
                  <td className="stack-title stack-wide px-4 py-3">Total</td>
                  <td data-label="Days worked" className={number}>{salaryTotal(rows, "days_worked")}</td>
                  <td data-label="Regular" className={number}>{formatMinutes(salaryTotal(rows, "regular_minutes"))}</td>
                  <td data-label="Overtime" className={number}>{formatMinutes(salaryTotal(rows, "overtime_minutes"))}</td>
                  <td data-label="Regular pay" className={number}>{formatPeso(salaryTotal(rows, "regular_pay"))}</td>
                  <td data-label="Overtime pay" className={number}>{formatPeso(salaryTotal(rows, "overtime_pay"))}</td>
                  <td data-label="Total salary" className={number}>{formatPeso(salaryTotal(rows, "total_pay"))}</td>
                  <td data-empty className="px-4 py-3" colSpan={2} />
                </tr>
              </tbody>
            </table>
          </div>
        </ListState>
      </Card>
      {dialog?.kind === "settings" && <PaySettingsDialog organizationId={organizationId} close={() => setDialog(null)} notice={notice} />}
      {dialog?.kind === "pay" && <MarkPaidDialog row={dialog.row} period={period} organizationId={organizationId} close={() => setDialog(null)} notice={notice} />}
      {dialog?.kind === "reopen" && <ReopenDialog row={dialog.row} period={period} close={() => setDialog(null)} notice={notice} />}
    </>
  );
}
