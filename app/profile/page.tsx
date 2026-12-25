import { HuswellWorkspace } from "@/components/huswell-workspace";
import { requireWorkspaceAccess } from "@/lib/supabase/workspace-access";
import { redirect } from "next/navigation";

export default async function ProfilePage() {
  const access = await requireWorkspaceAccess("/profile");
  if (access.role === "super_admin") redirect("/super-admin");
  if (["owner", "admin"].includes(access.role))
    return <HuswellWorkspace {...access} initialView="Settings" />;
  // The workspace checks the role and falls back to its first page.
  return <HuswellWorkspace {...access} initialView="Profile" />;
}
