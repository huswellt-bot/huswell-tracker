import type { SupabaseClient } from "@supabase/supabase-js";

export const receiptProblem = "Upload a JPEG, PNG, or WebP receipt image no larger than 10 MB.";

export const isReceiptFile = (file: File) =>
  ["image/jpeg", "image/png", "image/webp"].includes(file.type)
  && file.size > 0
  && file.size <= 10 * 1024 * 1024;

const receiptExtension = (file: File) => {
  const namedExtension = file.name.toLowerCase().split(".").pop() ?? "";
  if (file.type === "image/jpeg" && ["jpg", "jpeg"].includes(namedExtension)) return namedExtension;
  if (file.type === "image/png" && namedExtension === "png") return namedExtension;
  if (file.type === "image/webp" && namedExtension === "webp") return namedExtension;
  return file.type === "image/jpeg" ? "jpg" : file.type.split("/")[1];
};

export const uploadFinanceReceipt = async (client: SupabaseClient, organizationId: string, file: File) => {
  if (!isReceiptFile(file)) {
    throw new Error(receiptProblem);
  }
  const extension = receiptExtension(file);
  const baseName = file.name.replace(/\.[^/.]+$/, "").replace(/[\\/]/g, "").trim() || "receipt";
  const storedFileName = `${baseName}.${extension}`;
  const path = `${organizationId}/revised-transactions/${crypto.randomUUID()}.${extension}`;
  const { error: uploadError } = await client.storage.from("finance-receipts").upload(path, file, {
    contentType: file.type,
    upsert: false,
  });
  if (uploadError) throw new Error(uploadError.message);
  return {
    path,
    fileName: storedFileName,
    contentType: file.type,
    fileSize: file.size,
  };
};

/** Opens the private receipt in a new tab through a short-lived link. */
export const openFinanceReceipt = async (client: SupabaseClient, path: string) => {
  if (!path) throw new Error("This record has no receipt file.");
  const receiptWindow = window.open("about:blank", "_blank");
  if (!receiptWindow) throw new Error("Allow pop-ups for this site to view receipts.");
  const { data, error } = await client.storage.from("finance-receipts").createSignedUrl(path, 300);
  if (error || !data?.signedUrl) {
    receiptWindow.close();
    throw new Error(error?.message ?? "The receipt could not be opened.");
  }
  receiptWindow.opener = null;
  receiptWindow.location.href = data.signedUrl;
};
