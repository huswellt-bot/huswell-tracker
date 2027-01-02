"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { loadAllRows } from "@/lib/load-all-rows";
import { createClient } from "@/lib/supabase/client";
import type { CommissionAttribution, LeadAttribution } from "@/lib/sales-agent";

/** Only these accounts may ask. The database checks the same thing again. */
const canRead = (role: string) => ["super_admin", "owner", "admin", "sales_pricing_officer"].includes(role);

const NO_LEADS = new Map<string, LeadAttribution>();

/** Who added each lead, by lead. `version` is anything that changes when the leads reload. */
export function useLeadAttributions(organizationId: string, role: string, version?: unknown) {
  const [byLead, setByLead] = useState(NO_LEADS);
  const allowed = canRead(role) && Boolean(organizationId);
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    void loadAllRows((from, to) =>
      createClient().rpc("lead_attributions", { p_organization_id: organizationId }).order("lead_id").range(from, to),
    ).then(({ data, error }) => {
      // The database refuses the actions anyway, so a failed read keeps the last list.
      if (!active || error) return;
      setByLead(new Map(((data ?? []) as unknown as LeadAttribution[]).map((row) => [row.lead_id, row])));
    }, () => {});
    return () => {
      active = false;
    };
  }, [allowed, organizationId, version]);
  return allowed ? byLead : NO_LEADS;
}

/** Shares that belong to someone other than the Sales Origin. `rows` is null until they load. */
export function useCommissionAttributions(organizationId: string, version?: unknown) {
  const [rows, setRows] = useState<CommissionAttribution[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void loadAllRows((from, to) =>
      createClient().rpc("commission_attributions", { p_organization_id: organizationId })
        .order("recorded_at", { ascending: false }).order("allocation_id").range(from, to),
    ).then(({ data, error: failed }) => {
      if (!active) return;
      setError(Boolean(failed));
      if (!failed) setRows((data ?? []) as unknown as CommissionAttribution[]);
    }, () => {
      if (active) setError(true);
    });
    return () => {
      active = false;
    };
  }, [attempt, organizationId, version]);
  const retry = useCallback(() => {
    setError(false);
    setAttempt((current) => current + 1);
  }, []);
  return useMemo(() => ({ rows, error, retry }), [error, retry, rows]);
}
