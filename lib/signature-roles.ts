// Roles that can sign documents: quotations (Sales Executive, Sales & Pricing
// Officer, General Manager) and Printing Job Orders (every role that uses
// Printing, including the HP Operator).
const SIGNATURE_ROLES = new Set([
  "project_manager",
  "admin",
  "sales_pricing_officer",
  "accountant",
  "hp_operator",
  "sales",
  "production",
  "warehouse",
  "payroll",
  "viewer",
]);

export const canHaveSignature = (role: string) => SIGNATURE_ROLES.has(role);
