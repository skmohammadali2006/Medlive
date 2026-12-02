import React, { useEffect, useState } from "react";
import type { AdminIdentity, AdminRoleKey } from "@medlive/admin-shared";
import { Download, Lock, RefreshCw, ShieldCheck, UserPlus } from "lucide-react";
import { apiRequest, badgeTone, formatDateTime, formatInr, shortId } from "../api/client";

/* ============================================================================
 * 6) Walk & Earn Governance Page
 * ========================================================================== */
export function WalkEarnPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{
    summary: { total_steps: number; active_coin_liability: number; active_config: Record<string, unknown> | null };
    daily_logs: Array<Record<string, unknown>>;
    risk_flags: Array<Record<string, unknown>>;
    reward_configs: Array<Record<string, unknown>>;
  } | null>(null);
  const [coinsPer1000, setCoinsPer1000] = useState("20");
  const [dailyCap, setDailyCap] = useState("30000");
  const [paused, setPaused] = useState(false);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<typeof data>("/api/walk-earn");
      setData(res);
      if (res?.summary.active_config) {
        setCoinsPer1000(String(res.summary.active_config.coins_per_1000_steps ?? 20));
        setDailyCap(String(res.summary.active_config.daily_step_cap ?? 30000));
        setPaused(Boolean(res.summary.active_config.is_campaign_paused));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load Walk & Earn governance");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const proposeConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    try {
      const res = await apiRequest<{ approval_id: string }>("/api/walk-earn/config/propose", {
        method: "POST",
        body: JSON.stringify({
          coins_per_1000_steps: Number(coinsPer1000),
          daily_step_cap: Number(dailyCap),
          is_campaign_paused: paused,
          reason,
        }),
      });
      setNotice(`Walk&Earn reward rule update queued for co-approval (${shortId(res.approval_id)}).`);
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proposal failed");
    }
  };

  const moderateFlag = async (id: string, status: "cleared" | "frozen") => {
    const note = window.prompt(`Investigation note for marking flag '${status}':`);
    if (!note || note.trim().length < 4) return;
    await apiRequest(`/api/walk-earn/risk-flags/${id}/moderate`, {
      method: "POST",
      body: JSON.stringify({ status, note }),
    });
    await load();
  };

  if (!data) return error ? <div className="banner danger">{error}</div> : <div className="card">Loading Walk &amp; Earn telemetry...</div>;
  const canConfig = identity.effectivePermissions.includes("walk.config_change");
  const canMod = identity.effectivePermissions.includes("walk.moderate");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Walk &amp; Earn Governance</h1>
          <p className="page-subtitle">Patient-only step economy, anti-abuse risk queue &amp; versioned reward caps</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="kpi-grid">
        <div className="card"><div className="kpi-label">Lifetime Sampled Steps</div><div className="kpi-value num">{data.summary.total_steps.toLocaleString("en-IN")}</div></div>
        <div className="card"><div className="kpi-label">Active Coin Liability</div><div className="kpi-value num">{data.summary.active_coin_liability.toLocaleString("en-IN")}</div></div>
        <div className="card"><div className="kpi-label">Open Risk Flags</div><div className="kpi-value num">{data.risk_flags.filter((f) => f.status === "open").length}</div></div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Propose Reward Config Change (2-Person Approval)</h3>
          <form onSubmit={proposeConfig} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <label style={{ flex: 1, fontSize: 12 }}>Coins / 1000 steps
                <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={coinsPer1000} onChange={(e) => setCoinsPer1000(e.target.value)} />
              </label>
              <label style={{ flex: 1, fontSize: 12 }}>Daily Step Cap
                <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={dailyCap} onChange={(e) => setDailyCap(e.target.value)} />
              </label>
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
              Pause Walk&amp;Earn coin generation &amp; redemptions
            </label>
            <input className="input" placeholder="Governance reason (min 6 chars)..." value={reason} onChange={(e) => setReason(e.target.value)} required />
            <button type="submit" className="btn btn-primary" disabled={!canConfig}>Propose Reward Version</button>
          </form>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Suspicious Step / Sync Risk Queue</h3>
          <table>
            <thead><tr><th>Patient</th><th>Date</th><th>Steps</th><th>Flag</th><th>Status</th><th>Moderate</th></tr></thead>
            <tbody>
              {data.risk_flags.length === 0 ? (
                <tr><td colSpan={6} className="kpi-meta">No Walk&amp;Earn risk alerts.</td></tr>
              ) : (
                data.risk_flags.map((f) => (
                  <tr key={String(f.id)}>
                    <td className="mono">{shortId(String(f.patient_id))}</td>
                    <td className="num">{String(f.activity_date)}</td>
                    <td className="num">{Number(f.steps_reported)}</td>
                    <td>{String(f.flag_type)}</td>
                    <td><span className={`badge ${badgeTone(String(f.status))}`}>{String(f.status)}</span></td>
                    <td style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-sm" disabled={!canMod} onClick={() => moderateFlag(String(f.id), "cleared")}>Clear</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={!canMod} onClick={() => moderateFlag(String(f.id), "frozen")}>Freeze</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 7) Medical Records, Prescriptions & R2 Document Audit Page
 * ========================================================================== */
export function MedicalRecordsPage() {
  const [reason, setReason] = useState("");
  const [data, setData] = useState<{ vault_documents: Array<Record<string, unknown>>; prescriptions: Array<Record<string, unknown>>; r2_binding_configured: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (auditReason = "") => {
    setError(null);
    try {
      const qs = auditReason.trim().length >= 5 ? `?reason=${encodeURIComponent(auditReason.trim())}` : "";
      const res = await apiRequest<typeof data>(`/api/records${qs}`);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Restricted clinical permission or fresh passkey MFA required");
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (error) return <div className="banner danger"><Lock size={16} /> {error}</div>;
  if (!data) return <div className="card">Loading authorized records &amp; prescriptions...</div>;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Medical Records, Prescriptions &amp; R2 Vault Audit</h1>
          <p className="page-subtitle">Clinical-admin restricted metadata queue • R2 Binding: {data.r2_binding_configured ? "Active" : "Not attached"}</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input className="input" placeholder="Log explicit clinical reason..." value={reason} onChange={(e) => setReason(e.target.value)} />
          <button type="button" className="btn btn-primary" onClick={() => load(reason)}>Audit Access</button>
        </div>
      </div>

      <div className="grid-2">
        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Issued Prescriptions ({data.prescriptions.length})</h3>
          <table>
            <thead><tr><th>Rx ID</th><th>Consultation</th><th>PDF Storage Path</th><th>Signed</th></tr></thead>
            <tbody>
              {data.prescriptions.map((rx) => (
                <tr key={String(rx.id)}>
                  <td className="mono">{shortId(String(rx.id))}</td>
                  <td className="mono">{shortId(String(rx.consultation_id))}</td>
                  <td className="mono">{String(rx.pdf_storage_path || "Pending PDF")}</td>
                  <td className="num">{formatDateTime(String(rx.signed_at || rx.created_at))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Patient Health Vault Files ({data.vault_documents.length})</h3>
          <table>
            <thead><tr><th>Title</th><th>Type</th><th>Mime</th><th>Storage Key</th></tr></thead>
            <tbody>
              {data.vault_documents.map((doc) => (
                <tr key={String(doc.id)}>
                  <td>{String(doc.title || doc.file_name || "Document")}</td>
                  <td><span className="badge neutral">{String(doc.record_type || "file")}</span></td>
                  <td className="mono">{String(doc.mime_type || "—")}</td>
                  <td className="mono">{shortId(String(doc.storage_path || "—"))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 8) CareCore AI Monitoring & Prompt Governance Page
 * ========================================================================== */
export function CareCoreAiPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{
    telemetry: { total_recent_queries: number; by_urgency: Record<string, number>; by_specialty: Record<string, number>; active_prompt: Record<string, unknown> | null };
    logs: Array<Record<string, unknown>>;
    prompt_versions: Array<Record<string, unknown>>;
    safety_reviews: Array<Record<string, unknown>>;
  } | null>(null);
  const [modelName, setModelName] = useState("gemini-2.5-flash");
  const [promptText, setPromptText] = useState("");
  const [isPaused, setIsPaused] = useState(false);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<typeof data>("/api/carecore-ai");
      setData(res);
      if (res?.telemetry.active_prompt) {
        setModelName(String(res.telemetry.active_prompt.model_name ?? "gemini-2.5-flash"));
        setPromptText(String(res.telemetry.active_prompt.system_prompt ?? ""));
        setIsPaused(Boolean(res.telemetry.active_prompt.is_paused));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load CareCore AI telemetry");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const proposePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    try {
      const res = await apiRequest<{ approval_id: string }>("/api/carecore-ai/prompts/propose", {
        method: "POST",
        body: JSON.stringify({ model_name: modelName, system_prompt: promptText, is_paused: isPaused, reason }),
      });
      setNotice(`CareCore AI prompt governance proposal queued (${shortId(res.approval_id)}).`);
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proposal failed");
    }
  };

  if (!data) return error ? <div className="banner danger">{error}</div> : <div className="card">Loading CareCore AI telemetry...</div>;
  const canEditAi = identity.effectivePermissions.includes("ai.config_change");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">CareCore AI Monitoring &amp; Prompt Governance</h1>
          <p className="page-subtitle">Triage urgency distribution, safety flags &amp; two-person approved system prompt versions</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="kpi-grid">
        <div className="card"><div className="kpi-label">Recent Triage Queries</div><div className="kpi-value num">{data.telemetry.total_recent_queries}</div></div>
        <div className="card"><div className="kpi-label">Urgent / High-Risk Alerts</div><div className="kpi-value num">{Number(data.telemetry.by_urgency.urgent ?? 0)}</div></div>
        <div className="card"><div className="kpi-label">Active Prompt Version</div><div className="kpi-value num">v{Number(data.telemetry.active_prompt?.version_num ?? 1)}</div></div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Propose Prompt / Safety Kill-Switch (2-Person Approval)</h3>
          <form onSubmit={proposePrompt} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <input className="input" value={modelName} onChange={(e) => setModelName(e.target.value)} placeholder="Model name" />
            <textarea className="textarea" value={promptText} onChange={(e) => setPromptText(e.target.value)} placeholder="CareCore AI safety-bounded system prompt..." />
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={isPaused} onChange={(e) => setIsPaused(e.target.checked)} />
              Emergency safety pause CareCore AI responses
            </label>
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Change note / clinical rationale (min 6 chars)..." required />
            <button type="submit" className="btn btn-primary" disabled={!canEditAi}>Propose AI Config Version</button>
          </form>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Recent Triage Requests</h3>
          <table>
            <thead><tr><th>Urgency</th><th>Specialty</th><th>Patient Query</th><th>Time</th></tr></thead>
            <tbody>
              {data.logs.slice(0, 12).map((l) => (
                <tr key={String(l.id)}>
                  <td><span className={`badge ${badgeTone(l.urgency_level === "urgent" ? "critical" : "neutral")}`}>{String(l.urgency_level || "routine")}</span></td>
                  <td>{String(l.detected_specialty || "General")}</td>
                  <td>{String(l.user_prompt || "").slice(0, 56)}…</td>
                  <td className="num">{formatDateTime(String(l.created_at))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 9) Communications & Moderation Page
 * ========================================================================== */
export function CommunicationsPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{ campaigns: Array<Record<string, unknown>>; moderation_reports: Array<Record<string, unknown>> } | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [audience, setAudience] = useState("all_patients");
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    const res = await apiRequest<typeof data>("/api/communications");
    setData(res);
  };

  useEffect(() => {
    load();
  }, []);

  const sendCampaign = async (mode: "draft" | "send_now") => {
    await apiRequest("/api/communications/campaigns", {
      method: "POST",
      body: JSON.stringify({ title, body, audience, mode }),
    });
    setNotice(mode === "send_now" ? "Campaign recorded & queued for delivery." : "Draft saved cleanly.");
    setTitle("");
    setBody("");
    await load();
  };

  const moderate = async (id: string, status: "warned" | "blocked" | "dismissed") => {
    const resolutionNote = window.prompt(`Moderation resolution note (${status}):`) ?? "";
    await apiRequest(`/api/communications/moderation/${id}/decide`, {
      method: "POST",
      body: JSON.stringify({ status, resolution_note: resolutionNote }),
    });
    await load();
  };

  if (!data) return <div className="card">Loading communications &amp; moderation...</div>;
  const canSend = identity.effectivePermissions.includes("comms.send");
  const canModerate = identity.effectivePermissions.includes("comms.moderate");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Communication &amp; Moderation</h1>
          <p className="page-subtitle">Platform push/banner announcements and abuse/spam moderation queue</p>
        </div>
      </div>
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Announcement Composer</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <select className="select" value={audience} onChange={(e) => setAudience(e.target.value)}>
              <option value="all_patients">All Patients</option>
              <option value="all_doctors">All Doctors</option>
              <option value="emergency_broadcast">Emergency Broadcast</option>
            </select>
            <input className="input" placeholder="Headline..." value={title} onChange={(e) => setTitle(e.target.value)} />
            <textarea className="textarea" placeholder="Message body..." value={body} onChange={(e) => setBody(e.target.value)} />
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn" disabled={!canSend} onClick={() => sendCampaign("draft")}>Save Draft</button>
              <button type="button" className="btn btn-primary" disabled={!canSend} onClick={() => sendCampaign("send_now")}>Dispatch Campaign</button>
            </div>
          </div>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Moderation Reports Queue</h3>
          <table>
            <thead><tr><th>Type</th><th>Target</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              {data.moderation_reports.length === 0 ? (
                <tr><td colSpan={4} className="kpi-meta">No active abuse or spam reports.</td></tr>
              ) : (
                data.moderation_reports.map((r) => (
                  <tr key={String(r.id)}>
                    <td>{String(r.report_type)}</td>
                    <td className="mono">{shortId(String(r.target_user_id))}</td>
                    <td><span className={`badge ${badgeTone(String(r.status))}`}>{String(r.status)}</span></td>
                    <td style={{ display: "flex", gap: 4 }}>
                      <button type="button" className="btn btn-sm" disabled={!canModerate} onClick={() => moderate(String(r.id), "warned")}>Warn</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={!canModerate} onClick={() => moderate(String(r.id), "blocked")}>Block</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 10) Support & Escalations Page
 * ========================================================================== */
export function SupportPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{ tickets: Array<Record<string, unknown>>; case_notes: Array<Record<string, unknown>> } | null>(null);
  const canRespond = identity.effectivePermissions.includes("support.respond");

  const load = async () => {
    const res = await apiRequest<typeof data>("/api/support");
    setData(res);
  };

  useEffect(() => {
    load();
  }, []);

  const addNote = async (source: string, id: string) => {
    const note = window.prompt("Internal staff case note / escalation resolution:");
    if (!note || note.trim().length < 3) return;
    await apiRequest(`/api/support/${source}/${id}/note`, {
      method: "POST",
      body: JSON.stringify({ internal_note: note, ticket_status: "in_review", priority: "high" }),
    });
    await load();
  };

  if (!data) return <div className="card">Loading unified support desk...</div>;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Support &amp; Escalations</h1>
          <p className="page-subtitle">Unified Patient + Doctor tickets with cross-team internal case notes</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>App</th><th>Subject</th><th>Category</th><th>Status</th><th>Created</th><th>Action</th></tr></thead>
          <tbody>
            {data.tickets.map((t) => (
              <tr key={String(t.id)}>
                <td><span className="badge info">{String(t.source_project)}</span></td>
                <td><strong>{String(t.subject || "Support request")}</strong></td>
                <td>{String(t.category || "general")}</td>
                <td><span className={`badge ${badgeTone(String(t.status))}`}>{String(t.status || "open")}</span></td>
                <td className="num">{formatDateTime(String(t.created_at))}</td>
                <td>
                  <button type="button" className="btn btn-sm" disabled={!canRespond} onClick={() => addNote(String(t.source_project), String(t.id))}>
                    Add Staff Note
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ============================================================================
 * 11) Analytics & Reports Page
 * ========================================================================== */
export function AnalyticsPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{
    funnel: Record<string, number>;
    daily_series: Array<{ date: string; consultations: number; completed: number; revenue_paise: number }>;
    by_specialty: Record<string, number>;
  } | null>(null);

  useEffect(() => {
    apiRequest<typeof data>("/api/analytics").then(setData).catch(() => setData(null));
  }, []);

  const exportReport = async (format: "csv" | "json") => {
    const res = await apiRequest<string | Record<string, unknown>>(`/api/analytics/export?format=${format}`);
    const content = typeof res === "string" ? res : JSON.stringify(res, null, 2);
    const blob = new Blob([content], { type: format === "csv" ? "text/csv" : "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `medlive-report.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!data) return <div className="card">Loading platform analytics...</div>;
  const canExport = identity.effectivePermissions.includes("analytics.export");
  const maxConsults = Math.max(1, ...data.daily_series.map((d) => d.consultations));

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Analytics &amp; Reports</h1>
          <p className="page-subtitle">Acquisition, completion funnel, specialty mix &amp; auditable exports</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="btn" disabled={!canExport} onClick={() => exportReport("csv")}><Download size={14} /> Export CSV</button>
          <button type="button" className="btn btn-primary" disabled={!canExport} onClick={() => exportReport("json")}><Download size={14} /> Export JSON</button>
        </div>
      </div>

      <div className="kpi-grid">
        {Object.entries(data.funnel).map(([k, v]) => (
          <div key={k} className="card">
            <div className="kpi-label">{k.replace(/_/g, " ")}</div>
            <div className="kpi-value num">{Number(v).toLocaleString("en-IN")}</div>
          </div>
        ))}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>Daily Consultations &amp; Revenue Trend (Last 14 Days)</h3>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 10, height: 170, paddingTop: 12 }}>
          {data.daily_series.map((d) => (
            <div key={d.date} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
              <div style={{ fontSize: 11 }} className="num">{d.consultations}</div>
              <div
                title={`${d.date}: ${d.consultations} requests, ${formatInr(d.revenue_paise)}`}
                style={{
                  width: "100%",
                  maxWidth: 42,
                  height: `${Math.max(8, Math.round((d.consultations / maxConsults) * 115))}px`,
                  background: "var(--accent-primary)",
                  borderRadius: "6px 6px 2px 2px",
                }}
              />
              <div style={{ fontSize: 10, color: "var(--text-muted)" }} className="num">{d.date.slice(5)}</div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 12) App Config & Feature Flags Page
 * ========================================================================== */
export function AppConfigPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{ medlive_patient: Array<Record<string, unknown>>; medlive_doctor: Array<Record<string, unknown>> } | null>(null);
  const [targetApp, setTargetApp] = useState<"medlive_patient" | "medlive_doctor">("medlive_patient");
  const [jsonText, setJsonText] = useState("{}");
  const [summary, setSummary] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const res = await apiRequest<typeof data>("/api/config");
    setData(res);
    const list = res?.[targetApp] ?? [];
    const active = list.find((v) => Boolean(v.is_active)) ?? list[0];
    if (active?.config) setJsonText(JSON.stringify(active.config, null, 2));
  };

  useEffect(() => {
    load();
  }, [targetApp]);

  const publish = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    try {
      const parsed = JSON.parse(jsonText);
      const res = await apiRequest<{ queued_for_approval?: boolean; approval_id?: string }>("/api/config/update", {
        method: "POST",
        body: JSON.stringify({ app_target: targetApp, config: parsed, change_summary: summary }),
      });
      setNotice(
        res.queued_for_approval
          ? `Pricing/fee change detected -> queued for two-person co-approval (${shortId(res.approval_id)}).`
          : `New remote configuration published cleanly for ${targetApp}.`,
      );
      setSummary("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid JSON or permission error");
    }
  };

  const canUpdate = identity.effectivePermissions.includes("config.update");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">App Config &amp; Feature Flags</h1>
          <p className="page-subtitle">Versioned remote settings with automatic pricing two-person guardrails</p>
        </div>
        <select className="select" value={targetApp} onChange={(e) => setTargetApp(e.target.value as "medlive_patient" | "medlive_doctor")}>
          <option value="medlive_patient">medlive_patient (Patient App)</option>
          <option value="medlive_doctor">medlive_doctor (Doctor App)</option>
        </select>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Publish Remote Config Version</h3>
          <form onSubmit={publish} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <textarea className="textarea mono" style={{ minHeight: 240 }} value={jsonText} onChange={(e) => setJsonText(e.target.value)} />
            <input className="input" placeholder="Change summary (min 5 chars)..." value={summary} onChange={(e) => setSummary(e.target.value)} required />
            <button type="submit" className="btn btn-primary" disabled={!canUpdate}>Publish / Propose Update</button>
          </form>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Version History</h3>
          <table>
            <thead><tr><th>Version</th><th>Active</th><th>Summary</th><th>Published</th></tr></thead>
            <tbody>
              {(data?.[targetApp] ?? []).map((v) => (
                <tr key={String(v.id)}>
                  <td className="num">v{Number(v.version_num)}</td>
                  <td><span className={`badge ${v.is_active ? "success" : "neutral"}`}>{v.is_active ? "Active" : "Archived"}</span></td>
                  <td>{String(v.change_summary)}</td>
                  <td className="num">{formatDateTime(String(v.created_at))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 13) Infrastructure & Health Page
 * ========================================================================== */
export function InfrastructurePage() {
  const [data, setData] = useState<{
    checked_at: string;
    environment: string;
    services: Array<{ id: string; name: string; configured: boolean; ok: boolean; latencyMs: number; detail: string }>;
    incidents: Array<Record<string, unknown>>;
  } | null>(null);

  const load = async () => {
    const res = await apiRequest<typeof data>("/api/infrastructure/health");
    setData(res);
  };

  useEffect(() => {
    load();
  }, []);

  const ackIncident = async (id: string, status: "acknowledged" | "resolved") => {
    await apiRequest(`/api/infrastructure/incidents/${id}/ack`, {
      method: "POST",
      body: JSON.stringify({ status }),
    });
    await load();
  };

  if (!data) return <div className="card">Running live cross-cloud infrastructure probes...</div>;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Infrastructure &amp; Service Health</h1>
          <p className="page-subtitle">Live Supabase REST reachability, R2 bindings &amp; Cloudflare Access status ({data.environment})</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Run Live Probe</button>
      </div>

      <div className="kpi-grid">
        {data.services.map((svc) => (
          <div key={svc.id} className="card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="kpi-label">{svc.name}</span>
              <span className={`badge ${svc.ok ? "success" : "danger"}`}>{svc.ok ? "Healthy" : "Degraded"}</span>
            </div>
            <div className="kpi-value num">{svc.latencyMs} ms</div>
            <div className="kpi-meta">{svc.detail}</div>
          </div>
        ))}
      </div>

      <div className="card table-wrap">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>Platform Incidents</h3>
        <table>
          <thead><tr><th>Severity</th><th>Component</th><th>Title</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            {data.incidents.length === 0 ? (
              <tr><td colSpan={5} className="kpi-meta">Zero open infrastructure incidents.</td></tr>
            ) : (
              data.incidents.map((inc) => (
                <tr key={String(inc.id)}>
                  <td><span className={`badge ${badgeTone(String(inc.severity))}`}>{String(inc.severity)}</span></td>
                  <td>{String(inc.component)}</td>
                  <td>{String(inc.title)}</td>
                  <td><span className={`badge ${badgeTone(String(inc.status))}`}>{String(inc.status)}</span></td>
                  <td style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="btn btn-sm" onClick={() => ackIncident(String(inc.id), "acknowledged")}>Ack</button>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => ackIncident(String(inc.id), "resolved")}>Resolve</button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ============================================================================
 * 14) Security, Team RBAC & Two-Person Approvals Page
 * ========================================================================== */
export function SecurityPage({
  identity,
  onIdentityRefresh,
}: {
  identity: AdminIdentity;
  onIdentityRefresh: () => void;
}) {
  const [data, setData] = useState<{
    roles: Array<{ key: AdminRoleKey; label: string; privileged: boolean; summary: string }>;
    admin_users: Array<Record<string, unknown>>;
    invitations: Array<Record<string, unknown>>;
    approvals: Array<Record<string, unknown>>;
  } | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<AdminRoleKey>("patient_support");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<typeof data>("/api/security");
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load security workspace");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const inviteAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest("/api/security/invite", {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail, full_name: inviteName, role_key: inviteRole }),
      });
      setNotice(`Invited ${inviteEmail} cleanly as ${inviteRole}.`);
      setInviteEmail("");
      setInviteName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invite failed");
    }
  };

  const decideApproval = async (id: string, decision: "approve" | "reject") => {
    const note = window.prompt(`Co-approval decision note (${decision}):`) ?? "";
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/security/approvals/${id}/decide`, {
        method: "POST",
        body: JSON.stringify({ decision, note }),
      });
      setNotice(`Approval ${shortId(id)} marked '${decision}'.`);
      await load();
      onIdentityRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Decision rejected by RBAC/Two-person policy");
    }
  };

  const revokeSessions = async (adminId: string) => {
    await apiRequest(`/api/security/users/${adminId}/revoke-sessions`, { method: "POST" });
    setNotice(`All sessions revoked immediately for admin ${shortId(adminId)}.`);
    await load();
  };

  if (!data) return error ? <div className="banner danger">{error}</div> : <div className="card">Loading Security &amp; Approvals...</div>;
  const canTeam = identity.effectivePermissions.includes("security.team_manage");
  const canApprove = identity.effectivePermissions.includes("security.approvals_review");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Security, RBAC &amp; Two-Person Approvals</h1>
          <p className="page-subtitle">Invited-only team access, passkey enforcement &amp; dual-control execution inbox</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="card table-wrap">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>Two-Person Approval Queue</h3>
        <table>
          <thead><tr><th>Action</th><th>Summary</th><th>Reason</th><th>Status</th><th>Requester</th><th>Co-Approve</th></tr></thead>
          <tbody>
            {data.approvals.length === 0 ? (
              <tr><td colSpan={6} className="kpi-meta">No pending or historical high-risk approval requests.</td></tr>
            ) : (
              data.approvals.map((a) => {
                const isSelf = String(a.requested_by) === identity.admin.id;
                const isPending = a.status === "pending";
                return (
                  <tr key={String(a.id)}>
                    <td className="mono">{String(a.action_key)}</td>
                    <td>{String(a.summary)}</td>
                    <td>{String(a.reason)}</td>
                    <td><span className={`badge ${badgeTone(String(a.status))}`}>{String(a.status)}</span></td>
                    <td className="mono">{shortId(String(a.requested_by))}</td>
                    <td style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={!canApprove || !isPending || isSelf}
                        title={isSelf ? "Self-approval blocked by two-person rule" : "Co-approve and execute"}
                        onClick={() => decideApproval(String(a.id), "approve")}
                      >
                        <ShieldCheck size={13} /> Co-Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={!canApprove || !isPending || isSelf}
                        onClick={() => decideApproval(String(a.id), "reject")}
                      >
                        Reject
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Invite Team Member (Cloudflare Access + Passkey)</h3>
          <form onSubmit={inviteAdmin} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <input className="input" type="email" placeholder="Approved corporate email..." value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} required />
            <input className="input" placeholder="Full Name..." value={inviteName} onChange={(e) => setInviteName(e.target.value)} required />
            <select className="select" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as AdminRoleKey)}>
              {data.roles.map((r) => (
                <option key={r.key} value={r.key}>{r.label} ({r.key})</option>
              ))}
            </select>
            <button type="submit" className="btn btn-primary" disabled={!canTeam}><UserPlus size={14} /> Send Admin Invitation</button>
          </form>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Active Administrator Directory</h3>
          <table>
            <thead><tr><th>Name / Email</th><th>Role</th><th>Passkey MFA</th><th>Status</th><th>Sessions</th></tr></thead>
            <tbody>
              {data.admin_users.map((u) => (
                <tr key={String(u.id)}>
                  <td><strong>{String(u.full_name)}</strong><div className="kpi-meta">{String(u.email)}</div></td>
                  <td><span className="badge info">{String(u.role_key)}</span></td>
                  <td><span className={`badge ${u.passkey_enrolled ? "success" : "warning"}`}>{u.passkey_enrolled ? "Enrolled" : "Pending"}</span></td>
                  <td><span className={`badge ${badgeTone(String(u.status))}`}>{String(u.status)}</span></td>
                  <td>
                    <button type="button" className="btn btn-sm btn-danger" disabled={!canTeam} onClick={() => revokeSessions(String(u.id))}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 15) Audit & Activity Logs Page
 * ========================================================================== */
export function AuditLogsPage() {
  const [moduleKey, setModuleKey] = useState("all");
  const [resultFilter, setResultFilter] = useState("all");
  const [logs, setLogs] = useState<Array<Record<string, unknown>>>([]);

  const load = async () => {
    const params = new URLSearchParams();
    if (moduleKey !== "all") params.set("module_key", moduleKey);
    if (resultFilter !== "all") params.set("result", resultFilter);
    const res = await apiRequest<{ logs: Array<Record<string, unknown>> }>(`/api/audit?${params.toString()}`);
    setLogs(res.logs ?? []);
  };

  useEffect(() => {
    load();
  }, [moduleKey, resultFilter]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Immutable Audit &amp; Security Logs</h1>
          <p className="page-subtitle">Append-only database trail protected against UPDATE/DELETE triggers</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <select className="select" value={moduleKey} onChange={(e) => setModuleKey(e.target.value)}>
            <option value="all">All Modules</option>
            <option value="patients">Patients</option>
            <option value="doctors">Doctors</option>
            <option value="consultations">Consultations</option>
            <option value="finance">Finance</option>
            <option value="medical_records">Medical Records</option>
            <option value="carecore_ai">CareCore AI</option>
            <option value="security">Security</option>
          </select>
          <select className="select" value={resultFilter} onChange={(e) => setResultFilter(e.target.value)}>
            <option value="all">All Results</option>
            <option value="success">Success</option>
            <option value="denied">Denied / Blocked</option>
            <option value="queued_approval">Queued Approval</option>
            <option value="failed">Failed</option>
          </select>
        </div>
      </div>

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Timestamp</th><th>Administrator</th><th>Action</th><th>Module</th><th>Target</th><th>Result</th><th>Reason / Detail</th></tr></thead>
          <tbody>
            {logs.map((l) => (
              <tr key={String(l.id)}>
                <td className="num">{formatDateTime(String(l.created_at))}</td>
                <td>{String(l.admin_email)} <span className="kpi-meta">({String(l.admin_role)})</span></td>
                <td className="mono">{String(l.action)}</td>
                <td>{String(l.module_key)}</td>
                <td className="mono">{shortId(String(l.target_id || "—"))}</td>
                <td><span className={`badge ${badgeTone(String(l.result))}`}>{String(l.result)}</span></td>
                <td>{String(l.reason || l.error_detail || "—")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ============================================================================
 * 16) Admin Profile & Passkey Session Page
 * ========================================================================== */
export function ProfilePage({ identity }: { identity: AdminIdentity }) {
  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Admin Identity &amp; Passkey Session</h1>
          <p className="page-subtitle">Verified via Cloudflare Access Zero-Trust + Admin Authorization API</p>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Administrator Profile</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13.5 }}>
            <div><strong>Name:</strong> {identity.admin.full_name}</div>
            <div><strong>Email:</strong> {identity.admin.email}</div>
            <div><strong>Role:</strong> <span className="badge info">{identity.admin.role_key}</span></div>
            <div><strong>Auth Method:</strong> {identity.cfAccess.authMethod}</div>
            <div><strong>Passkey / Hardware MFA:</strong> <span className={`badge ${identity.cfAccess.mfaVerified ? "success" : "warning"}`}>{identity.cfAccess.mfaVerified ? "Verified" : "Unverified"}</span></div>
            <div><strong>Country:</strong> {identity.cfAccess.country ?? "—"}</div>
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Effective Granted Permissions ({identity.effectivePermissions.length})</h3>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {identity.effectivePermissions.map((p) => (
              <span key={p} className="badge neutral mono">{p}</span>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
