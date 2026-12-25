import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HuswellWorkspace } from "@/components/huswell-workspace";
import { requireWorkspaceAccess } from "@/lib/supabase/workspace-access";
import { workspacePageTitle, workspacePageView } from "@/lib/workspace-pages";

type Props = { params: Promise<{ page: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const view = workspacePageView(`/${(await params).page}`);
  return view ? { title: workspacePageTitle(view) } : {};
}

export default async function WorkspacePage({ params }: Props) {
  const path = `/${(await params).page}`;
  const view = workspacePageView(path);
  if (!view) notFound();

  const access = await requireWorkspaceAccess(path);
  // The workspace checks the role and falls back to its first page.
  return <HuswellWorkspace {...access} initialView={view} />;
}
