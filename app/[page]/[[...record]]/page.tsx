import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HuswellWorkspace } from "@/components/huswell-workspace";
import { requireWorkspaceAccess } from "@/lib/supabase/workspace-access";
import { isRecordPath, workspacePageTitle, workspacePageView } from "@/lib/workspace-pages";

type Props = { params: Promise<{ page: string; record?: string[] }> };

/** The page, or one record inside it such as a Production project. */
const addressOf = async (params: Props["params"]) => {
  const { page, record = [] } = await params;
  return `/${[page, ...record].join("/")}`;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const view = workspacePageView(await addressOf(params));
  return view ? { title: workspacePageTitle(view) } : {};
}

export default async function WorkspacePage({ params }: Props) {
  const path = await addressOf(params);
  const view = workspacePageView(path);
  if (!view) notFound();

  const access = await requireWorkspaceAccess(path);
  // The workspace checks the role and falls back to its first page.
  return <HuswellWorkspace {...access} initialView={view} initialRecordPath={isRecordPath(path) ? path : null} />;
}
