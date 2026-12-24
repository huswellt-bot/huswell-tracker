import {
  Document,
  Font,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
  pdf,
} from "@react-pdf/renderer";
import { createClient } from "@/lib/supabase/client";

export const PRODUCTION_PAYMENT_FORM_BUCKET = "production-payment-forms";

Font.register({
  family: "Huswell Payment Form",
  fonts: [
    { src: "/font/SFPRODISPLAYREGULAR.OTF", fontWeight: 400 },
    { src: "/font/SFPRODISPLAYMEDIUM.OTF", fontWeight: 500 },
    { src: "/font/SFPRODISPLAYBOLD.OTF", fontWeight: 700 },
  ],
});

export type ProductionPaymentFormItem = {
  id: string;
  box_maker_name: string;
  box_name: string;
  quantity: number;
  completed_quantity: number;
  labor_cost: number;
  box_total_labor_cost: number;
  paid_amount: number;
  requested_amount: number;
  remaining_after_request: number;
};

export type ProductionPaymentFormData = {
  id: string;
  control_number: string;
  quotation_no: string;
  project_name: string;
  client_name: string | null;
  project_type: string | null;
  payee: string;
  address: string;
  purpose: string;
  request_note: string;
  requested_by_name: string;
  requested_at: string;
  total_requested: number;
  status: string;
  pdf_storage_path?: string | null;
  items: ProductionPaymentFormItem[];
  logo_source?: string;
};

const styles = StyleSheet.create({
  page: {
    padding: 22,
    fontFamily: "Huswell Payment Form",
    fontSize: 8,
    color: "#171717",
    backgroundColor: "#ffffff",
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  logo: {
    width: 112,
    height: 35,
    objectFit: "contain",
  },
  formTitle: {
    color: "#1260a8",
    fontFamily: "Helvetica-Bold",
    fontSize: 17,
    letterSpacing: 0.4,
    marginTop: 8,
  },
  meta: {
    width: "29%",
    borderLeft: "1 solid #707070",
    paddingLeft: 8,
  },
  metaRow: {
    flexDirection: "row",
    borderBottom: "1 solid #707070",
    minHeight: 16,
    alignItems: "center",
  },
  metaLabel: {
    width: "38%",
    fontFamily: "Helvetica-Bold",
    fontSize: 7,
  },
  metaValue: {
    flex: 1,
    fontSize: 7,
  },
  headerFields: {
    borderTop: "1 solid #222222",
    borderBottom: "1 solid #222222",
    marginBottom: 10,
  },
  fieldRow: {
    flexDirection: "row",
    minHeight: 19,
    alignItems: "center",
  },
  fieldLabel: {
    width: 58,
    fontFamily: "Helvetica-Bold",
    fontSize: 8,
  },
  fieldValue: {
    flex: 1,
    borderBottom: "1 solid #707070",
    minHeight: 14,
    paddingHorizontal: 5,
    fontFamily: "Helvetica-Bold",
    fontSize: 8,
  },
  projectGrid: {
    flexDirection: "row",
    border: "1 solid #222222",
    marginBottom: 10,
  },
  projectCell: {
    width: "25%",
    minHeight: 34,
    padding: 5,
    borderRight: "1 solid #222222",
  },
  projectCellLast: {
    borderRight: 0,
  },
  smallLabel: {
    fontFamily: "Helvetica-Bold",
    fontSize: 6.5,
    marginBottom: 3,
  },
  projectValue: {
    fontSize: 8,
  },
  paymentFrame: {
    flexDirection: "row",
    border: "1 solid #222222",
  },
  purposePanel: {
    width: "61%",
    borderRight: "1 solid #222222",
  },
  amountPanel: {
    width: "17%",
    borderRight: "1 solid #222222",
  },
  signaturePanel: {
    width: "22%",
  },
  panelHeading: {
    minHeight: 22,
    padding: 5,
    justifyContent: "center",
    backgroundColor: "#f2f2f2",
    borderBottom: "1 solid #222222",
    fontFamily: "Helvetica-Bold",
    fontSize: 7,
    textAlign: "center",
  },
  purposeRow: {
    flexDirection: "row",
    minHeight: 25,
    borderBottom: "1 solid #b0b0b0",
    alignItems: "center",
  },
  purposeText: {
    flex: 1,
    paddingHorizontal: 6,
    fontSize: 7.5,
  },
  amountText: {
    paddingHorizontal: 5,
    textAlign: "right",
    fontSize: 7.5,
  },
  signatureLine: {
    minHeight: 25,
    borderBottom: "1 solid #b0b0b0",
    paddingHorizontal: 5,
    paddingTop: 8,
  },
  totalRow: {
    flexDirection: "row",
    minHeight: 27,
    alignItems: "center",
    borderTop: "1 solid #222222",
  },
  totalLabel: {
    width: "61%",
    paddingHorizontal: 6,
    fontFamily: "Helvetica-Bold",
    fontSize: 9,
    textAlign: "right",
  },
  totalAmount: {
    width: "39%",
    paddingHorizontal: 7,
    color: "#a40000",
    // Helvetica has no peso sign and prints it as "±".
    fontWeight: 700,
    fontSize: 10,
    textAlign: "right",
  },
  noteRow: {
    flexDirection: "row",
    minHeight: 35,
    border: "1 solid #222222",
    borderTop: 0,
    padding: 5,
  },
  noteLabel: {
    width: 40,
    fontFamily: "Helvetica-Bold",
    fontSize: 7,
  },
  noteText: {
    flex: 1,
    fontSize: 7.5,
  },
  signatureGrid: {
    flexDirection: "row",
    border: "1 solid #222222",
    borderTop: 0,
    minHeight: 82,
  },
  signatureBlock: {
    width: "50%",
    padding: 7,
    borderRight: "1 solid #222222",
  },
  signatureBlockLast: {
    borderRight: 0,
  },
  signatureTitle: {
    fontFamily: "Helvetica-Bold",
    fontSize: 7,
    marginBottom: 18,
  },
  signatureBlank: {
    borderBottom: "1 solid #222222",
    height: 20,
    marginBottom: 4,
  },
  signatureCaption: {
    fontSize: 7,
    textAlign: "center",
  },
  footer: {
    marginTop: 8,
    color: "#555555",
    fontSize: 6.5,
    textAlign: "center",
  },
});

const money = (value: unknown) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

const text = (value: unknown, fallback = "-") => {
  const result = String(value ?? "").trim();
  return result || fallback;
};

const dateLabel = (value: unknown) => {
  const raw = text(value, "");
  if (!raw) return "-";
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00` : raw);
  return Number.isNaN(parsed.getTime())
    ? raw.slice(0, 10)
    : new Intl.DateTimeFormat("en-PH", { dateStyle: "long" }).format(parsed);
};

const itemPurpose = (item: ProductionPaymentFormItem) =>
  `${text(item.box_maker_name)} - ${text(item.box_name)} (${item.completed_quantity}/${item.quantity} completed)`;

export function ProductionPaymentFormPdf({ form }: { form: ProductionPaymentFormData }) {
  const items = form.items.length ? form.items : [{
    id: "empty",
    box_maker_name: "",
    box_name: "No payment lines",
    quantity: 0,
    completed_quantity: 0,
    labor_cost: 0,
    box_total_labor_cost: 0,
    paid_amount: 0,
    requested_amount: 0,
    remaining_after_request: 0,
  }];

  return (
    <Document title={`Payment Form ${form.control_number}`}>
      <Page size="A4" orientation="landscape" style={styles.page}>
        <View style={styles.header}>
          {/* react-pdf Image does not expose an alt prop; the document text remains accessible when extracted. */}
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src={form.logo_source || "/huswell-quotation-logo.png"} style={styles.logo} />
          <Text style={styles.formTitle}>PAYMENT FORM</Text>
          <View style={styles.meta}>
            <View style={styles.metaRow}><Text style={styles.metaLabel}>CONTROL #</Text><Text style={styles.metaValue}>{text(form.control_number)}</Text></View>
            <View style={styles.metaRow}><Text style={styles.metaLabel}>DATE</Text><Text style={styles.metaValue}>{dateLabel(form.requested_at)}</Text></View>
          </View>
        </View>

        <View style={styles.headerFields}>
          <View style={styles.fieldRow}><Text style={styles.fieldLabel}>PAYEE:</Text><Text style={styles.fieldValue}>{text(form.payee, "IN-HOUSE PRODUCTION")}</Text></View>
          <View style={styles.fieldRow}><Text style={styles.fieldLabel}>ADDRESS:</Text><Text style={styles.fieldValue}>{text(form.address, "QUEZON CITY")}</Text></View>
        </View>

        <View style={styles.projectGrid}>
          <View style={styles.projectCell}><Text style={styles.smallLabel}>PROJECT</Text><Text style={styles.projectValue}>{text(form.project_name)}</Text></View>
          <View style={styles.projectCell}><Text style={styles.smallLabel}>QUOTATION</Text><Text style={styles.projectValue}>{text(form.quotation_no)}</Text></View>
          <View style={styles.projectCell}><Text style={styles.smallLabel}>CLIENT / COMPANY</Text><Text style={styles.projectValue}>{text(form.client_name)}</Text></View>
          <View style={[styles.projectCell, styles.projectCellLast]}><Text style={styles.smallLabel}>PURPOSE</Text><Text style={styles.projectValue}>{text(form.purpose, "BOX MAKER ADVANCE PAYMENT")}</Text></View>
        </View>

        <View style={styles.paymentFrame}>
          <View style={styles.purposePanel}>
            <Text style={styles.panelHeading}>PURPOSE / PAYMENT DETAILS</Text>
            {items.map((item) => <View key={item.id} style={styles.purposeRow}><Text style={styles.purposeText}>{itemPurpose(item)}</Text></View>)}
          </View>
          <View style={styles.amountPanel}>
            <Text style={styles.panelHeading}>AMOUNT</Text>
            {items.map((item) => <View key={item.id} style={[styles.purposeRow, { justifyContent: "flex-end" }]}><Text style={styles.amountText}>{money(item.requested_amount)}</Text></View>)}
          </View>
          <View style={styles.signaturePanel}>
            <Text style={styles.panelHeading}>SIGNATURE</Text>
            {items.map((item) => <View key={item.id} style={styles.signatureLine} />)}
          </View>
        </View>

        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>TOTAL:</Text>
          <Text style={styles.totalAmount}>{money(form.total_requested)}</Text>
        </View>

        <View style={styles.noteRow}>
          <Text style={styles.noteLabel}>NOTE:</Text>
          <Text style={styles.noteText}>{text(form.request_note)}</Text>
        </View>

        <View style={styles.signatureGrid}>
          <View style={styles.signatureBlock}>
            <Text style={styles.signatureTitle}>REQUESTED BY:</Text>
            <View style={styles.signatureBlank} />
            <Text style={styles.signatureCaption}>{text(form.requested_by_name, "Production Manager")}</Text>
          </View>
          <View style={[styles.signatureBlock, styles.signatureBlockLast]}>
            <Text style={styles.signatureTitle}>FINANCE VERIFIED / RECEIVED PAYMENT BY:</Text>
            <View style={styles.signatureBlank} />
            <Text style={styles.signatureCaption}>Signature and printed name</Text>
          </View>
        </View>

        <Text style={styles.footer}>This payment form is generated from the Production advance request. Finance cashout must match the listed amounts.</Text>
      </Page>
    </Document>
  );
}

export const renderProductionPaymentFormPdf = (form: ProductionPaymentFormData) =>
  pdf(<ProductionPaymentFormPdf form={form} />).toBlob();

export const productionPaymentFormFileName = (form: Pick<ProductionPaymentFormData, "control_number" | "project_name">) =>
  `${text(form.control_number, "payment-form")}-${text(form.project_name, "project").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "project"}.pdf`;

export async function openStoredProductionPaymentFormPdf(
  storagePath: string,
  fileName: string,
  options: { print?: boolean; download?: boolean; onError?: (message: string) => void } = {},
) {
  const preview = options.download ? null : window.open("about:blank", "_blank");
  if (!options.download && !preview) {
    options.onError?.("Allow pop-ups to open the payment form PDF.");
    return;
  }
  try {
    const { data, error } = await createClient()
      .storage
      .from(PRODUCTION_PAYMENT_FORM_BUCKET)
      .createSignedUrl(storagePath, 5 * 60);
    if (error || !data?.signedUrl) throw error ?? new Error("Payment form PDF could not be opened.");
    if (options.download) {
      const link = document.createElement("a");
      link.href = data.signedUrl;
      link.download = fileName;
      link.target = "_blank";
      link.rel = "noopener";
      link.click();
      return;
    }
    preview!.location.assign(data.signedUrl);
    if (options.print) {
      window.setTimeout(() => {
        if (!preview!.closed) {
          preview!.focus();
          preview!.print();
        }
      }, 900);
    }
  } catch (error) {
    preview?.close();
    options.onError?.(error instanceof Error ? error.message : "Payment form PDF could not be opened.");
  }
}
