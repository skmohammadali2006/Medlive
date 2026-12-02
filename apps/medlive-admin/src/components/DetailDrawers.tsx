import React, { useEffect, useState } from "react";
import type { AdminIdentity } from "@medlive/admin-shared";
import { Lock, ShieldAlert, X } from "lucide-react";
import { apiRequest, badgeTone, formatDateTime, formatInr, shortId } from "../api/client";

function JsonTable({ rows, empty }: { rows: Array<Record<string, unknown>>; empty: string }) {
  if (!rows || rows.length === 0) {
    return <div className="kpi-meta">{empty}</div>;
  }
  const cols = Object.keys(rows[0]).slice(0, 6);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={String(r.id ?? i)}>
              {cols.map((c) => (
                <td key={c} className={c.includes("id") ? "mono" : c.includes("paise") ? "num" : ""}>
                  {c.includes("paise")
                    ? formatInr(Number(r[c] ?? 0))
                    : c.includes("at") && typeof r[c] === "string"
                      ? formatDateTime(String(r[c]))
                      : String(r[c] ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ============================================================================
 * 1) Patient Detail Drawer (10 Tabs)
 * ========================================================================== */
const PATIENT_TABS = [
  "Overview",
  "Account & Consents",
  "Wallet & Ledger",
  "Consultations",
  "Prescriptions",
  "Medical Vault",
  "Walk & Earn",
  "CareCore AI",
  "Support & Safety",
  "Audit History",
] as const;

export function PatientDetailDrawer({
  patientId,
  identity,
  onClose,
}: {
  patientId: string;
  identity: AdminIdentity;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<(typeof PATIENT_TABS)[number]>("Overview");
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionReason, setActionReason] = useState("");
  const [unlockReason, setUnlockReason] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const load = async (unlock = false) => {
    setError(null);
    try {
      const qs = unlock ? `?unlock_records=true&reason=${encodeURIComponent(unlockReason)}` : "";
      const res = await apiRequest<Record<string, unknown>>(`/api/patients/${patientId}${qs}`);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load patient details");
    }
  };

  useEffect(() => {
    load(false);
  }, [patientId]);

  const handleStatusAction = async (action: "suspend" | "reactivate" | "delete_request") => {
    setNotice(null);
    setError(null);
    try {
      const res = await apiRequest<{ queuedApproval?: { id: string } }>(`/api/patients/${patientId}/status`, {
        method: "POST",
        body: JSON.stringify({ action, reason: actionReason }),
      });
      setNotice(
        res.queuedApproval
          ? `Two-person deletion approval queued (${shortId(res.queuedApproval.id)}).`
          : `Patient status action '${action}' logged cleanly.`,
      );
      setActionReason("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    }
  };

  const profile = (data?.profile ?? {}) as Record<string, unknown>;
  const wallet = (data?.wallet ?? null) as { balance_paise?: number } | null;
  const walkEarn = (data?.walkEarn ?? {}) as { balance?: Record<string, unknown> | null; dailyLogs?: Array<Record<string, unknown>>; withdrawals?: Array<Record<string, unknown>> };
  const canSuspend = identity.effectivePermissions.includes("patients.suspend");
  const canDelete = identity.effectivePermissions.includes("patients.delete");
  const canUnlockRecords = identity.effectivePermissions.includes("records.view_restricted");

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>{String(profile.full_name || "Patient Record")}</h2>
            <div className="kpi-meta mono">ID: {patientId} • {String(profile.phone || "No phone")}</div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={17} />
          </button>
        </div>

        <div className="drawer-body">
          {error ? <div className="banner danger" style={{ marginBottom: 14 }}>{error}</div> : null}
          {notice ? <div className="banner" style={{ marginBottom: 14 }}>{notice}</div> : null}

          <div className="tabs">
            {PATIENT_TABS.map((t) => (
              <button key={t} type="button" className={`tab-btn ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </div>

          {!data ? (
            <div className="kpi-meta">Loading patient dossier...</div>
          ) : (
            <>
              {tab === "Overview" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div className="kpi-grid">
                    <div className="card">
                      <div className="kpi-label">Wallet Balance</div>
                      <div className="kpi-value num">{formatInr(wallet?.balance_paise ?? 0)}</div>
                    </div>
                    <div className="card">
                      <div className="kpi-label">Consultations</div>
                      <div className="kpi-value num">{((data.consultations as unknown[]) ?? []).length}</div>
                    </div>
                    <div className="card">
                      <div className="kpi-label">Walk Coins</div>
                      <div className="kpi-value num">{Number(walkEarn.balance?.coin_balance ?? 0)}</div>
                    </div>
                    <div className="card">
                      <div className="kpi-label">CareCore AI Logs</div>
                      <div className="kpi-value num">{((data.aiLogs as unknown[]) ?? []).length}</div>
                    </div>
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Demographics & Profile</div>
                    <pre className="mono" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{JSON.stringify(profile, null, 2)}</pre>
                  </div>
                </div>
              )}

              {tab === "Account & Consents" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 10 }}>Account Governance Actions</div>
                    <input
                      className="input"
                      style={{ width: "100%", marginBottom: 10 }}
                      placeholder="Mandatory operational reason (min 5 chars)..."
                      value={actionReason}
                      onChange={(e) => setActionReason(e.target.value)}
                    />
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button type="button" className="btn" disabled={!canSuspend} onClick={() => handleStatusAction("suspend")}>
                        Suspend Account
                      </button>
                      <button type="button" className="btn" disabled={!canSuspend} onClick={() => handleStatusAction("reactivate")}>
                        Reactivate
                      </button>
                      <button type="button" className="btn btn-danger" disabled={!canDelete} onClick={() => handleStatusAction("delete_request")}>
                        <ShieldAlert size={14} /> Queue 2-Person Erasure
                      </button>
                    </div>
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 10 }}>Consent Events</div>
                    <JsonTable rows={(data.consents as Array<Record<string, unknown>>) ?? []} empty="No recorded consent events." />
                  </div>
                </div>
              )}

              {tab === "Wallet & Ledger" && (
                <JsonTable rows={(data.walletTransactions as Array<Record<string, unknown>>) ?? []} empty="No wallet transactions found." />
              )}

              {tab === "Consultations" && (
                <JsonTable rows={(data.consultations as Array<Record<string, unknown>>) ?? []} empty="No consultation history." />
              )}

              {tab === "Prescriptions" && (
                <div className="banner">Prescriptions for consultations are surfaced inside the Consultation Inspector or Medical Records audit queue with Clinical Admin access.</div>
              )}

              {tab === "Medical Vault" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {data.recordsLocked ? (
                    <div className="card">
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <Lock size={16} />
                        <strong>Protected Medical Vault Records</strong>
                      </div>
                      <p className="kpi-meta" style={{ marginTop: 0 }}>
                        Viewing patient health files requires <span className="mono">records.view_restricted</span>, fresh Passkey MFA (&le; 15m), and a documented reason logged permanently.
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          className="input"
                          style={{ flex: 1 }}
                          placeholder="Reason for unlocking medical vault..."
                          value={unlockReason}
                          onChange={(e) => setUnlockReason(e.target.value)}
                        />
                        <button type="button" className="btn btn-primary" disabled={!canUnlockRecords} onClick={() => load(true)}>
                          Unlock & Audit
                        </button>
                      </div>
                    </div>
                  ) : (
                    <JsonTable rows={(data.records as Array<Record<string, unknown>>) ?? []} empty="No documents uploaded in patient vault." />
                  )}
                </div>
              )}

              {tab === "Walk & Earn" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="card">
                    <div className="kpi-label">Walk&Earn Summary</div>
                    <pre className="mono" style={{ margin: "8px 0 0" }}>{JSON.stringify(walkEarn.balance ?? {}, null, 2)}</pre>
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Daily Step Logs</div>
                    <JsonTable rows={walkEarn.dailyLogs ?? []} empty="No daily step logs." />
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Walk&Earn Withdrawals</div>
                    <JsonTable rows={walkEarn.withdrawals ?? []} empty="No withdrawals." />
                  </div>
                </div>
              )}

              {tab === "CareCore AI" && (
                <JsonTable rows={(data.aiLogs as Array<Record<string, unknown>>) ?? []} empty="No CareCore AI queries recorded." />
              )}

              {tab === "Support & Safety" && (
                <JsonTable rows={(data.supportTickets as Array<Record<string, unknown>>) ?? []} empty="No support requests filed." />
              )}

              {tab === "Audit History" && (
                <div className="kpi-meta">Cross-project audit events for <span className="mono">{patientId}</span> are visible in Audit &amp; Security Logs.</div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2) Doctor Detail Drawer (14 Tabs)
 * ========================================================================== */
const DOCTOR_TABS = [
  "Profile",
  "Verification",
  "Credentials",
  "Specialties",
  "Service Areas",
  "Availability",
  "Consultations",
  "Call History",
  "Prescriptions",
  "Earnings Ledger",
  "Payouts",
  "Performance",
  "Support",
  "Audit Log",
] as const;

export function DoctorDetailDrawer({
  doctorId,
  identity,
  onClose,
  onUpdated,
}: {
  doctorId: string;
  identity: AdminIdentity;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [tab, setTab] = useState<(typeof DOCTOR_TABS)[number]>("Profile");
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<Record<string, unknown>>(`/api/doctors/${doctorId}`);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load doctor dossier");
    }
  };

  useEffect(() => {
    load();
  }, [doctorId]);

  const decide = async (status: "verified" | "rejected" | "under_review" | "suspended") => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/doctors/${doctorId}/verify`, {
        method: "POST",
        body: JSON.stringify({ status, reason }),
      });
      setNotice(`Doctor verification status updated to '${status}'.`);
      setReason("");
      await load();
      onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Verification update failed");
    }
  };

  const profile = (data?.profile ?? {}) as Record<string, unknown>;
  const canVerify = identity.effectivePermissions.includes("doctors.verify");
  const perf = (data?.performance ?? {}) as Record<string, unknown>;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>Dr. {String(profile.full_name || "Doctor Dossier")}</h2>
            <div className="kpi-meta">
              Reg: <span className="mono">{String(profile.registration_number || "N/A")}</span> ({String(profile.registration_council || "—")})
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={17} />
          </button>
        </div>

        <div className="drawer-body">
          {error ? <div className="banner danger" style={{ marginBottom: 12 }}>{error}</div> : null}
          {notice ? <div className="banner" style={{ marginBottom: 12 }}>{notice}</div> : null}

          <div className="tabs">
            {DOCTOR_TABS.map((t) => (
              <button key={t} type="button" className={`tab-btn ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </div>

          {!data ? (
            <div className="kpi-meta">Loading doctor dossier...</div>
          ) : (
            <>
              {tab === "Profile" && <pre className="mono card">{JSON.stringify(profile, null, 2)}</pre>}
              {tab === "Verification" && (
                <div className="card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                    <strong>Current Verification State</strong>
                    <span className={`badge ${badgeTone(String(profile.verification_status))}`}>
                      {String(profile.verification_status ?? "pending")}
                    </span>
                  </div>
                  <input
                    className="input"
                    style={{ width: "100%", marginBottom: 10 }}
                    placeholder="Documented verification/rejection reason (min 5 chars)..."
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary" disabled={!canVerify} onClick={() => decide("verified")}>
                      Approve & Verify
                    </button>
                    <button type="button" className="btn" disabled={!canVerify} onClick={() => decide("under_review")}>
                      Mark Under Review
                    </button>
                    <button type="button" className="btn btn-danger" disabled={!canVerify} onClick={() => decide("rejected")}>
                      Reject
                    </button>
                    <button type="button" className="btn btn-danger" disabled={!canVerify} onClick={() => decide("suspended")}>
                      Suspend
                    </button>
                  </div>
                </div>
              )}
              {tab === "Credentials" && <JsonTable rows={(data.credentials as Array<Record<string, unknown>>) ?? []} empty="No uploaded credentials." />}
              {tab === "Specialties" && <JsonTable rows={(data.specialties as Array<Record<string, unknown>>) ?? []} empty="No specialties mapped." />}
              {tab === "Service Areas" && <JsonTable rows={(data.serviceAreas as Array<Record<string, unknown>>) ?? []} empty="No locality service areas." />}
              {tab === "Availability" && <pre className="mono card">{JSON.stringify(data.availability ?? {}, null, 2)}</pre>}
              {tab === "Consultations" && <JsonTable rows={(data.consultations as Array<Record<string, unknown>>) ?? []} empty="No consultations assigned." />}
              {tab === "Call History" && (
                <JsonTable
                  rows={((data.consultations as Array<Record<string, unknown>>) ?? []).filter((c) => c.status === "completed" || c.status === "in_progress")}
                  empty="No call history."
                />
              )}
              {tab === "Prescriptions" && <JsonTable rows={(data.prescriptions as Array<Record<string, unknown>>) ?? []} empty="No prescriptions signed." />}
              {tab === "Earnings Ledger" && <JsonTable rows={(data.ledger as Array<Record<string, unknown>>) ?? []} empty="No ledger entries." />}
              {tab === "Payouts" && <JsonTable rows={(data.withdrawals as Array<Record<string, unknown>>) ?? []} empty="No payout requests." />}
              {tab === "Performance" && (
                <div className="kpi-grid">
                  <div className="card"><div className="kpi-label">Completed</div><div className="kpi-value num">{Number(perf.completedCount ?? 0)}</div></div>
                  <div className="card"><div className="kpi-label">Acceptance Rate</div><div className="kpi-value num">{Number(perf.acceptanceRatePct ?? 100)}%</div></div>
                  <div className="card"><div className="kpi-label">Cancellations</div><div className="kpi-value num">{Number(perf.cancellationCount ?? 0)}</div></div>
                </div>
              )}
              {tab === "Support" && <div className="kpi-meta">Support tickets linked to this doctor appear in Support &amp; Escalations.</div>}
              {tab === "Audit Log" && <div className="kpi-meta">Verification and suspension actions are archived immutably under Audit &amp; Security Logs.</div>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3) Consultation Detail Drawer (11 Tabs)
 * ========================================================================== */
const CONSULT_TABS = [
  "Request",
  "Patient",
  "Doctor",
  "Matching Offers",
  "Payment",
  "Call & Signals",
  "Messages",
  "Clinical Notes",
  "Prescriptions",
  "Timeline",
  "Audit Trail",
] as const;

export function ConsultationDetailDrawer({
  consultationId,
  identity,
  onClose,
  onUpdated,
}: {
  consultationId: string;
  identity: AdminIdentity;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [tab, setTab] = useState<(typeof CONSULT_TABS)[number]>("Request");
  const [payload, setPayload] = useState<{ consultation?: Record<string, unknown>; tabs?: Record<string, unknown> } | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ consultation?: Record<string, unknown>; tabs?: Record<string, unknown> }>(`/api/consultations/${consultationId}`);
      setPayload(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load consultation");
    }
  };

  useEffect(() => {
    load();
  }, [consultationId]);

  const intervene = async (action: "retry_match" | "cancel" | "escalate") => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/consultations/${consultationId}/action`, {
        method: "POST",
        body: JSON.stringify({ action, reason }),
      });
      setNotice(`Intervention '${action}' executed cleanly.`);
      setReason("");
      await load();
      onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Intervention failed");
    }
  };

  const canIntervene = identity.effectivePermissions.includes("consultations.intervene");
  const tabs = payload?.tabs ?? {};
  const cReq = payload?.consultation ?? {};

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <h2 style={{ margin: 0, fontSize: 18 }}>Consultation {shortId(consultationId)}</h2>
            <div className="kpi-meta">
              Status: <span className={`badge ${badgeTone(String(cReq.status))}`}>{String(cReq.status || "—")}</span>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={17} />
          </button>
        </div>

        <div className="drawer-body">
          {error ? <div className="banner danger" style={{ marginBottom: 12 }}>{error}</div> : null}
          {notice ? <div className="banner" style={{ marginBottom: 12 }}>{notice}</div> : null}

          <div className="card" style={{ marginBottom: 14 }}>
            <div className="kpi-label" style={{ marginBottom: 8 }}>Live Queue Intervention</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 220 }}
                placeholder="Intervention reason (min 5 chars)..."
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <button type="button" className="btn btn-primary" disabled={!canIntervene} onClick={() => intervene("retry_match")}>Retry Match</button>
              <button type="button" className="btn" disabled={!canIntervene} onClick={() => intervene("escalate")}>Escalate Incident</button>
              <button type="button" className="btn btn-danger" disabled={!canIntervene} onClick={() => intervene("cancel")}>Cancel Request</button>
            </div>
          </div>

          <div className="tabs">
            {CONSULT_TABS.map((t) => (
              <button key={t} type="button" className={`tab-btn ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </div>

          {!payload ? (
            <div className="kpi-meta">Loading 11-tab consultation dossier...</div>
          ) : (
            <>
              {tab === "Request" && <pre className="mono card">{JSON.stringify(tabs.request ?? {}, null, 2)}</pre>}
              {tab === "Patient" && <pre className="mono card">{JSON.stringify(tabs.patient ?? {}, null, 2)}</pre>}
              {tab === "Doctor" && <pre className="mono card">{JSON.stringify(tabs.doctor ?? {}, null, 2)}</pre>}
              {tab === "Matching Offers" && <JsonTable rows={(tabs.matching_offers as Array<Record<string, unknown>>) ?? []} empty="No doctor matching offers logged." />}
              {tab === "Payment" && <pre className="mono card">{JSON.stringify(tabs.payment ?? {}, null, 2)}</pre>}
              {tab === "Call & Signals" && <pre className="mono card">{JSON.stringify(tabs.call_session ?? {}, null, 2)}</pre>}
              {tab === "Messages" && <JsonTable rows={(tabs.messages as Array<Record<string, unknown>>) ?? []} empty="No in-call chat messages." />}
              {tab === "Clinical Notes" && <JsonTable rows={(tabs.clinical_notes as Array<Record<string, unknown>>) ?? []} empty="No clinical notes." />}
              {tab === "Prescriptions" && <JsonTable rows={(tabs.prescriptions as Array<Record<string, unknown>>) ?? []} empty="No prescriptions." />}
              {tab === "Timeline" && <JsonTable rows={(tabs.timeline as Array<Record<string, unknown>>) ?? []} empty="No timeline entries." />}
              {tab === "Audit Trail" && <JsonTable rows={(tabs.audit_trail as Array<Record<string, unknown>>) ?? []} empty="No admin intervention logs." />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
