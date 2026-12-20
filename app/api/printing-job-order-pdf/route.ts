import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { renderPrintingJobOrderHtml } from "@/lib/printing-job-order-pdf";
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

const safeFileName = (input: string) => {
  const normalized = input.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "");
  return normalized || "Printing-Job-Order";
};

export async function GET(request: Request) {
  const requestId = new URL(request.url).searchParams.get("requestId")?.trim() ?? "";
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
      "job_order_no,receipt_no,requester_name,client_name,company_name,contact_number,delivery_address,product_rows,form_schema_snapshot,notes,status,created_at,submitted_at",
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

  try {
    const html = renderPrintingJobOrderHtml(jobOrder);
    const pdf = await createPdf(html);
    const fileName = `${safeFileName(jobOrder.job_order_no ?? "Printing-Job-Order")}.pdf`;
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
