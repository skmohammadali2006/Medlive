import React, { useEffect, useState } from "react";
import type { AdminIdentity } from "@medlive/admin-shared";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { apiRequest, badgeTone, formatDateTime, formatInr, shortId } from "../api/client";

/* ============================================================================
 * 1) Overview Page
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
}: {
  onOpenConsultation: (id: string) => void;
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
    const timer = window.setInterval(load, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (error) return <div className="banner danger">{error}</div>;
  if (!data) return <div className="card">Loading real-time platform overview...</div>;

  const s = data.stats;
  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Medlive Platform Overview</h1>
          <p className="page-subtitle">Cross-project command center across Patient, Doctor &amp; Admin Control Plane</p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className={`badge ${data.dataSources.adminConfigured ? "success" : "warning"}`}>
            Admin DB {data.dataSources.adminConfigured ? "Connected" : "Unconfigured"}
          </span>
          <span className={`badge ${data.dataSources.patientConfigured ? "success" : "warning"}`}>
            Patient DB {data.dataSources.patientConfigured ? "Connected" : "Unconfigured"}
          </span>
          <span className={`badge ${data.dataSources.doctorConfigured ? "success" : "warning"}`}>
            Doctor DB {data.dataSources.doctorConfigured ? "Connected" : "Unconfigured"}
          </span>
          <button type="button" className="btn" onClick={load}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="card">
          <div className="kpi-label">Registered Patients</div>
          <div className="kpi-value num">{s.totalPatients ?? 0}</div>
          <div className="kpi-meta num">Est. active / Walk&amp;Earn: {s.dailyActiveEstimate ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Doctors (Online / Verified)</div>
          <div className="kpi-value num">{s.onlineDoctors ?? 0} / {s.verifiedDoctors ?? 0}</div>
          <div className="kpi-meta num">Pending verification: {s.pendingDoctors ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Consultations (Done / Total)</div>
          <div className="kpi-value num">{s.consultationsCompleted ?? 0} / {s.consultationsRequested ?? 0}</div>
          <div className="kpi-meta num">Active audio calls: {s.activeAudioCalls ?? 0}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Platform Revenue &amp; GTV</div>
          <div className="kpi-value num">{formatInr(s.totalPlatformRevenuePaise ?? 0)}</div>
          <div className="kpi-meta num">Gross consultation volume: {formatInr(s.grossTransactionVolumePaise ?? 0)}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Wallet Liability</div>
          <div className="kpi-value num">{formatInr(s.patientWalletLiabilityPaise ?? 0)}</div>
          <div className="kpi-meta num">Pending payouts: {(s.pendingDoctorWithdrawalsCount ?? 0) + (s.pendingWalkWithdrawalsCount ?? 0)}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Walk&amp;Earn &amp; CareCore AI</div>
          <div className="kpi-value num">{s.walkCoinsIssued ?? 0} coins</div>
          <div className="kpi-meta num">AI requests: {s.carecoreAiRequests ?? 0} (Urgent: {s.carecoreUrgentAlerts ?? 0})</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Live Consultation Queue</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Specialty</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Fee</th>
                </tr>
              </thead>
              <tbody>
                {data.queues.activeConsultations.length === 0 ? (
                  <tr><td colSpan={5} className="kpi-meta">No active consultations in queue.</td></tr>
                ) : (
                  data.queues.activeConsultations.map((c) => (
                    <tr key={c.id} style={{ cursor: "pointer" }} onClick={() => onOpenConsultation(c.id)}>
                      <td className="mono">{shortId(c.id)}</td>
                      <td>{c.specialty || "General"}</td>
                      <td>{c.request_type || "standard"}</td>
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
                <span><strong>{inc.component}:</strong> {inc.title}</span>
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
              <div className="kpi-meta">No open incidents or ringing sessions.</div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 2) Patients Directory Page
 * ========================================================================== */
export function PatientsPage({ onOpenPatient }: { onOpenPatient: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [patients, setPatients] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = async (query = q) => {
    setError(null);
    try {
      const res = await apiRequest<{ patients: Array<Record<string, unknown>> }>(
        `/api/patients${query.trim().length >= 2 ? `?q=${encodeURIComponent(query.trim())}` : ""}`,
      );
      setPatients(res.patients ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load patients");
    }
  };

  useEffect(() => {
    load("");
  }, []);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Patient Management</h1>
          <p className="page-subtitle">Directory from Medlive Patient Supabase with gated 10-tab inspection</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="input"
            placeholder="Filter name, phone, locality..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button type="button" className="btn btn-primary" onClick={() => load(q)}>Search</button>
        </div>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Patient ID</th>
              <th>Full Name</th>
              <th>Phone</th>
              <th>Locality</th>
              <th>Language</th>
              <th>Joined</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {patients.map((p) => (
              <tr key={String(p.id)}>
                <td className="mono">{shortId(String(p.id))}</td>
                <td><strong>{String(p.full_name || "Unnamed")}</strong></td>
                <td className="num">{String(p.phone || "—")}</td>
                <td>{String(p.locality || "—")}</td>
                <td>{String(p.preferred_language || "en")}</td>
                <td className="num">{formatDateTime(String(p.created_at))}</td>
                <td>
                  <button type="button" className="btn btn-sm" onClick={() => onOpenPatient(String(p.id))}>
                    Inspect 10 Tabs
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
 * 3) Doctors Directory & Verification Page
 * ========================================================================== */
export function DoctorsPage({ onOpenDoctor }: { onOpenDoctor: (id: string) => void }) {
  const [statusFilter, setStatusFilter] = useState("all");
  const [q, setQ] = useState("");
  const [doctors, setDoctors] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = async (st = statusFilter, query = q) => {
    setError(null);
    const params = new URLSearchParams();
    if (st !== "all") params.set("status", st);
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
  }, [statusFilter]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Doctor Management</h1>
          <p className="page-subtitle">Verify credentials, inspect clinical standing &amp; manage live online availability</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="under_review">Under Review</option>
            <option value="verified">Verified</option>
            <option value="rejected">Rejected</option>
            <option value="suspended">Suspended</option>
          </select>
          <input className="input" placeholder="Search name or reg no..." value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" className="btn btn-primary" onClick={() => load(statusFilter, q)}>Filter</button>
        </div>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Doctor</th>
              <th>Reg Number / Council</th>
              <th>Verification</th>
              <th>Live Status</th>
              <th>Exp (Yrs)</th>
              <th>Action</th>
            </tr>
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
                <td className="num">{Number(d.years_experience ?? 0)}</td>
                <td>
                  <button type="button" className="btn btn-sm" onClick={() => onOpenDoctor(String(d.id))}>
                    Inspect 14 Tabs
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
 * 4) Consultations & Calls Page
 * ========================================================================== */
export function ConsultationsPage({ onOpenConsultation }: { onOpenConsultation: (id: string) => void }) {
  const [status, setStatus] = useState("all");
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ consultations: Array<Record<string, unknown>> }>(
        `/api/consultations${status !== "all" ? `?status=${encodeURIComponent(status)}` : ""}`,
      );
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
          <h1 className="page-title">Consultations &amp; Calls</h1>
          <p className="page-subtitle">Monitor active matching, WebRTC sessions, clinical notes &amp; prescriptions</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All Consultations</option>
            <option value="pending">Pending</option>
            <option value="offered">Offered</option>
            <option value="accepted">Accepted</option>
            <option value="in_progress">In Progress</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
        </div>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Consultation ID</th>
              <th>Specialty / Type</th>
              <th>Status</th>
              <th>Payment</th>
              <th>Amount</th>
              <th>Created</th>
              <th>Inspect</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r.id)}>
                <td className="mono">{shortId(String(r.id))}</td>
                <td>{String(r.specialty || "General")} ({String(r.request_type || "standard")})</td>
                <td><span className={`badge ${badgeTone(String(r.status))}`}>{String(r.status)}</span></td>
                <td><span className={`badge ${badgeTone(String(r.payment_status))}`}>{String(r.payment_status || "—")}</span></td>
                <td className="num">{formatInr(Number(r.patient_price_paise ?? 0))}</td>
                <td className="num">{formatDateTime(String(r.created_at))}</td>
                <td>
                  <button type="button" className="btn btn-sm" onClick={() => onOpenConsultation(String(r.id))}>
                    11-Tab Dossier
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
 * 5) Finance & Wallets Page
 * ========================================================================== */
export function FinancePage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{
    reconciliation: Record<string, number>;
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

  const queuePayoutDecision = async (
    id: string,
    payoutSource: "doctor_withdrawal" | "walk_withdrawal",
    decision: "approve" | "reject",
  ) => {
    const reason = window.prompt(`Reason to ${decision} payout ${shortId(id)}:`);
    if (!reason || reason.trim().length < 6) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approval_id: string }>(`/api/finance/payouts/${id}/decision`, {
        method: "POST",
        body: JSON.stringify({ payout_source: payoutSource, decision, reason }),
      });
      setNotice(`Payout ${decision} queued for two-person co-approval (${shortId(res.approval_id)}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Payout action failed");
    }
  };

  const canAdjust = identity.effectivePermissions.includes("finance.ledger_adjust");
  const canPayout = identity.effectivePermissions.includes("finance.payout_approve");

  if (!data) return error ? <div className="banner danger">{error}</div> : <div className="card">Loading financial ledgers...</div>;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Finance &amp; Wallets</h1>
          <p className="page-subtitle">Recorded ledger reconciliation &amp; two-person co-approved payouts</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner">{notice}</div> : null}

      <div className="kpi-grid">
        <div className="card">
          <div className="kpi-label">Patient Wallet Liability</div>
          <div className="kpi-value num">{formatInr(data.reconciliation.total_patient_wallet_liability_paise)}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Recent Top-ups</div>
          <div className="kpi-value num">{formatInr(data.reconciliation.recent_topups_paise)}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Pending Doctor Payouts</div>
          <div className="kpi-value num">{formatInr(data.reconciliation.pending_doctor_payout_paise)}</div>
        </div>
        <div className="card">
          <div className="kpi-label">Pending Walk&amp;Earn Payouts</div>
          <div className="kpi-value num">{formatInr(data.reconciliation.pending_walk_payout_paise)}</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Recorded Wallet / Ledger Adjustment (2-Person Approval)</h3>
          <form onSubmit={submitAdjustment} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <select className="select" value={adjLedgerType} onChange={(e) => setAdjLedgerType(e.target.value as "patient_wallet" | "doctor_ledger")}>
                <option value="patient_wallet">Patient Wallet</option>
                <option value="doctor_ledger">Doctor Ledger</option>
              </select>
              <select className="select" value={adjDirection} onChange={(e) => setAdjDirection(e.target.value as "credit" | "debit")}>
                <option value="credit">Credit (+)</option>
                <option value="debit">Debit (-)</option>
              </select>
              <input className="input num" type="number" step="1" min="1" value={adjRupees} onChange={(e) => setAdjRupees(e.target.value)} placeholder="INR ₹" />
            </div>
            <input className="input" placeholder="Target patient_id or doctor_id UUID..." value={adjTargetId} onChange={(e) => setAdjTargetId(e.target.value)} required />
            <input className="input" placeholder="Audit reason (e.g., Refund failed audio session, min 8 chars)..." value={adjReason} onChange={(e) => setAdjReason(e.target.value)} required />
            <button type="submit" className="btn btn-primary" disabled={!canAdjust}>
              <ShieldAlert size={14} /> Propose Recorded Adjustment
            </button>
          </form>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Doctor Withdrawal Requests</h3>
          <table>
            <thead>
              <tr><th>Doctor</th><th>Amount</th><th>Method</th><th>Status</th><th>Decision</th></tr>
            </thead>
            <tbody>
              {data.doctor_withdrawals.length === 0 ? (
                <tr><td colSpan={5} className="kpi-meta">No doctor payout requests.</td></tr>
              ) : (
                data.doctor_withdrawals.map((w) => (
                  <tr key={String(w.id)}>
                    <td className="mono">{shortId(String(w.doctor_id))}</td>
                    <td className="num">{formatInr(Number(w.amount_paise))}</td>
                    <td>{String(w.method)} {w.upi_id ? `(${String(w.upi_id)})` : ""}</td>
                    <td><span className={`badge ${badgeTone(String(w.status))}`}>{String(w.status)}</span></td>
                    <td style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-sm btn-primary" disabled={!canPayout} onClick={() => queuePayoutDecision(String(w.id), "doctor_withdrawal", "approve")}>Approve</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={!canPayout} onClick={() => queuePayoutDecision(String(w.id), "doctor_withdrawal", "reject")}>Reject</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card table-wrap">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>Recent Patient Wallet Ledger Transactions</h3>
        <table>
          <thead>
            <tr><th>Tx ID</th><th>Patient</th><th>Type</th><th>Amount</th><th>Balance After</th><th>Description</th><th>Date</th></tr>
          </thead>
          <tbody>
            {data.wallet_transactions.map((tx) => (
              <tr key={String(tx.id)}>
                <td className="mono">{shortId(String(tx.id))}</td>
                <td className="mono">{shortId(String(tx.patient_id))}</td>
                <td><span className={`badge ${badgeTone(String(tx.entry_type))}`}>{String(tx.entry_type)}</span></td>
                <td className="num">{formatInr(Number(tx.amount_paise))}</td>
                <td className="num">{formatInr(Number(tx.balance_after_paise))}</td>
                <td>{String(tx.description || "—")}</td>
                <td className="num">{formatDateTime(String(tx.created_at))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
