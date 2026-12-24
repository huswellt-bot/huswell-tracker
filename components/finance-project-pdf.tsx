import { Document, Font, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { entryKind, entryMovement, financeStatusLabel, ledgerTotals, projectMoney } from "@/lib/finance-ledger";

type PdfRow = Record<string, unknown>;

// The built-in PDF fonts have no peso sign and print it as "±".
Font.register({
  family: "Huswell Finance",
  fonts: [
    { src: "/font/SFPRODISPLAYREGULAR.OTF", fontWeight: 400 },
    { src: "/font/SFPRODISPLAYBOLD.OTF", fontWeight: 700 },
  ],
});

const styles = StyleSheet.create({
  page: {
    padding: 34,
    fontSize: 9,
    color: "#17202a",
    fontFamily: "Huswell Finance",
  },
  title: {
    fontSize: 18,
    fontWeight: 700,
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 9,
    color: "#64707d",
    marginBottom: 18,
  },
  section: {
    marginBottom: 14,
    border: "1 solid #d9dee5",
    padding: 10,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: 700,
    marginBottom: 8,
  },
  grid: {
    display: "flex",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  metric: {
    width: "31%",
    border: "1 solid #e4e7eb",
    padding: 7,
  },
  label: {
    fontSize: 7,
    color: "#64707d",
    textTransform: "uppercase",
    marginBottom: 3,
  },
  value: {
    fontSize: 11,
    fontWeight: 700,
  },
  row: {
    display: "flex",
    flexDirection: "row",
    borderBottom: "1 solid #edf0f3",
    paddingVertical: 5,
  },
  cell: {
    flex: 1,
    paddingRight: 5,
  },
  headCell: {
    flex: 1,
    paddingRight: 5,
    fontSize: 7,
    color: "#64707d",
    fontWeight: 700,
    textTransform: "uppercase",
  },
  small: {
    fontSize: 8,
  },
});

const text = (value: unknown, fallback = "—") => {
  const result = String(value ?? "").trim();
  return result || fallback;
};

const amount = (value: unknown) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

const dateLabel = (value: unknown) => {
  const raw = text(value, "");
  if (!raw) return "—";
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw + "T00:00:00" : raw);
  return Number.isNaN(parsed.getTime())
    ? raw.slice(0, 10)
    : new Intl.DateTimeFormat("en-PH", { dateStyle: "medium" }).format(parsed);
};

const activityLabel = (activity: PdfRow) => {
  const kind = entryKind(activity);
  const name = kind === "commission_payout" && text(activity.commission_recipient_name, "")
    ? "Commission payout, " + text(activity.commission_recipient_name)
    : kind.replaceAll("_", " ").replace(/\bcash (in|out)\b/, (match) => match.replace(/\b\w/g, (letter) => letter.toUpperCase())).replace(/^\w/, (letter) => letter.toUpperCase());
  return text(activity.transaction_kind) === "adjustment" ? "Reversal of " + name : name;
};

/** Blank when the entry does not move money in this direction. */
const movementLabel = (value: number) => (value ? amount(value) : "");

type PdfCostingGroup = {
  key: string;
  productDescription: string;
  productQuantity: unknown;
  totalDirectCost: number;
  lines: PdfRow[];
};

const numberValue = (row: PdfRow, key: string) => {
  const value = Number(row[key]);
  return Number.isFinite(value) ? value : 0;
};

const groupCostingLines = (lines: PdfRow[]): PdfCostingGroup[] => {
  const groups = new Map<string, PdfCostingGroup>();
  lines.forEach((line, index) => {
    const key = text(line.quotation_item_id, "product-" + index);
    const existing = groups.get(key);
    if (existing) {
      existing.lines.push(line);
      existing.totalDirectCost = numberValue(line, "product_total_direct_cost") || existing.totalDirectCost;
      return;
    }
    groups.set(key, {
      key,
      productDescription: text(line.product_description, "Product"),
      productQuantity: line.product_quantity,
      totalDirectCost: numberValue(line, "product_total_direct_cost"),
      lines: [line],
    });
  });
  return [...groups.values()];
};

export function FinanceProjectPdf({
  project,
  costingLines,
  activities,
}: {
  project: PdfRow;
  costingLines: PdfRow[];
  activities: PdfRow[];
}) {
  const totals = ledgerTotals(activities, "project");
  const costingGroups = groupCostingLines(costingLines);
  const totalDirectCost = costingLines.length
    ? numberValue(costingLines[0], "total_direct_cost")
    : numberValue(project, "total_direct_cost");

  return (
    <Document title={"Project Finance - " + text(project.project_name)}>
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>Project Monitoring</Text>
        <Text style={styles.subtitle}>
          Generated {dateLabel(new Date().toISOString())} · Accounting & Finance ledger
        </Text>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{text(project.project_name)}</Text>
          <View style={styles.grid}>
            <View style={styles.metric}>
              <Text style={styles.label}>Client</Text>
              <Text style={styles.value}>{text(project.client_name)}</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.label}>Company</Text>
              <Text style={styles.value}>{text(project.company_name)}</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.label}>Quotation</Text>
              <Text style={styles.value}>{text(project.quotation_number)}</Text>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Financial totals</Text>
          <View style={styles.grid}>
            <View style={styles.metric}><Text style={styles.label}>Total quotation</Text><Text style={styles.value}>{amount(project.total_quotation)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Total Direct Cost</Text><Text style={styles.value}>{amount(totalDirectCost)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Client Cash In</Text><Text style={styles.value}>{amount(project.client_cash_in)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Project Cash Out</Text><Text style={styles.value}>{amount(project.cash_out)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Commission total</Text><Text style={styles.value}>{amount(project.commission_total)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Commission paid</Text><Text style={styles.value}>{amount(project.commission_paid)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Commission remaining</Text><Text style={styles.value}>{amount(project.commission_remaining)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Working Fund support</Text><Text style={styles.value}>{amount(project.working_fund_support)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Working Fund repaid</Text><Text style={styles.value}>{amount(project.working_fund_repaid)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Still to collect</Text><Text style={styles.value}>{amount(projectMoney(project).toCollect)}</Text></View>
            <View style={styles.metric}><Text style={styles.label}>Project balance</Text><Text style={styles.value}>{amount(project.available_balance)}</Text></View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Costing breakdown · Pricing Officer direct costs</Text>
          {costingLines.length ? costingGroups.map((group) => (
            <View key={group.key} style={{ marginBottom: 10 }}>
              <View style={styles.row}>
                <Text style={{ ...styles.cell, fontWeight: 700 }}>{text(group.productDescription)}</Text>
                <Text style={styles.cell}>Quotation qty: {text(group.productQuantity)}</Text>
                <Text style={{ ...styles.cell, fontWeight: 700 }}>{amount(group.totalDirectCost)}</Text>
              </View>
              <View style={styles.row}>
                <Text style={styles.headCell}>Description</Text>
                <Text style={styles.headCell}>Qty</Text>
                <Text style={styles.headCell}>Unit cost</Text>
                <Text style={styles.headCell}>Line total</Text>
              </View>
              {group.lines.map((line) => (
                <View style={styles.row} key={text(line.line_id)}>
                  <Text style={styles.cell}>{text(line.description)}</Text>
                  <Text style={styles.cell}>{text(line.quantity)}</Text>
                  <Text style={styles.cell}>{amount(line.unit_cost)}</Text>
                  <Text style={styles.cell}>{amount(line.line_total)}</Text>
                </View>
              ))}
            </View>
          )) : <Text style={styles.small}>No submitted direct-cost lines are available for this quotation.</Text>}
          <View style={styles.row}>
            <Text style={{ ...styles.cell, fontWeight: 700 }}>Total Direct Cost</Text>
            <Text style={styles.cell}></Text>
            <Text style={styles.cell}></Text>
            <Text style={{ ...styles.cell, fontWeight: 700 }}>{amount(totalDirectCost)}</Text>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Transactions</Text>
          <View style={styles.row}>
            <Text style={styles.headCell}>Date</Text>
            <Text style={{ ...styles.headCell, flex: 2 }}>Description</Text>
            <Text style={styles.headCell}>Status</Text>
            <Text style={{ ...styles.headCell, textAlign: "right" }}>In</Text>
            <Text style={{ ...styles.headCell, textAlign: "right" }}>Out</Text>
          </View>
          {activities.length ? activities.map((activity) => {
            const movement = entryMovement(activity, "project");
            return (
              <View style={styles.row} key={text(activity.id)} wrap={false}>
                <Text style={styles.cell}>{dateLabel(activity.transaction_date)}</Text>
                <Text style={{ ...styles.cell, flex: 2 }}>{[activityLabel(activity), text(activity.transaction_kind) === "adjustment" ? "" : text(activity.category, "")].filter(Boolean).join(" · ")}</Text>
                <Text style={styles.cell}>{financeStatusLabel(activity.status)}</Text>
                <Text style={{ ...styles.cell, textAlign: "right" }}>{movementLabel(movement.in)}</Text>
                <Text style={{ ...styles.cell, textAlign: "right" }}>{movementLabel(movement.out)}</Text>
              </View>
            );
          }) : <Text style={styles.small}>No Finance activity has been posted for this project.</Text>}
          {activities.length ? (
            <View wrap={false}>
              <View style={styles.row}>
                <Text style={{ ...styles.cell, flex: 4, fontWeight: 700 }}>Total of approved entries</Text>
                <Text style={{ ...styles.cell, fontWeight: 700, textAlign: "right" }}>{amount(totals.in)}</Text>
                <Text style={{ ...styles.cell, fontWeight: 700, textAlign: "right" }}>{amount(totals.out)}</Text>
              </View>
              <View style={styles.row}>
                <Text style={{ ...styles.cell, flex: 5, fontWeight: 700 }}>Project balance</Text>
                <Text style={{ ...styles.cell, fontWeight: 700, textAlign: "right" }}>{amount(totals.net)}</Text>
              </View>
            </View>
          ) : null}
        </View>
      </Page>
    </Document>
  );
}
