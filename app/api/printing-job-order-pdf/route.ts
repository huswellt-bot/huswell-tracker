import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import {
  isAllowedSignatureUrl,
  renderPrintingBreakdownHtml,
  renderPrintingJobOrderHtml,
  type PrintingFinalPrice,
  type PrintingPriceBreakdown,
} from "@/lib/printing-job-order-pdf";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PDF_RENDER_TIMEOUT_MS = 45_000;
const defaultPdfProfileRoot = process.platform === "win32" ? "D:\\Temp\\agent-scratch" : "/tmp";
const PDF_BROWSER_PROFILE_ROOT = join(
  process.env.PDF_BROWSER_PROFILE_DIR ?? defaultPdfProfileRoot,
  "huswell-pdf-renderer",
);

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function createPdf(html: string) {
  await mkdir(PDF_BROWSER_PROFILE_ROOT, { recursive: true });
  const profileDir = await mkdtemp(join(PDF_BROWSER_PROFILE_ROOT, "edge-"));
  const htmlPath = join(profileDir, "printing-job-order.html");
  const pdfPath = join(profileDir, "printing-job-order.pdf");
  try {
    await writeFile(htmlPath, html);
    const edge =
      process.env.PDF_RENDERER_EXECUTABLE ??
      (process.platform === "win32"
        ? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
        : "microsoft-edge");
    const child = spawn(
      /* turbopackIgnore: true */ edge,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-pdf-header-footer",
        `--user-data-dir=${join(profileDir, "profile")}`,
        `--print-to-pdf=${pdfPath}`,
        `file:///${htmlPath.replace(/\\/g, "/")}`,
      ],
      { windowsHide: true },
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("PDF rendering timed out. Please try again."));
      }, PDF_RENDER_TIMEOUT_MS);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error("PDF renderer exited before creating the document."));
      });
    });
    return await readFile(pdfPath);
  } finally {
    await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const IMAGE_FETCH_TIMEOUT_MS = 8_000;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const imageTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

const toDataUri = (bytes: Uint8Array, type: string) =>
  `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;

async function logoDataUri() {
  try {
    const logo = await readFile(
      join(/* turbopackIgnore: true */ process.cwd(), "public", "huswell-quotation-logo.png"),
    );
    return toDataUri(logo, "image/png");
  } catch {
    return null;
  }
}

// A missing or unreachable signature never blocks the PDF: the name still prints.
async function signatureDataUri(url: unknown) {
  if (!isAllowedSignatureUrl(url, process.env.NEXT_PUBLIC_SUPABASE_URL)) return null;
  try {
    const response = await fetch(url as string, {
      signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
      redirect: "error",
      cache: "no-store",
    });
    const type = response.headers.get("content-type")?.split(";")[0].trim() ?? "";
    if (!response.ok || !imageTypes.has(type)) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE_BYTES
      ? toDataUri(bytes, type)
      : null;
  } catch {
    return null;
  }
}

const safeFileName = (input: string) => {
  const normalized = input.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "");
  return normalized || "Printing-Job-Order";
};

// job-order: the unpriced form. price: final prices only. breakdown: GM only.
const documents = new Set(["job-order", "price", "breakdown"]);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const requestId = params.get("requestId")?.trim() ?? "";
  const document = params.get("document")?.trim() || "job-order";
  if (!documents.has(document)) {
    return Response.json({ error: "Choose a valid document." }, { status: 400 });
  }
  if (!uuidPattern.test(requestId)) {
    return Response.json({ error: "A valid Job Order reference is required." }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return Response.json({ error: "Sign in to generate this PDF." }, { status: 401 });
  }

  const { data: jobOrder, error: jobOrderError } = await supabase
    .from("printing_job_requests")
    .select(
      "job_order_no,receipt_no,requester_name,client_name,company_name,contact_number,delivery_address,product_rows,form_schema_snapshot,notes,status,created_at,submitted_at,reviewed_at,operated_by_name,prepared_by_signature_url,operated_by_signature_url",
    )
    .eq("id", requestId)
    .maybeSingle();

  if (jobOrderError || !jobOrder) {
    return Response.json({ error: "You do not have access to this Job Order." }, { status: 403 });
  }
  if (jobOrder.status !== "approved") {
    return Response.json(
      { error: "Only approved Job Orders can be printed." },
      { status: 409 },
    );
  }

  let price: PrintingFinalPrice | null = null;
  let breakdown: PrintingPriceBreakdown | null = null;
  if (document !== "job-order") {
    // The database decides what this user may see; markups come back for the GM only.
    const { data: costing, error: costingError } = await supabase.rpc("get_printing_costing", {
      p_request_id: requestId,
    });
    if (costingError) {
      return Response.json({ error: "You do not have access to this price." }, { status: 403 });
    }
    if (document === "breakdown" && costing?.access !== "gm") {
      return Response.json(
        { error: "Only the General Manager can open the breakdown." },
        { status: 403 },
      );
    }
    if (!costing?.final) {
      return Response.json(
        { error: "The price is not approved yet." },
        { status: 409 },
      );
    }
    price = costing.final as PrintingFinalPrice;
    if (document === "breakdown") breakdown = costing.breakdown as PrintingPriceBreakdown;
  }

  try {
    const [logoSrc, preparedBySignatureSrc, operatedBySignatureSrc] =
      await Promise.all([
        logoDataUri(),
        signatureDataUri(jobOrder.prepared_by_signature_url),
        signatureDataUri(jobOrder.operated_by_signature_url),
      ]);
    const html = breakdown
      ? renderPrintingBreakdownHtml(jobOrder, breakdown, price?.price_revision, price?.approved_at)
      : renderPrintingJobOrderHtml(jobOrder, {
          logoSrc,
          preparedBySignatureSrc,
          operatedBySignatureSrc,
        }, price);
    const pdf = await createPdf(html);
    const suffix = document === "job-order"
      ? ""
      : (document === "breakdown" ? "-GM-Breakdown" : "-Price") +
        (Number(price?.price_revision) > 0 ? "-Rev-" + Number(price?.price_revision) : "");
    const fileName = `${safeFileName(jobOrder.job_order_no ?? "Printing-Job-Order")}${suffix}.pdf`;
    const body = new Uint8Array(pdf);
    return new Response(body.buffer, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to generate the Printing Job Order PDF.",
      },
      { status: 500 },
    );
  }
}
