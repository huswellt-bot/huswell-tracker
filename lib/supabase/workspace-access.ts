import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export const workspaceRoles = [
  "super_admin",
  "owner",
  "admin",
  "project_manager",
  "sales_pricing_officer",
  "sales",
  "production",
  "warehouse",
  "accountant",
  "lead_coordinator",
  "hp_operator",
  "hr",
  "sales_agent",
  "payroll",
  "viewer",
] as const;

export type WorkspaceRole = (typeof workspaceRoles)[number];

const isWorkspaceRole = (role: unknown): role is WorkspaceRole =>
  typeof role === "string" &&
  (workspaceRoles as readonly string[]).includes(role);

/** `returnTo` is the page to open after sign-in. */
export async function requireWorkspaceAccess(returnTo?: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect(returnTo ? `/auth?next=${encodeURIComponent(returnTo)}` : "/auth");

  const { data: membership } = await supabase
    .from("organization_members")
    .select("organization_id, role")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  // Every route uses this verified membership role. Never infer a role from
  // a route name or from a client-side setting.
  if (!membership?.organization_id || !isWorkspaceRole(membership.role))
    redirect("/auth");

  const { data: organization } = await supabase
    .from("organizations")
    .select("name")
    .eq("id", membership.organization_id)
    .single();

  // Revised Finance uses the Accountant role or an explicit revised_finance
  // capability. Retired legacy capabilities never grant this access.
  const { data: combinedFinanceCapability } =
    membership.role === "sales_pricing_officer"
      ? await supabase
          .from("organization_member_capabilities")
          .select("capability")
          .eq("organization_id", membership.organization_id)
          .eq("user_id", user.id)
          .eq("capability", "revised_finance")
          .maybeSingle()
      : { data: null };

  const internalFinanceEnabled =
    membership.role === "accountant" || Boolean(combinedFinanceCapability);

  const isManagementRole = ["super_admin", "owner", "admin"].includes(
    String(membership.role),
  );
  const isHpOperator = membership.role === "hp_operator";
  // These accounts open only their own pages, so they never receive the additive permissions.
  const hasOwnPagesOnly = membership.role === "hr" || membership.role === "sales_agent";
  const { data: productionApprovalPermission } = isManagementRole || isHpOperator || hasOwnPagesOnly
    ? { data: null }
    : await supabase
        .from("production_approval_permissions")
        .select("is_active")
        .eq("organization_id", membership.organization_id)
        .eq("user_id", user.id)
        .eq("is_active", true)
        .maybeSingle();

  // Production Operations is a separate additive capability. A missing table
  // during rollout fails closed so the legacy workspace remains usable until
  // the migration is applied.
  const { data: productionOperationsPermission } = isHpOperator || hasOwnPagesOnly
    ? { data: null }
    : await supabase
        .from("production_operations_permissions")
        .select("is_active")
        .eq("organization_id", membership.organization_id)
        .eq("user_id", user.id)
        .eq("is_active", true)
        .maybeSingle();

  // The GM keeps the admin role and receives an additive Printing reviewer
  // capability. The primary HP Operator role remains supported separately.
  const { data: printingOperatorPermission } =
    membership.role === "admin"
      ? await supabase
          .from("organization_member_capabilities")
          .select("capability")
          .eq("organization_id", membership.organization_id)
          .eq("user_id", user.id)
          .eq("capability", "printing_operator")
          .maybeSingle()
      : { data: null };

  return {
    organizationId: membership.organization_id,
    organizationName: organization?.name ?? "Huswell Trading",
    profileName: user.user_metadata.full_name ?? user.email ?? "User",
    profileEmail: user.email ?? "",
    role: membership.role,
    internalFinanceEnabled,
    productionApprovalEnabled:
      !isHpOperator && !hasOwnPagesOnly && (isManagementRole || Boolean(productionApprovalPermission?.is_active)),
    productionOperationsEnabled:
      !isHpOperator && !hasOwnPagesOnly && Boolean(productionOperationsPermission?.is_active),
    printingOperatorEnabled:
      membership.role === "admin" && Boolean(printingOperatorPermission),
  };
}
