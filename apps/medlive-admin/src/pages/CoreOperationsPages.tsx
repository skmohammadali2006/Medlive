import React, { useEffect, useState } from "react";
import type { AdminIdentity, AdminModuleKey } from "@medlive/admin-shared";
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert } from "lucide-react";
import { apiRequest, badgeTone, formatDateTime, formatInr, shortId } from "../api/client";
import { DataTable, ReasonActionModal } from "../components/UiPrimitives";

/* ============================================================================
 * 1) Global Overview Dashboard (Section A)
 * ========================================================================== */
interface OverviewResponse {
  dataSources: { adminConfigured: boolean; patientConfigured: boolean; doctorConfigured: boolean };
  stats: Record<string, number>;
  queues: {
    activeConsultations: Array<{ id: string; status: string; specialty?: string; request_type?: string; patient_price_paise?: number; created_at: string }>;
    activeCalls: Array<{ id: string; consultation_id: string; status: string; started_at?: string | null }>;
    openIncidents: Array<{ id: string; severity: string; component: string; title: string; created_at: string }>;
  };
}

export function OverviewPage({
  onOpenConsultation,
  onSelectModule,
}: {
  onOpenConsultation: (id: string) => void;
  onSelectModule?: (m: AdminModuleKey) => void;
}) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<OverviewResponse>("/api/overview");
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load platform overview");
    }
  };

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 25_000);
    return () => window.clearInterval(timer);
  }, []);

  if (error) return <div className="banner danger">{error}</div>;
  if (!data) return <div className="card">Loading real-time Medlive operations overview...</div>;

  const s = data.stats;
  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Medlive Platform Overview</h1>
          <p className="page-subtitle">Real-time control room across Patient App, Doctor App &amp; Admin Control Plane</p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className={`badge ${data.dataSources.adminConfigured ? "success" : "warning"}`}>
            Admin DB {data.dataSources.adminConfigured ? "Live" : "Unconfigured"}
          </span>
          <span className={`badge ${data.dataSources.patientConfigured ? "success" : "warning"}`}>
            Patient DB {data.dataSources.patientConfigured ? "Live" : "Unconfigured"}
          </span>
          <span className={`badge ${data.dataSources.doctorConfigured ? "success" : "warning"}`}>
            Doctor DB {data.dataSources.doctorConfigured ? "Live" : "Unconfigured"}
          </span>
          <button type="button" className="btn" onClick={load}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>

      {/* Quick Action Bar */}
      {onSelectModule ? (
        <div className="card" style={{ padding: "12px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <span className="kpi-label">Quick Actions</span>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-sm" onClick={() => onSelectModule("doctors")}>
              Review Doctor Onboarding ({s.pendingDoctors ?? 0})
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onSelectModule("finance")}>
              Pending Payouts ({(s.pendingDoctorWithdrawalsCount ?? 0) + (s.pendingWalkWithdrawalsCount ?? 0)})
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onSelectModule("security")}>
              Approvals Inbox ({s.pendingApprovalsCount ?? 0})
            </button>
            <button type="button" className="btn btn-sm" onClick={() => onSelectModule("infrastructure")}>
              Critical Alerts ({data.queues.openIncidents.length})
            </button>
          </div>
        </div>
      ) : null}

      <div className="kpi-grid">
        <div className="card">
          <div className="kpi-label">Registered Patients</div>
          <div className="kpi-value num">{s.totalPatients ?? 0}</div>
          <div className="kpi-meta num">Est. active / Walk&amp;Earn users: {s.dailyActiveEstimate ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Doctors (Verified / Total)</div>
          <div className="kpi-value num">{s.verifiedDoctors ?? 0} / {s.totalDoctors ?? 0}</div>
          <div className="kpi-meta num">Online: {s.onlineDoctors ?? 0} • Pending: {s.pendingDoctors ?? 0} • Rejected: {s.rejectedDoctors ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Consultations (Completed / Total)</div>
          <div className="kpi-value num">{s.consultationsCompleted ?? 0} / {s.consultationsRequested ?? 0}</div>
          <div className="kpi-meta num">Cancelled: {s.consultationsCancelled ?? 0} • Expired: {s.consultationsExpired ?? 0} • Live Calls: {s.activeAudioCalls ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Platform Revenue &amp; GTV</div>
          <div className="kpi-value num">{formatInr(s.totalPlatformRevenuePaise ?? 0)}</div>
          <div className="kpi-meta num">GTV: {formatInr(s.grossTransactionVolumePaise ?? 0)} • Paid: {s.successfulPayments ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Wallets &amp; Doctor Liability</div>
          <div className="kpi-value num">{formatInr(s.patientWalletLiabilityPaise ?? 0)}</div>
          <div className="kpi-meta num">Doctor available: {formatInr(s.doctorAvailableEarningsPaise ?? 0)}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Walk&amp;Earn &amp; CareCore AI</div>
          <div className="kpi-value num">{s.walkCoinsIssued ?? 0} coins</div>
          <div className="kpi-meta num">Redeemed: {s.walkCoinsRedeemed ?? 0} • AI requests: {s.carecoreAiRequests ?? 0} (Urgent: {s.carecoreUrgentAlerts ?? 0})</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Live Consultation Queue</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>ID</th><th>Specialty</th><th>Type</th><th>Status</th><th>Fee</th></tr>
              </thead>
              <tbody>
                {data.queues.activeConsultations.length === 0 ? (
                  <tr><td colSpan={5} className="kpi-meta">No active consultations in queue right now.</td></tr>
                ) : (
                  data.queues.activeConsultations.map((c) => (
                    <tr key={c.id} style={{ cursor: "pointer" }} onClick={() => onOpenConsultation(c.id)}>
                      <td className="mono">{shortId(c.id)}</td>
                      <td>{c.specialty || "General"}</td>
                      <td><span className="badge neutral">{c.request_type || "standard"}</span></td>
                      <td><span className={`badge ${badgeTone(c.status)}`}>{c.status}</span></td>
                      <td className="num">{formatInr(c.patient_price_paise)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Active Calls &amp; Open Incidents</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {data.queues.openIncidents.map((inc) => (
              <div key={inc.id} className={`banner ${inc.severity === "critical" ? "danger" : "warning"}`}>
                <span><AlertTriangle size={14} style={{ verticalAlign: "middle", marginRight: 6 }} /><strong>{inc.component}:</strong> {inc.title}</span>
                <span className="mono">{formatDateTime(inc.created_at)}</span>
              </div>
            ))}
            {data.queues.activeCalls.map((call) => (
              <div key={call.id} className="banner">
                <span>Audio Call <span className="mono">{shortId(call.consultation_id)}</span></span>
                <span className={`badge ${badgeTone(call.status)}`}>{call.status}</span>
              </div>
            ))}
            {data.queues.openIncidents.length === 0 && data.queues.activeCalls.length === 0 ? (
              <div className="kpi-meta"><CheckCircle2 size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />All audio channels and backend queues operating normally.</div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 2) Patient Management (Section B — Saved Views, Filters & Bulk Actions)
 * ========================================================================== */
export function PatientsPage({
  identity,
  onOpenPatient,
}: {
  identity: AdminIdentity;
  onOpenPatient: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [languageFilter, setLanguageFilter] = useState("all");
  const [patients, setPatients] = useState<Array<Record<string, unknown>>>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkModal, setBulkModal] = useState<"suspend" | "reactivate" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async (query = q, st = statusFilter, lang = languageFilter) => {
    setError(null);
    const params = new URLSearchParams();
    if (query.trim().length >= 2) params.set("q", query.trim());
    if (st !== "all") params.set("status", st);
    if (lang !== "all") params.set("language", lang);
    try {
      const res = await apiRequest<{ patients: Array<Record<string, unknown>> }>(`/api/patients?${params.toString()}`);
      setPatients(res.patients ?? []);
      setSelectedIds([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load patients");
    }
  };

  useEffect(() => {
    load(q, statusFilter, languageFilter);
  }, [statusFilter, languageFilter]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const executeBulk = async (reason: string) => {
    if (!bulkModal || selectedIds.length === 0) return;
    await apiRequest("/api/patients/bulk-action", {
      method: "POST",
      body: JSON.stringify({ patient_ids: selectedIds, action: bulkModal, reason }),
    });
    setNotice(`Bulk '${bulkModal}' executed cleanly across ${selectedIds.length} accounts.`);
    await load(q, statusFilter, languageFilter);
  };

  const canSuspend = identity.effectivePermissions.includes("patients.suspend");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Patient Management</h1>
          <p className="page-subtitle">Cross-project patient directory, saved views, bulk holds &amp; gated 10-tab dossier</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All Account States</option>
            <option value="active">Active</option>
            <option value="restricted">Restricted</option>
            <option value="suspended">Suspended</option>
          </select>
          <select className="select" value={languageFilter} onChange={(e) => setLanguageFilter(e.target.value)}>
            <option value="all">All Languages</option>
            <option value="en">English</option>
            <option value="hi">Hindi</option>
            <option value="bn">Bengali</option>
          </select>
          <input className="input" placeholder="Search name, phone, locality..." value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className="btn btn-primary" onClick={() => load(q, statusFilter, languageFilter)}>Search</button>
        </div>
      </div>

      {/* Saved Views + Bulk Bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div className="chip-bar">
          <button type="button" className={`chip-btn ${statusFilter === "all" && languageFilter === "all" ? "active" : ""}`} onClick={() => { setStatusFilter("all"); setLanguageFilter("all"); }}>
            All Patients
          </button>
          <button type="button" className={`chip-btn ${statusFilter === "suspended" ? "active" : ""}`} onClick={() => setStatusFilter("suspended")}>
            Suspended Holds
          </button>
          <button type="button" className={`chip-btn ${statusFilter === "restricted" ? "active" : ""}`} onClick={() => setStatusFilter("restricted")}>
            Restricted Accounts
          </button>
          <button type="button" className={`chip-btn ${languageFilter === "bn" ? "active" : ""}`} onClick={() => setLanguageFilter("bn")}>
            Bengali Users
          </button>
        </div>

        {selectedIds.length > 0 ? (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span className="kpi-meta num"><strong>{selectedIds.length}</strong> selected</span>
            <button type="button" className="btn btn-sm btn-danger" disabled={!canSuspend} onClick={() => setBulkModal("suspend")}>
              Bulk Suspend
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={!canSuspend} onClick={() => setBulkModal("reactivate")}>
              Bulk Reactivate
            </button>
          </div>
        ) : null}
      </div>

      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner success">{notice}</div> : null}

      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th style={{ width: 32 }}>Select</th>
              <th>Patient ID</th>
              <th>Full Name</th>
              <th>Phone</th>
              <th>Locality</th>
              <th>Status</th>
              <th>Joined</th>
              <th>Inspect</th>
            </tr>
          </thead>
          <tbody>
            {patients.map((p) => {
              const id = String(p.id);
              return (
                <tr key={id}>
                  <td><input type="checkbox" checked={selectedIds.includes(id)} onChange={() => toggleSelect(id)} /></td>
                  <td className="mono">{shortId(id)}</td>
                  <td><strong>{String(p.full_name || "Unnamed")}</strong></td>
                  <td className="num">{String(p.phone || "—")}</td>
                  <td>{String(p.locality || "—")}</td>
                  <td><span className={`badge ${badgeTone(String(p.account_status))}`}>{String(p.account_status || "active")}</span></td>
                  <td className="num">{formatDateTime(String(p.created_at))}</td>
                  <td><button type="button" className="btn btn-sm" onClick={() => onOpenPatient(id)}>Inspect 10 Tabs</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {bulkModal ? (
        <ReasonActionModal
          title={`Confirm Bulk ${bulkModal} (${selectedIds.length} patients)`}
          description="This updates operational restrictions in Admin Control Plane and writes an audit record for every patient."
          confirmLabel={`Confirm Bulk ${bulkModal}`}
          danger={bulkModal === "suspend"}
          onClose={() => setBulkModal(null)}
          onConfirm={executeBulk}
        />
      ) : null}
    </>
  );
}

/* ============================================================================
 * 3) Doctor Management (Section C — Onboarding Saved Views & Filters)
 * ========================================================================== */
export function DoctorsPage({ onOpenDoctor }: { onOpenDoctor: (id: string) => void }) {
  const [statusFilter, setStatusFilter] = useState("all");
  const [onlineFilter, setOnlineFilter] = useState("all");
  const [q, setQ] = useState("");
  const [doctors, setDoctors] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = async (st = statusFilter, onl = onlineFilter, query = q) => {
    setError(null);
    const params = new URLSearchParams();
    if (st !== "all") params.set("status", st);
    if (onl !== "all") params.set("online", onl);
    if (query.trim().length >= 2) params.set("q", query.trim());
    try {
      const res = await apiRequest<{ doctors: Array<Record<string, unknown>> }>(`/api/doctors?${params.toString()}`);
      setDoctors(res.doctors ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load doctors");
    }
  };

  useEffect(() => {
    load();
  }, [statusFilter, onlineFilter]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Doctor Management</h1>
          <p className="page-subtitle">Onboarding verification, credential review, availability control &amp; performance</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All Verification States</option>
            <option value="pending">Pending Onboarding</option>
            <option value="under_review">Under Review</option>
            <option value="verified">Verified</option>
            <option value="rejected">Rejected</option>
            <option value="suspended">Suspended</option>
          </select>
          <select className="select" value={onlineFilter} onChange={(e) => setOnlineFilter(e.target.value)}>
            <option value="all">All Availability</option>
            <option value="online">Online Now</option>
            <option value="offline">Offline</option>
          </select>
          <input className="input" placeholder="Search name, reg no, council..." value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className="btn btn-primary" onClick={() => load(statusFilter, onlineFilter, q)}>Filter</button>
        </div>
      </div>

      <div className="chip-bar">
        <button type="button" className={`chip-btn ${statusFilter === "all" && onlineFilter === "all" ? "active" : ""}`} onClick={() => { setStatusFilter("all"); setOnlineFilter("all"); }}>All Doctors</button>
        <button type="button" className={`chip-btn ${statusFilter === "pending" ? "active" : ""}`} onClick={() => setStatusFilter("pending")}>Pending Verification Queue</button>
        <button type="button" className={`chip-btn ${onlineFilter === "online" ? "active" : ""}`} onClick={() => setOnlineFilter("online")}>Live Online Dispatch</button>
      </div>

      {error ? <div className="banner danger">{error}</div> : null}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr><th>Doctor</th><th>Registration &amp; Council</th><th>Verification</th><th>Live Dispatch</th><th>Exp</th><th>Inspect</th></tr>
          </thead>
          <tbody>
            {doctors.map((d) => (
              <tr key={String(d.id)}>
                <td>
                  <strong>Dr. {String(d.full_name || "Unnamed")}</strong>
                  <div className="kpi-meta mono">{shortId(String(d.id))}</div>
                </td>
                <td>{String(d.registration_number || "—")} ({String(d.registration_council || "—")})</td>
                <td><span className={`badge ${badgeTone(String(d.verification_status))}`}>{String(d.verification_status || "pending")}</span></td>
                <td><span className={`badge ${d.is_online ? "success" : "neutral"}`}>{d.is_online ? "Online" : "Offline"}</span></td>
                <td className="num">{Number(d.years_experience ?? 0)} yrs</td>
                <td><button type="button" className="btn btn-sm" onClick={() => onOpenDoctor(String(d.id))}>Inspect 14 Tabs</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ============================================================================
 * 4) Consultations & Calls Page (Section D)
 * ========================================================================== */
export function ConsultationsPage({ onOpenConsultation }: { onOpenConsultation: (id: string) => void }) {
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = async (st = status, query = q) => {
    setError(null);
    const params = new URLSearchParams();
    if (st !== "all") params.set("status", st);
    if (query.trim().length >= 2) params.set("q", query.trim());
    try {
      const res = await apiRequest<{ consultations: Array<Record<string, unknown>> }>(`/api/consultations?${params.toString()}`);
      setRows(res.consultations ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load consultations");
    }
  };

  useEffect(() => {
    load();
  }, [status]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Consultations &amp; Live Calls</h1>
          <p className="page-subtitle">Monitor dispatch offers, WebRTC call health, reassignment &amp; clinical records</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All Consultations</option>
            <option value="pending">Pending</option>
            <option value="offered">Offered</option>
            <option value="accepted">Accepted</option>
            <option value="in_progress">In Progress</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
            <option value="expired">Expired</option>
          </select>
          <input className="input" placeholder="Filter specialty or symptoms..." value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className="btn btn-primary" onClick={() => load(status, q)}>Search</button>
        </div>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr><th>Consultation</th><th>Specialty / Type</th><th>Status</th><th>Payment</th><th>Price</th><th>Created</th><th>Action</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r.id)}>
                <td className="mono">{shortId(String(r.id))}</td>
                <td>{String(r.specialty || "General")} <span className="badge neutral">{String(r.request_type || "standard")}</span></td>
                <td><span className={`badge ${badgeTone(String(r.status))}`}>{String(r.status)}</span></td>
                <td><span className={`badge ${badgeTone(String(r.payment_status))}`}>{String(r.payment_status || "—")}</span></td>
                <td className="num">{formatInr(Number(r.patient_price_paise ?? 0))}</td>
                <td className="num">{formatDateTime(String(r.created_at))}</td>
                <td><button type="button" className="btn btn-sm" onClick={() => onOpenConsultation(String(r.id))}>11-Tab Dossier</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ============================================================================
 * 5) Finance & Wallets (Section E — Multi-tab Ledger, Refunds, Dual Payouts)
 * ========================================================================== */
export function FinancePage({ identity }: { identity: AdminIdentity }) {
  const [subTab, setSubTab] = useState<"reconciliation" | "patient_wallets" | "doctor_payouts" | "walk_payouts">("reconciliation");
  const [data, setData] = useState<{
    reconciliation: Record<string, number>;
    duplicate_alerts?: Array<{ type: string; key: string; count: number; detail: string }>;
    patient_wallets: Array<Record<string, unknown>>;
    wallet_transactions: Array<Record<string, unknown>>;
    doctor_ledger: Array<Record<string, unknown>>;
    doctor_withdrawals: Array<Record<string, unknown>>;
    walk_withdrawals: Array<Record<string, unknown>>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [adjLedgerType, setAdjLedgerType] = useState<"patient_wallet" | "doctor_ledger">("patient_wallet");
  const [adjTargetId, setAdjTargetId] = useState("");
  const [adjDirection, setAdjDirection] = useState<"credit" | "debit">("credit");
  const [adjRupees, setAdjRupees] = useState("200");
  const [adjReason, setAdjReason] = useState("");

  const [payoutModal, setPayoutModal] = useState<{
    id: string;
    source: "doctor_withdrawal" | "walk_withdrawal";
    decision: "approve" | "reject";
  } | null>(null);
  const [transferRef, setTransferRef] = useState("");

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<typeof data>("/api/finance/summary");
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load finance data");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    try {
      const amountPaise = Math.round(Number(adjRupees) * 100);
      const res = await apiRequest<{ approval_id: string; message: string }>("/api/finance/adjustments", {
        method: "POST",
        body: JSON.stringify({
          ledger_type: adjLedgerType,
          target_id: adjTargetId,
          direction: adjDirection,
          amount_paise: amountPaise,
          reason: adjReason,
        }),
      });
      setNotice(`${res.message} (Approval ${shortId(res.approval_id)})`);
      setAdjReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Adjustment proposal failed");
    }
  };

  const confirmPayoutDecision = async (reason: string) => {
    if (!payoutModal) return;
    const res = await apiRequest<{ approval_id: string }>(`/api/finance/payouts/${payoutModal.id}/decision`, {
      method: "POST",
      body: JSON.stringify({
        payout_source: payoutModal.source,
        decision: payoutModal.decision,
        transfer_reference: transferRef.trim() || undefined,
        reason,
      }),
    });
    setTransferRef("");
    setNotice(`Payout ${payoutModal.decision} queued for two-person co-approval (${shortId(res.approval_id)}).`);
    await load();
  };

  const canAdjust = identity.effectivePermissions.includes("finance.ledger_adjust");
  const canPayout = identity.effectivePermissions.includes("finance.payout_approve");

  if (!data) return error ? <div className="banner danger">{error}</div> : <div className="card">Loading cross-project financial ledgers...</div>;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Finance &amp; Wallets</h1>
          <p className="page-subtitle">Recorded immutable adjustment entries, reconciliation &amp; two-person co-approved payouts</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner success">{notice}</div> : null}
      {(data.duplicate_alerts ?? []).map((dup) => (
        <div key={dup.key} className="banner warning">
          <span><strong>Duplicate Transaction Alert:</strong> {dup.detail}</span>
        </div>
      ))}

      <div className="kpi-grid">
        <div className="card"><div className="kpi-label">Patient Wallet Liability</div><div className="kpi-value num">{formatInr(data.reconciliation.total_patient_wallet_liability_paise)}</div></div>
        <div className="card"><div className="kpi-label">Recent Top-ups</div><div className="kpi-value num">{formatInr(data.reconciliation.recent_topups_paise)}</div></div>
        <div className="card"><div className="kpi-label">Consult Debits Sampled</div><div className="kpi-value num">{formatInr(data.reconciliation.recent_consult_debits_paise)}</div></div>
        <div className="card"><div className="kpi-label">Pending Payout Obligations</div><div className="kpi-value num">{formatInr(data.reconciliation.pending_doctor_payout_paise + data.reconciliation.pending_walk_payout_paise)}</div></div>
      </div>

      <div className="tabs">
        <button type="button" className={`tab-btn ${subTab === "reconciliation" ? "active" : ""}`} onClick={() => setSubTab("reconciliation")}>Ledger Adjustments &amp; Reconciliation</button>
        <button type="button" className={`tab-btn ${subTab === "patient_wallets" ? "active" : ""}`} onClick={() => setSubTab("patient_wallets")}>Patient Wallets &amp; Transactions</button>
        <button type="button" className={`tab-btn ${subTab === "doctor_payouts" ? "active" : ""}`} onClick={() => setSubTab("doctor_payouts")}>Doctor Ledger &amp; Withdrawals</button>
        <button type="button" className={`tab-btn ${subTab === "walk_payouts" ? "active" : ""}`} onClick={() => setSubTab("walk_payouts")}>Walk &amp; Earn Payouts</button>
      </div>

      {subTab === "reconciliation" && (
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Propose Recorded Adjustment / Refund (Two-Person Co-Approval)</h3>
          <p className="kpi-meta" style={{ marginTop: 0 }}>Direct balance overwrites are disabled cleanly. Adjustments append an immutable transaction entry upon co-approval.</p>
          <form onSubmit={submitAdjustment} style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 680 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <select className="select" value={adjLedgerType} onChange={(e) => setAdjLedgerType(e.target.value as "patient_wallet" | "doctor_ledger")}>
                <option value="patient_wallet">Patient Wallet (Refund / Credit / Debit)</option>
                <option value="doctor_ledger">Doctor Earnings Ledger</option>
              </select>
              <select className="select" value={adjDirection} onChange={(e) => setAdjDirection(e.target.value as "credit" | "debit")}>
                <option value="credit">Credit (+)</option>
                <option value="debit">Debit (-)</option>
              </select>
              <input className="input num" type="number" step="1" min="1" value={adjRupees} onChange={(e) => setAdjRupees(e.target.value)} placeholder="INR" />
            </div>
            <input className="input" placeholder="Target patient_id or doctor_id UUID..." value={adjTargetId} onChange={(e) => setAdjTargetId(e.target.value)} required />
            <input className="input" placeholder="Financial audit reason (min 8 chars)..." value={adjReason} onChange={(e) => setAdjReason(e.target.value)} required />
            <div>
              <button type="submit" className="btn btn-primary" disabled={!canAdjust}><ShieldAlert size={14} /> Propose Recorded Adjustment</button>
            </div>
          </form>
        </div>
      )}

      {subTab === "patient_wallets" && (
        <div className="grid-2">
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Active Patient Wallets</h3>
            <DataTable rows={data.patient_wallets} empty="No patient wallets yet." />
          </div>
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Wallet Transaction History</h3>
            <DataTable rows={data.wallet_transactions} empty="No wallet transactions found." />
          </div>
        </div>
      )}

      {subTab === "doctor_payouts" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card table-wrap">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Doctor Bank / UPI Withdrawal Queue</h3>
            <table>
              <thead><tr><th>Doctor</th><th>Amount</th><th>Method / UPI</th><th>Status</th><th>Requested</th><th>Co-Approve</th></tr></thead>
              <tbody>
                {data.doctor_withdrawals.length === 0 ? (
                  <tr><td colSpan={6} className="kpi-meta">No doctor payout requests.</td></tr>
                ) : (
                  data.doctor_withdrawals.map((w) => (
                    <tr key={String(w.id)}>
                      <td className="mono">{shortId(String(w.doctor_id))}</td>
                      <td className="num">{formatInr(Number(w.amount_paise))}</td>
                      <td>{String(w.method)} {w.upi_id ? `(${String(w.upi_id)})` : ""}</td>
                      <td><span className={`badge ${badgeTone(String(w.status))}`}>{String(w.status)}</span></td>
                      <td className="num">{formatDateTime(String(w.requested_at))}</td>
                      <td style={{ display: "flex", gap: 6 }}>
                        <button type="button" className="btn btn-sm btn-primary" disabled={!canPayout} onClick={() => setPayoutModal({ id: String(w.id), source: "doctor_withdrawal", decision: "approve" })}>Approve</button>
                        <button type="button" className="btn btn-sm btn-danger" disabled={!canPayout} onClick={() => setPayoutModal({ id: String(w.id), source: "doctor_withdrawal", decision: "reject" })}>Reject</button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Doctor Earnings Ledger Entries</h3>
            <DataTable rows={data.doctor_ledger} empty="No doctor ledger entries." />
          </div>
        </div>
      )}

      {subTab === "walk_payouts" && (
        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Walk &amp; Earn Withdrawal Requests</h3>
          <table>
            <thead><tr><th>Patient</th><th>Coins</th><th>Amount</th><th>Channel / Destination</th><th>Status</th><th>Decision</th></tr></thead>
            <tbody>
              {data.walk_withdrawals.length === 0 ? (
                <tr><td colSpan={6} className="kpi-meta">No Walk&amp;Earn payout requests.</td></tr>
              ) : (
                data.walk_withdrawals.map((w) => (
                  <tr key={String(w.id)}>
                    <td className="mono">{shortId(String(w.patient_id))}</td>
                    <td className="num">{Number(w.coins_spent)}</td>
                    <td className="num">{formatInr(Number(w.amount_paise))}</td>
                    <td>{String(w.channel)} ({String(w.destination_label || "Wallet")})</td>
                    <td><span className={`badge ${badgeTone(String(w.status))}`}>{String(w.status)}</span></td>
                    <td style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-sm btn-primary" disabled={!canPayout} onClick={() => setPayoutModal({ id: String(w.id), source: "walk_withdrawal", decision: "approve" })}>Approve</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={!canPayout} onClick={() => setPayoutModal({ id: String(w.id), source: "walk_withdrawal", decision: "reject" })}>Reject</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {payoutModal ? (
        <ReasonActionModal
          title={`${payoutModal.decision === "approve" ? "Approve" : "Reject"} Payout (${shortId(payoutModal.id)})`}
          description="Queues a two-person approval request so a second authorized finance/root admin co-signs execution."
          confirmLabel="Queue Co-Approval"
          danger={payoutModal.decision === "reject"}
          minReasonLength={6}
          onClose={() => setPayoutModal(null)}
          onConfirm={confirmPayoutDecision}
        >
          {payoutModal.decision === "approve" ? (
            <input
              className="input"
              placeholder="Optional UTR / bank transfer reference..."
              value={transferRef}
              onChange={(e) => setTransferRef(e.target.value)}
            />
          ) : null}
        </ReasonActionModal>
      ) : null}
    </>
  );
}
