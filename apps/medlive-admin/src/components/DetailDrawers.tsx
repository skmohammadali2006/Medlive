import React, { useEffect, useState } from "react";
import type { AdminIdentity } from "@medlive/admin-shared";
import { Download, Lock, RefreshCw, ShieldAlert, UserCog, X } from "lucide-react";
import { apiRequest, badgeTone, formatDateTime, formatInr, shortId } from "../api/client";
import { downloadDoctorDossierPdf, downloadPatientDossierPdf } from "../utils/dossierPdf";
import { DataTable, KeyValueCard, ReasonActionModal, TimelineList } from "./UiPrimitives";

/* ============================================================================
 * 1) Patient Detail Drawer (10 Real Operational Tabs — zero raw JSON dumps)
 * ========================================================================== */
const PATIENT_TABS = [
  "Overview",
  "Personal & Consents",
  "Consultations",
  "Wallet",
  "Prescriptions",
  "Medical Records",
  "Walk & Earn",
  "CareCore AI",
  "Support & Favorites",
  "Audit History",
] as const;

export function PatientDetailDrawer({
  patientId,
  identity,
  onClose,
  onUpdated,
}: {
  patientId: string;
  identity: AdminIdentity;
  onClose: () => void;
  onUpdated?: () => void;
}) {
  const [tab, setTab] = useState<(typeof PATIENT_TABS)[number]>("Overview");
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const [exportApprovalId, setExportApprovalId] = useState<string | null>(null);
  const [pendingModal, setPendingModal] = useState<
    "suspend" | "restrict" | "reactivate" | "delete_request" | "privacy_export" | null
  >(null);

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

  const executeStatusModal = async (reason: string) => {
    if (!pendingModal) return;
    setNotice(null);
    setError(null);
    if (pendingModal === "privacy_export") {
      const res = await apiRequest<{ approval_id: string }>(`/api/patients/${patientId}/privacy-export`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      setExportApprovalId(res.approval_id);
      setNotice(`PDF export approval queued (${shortId(res.approval_id)}). After a second administrator executes it, select Download PDF again.`);
      return;
    }

    const res = await apiRequest<{ queuedApproval?: { id: string }; status?: string }>(
      `/api/patients/${patientId}/status`,
      {
        method: "POST",
        body: JSON.stringify({ action: pendingModal, reason }),
      },
    );
    setNotice(
      res.queuedApproval
        ? `Permanent erasure queued for two-person co-approval (${shortId(res.queuedApproval.id)}).`
        : `Account operational status updated to '${res.status}'.`,
    );
    await load(false);
    onUpdated?.();
  };

  const downloadPatientDossier = async () => {
    if (!data || !canExportSensitive) return;
    if (!exportApprovalId) {
      setPendingModal("privacy_export");
      return;
    }
    setError(null);
    try {
      const authorization = await apiRequest<{ authorized: boolean }>(`/api/patients/${patientId}/dossier-export`, {
        method: "POST",
        body: JSON.stringify({ approval_id: exportApprovalId }),
      });
      if (!authorization.authorized) throw new Error("The export authorization could not be confirmed.");
      downloadPatientDossierPdf(patientId, data);
      setNotice("Patient PDF dossier downloaded and export recorded in the audit trail.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Patient dossier export was not authorized.");
    }
  };

  const profile = (data?.profile ?? {}) as Record<string, unknown>;
  const restriction = (data?.restriction ?? { status: "active" }) as { status: string; reason?: string | null };
  const wallet = (data?.wallet ?? null) as { balance_paise?: number; updated_at?: string } | null;
  const walkEarn = (data?.walkEarn ?? {}) as {
    balance?: Record<string, unknown> | null;
    dailyLogs?: Array<Record<string, unknown>>;
    withdrawals?: Array<Record<string, unknown>>;
  };
  const canSuspend = identity.effectivePermissions.includes("patients.suspend");
  const canDelete = identity.effectivePermissions.includes("patients.delete");
  const canUnlockRecords = identity.effectivePermissions.includes("records.view_restricted");
  const canExportSensitive = identity.effectivePermissions.includes("records.export_sensitive");

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>{String(profile.full_name || "Patient Record")}</h2>
              <span className={`badge ${badgeTone(restriction.status)}`}>{restriction.status}</span>
            </div>
            <div className="kpi-meta mono">
              ID: {patientId} • {String(profile.phone || "No phone")} • {String(profile.locality || "No locality")}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!data || !canExportSensitive}
              onClick={() => void downloadPatientDossier()}
              title={!canExportSensitive ? "Requires records.export_sensitive permission" : exportApprovalId ? "Download after the two-person approval has executed" : "Request two-person approval before downloading this dossier"}
            >
              <Download size={14} /> Download PDF
            </button>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={17} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {error ? <div className="banner danger" style={{ marginBottom: 14 }}>{error}</div> : null}
          {notice ? <div className="banner success" style={{ marginBottom: 14 }}>{notice}</div> : null}
          {restriction.status !== "active" && restriction.reason ? (
            <div className="banner warning" style={{ marginBottom: 14 }}>
              <span><strong>Operational Hold ({restriction.status}):</strong> {restriction.reason}</span>
            </div>
          ) : null}

          <div className="tabs">
            {PATIENT_TABS.map((t) => (
              <button key={t} type="button" className={`tab-btn ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </div>

          {!data ? (
            <div className="kpi-meta">Loading patient clinical &amp; operational dossier...</div>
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
                      <div className="kpi-label">Walk&amp;Earn Coins</div>
                      <div className="kpi-value num">{Number(walkEarn.balance?.coin_balance ?? 0)}</div>
                    </div>
                    <div className="card">
                      <div className="kpi-label">CareCore AI Queries</div>
                      <div className="kpi-value num">{((data.aiLogs as unknown[]) ?? []).length}</div>
                    </div>
                  </div>
                  <KeyValueCard
                    title="Patient Profile Summary"
                    data={profile}
                    fields={[
                      { key: "full_name", label: "Full Name" },
                      { key: "phone", label: "Phone Number" },
                      { key: "date_of_birth", label: "Date of Birth" },
                      { key: "locality", label: "Locality" },
                      { key: "preferred_language", label: "Language" },
                      { key: "created_at", label: "Joined" },
                    ]}
                  />
                </div>
              )}

              {tab === "Personal & Consents" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 10 }}>Account Controls &amp; Privacy Requests</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button type="button" className="btn" disabled={!canSuspend} onClick={() => setPendingModal("suspend")}>
                        Suspend Account
                      </button>
                      <button type="button" className="btn" disabled={!canSuspend} onClick={() => setPendingModal("restrict")}>
                        Restrict Consultations
                      </button>
                      <button type="button" className="btn btn-primary" disabled={!canSuspend} onClick={() => setPendingModal("reactivate")}>
                        Reactivate Account
                      </button>
                      <button type="button" className="btn" disabled={!canExportSensitive} onClick={() => setPendingModal("privacy_export")}>
                        Request Privacy Data Export
                      </button>
                      <button type="button" className="btn btn-danger" disabled={!canDelete} onClick={() => setPendingModal("delete_request")}>
                        <ShieldAlert size={14} /> Queue 2-Person Erasure
                      </button>
                    </div>
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 10 }}>Patient Consent Audit Trail</div>
                    <DataTable rows={(data.consents as Array<Record<string, unknown>>) ?? []} empty="No consent events logged." />
                  </div>
                </div>
              )}

              {tab === "Consultations" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 10 }}>Consultation History</div>
                  <DataTable rows={(data.consultations as Array<Record<string, unknown>>) ?? []} empty="No consultation requests." />
                </div>
              )}

              {tab === "Wallet" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <KeyValueCard title="Patient Wallet Account" data={wallet ?? { balance_paise: 0 }} />
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 10 }}>Immutable Wallet Ledger</div>
                    <DataTable rows={(data.walletTransactions as Array<Record<string, unknown>>) ?? []} empty="No wallet transactions found." />
                  </div>
                </div>
              )}

              {tab === "Prescriptions" && (
                <div className="card">
                  {data.recordsLocked ? (
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <Lock size={16} />
                        <strong>Protected Patient Prescriptions</strong>
                      </div>
                      <p className="kpi-meta" style={{ marginTop: 0 }}>
                        Viewing prescription medications requires <span className="mono">records.view_restricted</span>, fresh Passkey MFA (&le; 15m), and a logged justification.
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          className="input"
                          style={{ flex: 1 }}
                          placeholder="Reason for unlocking prescriptions (min 5 chars)..."
                          value={unlockReason}
                          onChange={(e) => setUnlockReason(e.target.value)}
                        />
                        <button type="button" className="btn btn-primary" disabled={!canUnlockRecords} onClick={() => load(true)}>
                          Unlock &amp; Audit Access
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="kpi-label" style={{ marginBottom: 10 }}>Issued Prescriptions</div>
                      <DataTable rows={(data.prescriptions as Array<Record<string, unknown>>) ?? []} empty="No prescriptions issued for this patient." />
                    </>
                  )}
                </div>
              )}

              {tab === "Medical Records" && (
                <div className="card">
                  {data.recordsLocked ? (
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <Lock size={16} />
                        <strong>Protected Medical Vault Records</strong>
                      </div>
                      <p className="kpi-meta" style={{ marginTop: 0 }}>
                        Viewing uploaded clinical files requires <span className="mono">records.view_restricted</span>, fresh Passkey MFA (&le; 15m), and a logged justification.
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          className="input"
                          style={{ flex: 1 }}
                          placeholder="Reason for unlocking medical vault (min 5 chars)..."
                          value={unlockReason}
                          onChange={(e) => setUnlockReason(e.target.value)}
                        />
                        <button type="button" className="btn btn-primary" disabled={!canUnlockRecords} onClick={() => load(true)}>
                          Unlock &amp; Audit Access
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="kpi-label" style={{ marginBottom: 10 }}>Unlocked Patient Vault Documents</div>
                      <DataTable rows={(data.records as Array<Record<string, unknown>>) ?? []} empty="No documents uploaded in patient vault." />
                    </>
                  )}
                </div>
              )}

              {tab === "Walk & Earn" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <KeyValueCard title="Walk & Earn Balance" data={walkEarn.balance} emptyMessage="Patient has not activated Walk&Earn yet." />
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Daily Step Logs</div>
                    <DataTable rows={walkEarn.dailyLogs ?? []} empty="No daily walking logs." />
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Walk&amp;Earn Withdrawals</div>
                    <DataTable rows={walkEarn.withdrawals ?? []} empty="No withdrawal requests." />
                  </div>
                </div>
              )}

              {tab === "CareCore AI" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 10 }}>Authorized CareCore AI Logs</div>
                  <DataTable rows={(data.aiLogs as Array<Record<string, unknown>>) ?? []} empty="No CareCore AI queries recorded." />
                </div>
              )}

              {tab === "Support & Favorites" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Support Requests</div>
                    <DataTable rows={(data.supportTickets as Array<Record<string, unknown>>) ?? []} empty="No support requests filed." />
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Saved / Favorite Doctors</div>
                    <DataTable rows={(data.favorites as Array<Record<string, unknown>>) ?? []} empty="No favorite doctors saved." />
                  </div>
                </div>
              )}

              {tab === "Audit History" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 10 }}>Admin Activity &amp; Audit History for Patient</div>
                  <DataTable rows={(data.auditLogs as Array<Record<string, unknown>>) ?? []} empty="No administrative actions logged for this patient." />
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {pendingModal ? (
        <ReasonActionModal
          title={
            pendingModal === "delete_request"
              ? "Queue Two-Person Account Erasure"
              : pendingModal === "privacy_export"
                ? "Authorize Sensitive Data Export"
                : `Confirm Account Action: ${pendingModal}`
          }
          description="Every patient governance decision is permanently recorded in the immutable audit trail."
          confirmLabel={pendingModal === "delete_request" ? "Queue Deletion Approval" : "Submit Action"}
          danger={pendingModal === "suspend" || pendingModal === "delete_request"}
          minReasonLength={5}
          onClose={() => setPendingModal(null)}
          onConfirm={executeStatusModal}
        />
      ) : null}
    </div>
  );
}

/* ============================================================================
 * 2) Doctor Detail Drawer (14 Complete Operational Tabs)
 * ========================================================================== */
const DOCTOR_TABS = [
  "Overview",
  "Verification",
  "Edit Profile",
  "Credentials",
  "Specialties",
  "Service Areas",
  "Availability",
  "Consultations",
  "Clinical Notes",
  "Prescriptions",
  "Earnings",
  "Withdrawals",
  "Support & Reports",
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
  const [tab, setTab] = useState<(typeof DOCTOR_TABS)[number]>("Overview");
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifyModal, setVerifyModal] = useState<"verified" | "rejected" | "under_review" | "suspended" | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const [exportApprovalId, setExportApprovalId] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);

  // Edit operations state
  const [editName, setEditName] = useState("");
  const [editExp, setEditExp] = useState("0");
  const [editMaxConc, setEditMaxConc] = useState("2");
  const [editAccepting, setEditAccepting] = useState(true);
  const [editReason, setEditReason] = useState("");

  const load = async (unlock = false) => {
    setError(null);
    try {
      const qs = unlock ? `?unlock_records=true&reason=${encodeURIComponent(unlockReason)}` : "";
      const res = await apiRequest<Record<string, unknown>>(`/api/doctors/${doctorId}${qs}`);
      setData(res);
      const p = (res.profile ?? {}) as Record<string, unknown>;
      setEditName(String(p.full_name ?? ""));
      setEditExp(String(p.years_experience ?? 0));
      setEditMaxConc(String(p.max_concurrent_consultations ?? 2));
      setEditAccepting(Boolean(p.is_accepting_requests));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load doctor dossier");
    }
  };

  useEffect(() => {
    load(false);
  }, [doctorId]);

  const executeVerify = async (reason: string) => {
    if (!verifyModal) return;
    await apiRequest(`/api/doctors/${doctorId}/verify`, {
      method: "POST",
      body: JSON.stringify({ status: verifyModal, reason }),
    });
    setNotice(`Doctor status updated cleanly to '${verifyModal}'.`);
    await load();
    onUpdated();
  };

  const saveProfileEdits = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/doctors/${doctorId}`, {
        method: "PATCH",
        body: JSON.stringify({
          full_name: editName,
          years_experience: Number(editExp),
          max_concurrent_consultations: Number(editMaxConc),
          is_accepting_requests: editAccepting,
          reason: editReason,
        }),
      });
      setNotice("Doctor operations profile saved and audited.");
      setEditReason("");
      await load();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  };

  const canExportSensitive = identity.effectivePermissions.includes("records.export_sensitive");
  const downloadDoctorDossier = async () => {
    if (!data || !canExportSensitive) return;
    if (!exportApprovalId) {
      setExportModalOpen(true);
      return;
    }
    setError(null);
    try {
      const authorization = await apiRequest<{ authorized: boolean }>(`/api/doctors/${doctorId}/dossier-export`, {
        method: "POST",
        body: JSON.stringify({ approval_id: exportApprovalId }),
      });
      if (!authorization.authorized) throw new Error("The export authorization could not be confirmed.");
      downloadDoctorDossierPdf(doctorId, data);
      setNotice("Doctor PDF dossier downloaded and export recorded in the audit trail.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Doctor dossier export was not authorized.");
    }
  };

  const profile = (data?.profile ?? {}) as Record<string, unknown>;
  const restriction = (data?.restriction ?? { status: "active" }) as { status: string; reason?: string | null };
  const perf = (data?.performance ?? {}) as Record<string, unknown>;
  const canVerify = identity.effectivePermissions.includes("doctors.verify");
  const canSuspend = identity.effectivePermissions.includes("doctors.suspend");
  const canUnlockRecords = identity.effectivePermissions.includes("records.view_restricted");

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>Dr. {String(profile.full_name || "Doctor Dossier")}</h2>
              <span className={`badge ${badgeTone(String(profile.verification_status))}`}>
                {String(profile.verification_status || "pending")}
              </span>
            </div>
            <div className="kpi-meta">
              Professional credential details require an exact-resource two-person approval.
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!data || !canExportSensitive}
              onClick={() => void downloadDoctorDossier()}
              title={!canExportSensitive ? "Requires records.export_sensitive permission" : exportApprovalId ? "Download after the two-person approval has executed" : "Request two-person approval before downloading this dossier"}
            >
              <Download size={14} /> Download PDF
            </button>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={17} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          {error ? <div className="banner danger" style={{ marginBottom: 12 }}>{error}</div> : null}
          {notice ? <div className="banner success" style={{ marginBottom: 12 }}>{notice}</div> : null}

          <div className="tabs">
            {DOCTOR_TABS.map((t) => (
              <button key={t} type="button" className={`tab-btn ${tab === t ? "active" : ""}`} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </div>

          {!data ? (
            <div className="kpi-meta">Loading 14-tab doctor dossier...</div>
          ) : (
            <>
              {tab === "Overview" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="kpi-grid">
                    <div className="card"><div className="kpi-label">Completed Consults</div><div className="kpi-value num">{Number(perf.completedCount ?? 0)}</div></div>
                    <div className="card"><div className="kpi-label">Acceptance Rate</div><div className="kpi-value num">{Number(perf.acceptanceRatePct ?? 100)}%</div></div>
                    <div className="card"><div className="kpi-label">Cancellations</div><div className="kpi-value num">{Number(perf.cancellationCount ?? 0)}</div></div>
                    <div className="card"><div className="kpi-label">Operational Hold</div><div className="kpi-value"><span className={`badge ${badgeTone(restriction.status)}`}>{restriction.status}</span></div></div>
                  </div>
                  <KeyValueCard title="Doctor Profile" data={profile} />
                </div>
              )}

              {tab === "Verification" && (
                <div className="card">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                    <strong>Onboarding &amp; Registration Verification</strong>
                    <span className={`badge ${badgeTone(String(profile.verification_status))}`}>
                      {String(profile.verification_status ?? "pending")}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary" disabled={!canVerify} onClick={() => setVerifyModal("verified")}>Approve &amp; Verify</button>
                    <button type="button" className="btn" disabled={!canVerify} onClick={() => setVerifyModal("under_review")}>Mark Under Review</button>
                    <button type="button" className="btn btn-danger" disabled={!canVerify} onClick={() => setVerifyModal("rejected")}>Reject</button>
                    <button type="button" className="btn btn-danger" disabled={!canSuspend} onClick={() => setVerifyModal("suspended")}>Suspend Account</button>
                  </div>
                </div>
              )}

              {tab === "Edit Profile" && (
                <div className="card">
                  <h3 style={{ marginTop: 0, fontSize: 15 }}>Edit Doctor Operations &amp; Eligibility</h3>
                  <form onSubmit={saveProfileEdits} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <div className="grid-2">
                      <label style={{ fontSize: 12 }}>Full Name
                        <input className="input" style={{ width: "100%", marginTop: 4 }} value={editName} onChange={(e) => setEditName(e.target.value)} />
                      </label>
                      <label style={{ fontSize: 12 }}>Years of Experience
                        <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={editExp} onChange={(e) => setEditExp(e.target.value)} />
                      </label>
                      <label style={{ fontSize: 12 }}>Max Concurrent Consultations
                        <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={editMaxConc} onChange={(e) => setEditMaxConc(e.target.value)} />
                      </label>
                    </div>
                    <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <input type="checkbox" checked={editAccepting} onChange={(e) => setEditAccepting(e.target.checked)} />
                        Accepting Consultation Requests
                      </label>
                    </div>
                    <input
                      className="input"
                      placeholder="Required operational reason (min 5 chars)..."
                      value={editReason}
                      onChange={(e) => setEditReason(e.target.value)}
                      required
                    />
                    <div>
                      <button type="submit" className="btn btn-primary" disabled={!canVerify}>
                        <UserCog size={14} /> Save Operations Update
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {tab === "Credentials" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 8 }}>Uploaded Registration &amp; Signature Documents</div>
                  <DataTable rows={(data.credentials as Array<Record<string, unknown>>) ?? []} empty="No credentials uploaded." />
                </div>
              )}
              {tab === "Specialties" && (
                <div className="card"><DataTable rows={(data.specialties as Array<Record<string, unknown>>) ?? []} empty="No specialties mapped." /></div>
              )}
              {tab === "Service Areas" && (
                <div className="card"><DataTable rows={(data.serviceAreas as Array<Record<string, unknown>>) ?? []} empty="No locality service areas." /></div>
              )}
              {tab === "Availability" && (
                <KeyValueCard title="Availability & Dispatch State" data={data.availability as Record<string, unknown>} emptyMessage="No availability record yet." />
              )}
              {tab === "Consultations" && (
                <div className="card"><DataTable rows={(data.consultations as Array<Record<string, unknown>>) ?? []} empty="No consultations assigned." /></div>
              )}
              {tab === "Clinical Notes" && (
                <div className="card">
                  {data.recordsLocked ? (
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <Lock size={16} />
                        <strong>Protected Clinical Notes</strong>
                      </div>
                      <p className="kpi-meta" style={{ marginTop: 0 }}>
                        Viewing clinical notes requires <span className="mono">records.view_restricted</span>, fresh Passkey MFA (&le; 15m), and a documented reason.
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input className="input" style={{ flex: 1 }} placeholder="Reason for unlocking clinical records..." value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} />
                        <button type="button" className="btn btn-primary" disabled={!canUnlockRecords} onClick={() => load(true)}>Unlock &amp; Audit</button>
                      </div>
                    </div>
                  ) : (
                    <DataTable rows={(data.clinicalNotes as Array<Record<string, unknown>>) ?? []} empty="No clinical notes filed." />
                  )}
                </div>
              )}
              {tab === "Prescriptions" && (
                <div className="card">
                  {data.recordsLocked ? (
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <Lock size={16} />
                        <strong>Protected Doctor Prescriptions</strong>
                      </div>
                      <p className="kpi-meta" style={{ marginTop: 0 }}>
                        Viewing signed prescriptions requires <span className="mono">records.view_restricted</span>, fresh Passkey MFA (&le; 15m), and a documented reason.
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input className="input" style={{ flex: 1 }} placeholder="Reason for unlocking prescriptions..." value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} />
                        <button type="button" className="btn btn-primary" disabled={!canUnlockRecords} onClick={() => load(true)}>Unlock &amp; Audit</button>
                      </div>
                    </div>
                  ) : (
                    <DataTable rows={(data.prescriptions as Array<Record<string, unknown>>) ?? []} empty="No prescriptions signed." />
                  )}
                </div>
              )}
              {tab === "Earnings" && (
                <div className="card"><DataTable rows={(data.ledger as Array<Record<string, unknown>>) ?? []} empty="No earnings ledger entries." /></div>
              )}
              {tab === "Withdrawals" && (
                <div className="card"><DataTable rows={(data.withdrawals as Array<Record<string, unknown>>) ?? []} empty="No payout requests." /></div>
              )}
              {tab === "Support & Reports" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Doctor Support Tickets</div>
                    <DataTable rows={(data.supportTickets as Array<Record<string, unknown>>) ?? []} empty="No support tickets." />
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Moderation / Conduct Reports</div>
                    <DataTable rows={(data.moderationReports as Array<Record<string, unknown>>) ?? []} empty="No moderation reports." />
                  </div>
                </div>
              )}
              {tab === "Audit Log" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 8 }}>Admin Audit History</div>
                  <DataTable rows={(data.auditLogs as Array<Record<string, unknown>>) ?? []} empty="No audit events logged for this doctor." />
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {exportModalOpen ? (
        <ReasonActionModal
          title="Request Doctor Dossier Export"
          description="A second authorized administrator must execute this request before the PDF can be downloaded."
          confirmLabel="Queue Export Approval"
          minReasonLength={6}
          onClose={() => setExportModalOpen(false)}
          onConfirm={async (reason) => {
            const res = await apiRequest<{ approval_id: string }>(`/api/doctors/${doctorId}/dossier-export`, {
              method: "POST",
              body: JSON.stringify({ reason }),
            });
            setExportApprovalId(res.approval_id);
            setNotice(`Doctor PDF export approval queued (${shortId(res.approval_id)}). After a second administrator executes it, select Download PDF again.`);
          }}
        />
      ) : null}
      {verifyModal ? (
        <ReasonActionModal
          title={`Set Doctor Status: ${verifyModal}`}
          description="Confirm medical verification or operational suspension decision with audit note."
          confirmLabel={`Confirm ${verifyModal}`}
          danger={verifyModal === "rejected" || verifyModal === "suspended"}
          onClose={() => setVerifyModal(null)}
          onConfirm={executeVerify}
        />
      ) : null}
    </div>
  );
}

/* ============================================================================
 * 3) Consultation Detail Drawer (12 Complete Operational Tabs + Reassign + Transcript)
 * ========================================================================== */
const CONSULT_TABS = [
  "Request",
  "Live Location",
  "Patient",
  "Doctor",
  "Matching History",
  "Payment",
  "Call Session",
  "Messages",
  "Transcript & Summary",
  "Clinical Notes",
  "Prescription",
  "Timeline",
  "Audit",
] as const;

function RestrictedRecordUnlock({
  title,
  description,
  unlockReason,
  setUnlockReason,
  canUnlock,
  onUnlock,
}: {
  title: string;
  description: string;
  unlockReason: string;
  setUnlockReason: (val: string) => void;
  canUnlock: boolean;
  onUnlock: () => void;
}) {
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <Lock size={16} />
        <strong>{title}</strong>
      </div>
      <p className="kpi-meta" style={{ marginTop: 0 }}>
        {description} (<span className="mono">records.view_restricted</span>, fresh Passkey MFA &le; 15m, and documented reason).
      </p>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          className="input"
          style={{ flex: 1 }}
          placeholder="Clinical reason for unlocking (min 5 chars)..."
          value={unlockReason}
          onChange={(e) => setUnlockReason(e.target.value)}
        />
        <button type="button" className="btn btn-primary" disabled={!canUnlock} onClick={onUnlock}>
          Unlock &amp; Audit
        </button>
      </div>
    </div>
  );
}

export function ConsultationDetailDrawer({
  consultationId,
  initialTab = "Request",
  identity,
  onClose,
  onUpdated,
}: {
  consultationId: string;
  initialTab?: (typeof CONSULT_TABS)[number];
  identity: AdminIdentity;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [tab, setTab] = useState<(typeof CONSULT_TABS)[number]>(initialTab);
  const [payload, setPayload] = useState<{ consultation?: Record<string, unknown>; records_locked?: boolean; tabs?: Record<string, unknown> } | null>(null);
  const [verifiedDoctors, setVerifiedDoctors] = useState<Array<{ id: string; full_name: string }>>([]);
  const [targetDoctorId, setTargetDoctorId] = useState("");
  const [unlockReason, setUnlockReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<"retry_match" | "reassign" | "escalate" | "cancel" | null>(null);

  const load = async (unlock = false) => {
    setError(null);
    try {
      const qs = unlock ? `?unlock_records=true&reason=${encodeURIComponent(unlockReason)}` : "";
      const [res, docsRes] = await Promise.all([
        apiRequest<{ consultation?: Record<string, unknown>; records_locked?: boolean; tabs?: Record<string, unknown> }>(`/api/consultations/${consultationId}${qs}`),
        apiRequest<{ doctors: Array<{ id: string; full_name: string }> }>("/api/doctors?status=verified").catch(() => ({ doctors: [] })),
      ]);
      setPayload(res);
      setVerifiedDoctors(docsRes.doctors ?? []);
      if (docsRes.doctors?.[0]) setTargetDoctorId(docsRes.doctors[0].id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load consultation");
    }
  };

  useEffect(() => {
    setTab(initialTab);
  }, [consultationId, initialTab]);

  useEffect(() => {
    load(false);
  }, [consultationId]);

  const executeIntervention = async (reason: string) => {
    if (!pendingAction) return;
    await apiRequest(`/api/consultations/${consultationId}/action`, {
      method: "POST",
      body: JSON.stringify({
        action: pendingAction,
        target_doctor_id: pendingAction === "reassign" ? targetDoctorId : undefined,
        reason,
      }),
    });
    setNotice(`Consultation intervention '${pendingAction}' executed and audited.`);
    await load();
    onUpdated();
  };

  const canIntervene = identity.effectivePermissions.includes("consultations.intervene");
  const tabs = payload?.tabs ?? {};
  const cReq = payload?.consultation ?? {};
  const paymentObj = (tabs.payment ?? {}) as { wallet_transactions?: Array<Record<string, unknown>>; doctor_ledger_entries?: Array<Record<string, unknown>> };
  const callObj = (tabs.call_session ?? {}) as { sessions?: Array<Record<string, unknown>>; signals?: Array<Record<string, unknown>> };
  const timelineRaw = ((tabs.timeline as Array<{ label: string; timestamp?: string | null; detail?: string }>) ?? []).map((x) => ({
    title: x.label,
    timestamp: x.timestamp,
    detail: x.detail,
  }));
  const transcriptSegments = (tabs.transcript_segments as Array<Record<string, unknown>> | undefined) ?? [];
  const transcriptSummary = (tabs.transcript_summary as Record<string, unknown> | null | undefined) ?? null;
  const clinicalNotesList = (tabs.clinical_notes as Array<Record<string, unknown>> | undefined) ?? [];
  const prescriptionsList = (tabs.prescriptions as Array<Record<string, unknown>> | undefined) ?? [];
  const locationTelemetry = (tabs.location_telemetry as {
    patient_live?: { latitude?: number | null; longitude?: number | null; accuracy_meters?: number | null; locality?: string | null; updated_at?: string | null };
    doctor_live?: { latitude?: number | null; longitude?: number | null; accuracy_meters?: number | null; updated_at?: string | null };
    doctor_clinic_area?: Record<string, unknown> | null;
    distance_km?: number | null;
    logs?: Array<Record<string, unknown>>;
  } | undefined) ?? {};
  const locationLogs = locationTelemetry.logs ?? [];
  const canUnlockRestricted = identity.effectivePermissions.includes("records.view_restricted");

  const downloadConsultationDossier = () => {
    const patientObj = (tabs.patient as Record<string, unknown> | null | undefined) ?? {};
    const doctorObj = (tabs.doctor as Record<string, unknown> | null | undefined) ?? {};
    const lines: string[] = [
      `MEDLIVE CLINICAL CONSULTATION DOSSIER`,
      `Consultation ID: ${consultationId}`,
      `Status: ${String(cReq.status ?? "—")}`,
      `Specialty: ${String(cReq.specialty ?? "General Medicine")}`,
      `Created At: ${formatDateTime(String(cReq.created_at ?? ""))}`,
      `Patient: ${String(patientObj.full_name ?? "—")} (${String(patientObj.locality ?? "—")})`,
      `Doctor: ${String(doctorObj.full_name ?? "—")}`,
      ...(locationTelemetry.patient_live?.latitude != null && locationTelemetry.patient_live?.longitude != null
        ? [`Patient Live GPS: ${locationTelemetry.patient_live.latitude.toFixed(6)}, ${locationTelemetry.patient_live.longitude.toFixed(6)}`]
        : []),
      ...(locationTelemetry.doctor_live?.latitude != null && locationTelemetry.doctor_live?.longitude != null
        ? [`Doctor Live GPS: ${locationTelemetry.doctor_live.latitude.toFixed(6)}, ${locationTelemetry.doctor_live.longitude.toFixed(6)}`]
        : []),
      ...(locationTelemetry.distance_km != null ? [`Live Distance Apart: ${locationTelemetry.distance_km} km`] : []),
      "",
      "=== CONVERSATION SUMMARY ===",
    ];
    if (transcriptSummary) {
      if (transcriptSummary.chief_complaint) lines.push(`Chief Complaint: ${String(transcriptSummary.chief_complaint)}`);
      lines.push(String(transcriptSummary.summary_text ?? ""));
      const kps = Array.isArray(transcriptSummary.key_points) ? transcriptSummary.key_points : [];
      if (kps.length) {
        lines.push("Key Discussion Points:");
        for (const p of kps) lines.push(`  - ${String(p)}`);
      }
    } else {
      lines.push("No summary generated.");
    }
    lines.push("", "=== DOCTOR <-> PATIENT CONVERSATION TRANSCRIPT ===");
    if (transcriptSegments.length) {
      for (const seg of transcriptSegments) {
        const who = `${String(seg.speaker_name ?? seg.speaker_role ?? "Speaker")} [${String(seg.detected_language ?? "en").toUpperCase()}]`;
        lines.push(`${who}: ${String(seg.transcript_text ?? "")}`);
        if (seg.english_translation) lines.push(`   (English): ${String(seg.english_translation)}`);
      }
    } else {
      lines.push("No spoken transcript segments saved.");
    }
    lines.push("", "=== CLINICAL NOTES (SOAP) ===");
    if (clinicalNotesList.length) {
      for (const note of clinicalNotesList) {
        if (note.subjective) lines.push(`Subjective: ${String(note.subjective)}`);
        if (note.objective) lines.push(`Objective: ${String(note.objective)}`);
        if (note.assessment) lines.push(`Assessment / Diagnosis: ${String(note.assessment)}`);
        if (note.plan) lines.push(`Plan: ${String(note.plan)}`);
        lines.push("---");
      }
    } else {
      lines.push("No clinical notes recorded.");
    }
    lines.push("", "=== PRESCRIPTIONS ===");
    if (prescriptionsList.length) {
      for (const rx of prescriptionsList) {
        lines.push(`Diagnosis: ${String(rx.diagnosis ?? "—")} | Status: ${String(rx.status ?? "draft")}`);
        const meds = Array.isArray(rx.medicines) ? rx.medicines : [];
        for (const med of meds as Array<Record<string, unknown>>) {
          lines.push(`  * ${String(med.name ?? "Medicine")} — ${String(med.dose ?? "")} | ${String(med.frequency ?? "")} | ${String(med.duration ?? "")}`);
        }
        if (rx.instructions) lines.push(`Instructions: ${String(rx.instructions)}`);
        if (rx.follow_up_on) lines.push(`Follow-up Date: ${String(rx.follow_up_on)}`);
        lines.push("---");
      }
    } else {
      lines.push("No prescriptions issued.");
    }
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `medlive-consultation-${consultationId.slice(0, 8)}-dossier.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>Consultation {shortId(consultationId)}</h2>
              <span className={`badge ${badgeTone(String(cReq.status))}`}>{String(cReq.status || "—")}</span>
            </div>
            <div className="kpi-meta">{String(cReq.specialty || "General Medicine")} • {String(cReq.request_type || "standard")}</div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={17} />
          </button>
        </div>

        <div className="drawer-body">
          {error ? <div className="banner danger" style={{ marginBottom: 12 }}>{error}</div> : null}
          {notice ? <div className="banner success" style={{ marginBottom: 12 }}>{notice}</div> : null}

          <div className="card" style={{ marginBottom: 14 }}>
            <div className="kpi-label" style={{ marginBottom: 10 }}>Validated Consultation Interventions</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-primary" disabled={!canIntervene} onClick={() => setPendingAction("retry_match")}>
                <RefreshCw size={14} /> Retry Doctor Match
              </button>
              <button type="button" className="btn" disabled={!canIntervene || verifiedDoctors.length === 0} onClick={() => setPendingAction("reassign")}>
                Reassign Doctor
              </button>
              <button type="button" className="btn" disabled={!canIntervene} onClick={() => setPendingAction("escalate")}>
                Escalate Incident
              </button>
              <button type="button" className="btn btn-danger" disabled={!canIntervene} onClick={() => setPendingAction("cancel")}>
                Cancel Eligible Request
              </button>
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
              {tab === "Request" && <KeyValueCard title="Consultation Request" data={tabs.request as Record<string, unknown>} />}
              {tab === "Live Location" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
                    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div className="kpi-label">Patient Live Location</div>
                        {locationTelemetry.patient_live?.latitude != null && locationTelemetry.patient_live?.longitude != null ? (
                          <a
                            className="btn btn-sm"
                            href={`https://maps.google.com/?q=${locationTelemetry.patient_live.latitude},${locationTelemetry.patient_live.longitude}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open Map
                          </a>
                        ) : null}
                      </div>
                      {locationTelemetry.patient_live?.latitude != null && locationTelemetry.patient_live?.longitude != null ? (
                        <>
                          <div className="mono" style={{ fontSize: 13 }}>
                            {locationTelemetry.patient_live.latitude.toFixed(6)}, {locationTelemetry.patient_live.longitude.toFixed(6)}
                          </div>
                          <div className="kpi-meta">
                            Locality: {locationTelemetry.patient_live.locality || "—"}
                            {locationTelemetry.patient_live.accuracy_meters != null ? ` • Accuracy ±${Math.round(locationTelemetry.patient_live.accuracy_meters)}m` : ""}
                          </div>
                          <div className="kpi-meta">
                            Updated: {locationTelemetry.patient_live.updated_at ? formatDateTime(locationTelemetry.patient_live.updated_at) : "—"}
                          </div>
                        </>
                      ) : (
                        <div className="kpi-meta">No live GPS coordinates captured yet for patient. Locality: {locationTelemetry.patient_live?.locality || "—"}</div>
                      )}
                    </div>

                    <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div className="kpi-label">Doctor Live Location</div>
                        {locationTelemetry.doctor_live?.latitude != null && locationTelemetry.doctor_live?.longitude != null ? (
                          <a
                            className="btn btn-sm"
                            href={`https://maps.google.com/?q=${locationTelemetry.doctor_live.latitude},${locationTelemetry.doctor_live.longitude}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open Map
                          </a>
                        ) : null}
                      </div>
                      {locationTelemetry.doctor_live?.latitude != null && locationTelemetry.doctor_live?.longitude != null ? (
                        <>
                          <div className="mono" style={{ fontSize: 13 }}>
                            {locationTelemetry.doctor_live.latitude.toFixed(6)}, {locationTelemetry.doctor_live.longitude.toFixed(6)}
                          </div>
                          <div className="kpi-meta">
                            {locationTelemetry.doctor_live.accuracy_meters != null ? `Accuracy ±${Math.round(locationTelemetry.doctor_live.accuracy_meters)}m • ` : ""}
                            Updated: {locationTelemetry.doctor_live.updated_at ? formatDateTime(locationTelemetry.doctor_live.updated_at) : "—"}
                          </div>
                        </>
                      ) : (
                        <div className="kpi-meta">
                          No live GPS checkpoint yet during call/consulting.
                          {locationTelemetry.doctor_clinic_area ? ` Saved clinic: ${String(locationTelemetry.doctor_clinic_area.locality ?? "")} (${String(locationTelemetry.doctor_clinic_area.city ?? "")})` : ""}
                        </div>
                      )}
                      {locationTelemetry.distance_km != null ? (
                        <div><span className="badge info">Live Distance: {locationTelemetry.distance_km} km apart</span></div>
                      ) : null}
                    </div>
                  </div>

                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Call &amp; Consulting GPS Checkpoint Log ({locationLogs.length})</div>
                    <DataTable
                      rows={locationLogs.map((row) => ({
                        Role: String(row.participant_role ?? "—").toUpperCase(),
                        Stage: String(row.event_stage ?? "—"),
                        Coordinates: row.latitude != null && row.longitude != null
                          ? `${Number(row.latitude).toFixed(5)}, ${Number(row.longitude).toFixed(5)}`
                          : "—",
                        Accuracy: row.accuracy_meters != null ? `±${Math.round(Number(row.accuracy_meters))}m` : "—",
                        Map: row.latitude != null && row.longitude != null
                          ? `https://maps.google.com/?q=${Number(row.latitude)},${Number(row.longitude)}`
                          : "—",
                        Captured: row.captured_at ? formatDateTime(String(row.captured_at)) : "—",
                      }))}
                      empty="No live location checkpoints logged for this consultation yet."
                    />
                  </div>
                </div>
              )}
              {tab === "Patient" && <KeyValueCard title="Patient Context" data={tabs.patient as Record<string, unknown>} emptyMessage="Patient profile not loaded." />}
              {tab === "Doctor" && <KeyValueCard title="Assigned Doctor" data={tabs.doctor as Record<string, unknown>} emptyMessage="No doctor assigned yet." />}
              {tab === "Matching History" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 8 }}>Doctor Dispatch Offers</div>
                  <DataTable rows={(tabs.matching_offers as Array<Record<string, unknown>>) ?? []} empty="No doctor matching offers logged." />
                </div>
              )}
              {tab === "Payment" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Patient Wallet Debits / Credits</div>
                    <DataTable rows={paymentObj.wallet_transactions ?? []} empty="No patient wallet transactions for this consultation." />
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Doctor Earnings Ledger</div>
                    <DataTable rows={paymentObj.doctor_ledger_entries ?? []} empty="No doctor ledger entries." />
                  </div>
                </div>
              )}
              {tab === "Call Session" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>Audio Call Sessions</div>
                    <DataTable rows={callObj.sessions ?? []} empty="No audio sessions created." />
                  </div>
                  <div className="card">
                    <div className="kpi-label" style={{ marginBottom: 8 }}>WebRTC Signalling Trace</div>
                    <DataTable rows={callObj.signals ?? []} empty="No WebRTC signalling events." />
                  </div>
                </div>
              )}
              {tab === "Messages" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 8 }}>In-Call Messages</div>
                  <DataTable rows={(tabs.messages as Array<Record<string, unknown>>) ?? []} empty="No in-call messages." />
                </div>
              )}
              {tab === "Transcript & Summary" && (
                <div className="card">
                  {payload.records_locked ? (
                    <RestrictedRecordUnlock
                      title="Protected Spoken Consultation Transcript & Summary"
                      description="Viewing doctor-patient voice conversation transcripts and clinical summaries requires"
                      unlockReason={unlockReason}
                      setUnlockReason={setUnlockReason}
                      canUnlock={canUnlockRestricted}
                      onUnlock={() => load(true)}
                    />
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                        <div>
                          <div className="kpi-label">Conversation Summary &amp; Full Dialogue</div>
                          <div className="kpi-meta">{transcriptSegments.length} turn{transcriptSegments.length === 1 ? "" : "s"} recorded (English / বাংলা / हिन्दी)</div>
                        </div>
                        <button type="button" className="btn btn-primary" onClick={downloadConsultationDossier}>
                          <Download size={14} /> Download Full Dossier (.txt)
                        </button>
                      </div>

                      {transcriptSummary ? (
                        <div style={{ padding: 14, borderRadius: 12, border: "1px solid var(--border)", background: "var(--surface-muted, rgba(15, 23, 42, 0.03))", display: "flex", flexDirection: "column", gap: 6 }}>
                          <div className="kpi-label">Clinical Conversation Summary</div>
                          {transcriptSummary.chief_complaint ? (
                            <div style={{ fontSize: 13 }}><strong>Chief Complaint:</strong> {String(transcriptSummary.chief_complaint)}</div>
                          ) : null}
                          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>{String(transcriptSummary.summary_text ?? "")}</p>
                          {Array.isArray(transcriptSummary.key_points) && transcriptSummary.key_points.length > 0 ? (
                            <ul style={{ margin: "4px 0 0 18px", padding: 0, fontSize: 12.5, display: "flex", flexDirection: "column", gap: 3 }}>
                              {transcriptSummary.key_points.map((pt, idx) => (
                                <li key={idx}>{String(pt)}</li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : (
                        <div className="kpi-meta">No conversation summary generated yet.</div>
                      )}

                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        <div className="kpi-label">Doctor &harr; Patient Dialogue</div>
                        {transcriptSegments.length === 0 ? (
                          <div className="kpi-meta">No live audio transcript segments were recorded for this consultation.</div>
                        ) : (
                          transcriptSegments.map((seg, idx) => {
                            const isDoctor = String(seg.speaker_role ?? "") === "doctor";
                            const lang = String(seg.detected_language ?? "en").toUpperCase();
                            return (
                              <div
                                key={String(seg.id ?? idx)}
                                style={{
                                  padding: "10px 12px",
                                  borderRadius: 12,
                                  border: isDoctor ? "1px solid rgba(15, 118, 110, 0.25)" : "1px solid rgba(37, 99, 235, 0.22)",
                                  background: isDoctor ? "rgba(15, 118, 110, 0.06)" : "rgba(37, 99, 235, 0.05)",
                                  display: "flex",
                                  flexDirection: "column",
                                  gap: 4,
                                }}
                              >
                                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                                  <strong>{String(seg.speaker_name ?? (isDoctor ? "Doctor" : "Patient"))}</strong>
                                  <span className="kpi-meta">{lang} &bull; {formatDateTime(String(seg.created_at ?? ""))}</span>
                                </div>
                                <div style={{ fontSize: 13.5, lineHeight: 1.45 }}>{String(seg.transcript_text ?? "")}</div>
                                {seg.english_translation ? (
                                  <div style={{ fontSize: 12.5, padding: "5px 8px", borderRadius: 8, background: "rgba(15, 23, 42, 0.04)", color: "var(--text-secondary)" }}>
                                    <strong>Live Translation (EN):</strong> {String(seg.english_translation)}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {tab === "Clinical Notes" && (
                <div className="card">
                  {payload.records_locked ? (
                    <RestrictedRecordUnlock
                      title="Protected Consultation Clinical Notes"
                      description="Diagnoses, assessments, and plans require"
                      unlockReason={unlockReason}
                      setUnlockReason={setUnlockReason}
                      canUnlock={canUnlockRestricted}
                      onUnlock={() => load(true)}
                    />
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <div className="kpi-label">Clinical Notes (SOAP)</div>
                        <button type="button" className="btn" onClick={downloadConsultationDossier}>
                          <Download size={14} /> Export Dossier (.txt)
                        </button>
                      </div>
                      {clinicalNotesList.length === 0 ? (
                        <div className="kpi-meta">No clinical notes.</div>
                      ) : (
                        clinicalNotesList.map((note, idx) => (
                          <div key={String(note.id ?? idx)} style={{ padding: 12, borderRadius: 10, border: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 6 }}>
                            <div className="kpi-meta">Recorded {formatDateTime(String(note.created_at ?? ""))} {note.approved_at ? `• Approved ${formatDateTime(String(note.approved_at))}` : ""}</div>
                            {note.subjective ? <div style={{ fontSize: 13 }}><strong>Subjective:</strong> {String(note.subjective)}</div> : null}
                            {note.objective ? <div style={{ fontSize: 13 }}><strong>Objective:</strong> {String(note.objective)}</div> : null}
                            {note.assessment ? <div style={{ fontSize: 13 }}><strong>Assessment / Diagnosis:</strong> {String(note.assessment)}</div> : null}
                            {note.plan ? <div style={{ fontSize: 13 }}><strong>Plan:</strong> {String(note.plan)}</div> : null}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              )}
              {tab === "Prescription" && (
                <div className="card">
                  {payload.records_locked ? (
                    <RestrictedRecordUnlock
                      title="Protected Consultation Prescription"
                      description="Viewing prescribed medications requires"
                      unlockReason={unlockReason}
                      setUnlockReason={setUnlockReason}
                      canUnlock={canUnlockRestricted}
                      onUnlock={() => load(true)}
                    />
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <div className="kpi-label">Prescriptions</div>
                        <button type="button" className="btn" onClick={downloadConsultationDossier}>
                          <Download size={14} /> Export Dossier (.txt)
                        </button>
                      </div>
                      {prescriptionsList.length === 0 ? (
                        <div className="kpi-meta">No prescriptions generated.</div>
                      ) : (
                        prescriptionsList.map((rx, idx) => {
                          const meds = Array.isArray(rx.medicines) ? (rx.medicines as Array<Record<string, unknown>>) : [];
                          return (
                            <div key={String(rx.id ?? idx)} style={{ padding: 12, borderRadius: 10, border: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 8 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                                <strong>{String(rx.diagnosis || "Issued Prescription")}</strong>
                                <span className={`badge ${badgeTone(String(rx.status ?? "draft"))}`}>{String(rx.status ?? "draft").toUpperCase()}</span>
                              </div>
                              {meds.length > 0 ? (
                                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                                  {meds.map((med, mIdx) => (
                                    <div key={mIdx} style={{ fontSize: 13, padding: "6px 10px", borderRadius: 8, background: "rgba(15, 23, 42, 0.03)" }}>
                                      <strong>{String(med.name ?? "Medicine")}</strong> — {String(med.dose ?? "")} &bull; {String(med.frequency ?? "")} &bull; {String(med.duration ?? "")}
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                              {rx.instructions ? <div style={{ fontSize: 13 }}><strong>Instructions:</strong> {String(rx.instructions)}</div> : null}
                              {rx.follow_up_on ? <div className="kpi-meta">Follow-up Date: {String(rx.follow_up_on)}</div> : null}
                              <div className="kpi-meta">Created {formatDateTime(String(rx.created_at ?? ""))} {rx.signed_at ? `• Signed ${formatDateTime(String(rx.signed_at))}` : ""}</div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}
              {tab === "Timeline" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 10 }}>Lifecycle Timeline</div>
                  <TimelineList items={timelineRaw} />
                </div>
              )}
              {tab === "Audit" && (
                <div className="card">
                  <div className="kpi-label" style={{ marginBottom: 8 }}>Administrative Audit Trail</div>
                  <DataTable rows={(tabs.audit_trail as Array<Record<string, unknown>>) ?? []} empty="No admin interventions logged." />
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {pendingAction ? (
        <ReasonActionModal
          title={`Consultation Action: ${pendingAction}`}
          description="Backend validates state transition eligibility before executing."
          confirmLabel="Execute Intervention"
          danger={pendingAction === "cancel"}
          onClose={() => setPendingAction(null)}
          onConfirm={executeIntervention}
        >
          {pendingAction === "reassign" ? (
            <label style={{ fontSize: 12.5, fontWeight: 700 }}>Select Verified Doctor
              <select className="select" style={{ width: "100%", marginTop: 4 }} value={targetDoctorId} onChange={(e) => setTargetDoctorId(e.target.value)}>
                {verifiedDoctors.map((doc) => (
                  <option key={doc.id} value={doc.id}>Dr. {doc.full_name} ({shortId(doc.id)})</option>
                ))}
              </select>
            </label>
          ) : null}
        </ReasonActionModal>
      ) : null}
    </div>
  );
}
