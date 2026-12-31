// Turns technical and database wording into plain English for users.
// A message that matches nothing here is already written for users.

const LOGIN = "Please log in again to continue.";
const PERMISSION = "You don't have permission to do this.";
const INCOMPLETE = "Some information is missing or not correct. Please check the form.";
const CONNECTION = "Can't connect. Please check your internet and try again.";
const BUSY = "The system is taking too long to respond. Please wait a moment and try again.";
const GENERIC = "Something went wrong. Please try again, or contact your administrator.";

/** Attendance wording: "Time Out" here is the end of a work day, not a slow connection. */
const WORK_TIME = /\bTime Out\b|\btimed out today\b|\bbefore you time out\b/;

const rules: [RegExp, string][] = [
  [/\bjwt\b|refresh token|session (expired|missing|not found)|not authenticated|PGRST301/i, LOGIN],
  [/access change actor does not match/i, LOGIN],
  [/row-level security|permission denied|\bnot authorized\b|\bno longer authorized\b/i, PERMISSION],
  [/duplicate key value|unique constraint/i, "This already exists. Please use a different name or number."],
  [/violates foreign key constraint/i, "This can't be removed because other records are using it."],
  [/violates (not-null|check) constraint|invalid input (syntax|value for)|value too long for|out of range for type/i, INCOMPLETE],
  [/(statement|lock) timeout/i, BUSY],
  [/failed to fetch|fetch failed|networkerror|network request failed|^(typeerror: )?load failed$|\btimed? ?out\b|ECONNRE|ENOTFOUND|AbortError/i, CONNECTION],
  [/does not belong to (this|your) organization|not found for this organization/i, "This record couldn't be found. Please refresh the page."],
  [/(file name|storage path|file extension|metadata).*(invalid|does not match|incomplete)|path is invalid/i, "The file couldn't be saved. Please choose it again."],
  [/(values|quantities|rows) are invalid|invalid (inventory )?input values/i, "Some values are not correct. Please check the form."],
  [/status(es| types?)\b.*not configured/i, "Production statuses aren't set up. Please contact your administrator."],
  [/no configured (roll|stock) dimensions/i, "This material has no size saved yet."],
  [/use the box maker transfer workflow/i, "Use Transfer to move the remaining work."],
  [/internal finance cannot create generic money/i, "Use payment checking, expense approval or commission payout for this."],
  [/manual money in is an external finance/i, "Only External Finance can add Money In this way."],
  [/only the controlled money in submission/i, "Please add this using the Money In form."],
  [/violates|relation "|column "|schema cache|PGRST\d+|syntax error|TypeError|ReferenceError|cannot read propert|is not a function|is not defined|unexpected token|(in|valid) JSON at|JSON\.parse|StorageApiError|AuthApiError|edge function|internal server error|status code \d|function \S+ does not exist|invalid api key/i, GENERIC],
];

const logged = new Set<string>();

export function friendlyMessage(message: string): string {
  if (WORK_TIME.test(message)) return message;
  const rule = rules.find(([pattern]) => pattern.test(message));
  if (!rule) return message;
  // The original stays available to whoever investigates the problem.
  if (!logged.has(message)) {
    logged.add(message);
    console.warn("Original error:", message);
  }
  const prefix = message.match(/^(.*?could(?: not|n't) [^:]{1,60}):\s/i)?.[1];
  return prefix ? `${prefix}. ${rule[1]}` : rule[1];
}

export function messageTitle(
  message: string,
  tone: "error" | "success" | "warning" | "info",
): string {
  if (tone === "error") return "Something went wrong";
  if (tone === "success") return "Done";
  if (tone === "warning") return "Please check";
  // Most callers pass no tone, so the wording decides the title.
  const text = friendlyMessage(message);
  if (/could not|couldn't|can't connect|failed|went wrong|don't have permission/i.test(text)) return "Something went wrong";
  if (/^(please|enter|select|add|upload|choose|complete|provide|attach|each|only)\b|\b(must|required|cannot|can't|first|before)\b/i.test(text)) return "Please check";
  if (/\b(saved|created|updated|deleted|added|sent|submitted|approved|archived|removed|recorded|uploaded|restored|rejected|returned|cancelled|completed|imported|exported|received|resubmitted)\b/i.test(text)) return "Done";
  return "Please check";
}
