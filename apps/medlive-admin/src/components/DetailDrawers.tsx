import React, { useEffect, useState } from "react";
import type { AdminIdentity } from "@medlive/admin-shared";
import { Lock, RefreshCw, ShieldAlert, UserCog, X } from "lucide-react";
import { apiRequest, badgeTone, formatDateTime, formatInr, shortId } from "../api/client";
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
      setNotice(`Privacy/clinical data export queued for two-person co-approval (${shortId(res.approval_id)}).`);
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
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={17} />
          </button>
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

  // Edit operations state
  const [editName, setEditName] = useState("");
  const [editExp, setEditExp] = useState("0");
  const [editMaxConc, setEditMaxConc] = useState("2");
  const [editAccepting, setEditAccepting] = useState(true);
  const [editOnline, setEditOnline] = useState(false);
  const [editReason, setEditReason] = useState("");

  const load = async (unlock = false) => {
    setError(null);
    try {
      const qs = unlock ? `?unlock_records=true&reason=${encodeURIComponent(unlockReason)}` : "";
      const res = await apiRequest<Record<string, unknown>>(`/api/doctors/${doctorId}${qs}`);
      setData(res);
      const p = (res.profile ?? {}) as Record<string, unknown>;
      const avail = (res.availability ?? {}) as Record<string, unknown>;
      setEditName(String(p.full_name ?? ""));
      setEditExp(String(p.years_experience ?? 0));
      setEditMaxConc(String(p.max_concurrent_consultations ?? 2));
      setEditAccepting(Boolean(p.is_accepting_requests));
      setEditOnline(Boolean(avail.is_online));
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
          is_online: editOnline,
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
              Reg: <span className="mono">{String(profile.registration_number || "N/A")}</span> ({String(profile.registration_council || "—")})
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={17} />
          </button>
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
                      <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <input type="checkbox" checked={editOnline} onChange={(e) => setEditOnline(e.target.checked)} />
                        Live Online Dispatch Status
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
 * 3) Consultation Detail Drawer (11 Complete Operational Tabs + Reassign)
 * ========================================================================== */
const CONSULT_TABS = [
  "Request",
  "Patient",
  "Doctor",
  "Matching History",
  "Payment",
  "Call Session",
  "Messages",
  "Clinical Notes",
  "Prescription",
  "Timeline",
  "Audit",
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
              {tab === "Clinical Notes" && (
                <div className="card">
                  {payload.records_locked ? (
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <Lock size={16} />
                        <strong>Protected Consultation Clinical Notes</strong>
                      </div>
                      <p className="kpi-meta" style={{ marginTop: 0 }}>
                        Diagnoses, assessments, and plans require <span className="mono">records.view_restricted</span>, fresh Passkey MFA (&le; 15m), and a documented reason.
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input className="input" style={{ flex: 1 }} placeholder="Clinical reason for unlocking (min 5 chars)..." value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} />
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={!identity.effectivePermissions.includes("records.view_restricted")}
                          onClick={() => load(true)}
                        >
                          Unlock &amp; Audit
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="kpi-label" style={{ marginBottom: 8 }}>Clinical Notes (SOAP)</div>
                      <DataTable rows={(tabs.clinical_notes as Array<Record<string, unknown>>) ?? []} empty="No clinical notes." />
                    </>
                  )}
                </div>
              )}
              {tab === "Prescription" && (
                <div className="card">
                  {payload.records_locked ? (
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <Lock size={16} />
                        <strong>Protected Consultation Prescription</strong>
                      </div>
                      <p className="kpi-meta" style={{ marginTop: 0 }}>
                        Viewing prescribed medications requires <span className="mono">records.view_restricted</span>, fresh Passkey MFA (&le; 15m), and a documented reason.
                      </p>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input className="input" style={{ flex: 1 }} placeholder="Clinical reason for unlocking (min 5 chars)..." value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} />
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={!identity.effectivePermissions.includes("records.view_restricted")}
                          onClick={() => load(true)}
                        >
                          Unlock &amp; Audit
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="kpi-label" style={{ marginBottom: 8 }}>Prescriptions</div>
                      <DataTable rows={(tabs.prescriptions as Array<Record<string, unknown>>) ?? []} empty="No prescriptions generated." />
                    </>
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
