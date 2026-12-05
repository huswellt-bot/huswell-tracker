"use client";
/* eslint-disable react-hooks/set-state-in-effect */

import Image from "next/image";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  CheckCircle2,
  Eye,
  EyeOff,
  LoaderCircle,
  LogOut,
  Pencil,
  Plus,
  Trash2,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { AccountProfileDialog } from "@/components/account-profile-dialog";
import { FixedIconTooltip } from "@/components/fixed-icon-tooltip";
import { ThemeToggle } from "@/components/theme-provider";
import { FileUploadControl } from "@/components/ui/file-upload-control";
import { LoadingState } from "@/components/ui/loading-state";
import { NotificationDialog } from "@/components/ui/notification-dialog";
import { TABLE_PAGE_SIZE, TablePagination } from "@/components/ui/table-pagination";
import { createClient } from "@/lib/supabase/client";
import { quotationProjectTypes } from "@/lib/quotation-project-types";
import { workspaceAccountLabel, workspaceRoleLabel } from "@/lib/role-labels";

type ManagedUser = {
  id: string;
  full_name: string;
  email: string;
  role: string;
  internal_finance_enabled: boolean;
  project_types: string[];
  production_approval_enabled: boolean;
  production_operations_enabled: boolean;
  printing_operator_enabled: boolean;
  supplier_list_management_enabled: boolean;
  banned: boolean;
  signature_url: string | null;
};
type PendingAction = { user: ManagedUser; action: "ban" | "unban" | "delete" };
type UserFormValues = {
  full_name: string;
  email: string;
  password: string;
  role: string;
  internal_finance_enabled: boolean;
  project_types: string[];
  production_approval_enabled: boolean;
  production_operations_enabled: boolean;
  printing_operator_enabled: boolean;
  supplier_list_management_enabled: boolean;
};

const displayRole = (role: string, internalFinanceEnabled = false) =>
  workspaceRoleLabel(role, internalFinanceEnabled);
const isPricingRole = (role: string) =>
  role === "sales_pricing_officer";
// The Finance access control is shown only for a Sales & Pricing Officer so
// that the primary role remains intact while a delegated Finance capability
// is granted explicitly.
const canReceiveInternalFinanceCapability = (role: string) => {
  return role === "sales_pricing_officer";
};
const titleCase = (value: string) =>
  value.replace(
    /(^|[^A-Za-z])([a-z])/g,
    (_, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`,
  );
const signatureFileName = (url: string) =>
  url.split("?")[0].split("/").pop() || "signature image";

export function SuperAdminConsole({
  organizationName,
}: {
  organizationName: string;
}) {
  const router = useRouter();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [confirmEdit, setConfirmEdit] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(
    null,
  );
  const [editingUser, setEditingUser] = useState<ManagedUser | null>(null);
  const [saving, setSaving] = useState(false);
  const [values, setValues] = useState<UserFormValues>({
    full_name: "",
    email: "",
    password: "",
    role: "project_manager",
    internal_finance_enabled: false,
    project_types: [],
    production_approval_enabled: false,
    production_operations_enabled: false,
    printing_operator_enabled: false,
    supplier_list_management_enabled: false,
  });
  const [editValues, setEditValues] = useState<UserFormValues>({
    full_name: "",
    email: "",
    password: "",
    role: "project_manager",
    internal_finance_enabled: false,
    project_types: [],
    production_approval_enabled: false,
    production_operations_enabled: false,
    printing_operator_enabled: false,
    supplier_list_management_enabled: false,
  });
  const [signatureFile, setSignatureFile] = useState<File | null>(null);
  const [showTemporaryPassword, setShowTemporaryPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [editSignatureFile, setEditSignatureFile] = useState<File | null>(
    null,
  );
  const [userPage, setUserPage] = useState(1);
  const userRefreshTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/super-admin/users", {
      cache: "no-store",
    });
    const result = (await response.json().catch(() => ({}))) as {
      users?: ManagedUser[];
      error?: string;
    };
    if (!response.ok) setMessage(result.error ?? "Unable to load users.");
    else setUsers(result.users ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const client = createClient();
    const scheduleRefresh = () => {
      if (userRefreshTimer.current) window.clearTimeout(userRefreshTimer.current);
      userRefreshTimer.current = window.setTimeout(() => {
        userRefreshTimer.current = null;
        void load();
      }, 400);
    };
    const channel = client.channel("super-admin-users");
    ["organization_members", "profiles"].forEach((table) => {
      channel.on(
        "postgres_changes",
        { event: "*", schema: "public", table },
        scheduleRefresh,
      );
    });
    channel.subscribe();
    return () => {
      if (userRefreshTimer.current) {
        window.clearTimeout(userRefreshTimer.current);
        userRefreshTimer.current = null;
      }
      void client.removeChannel(channel);
    };
  }, [load]);

  const userPageCount = Math.max(1, Math.ceil(users.length / TABLE_PAGE_SIZE));
  const activeUserPage = Math.min(userPage, userPageCount);
  const visibleUsers = users.slice(
    (activeUserPage - 1) * TABLE_PAGE_SIZE,
    activeUserPage * TABLE_PAGE_SIZE,
  );

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setConfirmCreate(true);
  };

  const uploadOfficerSignature = async (userId: string, file: File) => {
    const form = new FormData();
    form.set("user_id", userId);
    form.set("signature", file);
    const response = await fetch("/api/super-admin/users/signature", {
      method: "POST",
      body: form,
    });
    const result = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    return response.ok ? null : result.error ?? "Unable to save the signature.";
  };

  const saveProjectTypeAssignments = async (userId: string, projectTypes: string[]) => {
    const { error } = await createClient().rpc("set_pricing_officer_project_types", {
      p_user_id: userId,
      p_project_types: projectTypes,
    });
    return error?.message ?? null;
  };

  const createUser = async () => {
    setConfirmCreate(false);
    setSaving(true);
    const response = await fetch("/api/super-admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const result = (await response.json().catch(() => ({}))) as {
      error?: string;
      user_id?: string;
    };
    if (!response.ok) {
      setSaving(false);
      return setMessage(result.error ?? "Unable to create the user account.");
    }
    const signatureError =
      ["project_manager", "sales_pricing_officer", "admin"].includes(values.role) && signatureFile && result.user_id
        ? await uploadOfficerSignature(result.user_id, signatureFile)
        : null;
    const assignmentError =
      isPricingRole(values.role) && result.user_id
        ? await saveProjectTypeAssignments(result.user_id, values.project_types)
        : null;
    setSaving(false);
    setOpen(false);
    setShowTemporaryPassword(false);
    setValues({
      full_name: "",
      email: "",
      password: "",
      role: "project_manager",
      internal_finance_enabled: false,
      project_types: [],
      production_approval_enabled: false,
      production_operations_enabled: false,
      printing_operator_enabled: false,
      supplier_list_management_enabled: false,
    });
    setSignatureFile(null);
    setMessage(
      signatureError
        ? `User account created, but the signature could not be saved: ${signatureError}`
        : assignmentError
          ? `User account created, but project-type assignments could not be saved: ${assignmentError}`
          : "User account created.",
    );
    await load();
  };

  const openEdit = (user: ManagedUser) => {
    setEditingUser(user);
    setEditValues({
      full_name: user.full_name,
      email: user.email,
      password: "",
      role: user.role,
      internal_finance_enabled: user.internal_finance_enabled,
      project_types: user.project_types ?? [],
      production_approval_enabled: user.production_approval_enabled,
      production_operations_enabled: user.production_operations_enabled,
      printing_operator_enabled: user.printing_operator_enabled,
      supplier_list_management_enabled: user.supplier_list_management_enabled,
    });
    setEditSignatureFile(null);
    setShowNewPassword(false);
  };

  const submitEdit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setConfirmEdit(true);
  };

  const updateUser = async () => {
    if (!editingUser) return;
    setConfirmEdit(false);
    setSaving(true);
    const response = await fetch("/api/super-admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        user_id: editingUser.id,
        action: "update",
        ...editValues,
      }),
    });
    const result = (await response.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
    };
    if (!response.ok) {
      setSaving(false);
      return setMessage(result.error ?? "Unable to update the user account.");
    }
    const signatureError =
      ["project_manager", "sales_pricing_officer", "admin"].includes(editValues.role) && editSignatureFile
        ? await uploadOfficerSignature(editingUser.id, editSignatureFile)
        : null;
    const assignmentError =
      isPricingRole(editValues.role)
        ? await saveProjectTypeAssignments(editingUser.id, editValues.project_types)
        : null;
    setSaving(false);
    setEditingUser(null);
    setEditSignatureFile(null);
    setMessage(
      signatureError
        ? `User account updated, but the signature could not be saved: ${signatureError}`
        : assignmentError
          ? `User account updated, but project-type assignments could not be saved: ${assignmentError}`
          : result.message ?? "User account updated.",
    );
    await load();
  };

  const manageUser = async () => {
    if (!pendingAction) return;
    const { user, action } = pendingAction;
    setPendingAction(null);
    setSaving(true);
    const response = await fetch("/api/super-admin/users", {
      method: action === "delete" ? "DELETE" : "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        action === "delete"
          ? { user_id: user.id }
          : { user_id: user.id, action },
      ),
    });
    const result = (await response.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
    };
    setSaving(false);
    if (!response.ok)
      return setMessage(result.error ?? "Unable to update the user account.");
    setMessage(result.message ?? "User account updated.");
    await load();
  };

  const signOut = async () => {
    setSigningOut(true);
    const { error } = await createClient().auth.signOut();
    if (error) {
      setMessage(error.message);
      setSigningOut(false);
      return;
    }
    router.replace("/auth");
    router.refresh();
  };
  const actionCopy =
    pendingAction?.action === "delete"
      ? `Deactivate ${pendingAction.user.full_name}'s account? Their workspace access will be removed and workflow history retained.`
      : pendingAction?.action === "ban"
        ? `Ban ${pendingAction?.user.full_name}? They will no longer be able to sign in.`
        : `Unban ${pendingAction?.user.full_name}? They will be able to sign in again.`;

  return (
    <main className="super-admin-console compact-ui min-h-screen bg-[#fafafa] text-[12px] text-[#151922]">
      <header className="border-b border-[#dfe5ed] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Image
              src="/huswell-quotation-logo.png"
              alt="Huswell Trading"
              width={489}
              height={153}
              priority
              className="huswell-brand-logo h-auto w-28"
            />
            <span className="hidden h-8 w-px bg-[#dfe5ed] sm:block" />
            <div>
              <h1 className="text-[15px] font-semibold">{workspaceAccountLabel("super_admin")}</h1>
              <p className="text-[12px] text-[#7d8797]">
                {organizationName} · User Management
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[#d8dee8] px-2.5 font-semibold text-[#344054] transition-colors hover:bg-[#f7f7f8]"
            >
              <UserRound size={15} />
              Profile
            </button>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => setConfirmSignOut(true)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[#d8dee8] px-2.5 font-semibold text-[#344054] transition-colors hover:bg-[#f7f7f8] disabled:opacity-60"
            >
              {signingOut && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
              <LogOut size={15} />
              {signingOut ? "Signing out..." : "Sign Out"}
            </button>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-4 py-6">
        <section className="overflow-hidden rounded-2xl border border-[#dfe5ed] bg-white">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#edf0f5] p-4">
            <div>
              <h2 className="flex items-center gap-1.5 text-[15px] font-semibold">
                <UsersRound size={18} className="text-[#c43b43]" />
                Users
              </h2>
              <p className="mt-1 text-[12px] text-[#7d8797]">
                Accounts currently assigned to this workspace.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg bg-[#c43b43] px-2.5 font-semibold text-white transition-colors hover:bg-[#ab3038]"
            >
              <Plus size={15} />
              Add User
            </button>
          </div>
          <div className="table-shell max-h-[460px] overflow-auto">
              <table className="app-table w-full min-w-[1120px] text-left text-[12px]">
              <thead className="sticky top-0 z-10 border-b border-[#1F4E79] bg-[#1F4E79] text-[12px] font-bold text-white">
                <tr>
                  <th className="px-4 py-2">User</th>
                  <th className="px-4 py-2">Email</th>
                  <th className="px-4 py-2">User Type</th>
                  <th className="px-4 py-2">Assigned Project Types</th>
                  <th className="px-4 py-2">Production Approval</th>
                  <th className="px-4 py-2">Production Operations</th>
                  <th className="px-4 py-2">Printing Review</th>
                  <th className="px-4 py-2">Supplier List</th>
                  <th className="px-4 py-2">Account Status</th>
                  <th className="px-4 py-2 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf0f5]">
                {loading ? (
                  <tr>
                    <td
                      colSpan={10}
                      className="px-5 py-10 text-center text-[#7d8797]"
                    >
                      <LoadingState variant="section" label="Loading users..." />
                    </td>
                  </tr>
                ) : users.length ? (
                  visibleUsers.map((user) => (
                    <tr key={user.id}>
                      <td className="px-5 py-4 font-medium">
                        {user.full_name}
                      </td>
                      <td className="px-5 py-4 text-[#475467]">{user.email}</td>
                      <td className="px-5 py-4">
                        <span className="rounded-full bg-[#fceced] px-2.5 py-1 text-[12px] font-semibold text-[#a82e35]">
                          {displayRole(user.role, user.internal_finance_enabled)}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-[#475467]">
                        {isPricingRole(user.role)
                          ? user.project_types?.length
                            ? user.project_types.join(" · ")
                            : "Not assigned"
                          : "—"}
                      </td>
                      <td className="px-5 py-4">
                        {isPricingRole(user.role) && user.production_approval_enabled ? (
                          <span className="inline-flex items-center gap-1.5 text-[#218b55]">
                            <span className="size-1.5 rounded-full bg-[#218b55]" />
                            Enabled
                          </span>
                        ) : (
                          <span className="text-[#8b92a1]">-</span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        {user.production_operations_enabled ? (
                          <span className="inline-flex items-center gap-1.5 text-[#218b55]">
                            <span className="size-1.5 rounded-full bg-[#218b55]" />
                            Enabled
                          </span>
                        ) : (
                          <span className="text-[#8b92a1]">-</span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        {user.printing_operator_enabled ? (
                          <span className="inline-flex items-center gap-1.5 text-[#218b55]">
                            <span className="size-1.5 rounded-full bg-[#218b55]" />
                            Enabled
                          </span>
                        ) : (
                          <span className="text-[#8b92a1]">-</span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        {user.supplier_list_management_enabled ? (
                          <span className="inline-flex items-center gap-1.5 text-[#218b55]">
                            <span className="size-1.5 rounded-full bg-[#218b55]" />
                            Manage
                          </span>
                        ) : (
                          <span className="text-[#8b92a1]">View only</span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        {user.banned ? (
                          <span className="inline-flex items-center gap-1.5 text-[#b42318]">
                            <span className="size-1.5 rounded-full bg-[#b42318]" />
                            Banned
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[#218b55]">
                            <span className="size-1.5 rounded-full bg-[#218b55]" />
                            Active
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex justify-center gap-2">
                          <FixedIconTooltip label="Edit account">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => openEdit(user)}
                              aria-label={`Edit ${user.full_name}`}
                              className="table-action disabled:opacity-50"
                            >
                              <Pencil size={16} />
                            </button>
                          </FixedIconTooltip>
                          {user.banned ? (
                            <FixedIconTooltip label="Unban account">
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() =>
                                  setPendingAction({ user, action: "unban" })
                                }
                                aria-label={`Unban ${user.full_name}`}
                                className="table-action table-action--success disabled:opacity-50"
                              >
                                <CheckCircle2 size={16} />
                              </button>
                            </FixedIconTooltip>
                          ) : (
                            <FixedIconTooltip label="Ban account">
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() =>
                                  setPendingAction({ user, action: "ban" })
                                }
                                aria-label={`Ban ${user.full_name}`}
                                className="table-action table-action--warning disabled:opacity-50"
                              >
                                <Ban size={16} />
                              </button>
                            </FixedIconTooltip>
                          )}
                          <FixedIconTooltip label="Deactivate account">
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() =>
                                setPendingAction({ user, action: "delete" })
                              }
                              aria-label={`Deactivate ${user.full_name}`}
                              className="table-action table-action--danger disabled:opacity-50"
                            >
                              <Trash2 size={16} />
                            </button>
                          </FixedIconTooltip>
                        </div>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={10}
                      className="px-5 py-10 text-center text-[#7d8797]"
                    >
                      No Users Found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <TablePagination page={activeUserPage} pageCount={userPageCount} total={users.length} onPageChange={setUserPage} label="User management pagination" />
        </section>
      </div>
      {message && <NotificationDialog message={message} close={() => setMessage(null)} />}
      <AccountProfileDialog
        open={profileOpen}
        onClose={() => setProfileOpen(false)}
        onSaved={(fullName) => setMessage(`Profile updated for ${fullName}.`)}
        role="super_admin"
      />
      {editingUser && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[#151922]/40 p-4">
          <form
            onSubmit={submitEdit}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl bg-white p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-[17px] font-semibold">Edit User</h2>
                <p className="mt-1 text-[14px] text-[#7d8797]">
                  Update this account&apos;s details and access level.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="mt-5 space-y-4">
              <label className="block text-[14px] font-semibold">
                Full Name
                <input
                  required
                  value={editValues.full_name}
                  onChange={(event) =>
                    setEditValues({
                      ...editValues,
                      full_name: titleCase(event.target.value),
                    })
                  }
                  className="mt-1.5 w-full rounded-lg border border-[#cfd8e3] px-3 py-2 text-[14px] outline-none focus:border-[#c43b43]"
                />
              </label>
              <label className="block text-[14px] font-semibold">
                Email
                <input
                  required
                  type="email"
                  value={editValues.email}
                  onChange={(event) =>
                    setEditValues({ ...editValues, email: event.target.value })
                  }
                  className="mt-1.5 w-full rounded-lg border border-[#cfd8e3] px-3 py-2 text-[14px] outline-none focus:border-[#c43b43]"
                />
              </label>
              <label className="block text-[14px] font-semibold">
                User Type
                <select
                  value={editValues.role}
                  onChange={(event) => {
                    const role = event.target.value;
                    setEditValues({
                      ...editValues,
                      role,
                      internal_finance_enabled:
                        canReceiveInternalFinanceCapability(role)
                          ? editValues.internal_finance_enabled
                          : false,
                      production_approval_enabled:
                        role === "sales_pricing_officer"
                          ? editValues.production_approval_enabled
                          : false,
                      production_operations_enabled:
                        role === "hp_operator"
                          ? false
                          : editValues.production_operations_enabled,
                      printing_operator_enabled:
                        role === "admin"
                          ? editValues.printing_operator_enabled
                          : false,
                      supplier_list_management_enabled:
                        role === "hp_operator"
                          ? false
                          : editValues.supplier_list_management_enabled,
                    });
                  }}
                  disabled={editValues.role === "owner"}
                  className="mt-1.5 w-full rounded-lg border border-[#cfd8e3] bg-white px-3 py-2 text-[14px] outline-none focus:border-[#c43b43] disabled:cursor-not-allowed disabled:bg-[#f4f6f8]"
                >
                  {editValues.role === "owner" && <option value="owner">Owner</option>}
                  <option value="project_manager">Sales Executive</option>
                  <option value="admin">General Manager</option>
                  <option value="sales_pricing_officer">Sales &amp; Pricing Officer</option>
                  <option value="accountant">Accounting &amp; Finance</option>
                  <option value="lead_coordinator">Lead &amp; Costing Coordinator</option>
                  <option value="hp_operator">HP Operator</option>
                  <option value="sales">Sales</option>
                  <option value="production">Production</option>
                  <option value="warehouse">Warehouse</option>
                  <option value="payroll">Payroll</option>
                  <option value="viewer">Viewer</option>
                </select>
              </label>
              {isPricingRole(editValues.role) && (
                <fieldset className="rounded-lg border border-[#dfe5ed] bg-[#f8faff] p-3">
                  <legend className="px-1 text-[13px] font-semibold">Assigned project types</legend>
                  <p className="mt-1 text-[12px] font-normal text-[#7d8797]">Only quotations with these project types will be routed to this Sales &amp; Pricing Officer. Assign every project type this officer should review.</p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {quotationProjectTypes.map((projectType) => (
                      <label key={projectType} className="flex items-center gap-2 text-[12px] font-medium text-[#344054]">
                        <input
                          type="checkbox"
                          checked={editValues.project_types.includes(projectType)}
                          onChange={(event) =>
                            setEditValues({
                              ...editValues,
                              project_types: event.target.checked
                                ? [...editValues.project_types, projectType]
                                : editValues.project_types.filter((item) => item !== projectType),
                            })
                          }
                          className="size-4 accent-[#c43b43]"
                        />
                        {projectType}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              {canReceiveInternalFinanceCapability(editValues.role) && (
                <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    checked={editValues.internal_finance_enabled}
                    onChange={(event) =>
                      setEditValues({
                        ...editValues,
                        internal_finance_enabled: event.target.checked,
                      })
                    }
                    className="mt-0.5 size-4 accent-[#c43b43]"
                  />
                  <span>
                    <span className="block">Enable Finance operations</span>
                    <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                      Allows this account to access the Accounting & Finance workspace and manage Finance operations.
                    </span>
                  </span>
                </label>
              )}
              <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                <input
                  type="checkbox"
                  checked={editValues.supplier_list_management_enabled}
                  disabled={editValues.role === "hp_operator"}
                  onChange={(event) =>
                    setEditValues({
                      ...editValues,
                      supplier_list_management_enabled: event.target.checked,
                    })
                  }
                  className="mt-0.5 size-4 accent-[#c43b43]"
                />
                <span>
                  <span className="block">Enable Supplier List management</span>
                  <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                    Allows this user to add, edit, and delete supplier records and supply reference rows. Everyone else can still view them.
                  </span>
                </span>
              </label>
              {isPricingRole(editValues.role) && (
                <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    checked={editValues.production_approval_enabled}
                    onChange={(event) =>
                      setEditValues({
                        ...editValues,
                        production_approval_enabled: event.target.checked,
                      })
                    }
                    className="mt-0.5 size-4 accent-[#c43b43]"
                  />
                  <span>
                    <span className="block">Can approve production</span>
                    <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                      Allows approval of new production requests, date revisions, and project completion requests.
                    </span>
                  </span>
                </label>
              )}
              <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                <input
                  type="checkbox"
                  checked={editValues.production_operations_enabled}
                  disabled={editValues.role === "hp_operator"}
                  onChange={(event) =>
                    setEditValues({
                      ...editValues,
                      production_operations_enabled: event.target.checked,
                    })
                  }
                  className="mt-0.5 size-4 accent-[#c43b43]"
                />
                <span>
                  <span className="block">Enable Production operations</span>
                  <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                    Adds the table-based Production workspace for approved projects, status updates, and remarks without changing this user&apos;s primary role.
                  </span>
                </span>
              </label>
              {editValues.role === "admin" && (
                <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    checked={editValues.printing_operator_enabled}
                    onChange={(event) =>
                      setEditValues({
                        ...editValues,
                        printing_operator_enabled: event.target.checked,
                      })
                    }
                    className="mt-0.5 size-4 accent-[#c43b43]"
                  />
                  <span>
                    <span className="block">Enable Printing review</span>
                    <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                      Lets this General Manager review, approve, and request revisions for Printing Job Orders when the HP Operator is absent. It does not allow creating Job Orders.
                    </span>
                  </span>
                </label>
              )}
              {["project_manager", "sales_pricing_officer", "admin"].includes(editValues.role) && (
                <label className="block text-[14px] font-semibold">
                  Signature image
                  <FileUploadControl
                    accept="image/png,image/jpeg,image/webp"
                    ariaLabel="Choose replacement signature image"
                    className="mt-1.5"
                    emptyLabel="Choose signature image"
                    files={editSignatureFile ? [editSignatureFile] : []}
                    onFilesSelected={(files) => setEditSignatureFile(files[0] ?? null)}
                  />
                  {!editSignatureFile && editingUser.signature_url ? (
                    <span className="mt-2 flex items-center gap-3 rounded-md border border-[#dfe5ed] bg-[#f8faff] p-2 font-normal">
                      {/* Supabase Storage signature URLs are dynamic. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={editingUser.signature_url}
                        alt="Current saved signature"
                        className="h-10 w-20 shrink-0 rounded border border-[#e4e8ef] bg-white object-contain"
                      />
                      <span className="min-w-0">
                        <span className="block text-[12px] font-medium text-[#202938]">Current signature uploaded</span>
                        <span className="block truncate text-[11px] text-[#778195]" title={signatureFileName(editingUser.signature_url)}>
                          {signatureFileName(editingUser.signature_url)}
                        </span>
                      </span>
                    </span>
                  ) : null}
                  <span className="mt-1 block text-[12px] font-normal text-[#7d8797]">
                    {editingUser.signature_url
                      ? "A signature is saved. Choose a new image to replace it."
                      : `Optional. PNG, JPG, or WebP, up to 2 MB. It will be used automatically when this ${editValues.role === "admin" ? "General Manager approves a PDF" : "officer prepares a PDF"}.`}
                  </span>
                </label>
              )}
              <label className="block text-[14px] font-semibold">
                New Password{" "}
                <span className="font-normal text-[#7d8797]">(optional)</span>
                <div className="relative mt-1.5">
                  <input
                    minLength={6}
                    type={showNewPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={editValues.password}
                    onChange={(event) =>
                      setEditValues({
                        ...editValues,
                        password: event.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-[#cfd8e3] px-3 py-2 pr-10 text-[14px] outline-none focus:border-[#c43b43]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((visible) => !visible)}
                    aria-label={showNewPassword ? "Hide password" : "Show password"}
                    title={showNewPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 grid w-10 place-items-center text-[#7d8797] hover:text-[#151922]"
                  >
                    {showNewPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setEditingUser(null)}
                className="min-h-9 rounded-lg border border-[#cfd8e3] px-3 text-[14px] font-semibold disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                disabled={saving}
                aria-busy={saving || undefined}
                className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-[#c43b43] px-3 text-[14px] font-semibold text-white hover:bg-[#ab3038] disabled:opacity-50"
              >
                {saving && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}
      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-[#151922]/40 p-4">
          <form
            onSubmit={submit}
            className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl bg-white p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-[17px] font-semibold">Add User</h2>
                <p className="mt-1 text-[14px] text-[#7d8797]">
                  Create a Sales Executive, General Manager, Sales &amp; Pricing Officer, Finance, or Lead &amp; Costing Coordinator login.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setShowTemporaryPassword(false);
                }}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="mt-5 space-y-4">
              <label className="block text-[14px] font-semibold">
                Full Name
                <input
                  required
                  value={values.full_name}
                  onChange={(event) =>
                    setValues({
                      ...values,
                      full_name: titleCase(event.target.value),
                    })
                  }
                  className="mt-1.5 w-full rounded-lg border border-[#cfd8e3] px-3 py-2 text-[14px] outline-none focus:border-[#c43b43]"
                />
              </label>
              <label className="block text-[14px] font-semibold">
                Email
                <input
                  required
                  type="email"
                  value={values.email}
                  onChange={(event) =>
                    setValues({ ...values, email: event.target.value })
                  }
                  className="mt-1.5 w-full rounded-lg border border-[#cfd8e3] px-3 py-2 text-[14px] outline-none focus:border-[#c43b43]"
                />
              </label>
              <label className="block text-[14px] font-semibold">
                User Type
                <select
                  value={values.role}
                  onChange={(event) => {
                    const role = event.target.value;
                    setValues({
                      ...values,
                      role,
                      internal_finance_enabled:
                        canReceiveInternalFinanceCapability(role)
                          ? values.internal_finance_enabled
                          : false,
                      production_approval_enabled:
                        role === "sales_pricing_officer"
                          ? values.production_approval_enabled
                          : false,
                      production_operations_enabled:
                        role === "hp_operator"
                          ? false
                          : values.production_operations_enabled,
                      printing_operator_enabled:
                        role === "admin"
                          ? values.printing_operator_enabled
                          : false,
                      supplier_list_management_enabled:
                        role === "hp_operator"
                          ? false
                          : values.supplier_list_management_enabled,
                    });
                  }}
                  className="mt-1.5 w-full rounded-lg border border-[#cfd8e3] bg-white px-3 py-2 text-[14px] outline-none focus:border-[#c43b43]"
                >
                  <option value="project_manager">Sales Executive</option>
                  <option value="admin">General Manager</option>
                  <option value="sales_pricing_officer">Sales &amp; Pricing Officer</option>
                  <option value="accountant">Accounting &amp; Finance</option>
                  <option value="lead_coordinator">Lead &amp; Costing Coordinator</option>
                  <option value="hp_operator">HP Operator</option>
                  <option value="sales">Sales</option>
                  <option value="production">Production</option>
                  <option value="warehouse">Warehouse</option>
                  <option value="payroll">Payroll</option>
                  <option value="viewer">Viewer</option>
                </select>
              </label>
              {isPricingRole(values.role) && (
                <fieldset className="rounded-lg border border-[#dfe5ed] bg-[#f8faff] p-3">
                  <legend className="px-1 text-[13px] font-semibold">Assigned project types</legend>
                  <p className="mt-1 text-[12px] font-normal text-[#7d8797]">Only quotations with these project types will be routed to this Sales &amp; Pricing Officer. Assign every project type this officer should review.</p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    {quotationProjectTypes.map((projectType) => (
                      <label key={projectType} className="flex items-center gap-2 text-[12px] font-medium text-[#344054]">
                        <input
                          type="checkbox"
                          checked={values.project_types.includes(projectType)}
                          onChange={(event) =>
                            setValues({
                              ...values,
                              project_types: event.target.checked
                                ? [...values.project_types, projectType]
                                : values.project_types.filter((item) => item !== projectType),
                            })
                          }
                          className="size-4 accent-[#c43b43]"
                        />
                        {projectType}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              {isPricingRole(values.role) && (
                <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    checked={values.production_approval_enabled}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        production_approval_enabled: event.target.checked,
                      })
                    }
                    className="mt-0.5 size-4 accent-[#c43b43]"
                  />
                  <span>
                    <span className="block">Can approve production</span>
                    <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                      Allows approval of new production requests, date revisions, and project completion requests.
                    </span>
                  </span>
                </label>
              )}
              <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                <input
                  type="checkbox"
                  checked={values.production_operations_enabled}
                  disabled={values.role === "hp_operator"}
                  onChange={(event) =>
                    setValues({
                      ...values,
                      production_operations_enabled: event.target.checked,
                    })
                  }
                  className="mt-0.5 size-4 accent-[#c43b43]"
                />
                <span>
                  <span className="block">Enable Production operations</span>
                  <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                    Adds the table-based Production workspace for approved projects, status updates, and remarks without changing this user&apos;s primary role.
                  </span>
                </span>
              </label>
              {values.role === "admin" && (
                <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    checked={values.printing_operator_enabled}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        printing_operator_enabled: event.target.checked,
                      })
                    }
                    className="mt-0.5 size-4 accent-[#c43b43]"
                  />
                  <span>
                    <span className="block">Enable Printing review</span>
                    <span className="mt-0.5 block text-[12px] text-[#7d8797] font-normal">
                      Lets this General Manager review, approve, and request revisions for Printing Job Orders when the HP Operator is absent. It does not allow creating Job Orders.
                    </span>
                  </span>
                </label>
              )}
              {canReceiveInternalFinanceCapability(values.role) && (
                <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                  <input
                    type="checkbox"
                    checked={values.internal_finance_enabled}
                    onChange={(event) =>
                      setValues({
                        ...values,
                        internal_finance_enabled: event.target.checked,
                      })
                    }
                    className="mt-0.5 size-4 accent-[#c43b43]"
                  />
                  <span>
                    <span className="block">Enable Finance operations</span>
                    <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                      Allows this account to access the Accounting & Finance workspace and manage Finance operations.
                    </span>
                  </span>
                </label>
              )}
              <label className="flex items-start gap-2 rounded-lg border border-[#dfe5ed] bg-white p-3 text-[13px] font-semibold">
                <input
                  type="checkbox"
                  checked={values.supplier_list_management_enabled}
                  disabled={values.role === "hp_operator"}
                  onChange={(event) =>
                    setValues({
                      ...values,
                      supplier_list_management_enabled: event.target.checked,
                    })
                  }
                  className="mt-0.5 size-4 accent-[#c43b43]"
                />
                <span>
                  <span className="block">Enable Supplier List management</span>
                  <span className="mt-0.5 block text-[12px] font-normal text-[#7d8797]">
                    Allows this user to add, edit, and delete supplier records and supply reference rows. Everyone else can still view them.
                  </span>
                </span>
              </label>
              {["project_manager", "sales_pricing_officer", "admin"].includes(values.role) && (
                <label className="block text-[14px] font-semibold">
                  Signature image
                  <FileUploadControl
                    accept="image/png,image/jpeg,image/webp"
                    ariaLabel="Choose signature image"
                    className="mt-1.5"
                    emptyLabel="Choose signature image"
                    files={signatureFile ? [signatureFile] : []}
                    onFilesSelected={(files) => setSignatureFile(files[0] ?? null)}
                  />
                  <span className="mt-1 block text-[12px] font-normal text-[#7d8797]">
                    Optional. PNG, JPG, or WebP, up to 2 MB. It will be used automatically {values.role === "admin" ? "when this General Manager approves a PDF." : "on this officer&apos;s PDFs."}
                  </span>
                </label>
              )}
              <label className="block text-[14px] font-semibold">
                Temporary Password
                <div className="relative mt-1.5">
                  <input
                    required
                    minLength={6}
                    type={showTemporaryPassword ? "text" : "password"}
                    value={values.password}
                    onChange={(event) =>
                      setValues({ ...values, password: event.target.value })
                    }
                    className="w-full rounded-lg border border-[#cfd8e3] px-3 py-2 pr-10 text-[14px] outline-none focus:border-[#c43b43]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTemporaryPassword((visible) => !visible)}
                    aria-label={showTemporaryPassword ? "Hide password" : "Show password"}
                    title={showTemporaryPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 grid w-10 place-items-center text-[#7d8797] hover:text-[#151922]"
                  >
                    {showTemporaryPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setShowTemporaryPassword(false);
                }}
                className="min-h-9 rounded-lg border border-[#cfd8e3] px-3 text-[14px] font-semibold"
              >
                Cancel
              </button>
              <button
                disabled={saving}
                aria-busy={saving || undefined}
                className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-[#c43b43] px-3 text-[14px] font-semibold text-white disabled:opacity-50"
              >
                {saving && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
                {saving ? "Creating…" : "Create User"}
              </button>
            </div>
          </form>
        </div>
      )}
      {confirmCreate && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-[#151922]/40 p-4">
          <section
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl"
          >
            <h2 className="text-[16px] font-semibold">Confirm User Creation</h2>
            <p className="mt-2 text-[14px] leading-5 text-[#667085]">
              Create this{" "}
              {displayRole(values.role)}{" "}
              account?
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmCreate(false)}
                className="min-h-9 rounded-lg border border-[#cfd8e3] px-3 text-[14px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void createUser()}
                className="min-h-9 rounded-lg bg-[#c43b43] px-3 text-[14px] font-semibold text-white"
              >
                Confirm
              </button>
            </div>
          </section>
        </div>
      )}
      {confirmEdit && editingUser && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-[#151922]/40 p-4">
          <section
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl"
          >
            <h2 className="text-[16px] font-semibold">Save User Changes?</h2>
            <p className="mt-2 text-[14px] leading-5 text-[#667085]">
              Update the account details for {editingUser.full_name}?
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmEdit(false)}
                className="min-h-9 rounded-lg border border-[#cfd8e3] px-3 text-[14px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void updateUser()}
                className="min-h-9 rounded-lg bg-[#c43b43] px-3 text-[14px] font-semibold text-white hover:bg-[#ab3038]"
              >
                Confirm
              </button>
            </div>
          </section>
        </div>
      )}
      {confirmSignOut && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-[#151922]/40 p-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="sign-out-confirmation-title"
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl"
          >
            <h2
              id="sign-out-confirmation-title"
              className="text-[16px] font-semibold"
            >
              Sign Out?
            </h2>
            <p className="mt-2 text-[14px] leading-5 text-[#667085]">
              Are you sure you want to sign out of this account?
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={signingOut}
                onClick={() => setConfirmSignOut(false)}
                className="min-h-9 rounded-lg border border-[#cfd8e3] px-3 text-[14px] font-semibold disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={signingOut}
                onClick={() => void signOut()}
                className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-[#c43b43] px-3 text-[14px] font-semibold text-white hover:bg-[#ab3038] disabled:opacity-60"
              >
                {signingOut && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
                {signingOut ? "Signing out..." : "Sign Out"}
              </button>
            </div>
          </section>
        </div>
      )}
      {pendingAction && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-[#151922]/40 p-4">
          <section
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl"
          >
            <h2 className="text-[16px] font-semibold">
              Confirm Account Action
            </h2>
            <p className="mt-2 text-[14px] leading-5 text-[#667085]">
              {actionCopy}
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingAction(null)}
                className="min-h-9 rounded-lg border border-[#cfd8e3] px-3 text-[14px] font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void manageUser()}
                className={`min-h-9 rounded-lg px-3 text-[14px] font-semibold text-white ${pendingAction.action === "delete" ? "bg-[#b42318] hover:bg-[#8f1c13]" : pendingAction.action === "ban" ? "bg-[#b96c00] hover:bg-[#925500]" : "bg-[#218b55] hover:bg-[#176d42]"}`}
              >
                Confirm
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
