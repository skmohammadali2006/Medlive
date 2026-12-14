import React, { useEffect, useState } from "react";
import type { AdminIdentity, AdminRoleKey, PermissionKey } from "@medlive/admin-shared";
import { ROLE_PERMISSION_MATRIX } from "@medlive/admin-shared";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  Flag,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  UserPlus,
  X,
} from "lucide-react";
import { apiRequest, apiRequestBinary, badgeTone, formatDateTime, formatInr, medicalKeyBrokerRequest, shortId } from "../api/client";
import { DataTable, KeyValueCard, ReasonActionModal, TimelineList } from "../components/UiPrimitives";

function decodeMedicalBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const ADMIN_ENCRYPTED_BINARY_RESOURCE_TYPES = new Set([
  "patient_health_record",
  "patient_health_vault_record",
  "doctor_credential_file",
  "doctor_signature",
  "consultation_attachment",
  "prescription_pdf",
]);

async function decryptAdminEncryptedContent(
  envelope: {
    plaintext_key_b64: string;
    envelope_version: number;
    algorithm: string;
    nonce_b64: string;
    ciphertext_b64?: string | null;
  },
  project: "patient" | "doctor",
  resourceType: string,
  resourceId: string,
): Promise<unknown> {
  if (
    envelope.algorithm !== "AES-256-GCM" ||
    envelope.envelope_version !== 1 ||
    !envelope.ciphertext_b64
  ) {
    throw new Error("The approved encrypted medical resource is incomplete.");
  }

  const rawKey = decodeMedicalBase64(envelope.plaintext_key_b64);
  if (rawKey.length !== 32) throw new Error("The medical data key has an invalid size.");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  rawKey.fill(0);

  const clear = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: decodeMedicalBase64(envelope.nonce_b64),
      additionalData: new TextEncoder().encode(`medlive:v1:${project}:${resourceType}:${resourceId}`),
      tagLength: 128,
    },
    key,
    decodeMedicalBase64(envelope.ciphertext_b64),
  );

  const plaintext = new TextDecoder("utf-8", { fatal: true }).decode(clear);
  try {
    return JSON.parse(plaintext) as unknown;
  } catch {
    return plaintext;
  }
}

async function decryptAdminClinicalNote(
  envelope: {
    plaintext_key_b64: string;
    envelope_version: number;
    algorithm: string;
    nonce_b64: string;
    ciphertext_b64?: string | null;
  },
  resourceId: string,
): Promise<Record<string, unknown>> {
  if (
    envelope.algorithm !== "AES-256-GCM" ||
    envelope.envelope_version !== 1 ||
    !envelope.ciphertext_b64
  ) {
    throw new Error("The approved clinical-note encryption envelope is incomplete.");
  }
  const rawKey = decodeMedicalBase64(envelope.plaintext_key_b64);
  if (rawKey.length !== 32) throw new Error("The clinical-note data key has an invalid size.");
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  rawKey.fill(0);
  const clear = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: decodeMedicalBase64(envelope.nonce_b64),
      additionalData: new TextEncoder().encode(`medlive:v1:doctor:clinical_note:${resourceId}`),
      tagLength: 128,
    },
    key,
    decodeMedicalBase64(envelope.ciphertext_b64),
  );
  return JSON.parse(new TextDecoder().decode(clear)) as Record<string, unknown>;
}

async function decryptAdminEncryptedBinary(
  envelope: {
    plaintext_key_b64: string;
    envelope_version: number;
    algorithm: string;
    nonce_b64: string;
    ciphertext_sha256: string | null;
    content_type: string | null;
  },
  ciphertext: ArrayBuffer,
  project: "patient" | "doctor",
  resourceType: string,
  resourceId: string,
): Promise<Blob> {
  if (
    envelope.algorithm !== "AES-256-GCM" ||
    envelope.envelope_version !== 1 ||
    !envelope.ciphertext_sha256 ||
    !envelope.content_type ||
    !["application/pdf", "image/png", "image/jpeg"].includes(envelope.content_type)
  ) {
    throw new Error("The approved binary encryption envelope is incomplete or unsupported.");
  }

  const digest = await crypto.subtle.digest("SHA-256", ciphertext);
  const digestHex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (digestHex !== envelope.ciphertext_sha256.toLowerCase()) {
    throw new Error("The encrypted medical file failed its browser-side integrity check.");
  }

  const rawKey = decodeMedicalBase64(envelope.plaintext_key_b64);
  envelope.plaintext_key_b64 = "";
  if (rawKey.length !== 32) {
    rawKey.fill(0);
    throw new Error("The medical file data key has an invalid size.");
  }
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
  } finally {
    rawKey.fill(0);
  }

  let clear: ArrayBuffer;
  try {
    clear = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: decodeMedicalBase64(envelope.nonce_b64),
        additionalData: new TextEncoder().encode(`medlive:v1:${project}:${resourceType}:${resourceId}`),
        tagLength: 128,
      },
      key,
      ciphertext,
    );
  } catch {
    throw new Error("The medical file failed authenticated AES-256-GCM decryption.");
  }

  const bytes = new Uint8Array(clear);
  const matches =
    envelope.content_type === "application/pdf"
      ? bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
      : envelope.content_type === "image/png"
        ? bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
          bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
        : bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!matches) {
    bytes.fill(0);
    throw new Error("The decrypted medical file does not match its recorded PDF/JPEG/PNG type.");
  }
  const blob = new Blob([bytes], { type: envelope.content_type });
  bytes.fill(0);
  return blob;
}

/* ============================================================================
 * 6) Walk & Earn Governance (Section F)
 * ========================================================================== */
export function WalkEarnPage({ identity }: { identity: AdminIdentity }) {
  const [tab, setTab] = useState<"logs" | "ledger" | "risk" | "config">("logs");
  const [data, setData] = useState<{
    summary: { total_steps: number; active_coin_liability: number; active_config: Record<string, unknown> | null };
    balances: Array<Record<string, unknown>>;
    daily_logs: Array<Record<string, unknown>>;
    transactions: Array<Record<string, unknown>>;
    withdrawals: Array<Record<string, unknown>>;
    risk_flags: Array<Record<string, unknown>>;
    reward_configs: Array<Record<string, unknown>>;
  } | null>(null);

  const [coinsPer1000, setCoinsPer1000] = useState("20");
  const [paisePerCoin, setPaisePerCoin] = useState("10");
  const [dailyCap, setDailyCap] = useState("30000");
  const [minWalletCoins, setMinWalletCoins] = useState("50");
  const [minPayoutCoins, setMinPayoutCoins] = useState("200");
  const [paused, setPaused] = useState(false);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [flagModal, setFlagModal] = useState<{ patient_id: string; activity_date: string; steps: number } | null>(null);
  const [flagType, setFlagType] = useState<"step_spike" | "repeated_manual_sync" | "duplicate_redemption" | "device_anomaly">("step_spike");
  const [moderateModal, setModerateModal] = useState<{ id: string; status: "cleared" | "frozen" } | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<typeof data>("/api/walk-earn");
      setData(res);
      const cfg = res?.summary.active_config;
      if (cfg) {
        setCoinsPer1000(String(cfg.coins_per_1000_steps ?? 20));
        setPaisePerCoin(String(cfg.paise_per_coin ?? 10));
        setDailyCap(String(cfg.daily_step_cap ?? 30000));
        setMinWalletCoins(String(cfg.min_wallet_redeem_coins ?? 50));
        setMinPayoutCoins(String(cfg.min_payout_withdraw_coins ?? 200));
        setPaused(Boolean(cfg.is_campaign_paused));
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
          paise_per_coin: Number(paisePerCoin),
          daily_step_cap: Number(dailyCap),
          min_wallet_redeem_coins: Number(minWalletCoins),
          min_payout_withdraw_coins: Number(minPayoutCoins),
          is_campaign_paused: paused,
          reason,
        }),
      });
      setNotice(`Walk&Earn reward rule proposal queued for two-person co-approval (${shortId(res.approval_id)}).`);
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proposal failed");
    }
  };

  const confirmFlagCreate = async (note: string) => {
    if (!flagModal) return;
    await apiRequest("/api/walk-earn/risk-flags", {
      method: "POST",
      body: JSON.stringify({
        patient_id: flagModal.patient_id,
        activity_date: flagModal.activity_date,
        steps_reported: flagModal.steps,
        flag_type: flagType,
        note,
      }),
    });
    setNotice("Suspicious activity flagged cleanly for investigation.");
    await load();
  };

  const confirmModerate = async (note: string) => {
    if (!moderateModal) return;
    await apiRequest(`/api/walk-earn/risk-flags/${moderateModal.id}/moderate`, {
      method: "POST",
      body: JSON.stringify({ status: moderateModal.status, note }),
    });
    setNotice(`Risk flag marked '${moderateModal.status}'.`);
    await load();
  };

  if (!data) return error ? <div className="banner danger">{error}</div> : <div className="card">Loading Walk &amp; Earn governance...</div>;
  const canConfig = identity.effectivePermissions.includes("walk.config_change");
  const canMod = identity.effectivePermissions.includes("walk.moderate");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Walk &amp; Earn Governance</h1>
          <p className="page-subtitle">Patient-only step logs, reward redemptions, anti-abuse flagging &amp; rate versioning</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner success">{notice}</div> : null}

      <div className="kpi-grid">
        <div className="card"><div className="kpi-label">Lifetime Sampled Steps</div><div className="kpi-value num">{data.summary.total_steps.toLocaleString("en-IN")}</div></div>
        <div className="card"><div className="kpi-label">Active Coin Liability</div><div className="kpi-value num">{data.summary.active_coin_liability.toLocaleString("en-IN")}</div></div>
        <div className="card"><div className="kpi-label">Open Risk Flags</div><div className="kpi-value num">{data.risk_flags.filter((f) => f.status === "open").length}</div></div>
        <div className="card"><div className="kpi-label">Campaign State</div><div className="kpi-value"><span className={`badge ${paused ? "danger" : "success"}`}>{paused ? "Paused" : "Active"}</span></div></div>
      </div>

      <div className="tabs">
        <button type="button" className={`tab-btn ${tab === "logs" ? "active" : ""}`} onClick={() => setTab("logs")}>Daily Logs &amp; Leaderboard</button>
        <button type="button" className={`tab-btn ${tab === "ledger" ? "active" : ""}`} onClick={() => setTab("ledger")}>Transactions &amp; Withdrawals</button>
        <button type="button" className={`tab-btn ${tab === "risk" ? "active" : ""}`} onClick={() => setTab("risk")}>Suspicious Activity Queue ({data.risk_flags.length})</button>
        <button type="button" className={`tab-btn ${tab === "config" ? "active" : ""}`} onClick={() => setTab("config")}>Reward Rules &amp; History</button>
      </div>

      {tab === "logs" && (
        <div className="grid-2">
          <div className="card table-wrap">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Daily Walking Activity Submissions</h3>
            <table>
              <thead><tr><th>Patient</th><th>Date</th><th>Steps</th><th>Coins</th><th>Flag</th></tr></thead>
              <tbody>
                {data.daily_logs.length === 0 ? (
                  <tr><td colSpan={5} className="kpi-meta">No daily walking logs synced yet.</td></tr>
                ) : (
                  data.daily_logs.map((log, i) => (
                    <tr key={String(log.id ?? i)}>
                      <td className="mono">{shortId(String(log.patient_id))}</td>
                      <td className="num">{String(log.activity_date)}</td>
                      <td className="num">{Number(log.steps ?? 0).toLocaleString("en-IN")}</td>
                      <td className="num">{Number(log.coins_earned ?? 0)}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!canMod}
                          onClick={() =>
                            setFlagModal({
                              patient_id: String(log.patient_id),
                              activity_date: String(log.activity_date),
                              steps: Number(log.steps ?? 0),
                            })
                          }
                        >
                          <Flag size={12} /> Flag
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Top Patient Walk Balances</h3>
            <DataTable rows={data.balances} empty="No Walk&Earn participant balances." />
          </div>
        </div>
      )}

      {tab === "ledger" && (
        <div className="grid-2">
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Coin Ledger &amp; Wallet Conversions</h3>
            <DataTable rows={data.transactions} empty="No coin transactions logged." />
          </div>
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Walk &amp; Earn Withdrawals</h3>
            <DataTable rows={data.withdrawals} empty="No withdrawal requests." />
          </div>
        </div>
      )}

      {tab === "risk" && (
        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Flagged Step &amp; Sync Risk Queue</h3>
          <table>
            <thead><tr><th>Patient</th><th>Date</th><th>Steps</th><th>Flag Type</th><th>Note</th><th>Status</th><th>Decision</th></tr></thead>
            <tbody>
              {data.risk_flags.length === 0 ? (
                <tr><td colSpan={7} className="kpi-meta">No active Walk&amp;Earn anti-abuse risk alerts.</td></tr>
              ) : (
                data.risk_flags.map((f) => (
                  <tr key={String(f.id)}>
                    <td className="mono">{shortId(String(f.patient_id))}</td>
                    <td className="num">{String(f.activity_date)}</td>
                    <td className="num">{Number(f.steps_reported)}</td>
                    <td><span className="badge warning">{String(f.flag_type)}</span></td>
                    <td>{String(f.note || "—")}</td>
                    <td><span className={`badge ${badgeTone(String(f.status))}`}>{String(f.status)}</span></td>
                    <td style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-sm" disabled={!canMod} onClick={() => setModerateModal({ id: String(f.id), status: "cleared" })}>Clear</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={!canMod} onClick={() => setModerateModal({ id: String(f.id), status: "frozen" })}>Freeze</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === "config" && (
        <div className="grid-2">
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Propose Reward Config Change (Two-Person Approval)</h3>
            <form onSubmit={proposeConfig} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="grid-2">
                <label style={{ fontSize: 12 }}>Coins / 1000 Steps
                  <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={coinsPer1000} onChange={(e) => setCoinsPer1000(e.target.value)} />
                </label>
                <label style={{ fontSize: 12 }}>Paise per Coin
                  <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={paisePerCoin} onChange={(e) => setPaisePerCoin(e.target.value)} />
                </label>
                <label style={{ fontSize: 12 }}>Daily Step Cap
                  <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={dailyCap} onChange={(e) => setDailyCap(e.target.value)} />
                </label>
                <label style={{ fontSize: 12 }}>Min Wallet Redeem (Coins)
                  <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={minWalletCoins} onChange={(e) => setMinWalletCoins(e.target.value)} />
                </label>
                <label style={{ fontSize: 12 }}>Min Bank/UPI Payout (Coins)
                  <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={minPayoutCoins} onChange={(e) => setMinPayoutCoins(e.target.value)} />
                </label>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
                Emergency pause Walk&amp;Earn campaign
              </label>
              <input className="input" placeholder="Governance rationale (min 6 chars)..." value={reason} onChange={(e) => setReason(e.target.value)} required />
              <button type="submit" className="btn btn-primary" disabled={!canConfig}>Propose Reward Version</button>
            </form>
          </div>
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Reward Rule Version History</h3>
            <DataTable rows={data.reward_configs} empty="No historical reward config versions." />
          </div>
        </div>
      )}

      {flagModal ? (
        <ReasonActionModal
          title="Flag Suspicious Walk Activity"
          description={`Flagging patient ${shortId(flagModal.patient_id)} (${flagModal.steps} steps on ${flagModal.activity_date}).`}
          confirmLabel="Create Risk Flag"
          minReasonLength={4}
          onClose={() => setFlagModal(null)}
          onConfirm={confirmFlagCreate}
        >
          <select className="select" value={flagType} onChange={(e) => setFlagType(e.target.value as typeof flagType)}>
            <option value="step_spike">Abnormal Daily Step Spike</option>
            <option value="repeated_manual_sync">Repeated Manual Sync Anomaly</option>
            <option value="duplicate_redemption">Duplicate Redemption Attempt</option>
            <option value="device_anomaly">Sensor / Device Metadata Anomaly</option>
          </select>
        </ReasonActionModal>
      ) : null}

      {moderateModal ? (
        <ReasonActionModal
          title={`Mark Risk Flag: ${moderateModal.status}`}
          confirmLabel={`Mark ${moderateModal.status}`}
          danger={moderateModal.status === "frozen"}
          minReasonLength={4}
          onClose={() => setModerateModal(null)}
          onConfirm={confirmModerate}
        />
      ) : null}
    </>
  );
}

/* ============================================================================
 * 7) Medical Records & Prescriptions (Section G)
 * ========================================================================== */
export function MedicalRecordsPage() {
  type ResourceType =
    | "doctor_profile"
    | "doctor_credential_metadata"
    | "doctor_credential_file"
    | "doctor_signature"
    | "patient_health_record"
    | "patient_health_vault_record"
    | "consultation_attachment"
    | "prescription_pdf"
    | "patient_health_vault_metadata"
    | "patient_profile"
    | "carecore_ai_log"
    | "consultation_symptoms"
    | "clinical_note"
    | "prescription"
    | "consultation_message"
    | "transcript_segment"
    | "transcript_summary";

  const [patientId, setPatientId] = useState("");
  const [resourceType, setResourceType] = useState<ResourceType>("patient_profile");
  const [resourceId, setResourceId] = useState("");
  const [consultationId, setConsultationId] = useState("");
  const [reason, setReason] = useState("");
  const [grantId, setGrantId] = useState("");
  const [approvalId, setApprovalId] = useState<string | null>(null);
  const [approvalStatus, setApprovalStatus] = useState<string | null>(null);
  const [grantExpiry, setGrantExpiry] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [binaryPreview, setBinaryPreview] = useState<{ url: string; mimeType: string; resourceType: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const doctorConsultationResource = [
    "consultation_symptoms",
    "clinical_note",
    "prescription",
    "prescription_pdf",
    "consultation_attachment",
    "consultation_message",
    "transcript_segment",
    "transcript_summary",
  ].includes(resourceType);

  useEffect(() => {
    if (!binaryPreview?.url) return;
    const url = binaryPreview.url;
    return () => URL.revokeObjectURL(url);
  }, [binaryPreview?.url]);

  const submitAccessRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    setNotice(null);
    setError(null);
    setResult(null);
    setBinaryPreview(null);
    setApprovalId(null);
    setApprovalStatus(null);
    setGrantExpiry(null);
    setLoading(true);
    try {
      const response = await apiRequest<{
        approval_id: string;
        status: string;
        message: string;
      }>("/api/records/access-requests", {
        method: "POST",
        body: JSON.stringify({
          patient_id: patientId.trim(),
          resource_type: resourceType,
          resource_id: resourceId.trim(),
          ...(doctorConsultationResource ? { consultation_id: consultationId.trim() } : {}),
          reason: reason.trim(),
        }),
      });
      setApprovalId(response.approval_id);
      setApprovalStatus(response.status);
      setNotice(response.message || "Access request submitted for separate approval.");
      setGrantId("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The medical access request could not be submitted.");
    } finally {
      setLoading(false);
    }
  };

  const checkApprovalStatus = async () => {
    if (!approvalId) return;
    setNotice(null);
    setError(null);
    setLoading(true);
    try {
      const response = await apiRequest<{
        approval_id: string;
        status: string;
        grant_id: string | null;
        grant_expires_at: string | null;
      }>(`/api/records/access-requests/${encodeURIComponent(approvalId)}`);
      setApprovalStatus(response.status);
      setGrantExpiry(response.grant_expires_at);
      if (response.grant_id) {
        setGrantId(response.grant_id);
        setNotice("The approval executed. The short-lived grant ID has been filled into the access form below.");
      } else {
        setNotice(`Approval status: ${response.status}. A separate authorised administrator must approve the request.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The approval status could not be checked.");
    } finally {
      setLoading(false);
    }
  };

  const revokeApprovedGrant = async () => {
    if (!grantId.trim()) return;
    setNotice(null);
    setError(null);
    setResult(null);
    setBinaryPreview(null);
    setLoading(true);
    try {
      await apiRequest<{ revoked: boolean }>(
        `/api/records/access-grants/${encodeURIComponent(grantId.trim())}/revoke`,
        { method: "POST" },
      );
      setNotice("The medical access grant was revoked. Further key unwrap requests will be denied.");
      setGrantExpiry(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The medical access grant could not be revoked.");
    } finally {
      setLoading(false);
    }
  };

  const openApprovedGrant = async (event: React.FormEvent) => {
    event.preventDefault();
    setNotice(null);
    setError(null);
    setResult(null);
    setBinaryPreview(null);
    setLoading(true);
    try {
      const response = await apiRequest<Record<string, unknown>>(
        `/api/records/access-grants/${encodeURIComponent(grantId.trim())}`,
      );
      let displayResponse = response;
      if (ADMIN_ENCRYPTED_BINARY_RESOURCE_TYPES.has(String(response.resource_type))) {
        const resourceType = String(response.resource_type);
        const resource = response.resource && typeof response.resource === "object"
          ? response.resource as Record<string, unknown>
          : {};
        const project = ["patient_health_record", "patient_health_vault_record"].includes(resourceType) ? "patient" : "doctor";
        const resourceId = String(resource.id ?? response.resource_id ?? "");
        const patientId = String(response.patient_id ?? "");
        const consultationId = typeof response.consultation_id === "string" ? response.consultation_id : null;
        if (!resourceId || !patientId) throw new Error("The approved binary grant is missing its exact resource scope.");

        const envelope = await medicalKeyBrokerRequest<{
          plaintext_key_b64: string;
          envelope_version: number;
          algorithm: string;
          nonce_b64: string;
          storage_path: string | null;
          ciphertext_sha256: string | null;
          content_type: string | null;
        }>("/v1/data-keys/unwrap", {
          project,
          auth_project: "admin",
          resource_type: resourceType,
          resource_id: resourceId,
          patient_id: patientId,
          consultation_id: consultationId,
          purpose: "admin_medical_review",
          mfa_challenge_id: String(response.mfa_challenge_id ?? ""),
        });
        if (!envelope.storage_path || !envelope.ciphertext_sha256) {
          throw new Error("The broker returned an incomplete binary envelope.");
        }

        const binary = await apiRequestBinary(
          `/api/records/access-grants/${encodeURIComponent(grantId.trim())}/binary`,
        );
        const responseHash = binary.headers.get("X-Medlive-Ciphertext-Sha256");
        const responseMime = binary.headers.get("X-Medlive-Content-Type");
        const responseVersion = binary.headers.get("X-Medlive-Envelope-Version");
        if (
          responseHash?.toLowerCase() !== envelope.ciphertext_sha256.toLowerCase() ||
          responseMime !== envelope.content_type ||
          responseVersion !== String(envelope.envelope_version)
        ) {
          throw new Error("The ciphertext response headers do not match the approved encryption envelope.");
        }

        const blob = await decryptAdminEncryptedBinary(
          envelope,
          binary.bytes,
          project,
          project === "patient" && resourceType === "patient_health_vault_record"
            ? "patient_health_record"
            : resourceType,
          resourceId,
        );
        const url = URL.createObjectURL(blob);
        setBinaryPreview({ url, mimeType: blob.type, resourceType });

        const safeResource = { ...resource };
        delete safeResource.storage_path;
        delete safeResource.pdf_storage_path;
        displayResponse = {
          ...response,
          resource: { ...safeResource, encrypted_binary_available: true },
          decryption: "AES-256-GCM, integrity verified and decrypted in this browser",
        };
      } else if (response.resource_type === "clinical_note" && response.resource && typeof response.resource === "object") {
        const resource = response.resource as Record<string, unknown>;
        const hasLegacyPlaintext = ["subjective", "objective", "assessment", "plan"]
          .some((key) => typeof resource[key] === "string" && String(resource[key]).length > 0);
        if (!hasLegacyPlaintext) {
          const envelope = await medicalKeyBrokerRequest<{
            plaintext_key_b64: string;
            envelope_version: number;
            algorithm: string;
            nonce_b64: string;
            ciphertext_b64?: string | null;
          }>("/v1/data-keys/unwrap", {
            project: "doctor",
            auth_project: "admin",
            resource_type: "clinical_note",
            resource_id: String(resource.id ?? ""),
            patient_id: String(response.patient_id ?? ""),
            consultation_id: String(response.consultation_id ?? resource.consultation_id ?? ""),
            purpose: "admin_medical_review",
            mfa_challenge_id: String(response.mfa_challenge_id ?? ""),
          });
          const decrypted = await decryptAdminClinicalNote(envelope, String(resource.id ?? ""));
          displayResponse = {
            ...response,
            resource: {
              ...resource,
              subjective: decrypted.subjective ?? null,
              objective: decrypted.objective ?? null,
              assessment: decrypted.assessment ?? null,
              plan: decrypted.plan ?? null,
              ai_draft: decrypted.ai_draft ?? null,
            },
            decryption: "AES-256-GCM, decrypted in this browser",
          };
        } else {
          displayResponse = { ...response, decryption: "Legacy plaintext record, read under scoped approval" };
        }
      } else if (
        response.resource &&
        typeof response.resource === "object" &&
        ["doctor_profile", "doctor_credential_metadata", "patient_health_vault_metadata", "patient_profile", "carecore_ai_log", "consultation_symptoms", "prescription", "consultation_message", "transcript_segment", "transcript_summary"].includes(String(response.resource_type))
      ) {
        const resourceType = String(response.resource_type);
        const resource = response.resource as Record<string, unknown>;
        const encryptedFields: Record<string, string[]> = {
          doctor_profile: ["phone", "registration_number", "registration_council"],
          doctor_credential_metadata: ["title", "credential_type"],
          patient_health_vault_metadata: ["title"],
          patient_profile: ["full_name"],
          carecore_ai_log: ["user_prompt", "ai_response"],
          consultation_symptoms: ["symptoms_summary"],
          prescription: ["diagnosis", "medicines", "instructions"],
          consultation_message: ["body"],
          transcript_segment: ["transcript_text", "english_translation"],
          transcript_summary: ["chief_complaint", "summary_text"],
        };
        const markerFields = encryptedFields[resourceType] ?? [];
        const isMarkerOnly = ["patient_profile", "doctor_profile"].includes(resourceType)
          ? resource.profile_encrypted === true
          : resourceType === "doctor_credential_metadata"
            ? resource.metadata_encrypted === true
            : markerFields.some((key) => resource[key] === "[encrypted]");
        if (isMarkerOnly) {
          const project = ["patient_health_vault_metadata", "patient_profile", "carecore_ai_log"].includes(resourceType) ? "patient" : "doctor";
          const envelope = await medicalKeyBrokerRequest<{
            plaintext_key_b64: string;
            envelope_version: number;
            algorithm: string;
            nonce_b64: string;
            ciphertext_b64?: string | null;
          }>("/v1/data-keys/unwrap", {
            project,
            auth_project: "admin",
            resource_type: resourceType,
            resource_id: String(resource.id ?? response.resource_id ?? ""),
            patient_id: String(response.patient_id ?? ""),
            consultation_id: response.consultation_id ?? null,
            purpose: "admin_medical_review",
            mfa_challenge_id: String(response.mfa_challenge_id ?? ""),
          });
          const decryptedContent = await decryptAdminEncryptedContent(
            envelope,
            project,
            resourceType,
            String(resource.id ?? response.resource_id ?? ""),
          );
          displayResponse = {
            ...response,
            resource: { ...resource, decrypted_content: decryptedContent },
            decryption: "AES-256-GCM, decrypted in this browser",
          };
        } else {
          displayResponse = { ...response, decryption: "Legacy plaintext record, read under scoped approval" };
        }
      }
      setResult(displayResponse);
      setNotice("The approved, resource-scoped record was opened and audited.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The approved medical record could not be opened.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 16, maxWidth: 980 }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Restricted Medical Records</h1>
          <p className="page-subtitle">
            Request access to one exact medical resource. A different active clinical administrator or Owner / Root Admin must approve it.
            Approved access expires after ten minutes and every read is audited.
          </p>
        </div>
      </div>

      {notice ? <div className="banner success" role="status">{notice}</div> : null}
      {error ? <div className="banner danger" role="alert"><Lock size={16} /> {error}</div> : null}

      <form className="card" onSubmit={(event) => void submitAccessRequest(event)}>
        <h2 style={{ marginTop: 0, fontSize: 17 }}>Request clinical record access</h2>
        <p className="kpi-meta">
          Do not request broad patient lists. Each request must identify one patient and one resource.
          Your request cannot be approved by your own account.
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 }}>
          <label style={{ display: "grid", gap: 6 }}>
            <span className="kpi-meta">{["doctor_profile", "doctor_signature", "doctor_credential_metadata", "doctor_credential_file"].includes(resourceType) ? "Doctor owner UUID" : "Patient UUID"}</span>
            <input className="input" value={patientId} onChange={(e) => setPatientId(e.target.value)} required placeholder={["doctor_profile", "doctor_credential_metadata", "doctor_credential_file", "doctor_signature"].includes(resourceType) ? "Doctor UUID" : "Patient UUID"} />
          </label>
          <label style={{ display: "grid", gap: 6 }}>
            <span className="kpi-meta">Medical resource type</span>
            <select className="input" value={resourceType} onChange={(e) => setResourceType(e.target.value as ResourceType)}>
              <option value="doctor_profile">Doctor private profile</option>
              <option value="doctor_credential_metadata">Doctor credential metadata</option>
              <option value="doctor_credential_file">Doctor credential file</option>
              <option value="doctor_signature">Doctor signature image</option>
              <option value="patient_health_vault_record">Patient Health Vault file</option>
              <option value="consultation_attachment">Consultation attachment</option>
              <option value="prescription_pdf">Signed prescription PDF</option>
              <option value="patient_health_vault_metadata">Patient Health Vault metadata</option>
              <option value="patient_profile">Patient personal profile</option>
              <option value="carecore_ai_log">CareCore AI interaction log</option>
              <option value="consultation_symptoms">Consultation symptoms</option>
              <option value="clinical_note">Clinical SOAP note</option>
              <option value="prescription">Prescription</option>
              <option value="consultation_message">Consultation message</option>
              <option value="transcript_segment">Transcript segment</option>
              <option value="transcript_summary">Transcript summary</option>
            </select>
          </label>
          <label style={{ display: "grid", gap: 6 }}>
            <span className="kpi-meta">Resource UUID</span>
            <input className="input" value={resourceId} onChange={(e) => setResourceId(e.target.value)} required placeholder="Exact record UUID" />
          </label>
          {doctorConsultationResource ? (
            <label style={{ display: "grid", gap: 6 }}>
              <span className="kpi-meta">Consultation UUID</span>
              <input className="input" value={consultationId} onChange={(e) => setConsultationId(e.target.value)} required placeholder="Consultation UUID" />
            </label>
          ) : null}
        </div>

        <label style={{ display: "grid", gap: 6, marginTop: 12 }}>
          <span className="kpi-meta">Clinical or compliance purpose, 10 to 500 characters</span>
          <textarea className="input" value={reason} onChange={(e) => setReason(e.target.value)} required minLength={10} maxLength={500} rows={3} placeholder="Document the reason this exact resource must be reviewed." />
        </label>
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
          <button type="submit" className="btn btn-primary" disabled={loading || !patientId.trim() || !resourceId.trim() || reason.trim().length < 10 || (doctorConsultationResource && !consultationId.trim())}>
            {loading ? "Submitting..." : "Request two-person approval"}
          </button>
        </div>
        {approvalId ? (
          <div className="banner info" style={{ marginTop: 12, display: "grid", gap: 8 }}>
            <div>
              Approval request ID: <span className="mono">{approvalId}</span>.
              {approvalStatus ? ` Current status: ${approvalStatus}.` : ""}
              {grantExpiry ? ` Grant expires: ${new Date(grantExpiry).toLocaleString()}.` : ""}
            </div>
            <div>
              <button type="button" className="btn btn-secondary" disabled={loading} onClick={() => void checkApprovalStatus()}>
                {loading ? "Checking..." : "Check approval status"}
              </button>
            </div>
          </div>
        ) : null}
      </form>

      <form className="card" onSubmit={(event) => void openApprovedGrant(event)}>
        <h2 style={{ marginTop: 0, fontSize: 17 }}>Open an approved resource</h2>
        <p className="kpi-meta">
          Enter the grant ID returned when the two-person approval executes. The system re-checks the requester, approver, patient, resource and expiry before opening the record.
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input className="input" style={{ flex: "1 1 360px" }} value={grantId} onChange={(e) => setGrantId(e.target.value)} required placeholder="Approved medical access grant UUID" />
          <button type="submit" className="btn btn-primary" disabled={loading || !grantId.trim()}>
            {loading ? "Opening..." : "Open approved record"}
          </button>
          <button type="button" className="btn btn-secondary" disabled={loading || !grantId.trim()} onClick={() => void revokeApprovedGrant()}>
            Revoke grant
          </button>
        </div>
      </form>

      {binaryPreview ? (
        <div className="card">
          <h2 style={{ marginTop: 0, fontSize: 17 }}>Approved encrypted medical file</h2>
          <p className="kpi-meta">
            The file was retrieved as ciphertext, integrity-checked, and decrypted in this browser under the approved resource grant.
            The preview is temporary and is cleared when you leave this page.
          </p>
          {binaryPreview.mimeType === "application/pdf" ? (
            <iframe
              title="Approved medical PDF preview"
              src={binaryPreview.url}
              style={{ width: "100%", height: 680, border: "1px solid var(--border, #d1d5db)", borderRadius: 8 }}
            />
          ) : (
            <img
              src={binaryPreview.url}
              alt="Approved medical document preview"
              style={{ display: "block", maxWidth: "100%", maxHeight: 680, objectFit: "contain", margin: "0 auto" }}
            />
          )}
        </div>
      ) : null}

      {result ? (
        <div className="card">
          <h2 style={{ marginTop: 0, fontSize: 17 }}>Approved resource</h2>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 520, overflow: "auto", fontSize: 12.5, lineHeight: 1.5 }}>
            {JSON.stringify(result, null, 2)}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

/* ============================================================================
 * 8) CareCore AI Management (Section H)
 * ========================================================================== */
export function CareCoreAiPage({ identity }: { identity: AdminIdentity }) {
  const [tab, setTab] = useState<"telemetry" | "safety" | "prompts">("telemetry");
  const [data, setData] = useState<{
    telemetry: { total_recent_queries: number; by_urgency: Record<string, number>; by_specialty: Record<string, number>; active_prompt: Record<string, unknown> | null };
    logs: Array<Record<string, unknown>>;
    prompt_versions: Array<Record<string, unknown>>;
    safety_reviews: Array<Record<string, unknown>>;
  } | null>(null);
  const [modelName, setModelName] = useState("gemini-2.5-flash");
  const [promptText, setPromptText] = useState("");
  const [rateLimit, setRateLimit] = useState("30");
  const [isPaused, setIsPaused] = useState(false);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [safetyModal, setSafetyModal] = useState<{ id: string; status: "reviewed" | "escalated" | "resolved" } | null>(null);
  const [rollbackVer, setRollbackVer] = useState<number | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<typeof data>("/api/carecore-ai");
      setData(res);
      const act = res?.telemetry.active_prompt;
      if (act) {
        setModelName(String(act.model_name ?? "gemini-2.5-flash"));
        setPromptText(String(act.system_prompt ?? ""));
        setRateLimit(String(act.rate_limit_per_hour ?? 30));
        setIsPaused(Boolean(act.is_paused));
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
    setError(null);
    try {
      const res = await apiRequest<{ approval_id: string }>("/api/carecore-ai/prompts/propose", {
        method: "POST",
        body: JSON.stringify({
          model_name: modelName,
          system_prompt: promptText,
          rate_limit_per_hour: Number(rateLimit),
          is_paused: isPaused,
          reason,
        }),
      });
      setNotice(`CareCore AI prompt governance proposal queued (${shortId(res.approval_id)}).`);
      setReason("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proposal failed");
    }
  };

  const confirmSafetyDecision = async (note: string) => {
    if (!safetyModal) return;
    await apiRequest(`/api/carecore-ai/safety/${safetyModal.id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ status: safetyModal.status, note }),
    });
    setNotice(`AI safety incident marked '${safetyModal.status}'.`);
    await load();
  };

  const confirmRollback = async (rbReason: string) => {
    if (!rollbackVer) return;
    const res = await apiRequest<{ approval_id: string }>("/api/carecore-ai/prompts/propose", {
      method: "POST",
      body: JSON.stringify({ rollback_version_num: rollbackVer, reason: rbReason }),
    });
    setNotice(`Rollback to v${rollbackVer} queued for two-person co-approval (${shortId(res.approval_id)}).`);
  };

  if (!data) return error ? <div className="banner danger">{error}</div> : <div className="card">Loading CareCore AI control centre...</div>;
  const canEditAi = identity.effectivePermissions.includes("ai.config_change");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">CareCore AI Control Centre</h1>
          <p className="page-subtitle">Urgency &amp; specialty telemetry, medical safety incident reviews &amp; versioned prompts</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner success">{notice}</div> : null}

      <div className="kpi-grid">
        <div className="card"><div className="kpi-label">Recent AI Requests</div><div className="kpi-value num">{data.telemetry.total_recent_queries}</div></div>
        <div className="card"><div className="kpi-label">Urgent Triage Flags</div><div className="kpi-value num">{Number(data.telemetry.by_urgency.urgent ?? 0)}</div></div>
        <div className="card"><div className="kpi-label">Active Prompt Version</div><div className="kpi-value num">v{Number(data.telemetry.active_prompt?.version_num ?? 1)}</div></div>
        <div className="card"><div className="kpi-label">Safety Service State</div><div className="kpi-value"><span className={`badge ${isPaused ? "danger" : "success"}`}>{isPaused ? "Paused" : "Online"}</span></div></div>
      </div>

      <div className="tabs">
        <button type="button" className={`tab-btn ${tab === "telemetry" ? "active" : ""}`} onClick={() => setTab("telemetry")}>Usage &amp; Specialty Stats</button>
        <button type="button" className={`tab-btn ${tab === "safety" ? "active" : ""}`} onClick={() => setTab("safety")}>Safety Incidents ({data.safety_reviews.length})</button>
        <button type="button" className={`tab-btn ${tab === "prompts" ? "active" : ""}`} onClick={() => setTab("prompts")}>Prompts, Rate Limits &amp; Rollback</button>
      </div>

      {tab === "telemetry" && (
        <div className="grid-2">
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Detected Specialty Distribution</h3>
            <KeyValueCard data={data.telemetry.by_specialty} emptyMessage="No specialty telemetry yet." />
          </div>
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Recent Patient CareCore AI Logs</h3>
            <DataTable rows={data.logs.slice(0, 20)} empty="No CareCore AI logs." />
          </div>
        </div>
      )}

      {tab === "safety" && (
        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Medical AI Safety Reviews</h3>
          <table>
            <thead><tr><th>Severity</th><th>Flag Reason</th><th>Patient</th><th>Status</th><th>Decision</th></tr></thead>
            <tbody>
              {data.safety_reviews.length === 0 ? (
                <tr><td colSpan={5} className="kpi-meta">Zero flagged CareCore AI safety reviews.</td></tr>
              ) : (
                data.safety_reviews.map((r) => (
                  <tr key={String(r.id)}>
                    <td><span className={`badge ${badgeTone(String(r.severity))}`}>{String(r.severity)}</span></td>
                    <td>{String(r.flag_reason)}</td>
                    <td className="mono">{shortId(String(r.patient_id))}</td>
                    <td><span className={`badge ${badgeTone(String(r.review_status))}`}>{String(r.review_status)}</span></td>
                    <td style={{ display: "flex", gap: 6 }}>
                      <button type="button" className="btn btn-sm" disabled={!canEditAi} onClick={() => setSafetyModal({ id: String(r.id), status: "escalated" })}>Escalate</button>
                      <button type="button" className="btn btn-sm btn-primary" disabled={!canEditAi} onClick={() => setSafetyModal({ id: String(r.id), status: "resolved" })}>Resolve</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === "prompts" && (
        <div className="grid-2">
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Propose AI Prompt / Rate Limit Update (2-Person Approval)</h3>
            <form onSubmit={proposePrompt} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="grid-2">
                <label style={{ fontSize: 12 }}>Model Name
                  <input className="input" style={{ width: "100%", marginTop: 4 }} value={modelName} onChange={(e) => setModelName(e.target.value)} />
                </label>
                <label style={{ fontSize: 12 }}>Hourly User Limit
                  <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={rateLimit} onChange={(e) => setRateLimit(e.target.value)} />
                </label>
              </div>
              <textarea className="textarea" style={{ minHeight: 130 }} value={promptText} onChange={(e) => setPromptText(e.target.value)} placeholder="CareCore AI safety-bounded system prompt..." />
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={isPaused} onChange={(e) => setIsPaused(e.target.checked)} />
                Pause CareCore AI responses across Patient App
              </label>
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Clinical rationale / evaluation summary (min 6 chars)..." required />
              <button type="submit" className="btn btn-primary" disabled={!canEditAi}>Propose New AI Version</button>
            </form>
          </div>

          <div className="card table-wrap">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Prompt Version History &amp; Rollback</h3>
            <table>
              <thead><tr><th>Version</th><th>Model</th><th>State</th><th>Note</th><th>Rollback</th></tr></thead>
              <tbody>
                {data.prompt_versions.map((v) => (
                  <tr key={String(v.id)}>
                    <td className="num">v{Number(v.version_num)}</td>
                    <td>{String(v.model_name)}</td>
                    <td><span className={`badge ${v.is_active ? "success" : "neutral"}`}>{v.is_active ? "Active" : "Archived"}</span></td>
                    <td>{String(v.change_note)}</td>
                    <td>
                      {!v.is_active ? (
                        <button type="button" className="btn btn-sm" disabled={!canEditAi} onClick={() => setRollbackVer(Number(v.version_num))}>
                          <RotateCcw size={12} /> Restore
                        </button>
                      ) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {safetyModal ? (
        <ReasonActionModal
          title={`Update AI Safety Review -> ${safetyModal.status}`}
          confirmLabel={`Mark ${safetyModal.status}`}
          minReasonLength={4}
          onClose={() => setSafetyModal(null)}
          onConfirm={confirmSafetyDecision}
        />
      ) : null}

      {rollbackVer ? (
        <ReasonActionModal
          title={`Restore CareCore AI Prompt v${rollbackVer}`}
          description="Queues a two-person approval request to reactivate this previous prompt version."
          confirmLabel="Queue Prompt Rollback"
          minReasonLength={6}
          onClose={() => setRollbackVer(null)}
          onConfirm={confirmRollback}
        />
      ) : null}
    </>
  );
}

/* ============================================================================
 * 9) Communication & Moderation (Section I — Preview Modal + History)
 * ========================================================================== */
const CAMPAIGN_TEMPLATES = [
  {
    label: "Custom Notification",
    type: "custom",
    audience: "all_patients",
    deepLink: "home",
    priority: "standard",
    title: "",
    body: "",
  },
  {
    label: "Walk & Earn GenZ Step Nudge",
    type: "walk_earn",
    audience: "all_patients",
    deepLink: "walk_earn",
    priority: "standard",
    title: "Steps count = Zero? Bold choice 😭👟",
    body: "Even delivery apps take breaks — grab a quick 1,000-step walk and let +20 MedLive coins auto-sync into your Wallet 🪙",
  },
  {
    label: "Walk & Earn Daily Step Reminder",
    type: "walk_earn",
    audience: "all_patients",
    deepLink: "walk_earn",
    priority: "standard",
    title: "Don't miss today's Walk & Earn coins!",
    body: "Your daily steps auto-sync in MedLive Walk & Earn before midnight to unlock bonus coins toward consultations.",
  },
  {
    label: "Promotional Wallet & Consult Offer",
    type: "promotional",
    audience: "all_patients",
    deepLink: "wallet",
    priority: "standard",
    title: "Instant Verified Doctor Consultations at ₹200",
    body: "Top up your MedLive Wallet or use your Walk & Earn coins to connect with verified specialists in under 60 seconds.",
  },
  {
    label: "Health Checkup & Records Reminder",
    type: "reminder",
    audience: "all_patients",
    deepLink: "health_records",
    priority: "standard",
    title: "Keep your Health Records ready",
    body: "Upload your recent lab reports and past prescriptions in Medlive so your doctor can review them instantly on audio calls.",
  },
  {
    label: "Doctor Availability Reminder",
    type: "reminder",
    audience: "all_doctors",
    deepLink: "doctor_requests",
    priority: "standard",
    title: "Patients are looking for consultations now",
    body: "Switch your Medlive Care status to Online to receive instant patient audio consultation requests.",
  },
  {
    label: "Scheduled Maintenance",
    type: "announcement",
    audience: "both_apps",
    deepLink: "home",
    priority: "standard",
    title: "Scheduled Medlive Maintenance",
    body: "Medlive audio consultations will undergo planned maintenance tonight from 02:00 to 02:30 IST.",
  },
  {
    label: "Emergency Service Advisory",
    type: "emergency_broadcast",
    audience: "emergency_broadcast",
    deepLink: "home",
    priority: "urgent",
    title: "Urgent Medical Desk Active",
    body: "For life-threatening emergencies please call 112 immediately. Verified physicians are online on Medlive.",
  },
];

export function CommunicationsPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{
    campaigns: Array<Record<string, unknown>>;
    moderation_reports: Array<Record<string, unknown>>;
    push_stats?: { fcm_configured: boolean; fcm_relay_available?: boolean; patient_tokens: number; doctor_tokens: number; in_app_mirror: boolean };
  } | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [audience, setAudience] = useState("all_patients");
  const [notificationType, setNotificationType] = useState("promotional");
  const [customTypeLabel, setCustomTypeLabel] = useState("");
  const [priority, setPriority] = useState<"standard" | "urgent">("standard");
  const [deepLink, setDeepLink] = useState("home");
  const [targetUserId, setTargetUserId] = useState("");
  const [userLookupQuery, setUserLookupQuery] = useState("");
  const [lookupResults, setLookupResults] = useState<Array<{ id: string; full_name?: string; email?: string; phone?: string }>>([]);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [modModal, setModModal] = useState<{ id: string; status: "warned" | "blocked" | "dismissed" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<NonNullable<typeof data>>("/api/communications");
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Communications could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const searchTargetUsers = async (queryText?: string) => {
    if (!audience.startsWith("single_")) return;
    setLookupBusy(true);
    try {
      const q = encodeURIComponent((queryText ?? userLookupQuery).trim());
      const res = await apiRequest<{ users: Array<{ id: string; full_name?: string; email?: string; phone?: string }> }>(
        `/api/communications/lookup-users?audience=${encodeURIComponent(audience)}&q=${q}`,
      );
      setLookupResults(res.users ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Target users could not be searched.");
    } finally {
      setLookupBusy(false);
    }
  };

  useEffect(() => {
    if (audience.startsWith("single_")) {
      void searchTargetUsers("");
    } else {
      setLookupResults([]);
    }
  }, [audience]);

  const sendCampaign = async (mode: "draft" | "send_now") => {
    const res = await apiRequest<{
      ok: boolean;
      push_delivery?: {
        configured: boolean;
        targets: number;
        sent: number;
        failed: number;
        remote_mirror_synced?: boolean;
        remote_mirror_error?: string;
        error?: string;
      };
    }>("/api/communications/campaigns", {
      method: "POST",
      body: JSON.stringify({
        title,
        body,
        audience,
        notification_type: notificationType,
        custom_type_label: notificationType === "custom" ? customTypeLabel : undefined,
        deep_link: deepLink,
        priority,
        target_user_id: audience.startsWith("single_") ? targetUserId.trim() || null : null,
        mode,
      }),
    });
    const delivery = res.push_delivery;
    setNotice(
      mode === "send_now"
        ? delivery
          ? `Dispatched (${delivery.sent}/${delivery.targets} FCM devices${delivery.remote_mirror_synced ? " + In-App Live Mirror synced" : delivery.remote_mirror_error ? ` + Mirror Error: ${delivery.remote_mirror_error}` : ""}${delivery.error ? `; FCM note: ${delivery.error}` : delivery.configured ? "" : "; FCM secret missing on Worker & Relay — delivered via In-App Live Mirror"}).`
          : "Campaign recorded & dispatched cleanly."
        : "Campaign draft saved.",
    );
    setTitle("");
    setBody("");
    setCustomTypeLabel("");
    setTargetUserId("");
    setPreviewOpen(false);
    await load();
  };

  const resendCampaign = async (id: string) => {
    setResendingId(id);
    try {
      const res = await apiRequest<{
        ok: boolean;
        push_delivery?: { configured: boolean; targets: number; sent: number; failed: number; remote_mirror_synced?: boolean; remote_mirror_error?: string; error?: string };
      }>(`/api/communications/campaigns/${id}/resend`, { method: "POST" });
      const delivery = res.push_delivery;
      setNotice(
        delivery
          ? `Re-dispatched (${delivery.sent}/${delivery.targets} FCM devices${delivery.remote_mirror_synced ? " + In-App Live Mirror synced" : delivery.remote_mirror_error ? ` + Mirror Error: ${delivery.remote_mirror_error}` : ""}).`
          : "Campaign re-dispatched.",
      );
      await load();
    } finally {
      setResendingId(null);
    }
  };

  const confirmModeration = async (resolutionNote: string) => {
    if (!modModal) return;
    await apiRequest(`/api/communications/moderation/${modModal.id}/decide`, {
      method: "POST",
      body: JSON.stringify({ status: modModal.status, resolution_note: resolutionNote }),
    });
    setNotice(`Moderation report resolved as '${modModal.status}'.`);
    await load();
  };

  if (!data) return (
    <div className="card">
      {loadError ? <><div className="banner danger">{loadError}</div><button type="button" className="btn" onClick={load}>Retry loading</button></> : loading ? "Loading communications & moderation..." : "Communications data is unavailable."}
    </div>
  );
  const canSend = identity.effectivePermissions.includes("comms.send");
  const canModerate = identity.effectivePermissions.includes("comms.moderate");
  const stats = data.push_stats;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Communication &amp; Custom Push Studio</h1>
          <p className="page-subtitle">Send promotional, reminder, Walk &amp; Earn, announcement, urgent, or any custom notification to Patient app, Doctor app, or both anytime</p>
        </div>
      </div>
      {notice ? <div className="banner success">{notice}</div> : null}
      {loadError ? <div className="banner danger">{loadError}</div> : null}

      {stats ? (
        <div className="card" style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <span className={`badge ${stats.fcm_configured || stats.fcm_relay_available ? "success" : "warning"}`}>
              FCM Service: {stats.fcm_configured ? "Configured" : stats.fcm_relay_available ? "Ready (Doctor Relay)" : "Fallback Mirror Only"}
            </span>
            <span className="badge info">Patient App Devices: {stats.patient_tokens}</span>
            <span className="badge info">Doctor App Devices: {stats.doctor_tokens}</span>
            <span className={`badge ${stats.in_app_mirror ? "success" : "warning"}`}>
              Dual In-App Live Mirror: {stats.in_app_mirror ? "Active" : "Offline"}
            </span>
          </div>
          <span className="kpi-meta">Delivers via native FCM background push + automatic in-app alert banner fallback.</span>
        </div>
      ) : null}

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Announcement &amp; Notification Composer</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <select
              className="select"
              onChange={(e) => {
                const tpl = CAMPAIGN_TEMPLATES.find((t) => t.label === e.target.value);
                if (tpl) {
                  setNotificationType(tpl.type);
                  setAudience(tpl.audience);
                  setDeepLink(tpl.deepLink);
                  setPriority(tpl.priority as "standard" | "urgent");
                  if (tpl.title) {
                    setTitle(tpl.title);
                    setBody(tpl.body);
                  }
                }
              }}
            >
              {CAMPAIGN_TEMPLATES.map((t) => (
                <option key={t.label} value={t.label}>Preset: {t.label}</option>
              ))}
            </select>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <select className="select" value={notificationType} onChange={(e) => setNotificationType(e.target.value)}>
                <option value="promotional">Type: Promotional</option>
                <option value="reminder">Type: Reminder</option>
                <option value="walk_earn">Type: Walk &amp; Earn</option>
                <option value="announcement">Type: Announcement</option>
                <option value="alert">Type: Health / Account Alert</option>
                <option value="emergency_broadcast">Type: Emergency Broadcast</option>
                <option value="custom">Type: Custom...</option>
              </select>
              <select className="select" value={priority} onChange={(e) => setPriority(e.target.value as "standard" | "urgent")}>
                <option value="standard">Channel: Standard Updates</option>
                <option value="urgent">Channel: Urgent Ringtone Alert</option>
              </select>
            </div>
            {notificationType === "custom" ? (
              <input
                className="input"
                placeholder="Custom notification type slug (e.g. seasonal_camp, lab_discount)..."
                value={customTypeLabel}
                onChange={(e) => setCustomTypeLabel(e.target.value)}
              />
            ) : null}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <select className="select" value={audience} onChange={(e) => setAudience(e.target.value)}>
                <option value="all_patients">Audience: Patient App (All Patients)</option>
                <option value="all_doctors">Audience: Doctor App (All Doctors)</option>
                <option value="both_apps">Audience: Both Apps (Patients &amp; Doctors)</option>
                <option value="single_patient">Audience: Single Patient (Search / UUID)</option>
                <option value="single_doctor">Audience: Single Doctor (Search / UUID)</option>
                <option value="emergency_broadcast">Audience: Emergency Broadcast (Both Apps)</option>
              </select>
              <select className="select" value={deepLink} onChange={(e) => setDeepLink(e.target.value)}>
                <option value="home">Open on Tap: App Home</option>
                <option value="walk_earn">Open on Tap: Walk &amp; Earn</option>
                <option value="wallet">Open on Tap: MedLive Wallet</option>
                <option value="activity">Open on Tap: Consultant Activity</option>
                <option value="call">Open on Tap: Call a Doctor</option>
                <option value="health_records">Open on Tap: Health Records</option>
                <option value="carecore_ai">Open on Tap: CareCore AI</option>
                <option value="qa">Open on Tap: Community Q&amp;A</option>
                <option value="doctor_requests">Open on Tap: Doctor Requests</option>
                <option value="doctor_consultations">Open on Tap: Doctor Consultations</option>
                <option value="doctor_earnings">Open on Tap: Doctor Earnings</option>
                <option value="doctor_profile">Open on Tap: Doctor Profile</option>
              </select>
            </div>
            {audience.startsWith("single_") ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 10, borderRadius: 10, background: "var(--bg-subtle)" }}>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    className="input"
                    placeholder={`Search ${audience === "single_doctor" ? "doctor" : "patient"} by name, email or phone...`}
                    value={userLookupQuery}
                    onChange={(e) => setUserLookupQuery(e.target.value)}
                  />
                  <button type="button" className="btn btn-sm" disabled={lookupBusy} onClick={() => searchTargetUsers()}>
                    {lookupBusy ? "…" : "Find"}
                  </button>
                </div>
                {lookupResults.length > 0 ? (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", maxHeight: 96, overflowY: "auto" }}>
                    {lookupResults.slice(0, 8).map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        className={`btn btn-sm ${targetUserId === u.id ? "btn-primary" : ""}`}
                        onClick={() => setTargetUserId(u.id)}
                      >
                        {u.full_name || u.email || u.phone || shortId(u.id)}
                      </button>
                    ))}
                  </div>
                ) : null}
                <input className="input mono" placeholder="Target User UUID..." value={targetUserId} onChange={(e) => setTargetUserId(e.target.value)} />
              </div>
            ) : null}
            <input className="input" placeholder="Notification headline..." value={title} onChange={(e) => setTitle(e.target.value)} />
            <textarea className="textarea" placeholder="Message body..." value={body} onChange={(e) => setBody(e.target.value)} />
            {(title.trim() || body.trim()) ? (
              <div className="card" style={{ padding: 10, background: "var(--bg-subtle)" }}>
                <div className="kpi-meta" style={{ marginBottom: 4 }}>Live Mobile Preview · {audience} · {priority.toUpperCase()}</div>
                <div style={{ fontWeight: 700, fontSize: 13 }}>{title || "Headline preview"}</div>
                <div style={{ fontSize: 12, opacity: 0.85 }}>{body || "Body copy preview"}</div>
              </div>
            ) : null}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn" disabled={!canSend || title.trim().length < 3} onClick={() => sendCampaign("draft")}>Save Draft</button>
              <button type="button" className="btn btn-primary" disabled={!canSend || title.trim().length < 3 || body.trim().length < 5} onClick={() => setPreviewOpen(true)}>
                <Eye size={14} /> Preview &amp; Send Now
              </button>
            </div>
          </div>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Campaign Delivery History</h3>
          {data.campaigns.length === 0 ? (
            <div className="kpi-meta">No campaigns created yet.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Audience</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Sent</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {data.campaigns.map((c) => {
                  const id = String(c.id ?? "");
                  return (
                    <tr key={id}>
                      <td>
                        <div style={{ fontWeight: 700, fontSize: 12.5 }}>{String(c.title ?? "")}</div>
                        <div className="kpi-meta" style={{ maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {String(c.body ?? "")}
                        </div>
                      </td>
                      <td><span className="badge info">{String(c.audience ?? "")}</span></td>
                      <td>{String(c.notification_type ?? "announcement")}</td>
                      <td><span className={`badge ${badgeTone(String(c.status ?? "draft"))}`}>{String(c.status ?? "draft")}</span></td>
                      <td>{Number(c.sent_count ?? 0)}</td>
                      <td style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={!canSend || resendingId === id}
                          onClick={() => resendCampaign(id)}
                        >
                          {resendingId === id ? "Sending…" : "Send Now"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setTitle(String(c.title ?? ""));
                            setBody(String(c.body ?? ""));
                            setAudience(String(c.audience ?? "both_apps"));
                            setDeepLink(String(c.deep_link ?? "home"));
                            setPriority(c.priority === "urgent" ? "urgent" : "standard");
                          }}
                        >
                          Reuse
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="card table-wrap">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>User Reports &amp; Content Moderation Queue</h3>
        <table>
          <thead><tr><th>Source</th><th>Type</th><th>Target User</th><th>Description</th><th>Status</th><th>Decision</th></tr></thead>
          <tbody>
            {data.moderation_reports.length === 0 ? (
              <tr><td colSpan={6} className="kpi-meta">No abuse, spam, or community moderation reports.</td></tr>
            ) : (
              data.moderation_reports.map((r) => (
                <tr key={String(r.id)}>
                  <td><span className="badge info">{String(r.source_project)}</span></td>
                  <td>{String(r.report_type)}</td>
                  <td className="mono">{shortId(String(r.target_user_id))}</td>
                  <td>{String(r.description)}</td>
                  <td><span className={`badge ${badgeTone(String(r.status))}`}>{String(r.status)}</span></td>
                  <td style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="btn btn-sm" disabled={!canModerate} onClick={() => setModModal({ id: String(r.id), status: "warned" })}>Warn</button>
                    <button type="button" className="btn btn-sm btn-danger" disabled={!canModerate} onClick={() => setModModal({ id: String(r.id), status: "blocked" })}>Block</button>
                    <button type="button" className="btn btn-sm" disabled={!canModerate} onClick={() => setModModal({ id: String(r.id), status: "dismissed" })}>Dismiss</button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {previewOpen ? (
        <ReasonActionModal
          title="Confirm Bulk / Targeted Campaign Dispatch"
          description={`Audience: ${audience}${targetUserId ? ` (${shortId(targetUserId)})` : ""}`}
          confirmLabel="Dispatch Notification Now"
          requireReason={false}
          onClose={() => setPreviewOpen(false)}
          onConfirm={() => sendCampaign("send_now")}
        >
          <div className="card" style={{ background: "var(--bg-subtle)" }}>
            <div style={{ fontWeight: 800, marginBottom: 4 }}>{title}</div>
            <div style={{ fontSize: 13 }}>{body}</div>
          </div>
        </ReasonActionModal>
      ) : null}

      {modModal ? (
        <ReasonActionModal
          title={`Moderation Decision: ${modModal.status}`}
          confirmLabel={`Confirm ${modModal.status}`}
          danger={modModal.status === "blocked"}
          minReasonLength={4}
          onClose={() => setModModal(null)}
          onConfirm={confirmModeration}
        />
      ) : null}
    </>
  );
}

/* ============================================================================
 * 10) Unified Customer Support Centre (Section J — Full Case Context Drawer)
 * ========================================================================== */
export function SupportPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{ tickets: Array<Record<string, unknown>>; case_notes: Array<Record<string, unknown>> } | null>(null);
  const [selectedTicket, setSelectedTicket] = useState<{ source: "patient" | "doctor"; id: string } | null>(null);
  const [caseDetail, setCaseDetail] = useState<{
    ticket: Record<string, unknown>;
    source_project: string;
    user_profile: Record<string, unknown> | null;
    recent_consultations: Array<Record<string, unknown>>;
    recent_wallet_transactions: Array<Record<string, unknown>>;
    case_notes: Array<Record<string, unknown>>;
  } | null>(null);

  const [priority, setPriority] = useState<"low" | "normal" | "high" | "critical">("normal");
  const [escalation, setEscalation] = useState<"none" | "operations" | "finance" | "clinical" | "security">("none");
  const [ticketStatus, setTicketStatus] = useState("in_review");
  const [noteText, setNoteText] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [caseError, setCaseError] = useState<string | null>(null);

  const canRespond = identity.effectivePermissions.includes("support.respond");

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<NonNullable<typeof data>>("/api/support");
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Support tickets could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  const loadCase = async (source: "patient" | "doctor", id: string) => {
    setSelectedTicket({ source, id });
    setCaseError(null);
    try {
      const res = await apiRequest<NonNullable<typeof caseDetail>>(`/api/support/${source}/${id}`);
      setCaseDetail(res);
    } catch (err) {
      setCaseDetail(null);
      setCaseError(err instanceof Error ? err.message : "The selected support case could not be loaded.");
    }
  };

  useEffect(() => {
    load();
  }, []);

  const submitCaseNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket) return;
    await apiRequest(`/api/support/${selectedTicket.source}/${selectedTicket.id}/note`, {
      method: "POST",
      body: JSON.stringify({
        priority,
        escalation_status: escalation,
        ticket_status: ticketStatus,
        internal_note: noteText,
      }),
    });
    setNoteText("");
    await Promise.all([load(), loadCase(selectedTicket.source, selectedTicket.id)]);
  };

  if (!data) return (
    <div className="card">
      {loadError ? <><div className="banner danger">{loadError}</div><button type="button" className="btn" onClick={load}>Retry loading</button></> : loading ? "Loading unified support centre..." : "Support data is unavailable."}
    </div>
  );

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Customer Support Centre</h1>
          <p className="page-subtitle">Unified Patient &amp; Doctor tickets with single-view profile, consultation, wallet &amp; escalation context</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {loadError ? <div className="banner danger">{loadError}</div> : null}
      {caseError ? <div className="banner danger">{caseError}</div> : null}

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
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => loadCase(t.source_project === "doctor" ? "doctor" : "patient", String(t.id))}
                  >
                    Open Unified Case
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selectedTicket && caseDetail ? (
        <div className="drawer-backdrop" onClick={() => setSelectedTicket(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div>
                <h2 style={{ margin: 0, fontSize: 18 }}>{String(caseDetail.ticket.subject || "Support Case")}</h2>
                <div className="kpi-meta">{caseDetail.source_project} App • Ticket {shortId(selectedTicket.id)}</div>
              </div>
              <button type="button" className="icon-btn" onClick={() => setSelectedTicket(null)}><X size={17} /></button>
            </div>
            <div className="drawer-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <KeyValueCard title="Ticket Description & Metadata" data={caseDetail.ticket} />
              <KeyValueCard title="Linked User Profile" data={caseDetail.user_profile} emptyMessage="Profile unavailable." />

              <div className="card">
                <h3 style={{ marginTop: 0, fontSize: 15 }}>Add Internal Staff Note / Escalate Case</h3>
                <form onSubmit={submitCaseNote} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <select className="select" value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
                      <option value="low">Priority: Low</option>
                      <option value="normal">Priority: Normal</option>
                      <option value="high">Priority: High</option>
                      <option value="critical">Priority: Critical</option>
                    </select>
                    <select className="select" value={escalation} onChange={(e) => setEscalation(e.target.value as typeof escalation)}>
                      <option value="none">No Escalation</option>
                      <option value="operations">Escalate to Operations</option>
                      <option value="finance">Escalate to Finance</option>
                      <option value="clinical">Escalate to Clinical Admin</option>
                      <option value="security">Escalate to Security</option>
                    </select>
                    <select className="select" value={ticketStatus} onChange={(e) => setTicketStatus(e.target.value)}>
                      <option value="in_review">Ticket: In Review</option>
                      <option value="resolved">Ticket: Resolved</option>
                      <option value="closed">Ticket: Closed</option>
                    </select>
                  </div>
                  <textarea className="textarea" placeholder="Internal case investigation note..." value={noteText} onChange={(e) => setNoteText(e.target.value)} required />
                  <button type="submit" className="btn btn-primary" disabled={!canRespond}>Save Case Note &amp; Update Status</button>
                </form>
              </div>

              <div className="card">
                <div className="kpi-label" style={{ marginBottom: 8 }}>Recent Related Consultations</div>
                <DataTable rows={caseDetail.recent_consultations} empty="No recent consultations." />
              </div>
              <div className="card">
                <div className="kpi-label" style={{ marginBottom: 8 }}>Recent Wallet Activity</div>
                <DataTable rows={caseDetail.recent_wallet_transactions} empty="No recent wallet transactions." />
              </div>
              <div className="card">
                <div className="kpi-label" style={{ marginBottom: 8 }}>Staff Notes Timeline</div>
                <TimelineList
                  items={caseDetail.case_notes.map((n) => ({
                    title: `${String(n.priority)} priority • Escalation: ${String(n.escalation_status)}`,
                    detail: String(n.internal_note),
                    timestamp: String(n.created_at),
                  }))}
                  empty="No internal staff notes yet."
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/* ============================================================================
 * 11) Analytics & Reports (Section L)
 * ========================================================================== */
export function AnalyticsPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{
    funnel: Record<string, number>;
    daily_series: Array<{ date: string; consultations: number; completed: number; revenue_paise: number }>;
    by_specialty: Record<string, number>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiRequest<NonNullable<typeof data>>("/api/analytics");
      setData(response);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "Analytics could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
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

  if (loading) return <div className="card">Loading cross-platform analytics...</div>;
  if (!data) {
    return (
      <div className="card" role="alert">
        <strong>Analytics could not be loaded.</strong>
        <p className="kpi-meta">{error ?? "The API returned no analytics data."}</p>
        <button type="button" className="btn btn-primary" onClick={() => void load()}>Retry</button>
      </div>
    );
  }
  const canExport = identity.effectivePermissions.includes("analytics.export");
  const maxConsults = Math.max(1, ...data.daily_series.map((d) => d.consultations));

  return (
    <>
      {error ? <div className="banner warning" role="status">Some analytics data could not be refreshed: {error}</div> : null}
      <div className="page-header">
        <div>
          <h1 className="page-title">Analytics &amp; Reports</h1>
          <p className="page-subtitle">Platform growth, consultation conversion funnel, specialty mix &amp; audited exports</p>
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

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Daily Consultations &amp; Revenue Trend (14 Days)</h3>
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

        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Consultations by Specialty</h3>
          <KeyValueCard data={data.by_specialty} emptyMessage="No specialty records yet." />
        </div>
      </div>
    </>
  );
}

/* ============================================================================
 * 12) App Config & Remote Controls (Section K — Structured Controls + Rollback)
 * ========================================================================== */
type LiveBannerAction =
  | "call_doctor"
  | "open_carecore_ai"
  | "open_health_vault"
  | "open_prescriptions"
  | "open_activity"
  | "open_wallet"
  | "call_112"
  | "open_queue"
  | "open_consultations"
  | "open_earnings";

interface LiveBannerFormRow {
  title: string;
  cta_label: string;
  cta_action: LiveBannerAction;
  footer: string;
  tone: "blue" | "purple" | "teal";
  is_live: boolean;
  live_label: string;
}

function defaultLiveBannersForTarget(target: "medlive_patient" | "medlive_doctor"): LiveBannerFormRow[] {
  if (target === "medlive_doctor") {
    return [
      { title: "Listening for\nNearby Calls", cta_label: "Open Queue", cta_action: "open_queue", footer: "Ready for nearby patient requests", tone: "blue", is_live: false, live_label: "LIVE" },
      { title: "Active\nConsultation Desk", cta_label: "Clinical Desk", cta_action: "open_consultations", footer: "Audio & digital Rx workspace", tone: "purple", is_live: false, live_label: "LIVE" },
      { title: "Wallet &\nPayouts", cta_label: "Earnings", cta_action: "open_earnings", footer: "Credited directly from patient wallet", tone: "teal", is_live: false, live_label: "LIVE" },
    ];
  }
  return [
    { title: "Talk to a Verified\nDoctor Now", cta_label: "Consult Now", cta_action: "call_doctor", footer: "Flat ₹200 wallet · Live audio & digital Rx", tone: "blue", is_live: true, live_label: "24/7 LIVE" },
    { title: "CareCore AI\nSymptom Triage", cta_label: "Ask CareCore AI", cta_action: "open_carecore_ai", footer: "Instant guidance in English, বাংলা & हिन्दी", tone: "purple", is_live: false, live_label: "AI" },
    { title: "Emergency Medical\nSupport", cta_label: "Call 112", cta_action: "call_112", footer: "Direct ambulance & emergency response", tone: "teal", is_live: false, live_label: "SOS" },
  ];
}

export function AppConfigPage({ identity }: { identity: AdminIdentity }) {
  const [data, setData] = useState<{ medlive_patient: Array<Record<string, unknown>>; medlive_doctor: Array<Record<string, unknown>> } | null>(null);
  const [targetApp, setTargetApp] = useState<"medlive_patient" | "medlive_doctor">("medlive_patient");

  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [emergencyBanner, setEmergencyBanner] = useState("");
  const [minApkVersion, setMinApkVersion] = useState("1.0.0");
  const [aiEnabled, setAiEnabled] = useState(true);
  const [walkEnabled, setWalkEnabled] = useState(true);
  const [doctorOnboardingOpen, setDoctorOnboardingOpen] = useState(true);
  const [feePaise, setFeePaise] = useState("20000");
  const [payoutPct, setPayoutPct] = useState("80");
  const [liveBanners, setLiveBanners] = useState<LiveBannerFormRow[]>(defaultLiveBannersForTarget("medlive_patient"));
  const [summary, setSummary] = useState("");
  const [rollbackVer, setRollbackVer] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<NonNullable<typeof data>>("/api/config");
      setData(res);
      const list = res?.[targetApp] ?? [];
    const active = list.find((v) => Boolean(v.is_active)) ?? list[0];
    const cfg = (active?.config ?? {}) as Record<string, unknown>;
    setMaintenanceMode(Boolean(cfg.maintenance_mode));
    setEmergencyBanner(String(cfg.emergency_banner ?? ""));
    setMinApkVersion(String(cfg.min_supported_version ?? "1.0.0"));
    setAiEnabled(cfg.carecore_ai_enabled !== false);
    setWalkEnabled(cfg.walk_and_earn_enabled !== false);
    setDoctorOnboardingOpen(cfg.doctor_onboarding_open !== false);
    if (cfg.consultation_fee_paise !== undefined) setFeePaise(String(cfg.consultation_fee_paise));
    if (cfg.doctor_payout_pct !== undefined) setPayoutPct(String(cfg.doctor_payout_pct));
    if (Array.isArray(cfg.live_banners) && cfg.live_banners.length > 0) {
      setLiveBanners(
        cfg.live_banners.map((raw, index) => {
          const b = (raw ?? {}) as Record<string, unknown>;
          const toneRaw = String(b.tone ?? "blue").toLowerCase();
          const fallbackAction = defaultLiveBannersForTarget(targetApp)[index]?.cta_action
            ?? (targetApp === "medlive_patient" ? "call_doctor" : "open_queue");
          const actionRaw = String(b.cta_action ?? fallbackAction);
          const actionOptions: LiveBannerAction[] = targetApp === "medlive_patient"
            ? ["call_doctor", "open_carecore_ai", "open_health_vault", "open_prescriptions", "open_activity", "open_wallet", "call_112"]
            : ["open_queue", "open_consultations", "open_earnings"];
          return {
            title: String(b.title ?? ""),
            cta_label: String(b.cta_label ?? "Open"),
            cta_action: actionOptions.includes(actionRaw as LiveBannerAction) ? actionRaw as LiveBannerAction : fallbackAction,
            footer: String(b.footer ?? ""),
            tone: toneRaw === "purple" || toneRaw === "teal" ? toneRaw : "blue",
            is_live: Boolean(b.is_live),
            live_label: String(b.live_label ?? "LIVE"),
          };
        }),
      );
    } else {
      setLiveBanners(defaultLiveBannersForTarget(targetApp));
    }
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "App configuration could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [targetApp]);

  const publish = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    const cleanedBanners = liveBanners
      .map((b) => ({
        title: b.title.trim(),
        cta_label: b.cta_label.trim() || "Open",
        cta_action: b.cta_action,
        footer: b.footer.trim(),
        tone: b.tone,
        is_live: b.is_live,
        live_label: b.is_live ? (b.live_label.trim() || "LIVE") : null,
      }))
      .filter((b) => b.title.length > 0);
    const configPayload: Record<string, unknown> = {
      maintenance_mode: maintenanceMode,
      emergency_banner: emergencyBanner.trim(),
      min_supported_version: minApkVersion.trim(),
      carecore_ai_enabled: aiEnabled,
      consultation_fee_paise: Number(feePaise),
      doctor_payout_pct: Number(payoutPct),
      live_banners: cleanedBanners,
      ...(targetApp === "medlive_patient"
        ? { walk_and_earn_enabled: walkEnabled }
        : { doctor_onboarding_open: doctorOnboardingOpen }),
    };
    try {
      const res = await apiRequest<{ queued_for_approval?: boolean; approval_id?: string }>("/api/config/update", {
        method: "POST",
        body: JSON.stringify({ app_target: targetApp, config: configPayload, change_summary: summary }),
      });
      setNotice(
        res.queued_for_approval
          ? `Pricing/fee modification queued for two-person co-approval (${shortId(res.approval_id)}).`
          : `New remote configuration published cleanly for ${targetApp}.`,
      );
      setSummary("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to publish config");
    }
  };

  const confirmRollback = async (rbReason: string) => {
    if (!rollbackVer) return;
    await apiRequest("/api/config/rollback", {
      method: "POST",
      body: JSON.stringify({ app_target: targetApp, version_num: rollbackVer, reason: rbReason }),
    });
    setNotice(`Rolled back ${targetApp} configuration cleanly to v${rollbackVer}.`);
    await load();
  };

  const canUpdate = identity.effectivePermissions.includes("config.update");

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">App Configuration &amp; Remote Controls</h1>
          <p className="page-subtitle">Feature flags, banners, minimum APK versions &amp; two-person pricing governance</p>
        </div>
        <select className="select" value={targetApp} onChange={(e) => setTargetApp(e.target.value as "medlive_patient" | "medlive_doctor")}>
          <option value="medlive_patient">medlive_patient (Patient App)</option>
          <option value="medlive_doctor">medlive_doctor (Doctor App)</option>
        </select>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner success">{notice}</div> : null}
      {!data && loading ? <div className="card">Loading app configuration…</div> : null}
      {!data && !loading ? <button type="button" className="btn" onClick={load}>Retry loading configuration</button> : null}

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Structured Remote Controls ({targetApp})</h3>
          <form onSubmit={publish} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={maintenanceMode} onChange={(e) => setMaintenanceMode(e.target.checked)} />
              Enable Maintenance Mode Banner
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={aiEnabled} onChange={(e) => setAiEnabled(e.target.checked)} />
              CareCore AI Enabled
            </label>
            {targetApp === "medlive_patient" ? (
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input type="checkbox" checked={walkEnabled} onChange={(e) => setWalkEnabled(e.target.checked)} />
                Walk &amp; Earn Feature Enabled (Patient App Only)
              </label>
            ) : (
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input type="checkbox" checked={doctorOnboardingOpen} onChange={(e) => setDoctorOnboardingOpen(e.target.checked)} />
                Doctor Onboarding Registration Open
              </label>
            )}
            <div className="grid-2">
              <label style={{ fontSize: 12 }}>Min Supported APK Version
                <input className="input" style={{ width: "100%", marginTop: 4 }} value={minApkVersion} onChange={(e) => setMinApkVersion(e.target.value)} />
              </label>
              <label style={{ fontSize: 12 }}>Consultation Fee (Paise — 2-person guarded)
                <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={feePaise} onChange={(e) => setFeePaise(e.target.value)} />
              </label>
              <label style={{ fontSize: 12 }}>Doctor Payout Split (%)
                <input className="input num" style={{ width: "100%", marginTop: 4 }} type="number" value={payoutPct} onChange={(e) => setPayoutPct(e.target.value)} />
              </label>
            </div>
            <input className="input" placeholder="Emergency / announcement banner text..." value={emergencyBanner} onChange={(e) => setEmergencyBanner(e.target.value)} />
            <div style={{ border: "1px solid var(--border)", borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 13 }}>Home Live Carousel Banners ({targetApp})</strong>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setLiveBanners((prev) => [...prev, {
                      title: "New Health\nCampaign",
                      cta_label: "Explore",
                      cta_action: targetApp === "medlive_patient" ? "open_health_vault" : "open_queue",
                      footer: "MedLive instant care",
                      tone: "blue",
                      is_live: false,
                      live_label: "LIVE",
                    }])}
                  >
                    + Add Slide
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setLiveBanners(defaultLiveBannersForTarget(targetApp))}
                  >
                    Reset Defaults
                  </button>
                </div>
              </div>
              {liveBanners.map((banner, idx) => (
                <div key={idx} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="kpi-meta">Slide #{idx + 1}</span>
                    {liveBanners.length > 1 ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setLiveBanners((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                  <div className="grid-2">
                    <input
                      className="input"
                      placeholder="Banner Title"
                      value={banner.title}
                      onChange={(e) => setLiveBanners((prev) => prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row)))}
                    />
                    <input
                      className="input"
                      placeholder="Button Label (e.g. Consult Now)"
                      value={banner.cta_label}
                      onChange={(e) => setLiveBanners((prev) => prev.map((row, i) => (i === idx ? { ...row, cta_label: e.target.value } : row)))}
                    />
                  </div>
                  <input
                    className="input"
                    placeholder="Footer subtitle..."
                    value={banner.footer}
                    onChange={(e) => setLiveBanners((prev) => prev.map((row, i) => (i === idx ? { ...row, footer: e.target.value } : row)))}
                  />
                  <label className="kpi-meta" htmlFor={`banner-action-${idx}`}>Button action</label>
                  <select
                    id={`banner-action-${idx}`}
                    className="select"
                    value={banner.cta_action}
                    onChange={(e) => setLiveBanners((prev) => prev.map((row, i) => (i === idx ? { ...row, cta_action: e.target.value as LiveBannerAction } : row)))}
                  >
                    {targetApp === "medlive_patient" ? (
                      <>
                        <option value="call_doctor">Call nearest doctor</option>
                        <option value="open_carecore_ai">Open CareCore AI</option>
                        <option value="open_health_vault">Open Health Vault</option>
                        <option value="open_prescriptions">Open prescriptions</option>
                        <option value="open_activity">Open consultations</option>
                        <option value="open_wallet">Open wallet</option>
                        <option value="call_112">Call emergency number 112</option>
                      </>
                    ) : (
                      <>
                        <option value="open_queue">Open patient queue</option>
                        <option value="open_consultations">Open clinical desk</option>
                        <option value="open_earnings">Open earnings</option>
                      </>
                    )}
                  </select>
                  <div className="grid-2" style={{ alignItems: "center" }}>
                    <select
                      className="select"
                      value={banner.tone}
                      onChange={(e) => setLiveBanners((prev) => prev.map((row, i) => (i === idx ? { ...row, tone: e.target.value as "blue" | "purple" | "teal" } : row)))}
                    >
                      <option value="blue">Blue Gradient</option>
                      <option value="purple">Purple Gradient</option>
                      <option value="teal">Teal Gradient</option>
                    </select>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={banner.is_live}
                        onChange={(e) => setLiveBanners((prev) => prev.map((row, i) => (i === idx ? { ...row, is_live: e.target.checked } : row)))}
                      />
                      Show LIVE Pill
                      {banner.is_live ? (
                        <input
                          className="input"
                          style={{ width: 96 }}
                          placeholder="LIVE"
                          value={banner.live_label}
                          onChange={(e) => setLiveBanners((prev) => prev.map((row, i) => (i === idx ? { ...row, live_label: e.target.value } : row)))}
                        />
                      ) : null}
                    </label>
                  </div>
                </div>
              ))}
            </div>
            <input className="input" placeholder="Change summary (min 5 chars)..." value={summary} onChange={(e) => setSummary(e.target.value)} required />
            <button type="submit" className="btn btn-primary" disabled={!canUpdate}>Publish Configuration Version</button>
          </form>
        </div>

        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Version History &amp; Rollback</h3>
          <table>
            <thead><tr><th>Ver</th><th>Active</th><th>Summary</th><th>Published</th><th>Rollback</th></tr></thead>
            <tbody>
              {(data?.[targetApp] ?? []).map((v) => (
                <tr key={String(v.id)}>
                  <td className="num">v{Number(v.version_num)}</td>
                  <td><span className={`badge ${v.is_active ? "success" : "neutral"}`}>{v.is_active ? "Active" : "Archived"}</span></td>
                  <td>{String(v.change_summary)}</td>
                  <td className="num">{formatDateTime(String(v.created_at))}</td>
                  <td>
                    {!v.is_active ? (
                      <button type="button" className="btn btn-sm" disabled={!canUpdate} onClick={() => setRollbackVer(Number(v.version_num))}>
                        <RotateCcw size={12} /> Restore
                      </button>
                    ) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {rollbackVer ? (
        <ReasonActionModal
          title={`Rollback ${targetApp} to v${rollbackVer}`}
          confirmLabel="Execute Rollback"
          minReasonLength={4}
          onClose={() => setRollbackVer(null)}
          onConfirm={confirmRollback}
        />
      ) : null}
    </>
  );
}

/* ============================================================================
 * 13) Infrastructure & Integrations (Section M)
 * ========================================================================== */
export function InfrastructurePage() {
  const [data, setData] = useState<{
    checked_at: string;
    environment: string;
    services: Array<{ id: string; name: string; configured: boolean; ok: boolean | null; latencyMs: number | null; detail: string }>;
    secret_readiness?: Array<{ key: string; configured: boolean }>;
    incidents: Array<Record<string, unknown>>;
  } | null>(null);
  const [sev, setSev] = useState<"info" | "warning" | "critical">("warning");
  const [comp, setComp] = useState("supabase_doctor");
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiRequest<NonNullable<typeof data>>("/api/infrastructure/health");
      setData(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Infrastructure health probes failed.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const reportIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiRequest("/api/infrastructure/incidents", {
      method: "POST",
      body: JSON.stringify({ severity: sev, component: comp, title, detail }),
    });
    setTitle("");
    setDetail("");
    await load();
  };

  const ackIncident = async (id: string, status: "acknowledged" | "resolved") => {
    await apiRequest(`/api/infrastructure/incidents/${id}/ack`, {
      method: "POST",
      body: JSON.stringify({ status }),
    });
    await load();
  };

  if (!data) return (
    <div className="card">
      {loadError ? <><div className="banner danger">{loadError}</div><button type="button" className="btn" onClick={load}>Retry live probes</button></> : loading ? "Running live cross-cloud infrastructure probes..." : "Infrastructure data is unavailable."}
    </div>
  );

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Infrastructure &amp; Service Health</h1>
          <p className="page-subtitle">Live database and Auth probes, signed Access verification, R2 configuration, and secret readiness ({data.environment})</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Run Live Probe</button>
      </div>
      {loadError ? <div className="banner danger">{loadError}</div> : null}

      <div className="kpi-grid">
        {data.services.map((svc) => (
          <div key={svc.id} className="card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="kpi-label">{svc.name}</span>
              <span className={`badge ${svc.ok === true ? "success" : svc.ok === false ? (svc.configured ? "danger" : "warning") : "neutral"}`}>{svc.ok === true ? "Healthy" : svc.ok === false ? (svc.configured ? "Degraded" : "Not configured") : "Configured, not probed"}</span>
            </div>
            <div className="kpi-value num">{svc.latencyMs === null ? "N/A" : `${svc.latencyMs} ms`}</div>
            <div className="kpi-meta">{svc.detail}</div>
          </div>
        ))}
      </div>

      <div className="grid-2">
        <div className="card table-wrap">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Backend Secret Readiness (Zero Raw Keys Exposed)</h3>
          <table>
            <thead><tr><th>Worker Secret Name</th><th>Configured Status</th></tr></thead>
            <tbody>
              {(data.secret_readiness ?? []).map((s) => (
                <tr key={s.key}>
                  <td className="mono">{s.key}</td>
                  <td><span className={`badge ${s.configured ? "success" : "warning"}`}>{s.configured ? "Configured" : "Not Set"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>Log Operational Incident</h3>
          <form onSubmit={reportIncident} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="grid-2">
              <select className="select" value={sev} onChange={(e) => setSev(e.target.value as typeof sev)}>
                <option value="info">Severity: Info</option>
                <option value="warning">Severity: Warning</option>
                <option value="critical">Severity: Critical</option>
              </select>
              <input className="input" placeholder="Component (e.g. rx_pdf_worker)" value={comp} onChange={(e) => setComp(e.target.value)} />
            </div>
            <input className="input" placeholder="Incident title..." value={title} onChange={(e) => setTitle(e.target.value)} required />
            <textarea className="textarea" placeholder="Impact & diagnostic summary..." value={detail} onChange={(e) => setDetail(e.target.value)} required />
            <button type="submit" className="btn btn-primary"><AlertTriangle size={14} /> Record Incident</button>
          </form>
        </div>
      </div>

      <div className="card table-wrap">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>Platform Incidents</h3>
        <table>
          <thead><tr><th>Severity</th><th>Component</th><th>Title</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            {data.incidents.length === 0 ? (
              <tr><td colSpan={5} className="kpi-meta"><CheckCircle2 size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />Zero active infrastructure incidents.</td></tr>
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
 * 14) Security, Team RBAC & Approvals (Section N)
 * ========================================================================== */
export function SecurityPage({
  identity,
  onIdentityRefresh,
}: {
  identity: AdminIdentity;
  onIdentityRefresh: () => void;
}) {
  const [tab, setTab] = useState<"approvals" | "team" | "overrides" | "sessions">("approvals");
  const [data, setData] = useState<{
    roles: Array<{ key: AdminRoleKey; label: string; privileged: boolean; summary: string }>;
    permissions: Array<{ key: PermissionKey; module: string; description: string }>;
    admin_users: Array<Record<string, unknown>>;
    invitations: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
    approvals: Array<Record<string, unknown>>;
    overrides: Array<Record<string, unknown>>;
  } | null>(null);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<AdminRoleKey>("patient_support");

  // Role & Override proposals
  const [selectedAdminId, setSelectedAdminId] = useState("");
  const [nextRole, setNextRole] = useState<AdminRoleKey>("patient_support");
  const [roleReason, setRoleReason] = useState("");

  const [ovPerm, setOvPerm] = useState<PermissionKey>("records.view_restricted");
  const [ovEffect, setOvEffect] = useState<"allow" | "deny">("allow");
  const [ovHours, setOvHours] = useState("24");
  const [ovReason, setOvReason] = useState("");

  const [approvalModal, setApprovalModal] = useState<{ id: string; decision: "approve" | "reject" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await apiRequest<typeof data>("/api/security");
      setData(res);
      if (res?.admin_users?.[0] && !selectedAdminId) {
        setSelectedAdminId(String(res.admin_users[0].id));
      }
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
      await apiRequest<{ invitation_sent: boolean }>("/api/security/invite", {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail, full_name: inviteName, role_key: inviteRole }),
      });
      setNotice(`Invitation email sent to ${inviteEmail} for role ${inviteRole}. The staff member must complete Cloudflare biometric verification and set their own password.`);
      setInviteEmail("");
      setInviteName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invite failed");
    }
  };

  const proposeRoleChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approval_id: string }>(`/api/security/users/${selectedAdminId}/role-propose`, {
        method: "POST",
        body: JSON.stringify({ new_role_key: nextRole, reason: roleReason }),
      });
      setNotice(`Role change queued for two-person co-approval (${shortId(res.approval_id)}).`);
      setRoleReason("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Role proposal failed");
    }
  };

  const proposeOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approval_id: string }>(`/api/security/users/${selectedAdminId}/override-propose`, {
        method: "POST",
        body: JSON.stringify({
          permission_key: ovPerm,
          effect: ovEffect,
          expires_hours: Number(ovHours) > 0 ? Number(ovHours) : null,
          reason: ovReason,
        }),
      });
      setNotice(`Granular permission override queued for two-person co-approval (${shortId(res.approval_id)}).`);
      setOvReason("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Override proposal failed");
    }
  };

  const confirmApprovalDecision = async (note: string) => {
    if (!approvalModal) return;
    await apiRequest(`/api/security/approvals/${approvalModal.id}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision: approvalModal.decision, note }),
    });
    setNotice(`Two-person approval ${shortId(approvalModal.id)} marked '${approvalModal.decision}'.`);
    await load();
    onIdentityRefresh();
  };

  const revokeSessions = async (adminId: string) => {
    await apiRequest(`/api/security/users/${adminId}/revoke-sessions`, { method: "POST" });
    setNotice(`All device sessions revoked for admin ${shortId(adminId)}. A new password and biometric sign-in is required.`);
    await load();
  };

  const revokeSession = async (sessionId: string) => {
    await apiRequest(`/api/security/sessions/${sessionId}/revoke`, { method: "POST" });
    setNotice(`Device session ${shortId(sessionId)} has been revoked.`);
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
          <p className="page-subtitle">Invited-only team access, passkeys, granular overrides &amp; dual-control governance</p>
        </div>
        <button type="button" className="btn" onClick={load}><RefreshCw size={14} /> Refresh</button>
      </div>
      {error ? <div className="banner danger">{error}</div> : null}
      {notice ? <div className="banner success">{notice}</div> : null}

      <div className="tabs">
        <button type="button" className={`tab-btn ${tab === "approvals" ? "active" : ""}`} onClick={() => setTab("approvals")}>Two-Person Approvals ({data.approvals.filter((a) => a.status === "pending").length} Pending)</button>
        <button type="button" className={`tab-btn ${tab === "team" ? "active" : ""}`} onClick={() => setTab("team")}>Team Directory &amp; Invitations</button>
        <button type="button" className={`tab-btn ${tab === "overrides" ? "active" : ""}`} onClick={() => setTab("overrides")}>Role Changes &amp; Temporary Overrides</button>
        <button type="button" className={`tab-btn ${tab === "sessions" ? "active" : ""}`} onClick={() => setTab("sessions")}>Sessions &amp; Role Matrix</button>
      </div>

      {tab === "approvals" && (
        <div className="card table-wrap">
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
                          title={isSelf ? "Self-approval blocked cleanly" : "Co-approve and execute"}
                          onClick={() => setApprovalModal({ id: String(a.id), decision: "approve" })}
                        >
                          <ShieldCheck size={13} /> Co-Approve
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          disabled={!canApprove || !isPending || isSelf}
                          onClick={() => setApprovalModal({ id: String(a.id), decision: "reject" })}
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
      )}

      {tab === "team" && (
        <div className="grid-2">
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Invite Approved Team Account</h3>
            <p className="kpi-meta">Before sending an invitation, add the staff member's exact email to Cloudflare Zero Trust, Access, Applications, admin, policy "Invited Medlive Admins Only". The portal is protected by that separate allow-list.</p>
            <form onSubmit={inviteAdmin} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <input className="input" type="email" placeholder="Approved corporate email..." value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} required />
              <input className="input" placeholder="Full Name..." value={inviteName} onChange={(e) => setInviteName(e.target.value)} required />
              <select className="select" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as AdminRoleKey)}>
                {data.roles.filter((r) => r.key !== "owner_root" && (!r.privileged || identity.admin.role_key === "owner_root")).map((r) => (
                  <option key={r.key} value={r.key}>{r.label} ({r.key})</option>
                ))}
              </select>
              <button type="submit" className="btn btn-primary" disabled={!canTeam}><UserPlus size={14} /> Send Admin Invitation</button>
            </form>
            <div style={{ marginTop: 18 }}>
              <div className="kpi-label" style={{ marginBottom: 8 }}>Pending / Recent Invitations</div>
              <DataTable rows={data.invitations} empty="No invitations sent yet." />
            </div>
          </div>

          <div className="card table-wrap">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Administrator Directory</h3>
            <table>
              <thead><tr><th>Name / Email</th><th>Role</th><th>Passkey</th><th>Status</th><th>Revoke</th></tr></thead>
              <tbody>
                {data.admin_users.map((u) => (
                  <tr key={String(u.id)}>
                    <td><strong>{String(u.full_name)}</strong><div className="kpi-meta">{String(u.email)}</div></td>
                    <td><span className="badge info">{String(u.role_key)}</span></td>
                    <td><span className={`badge ${u.passkey_enrolled ? "success" : "warning"}`}>{u.passkey_enrolled ? "Enrolled" : "Pending"}</span></td>
                    <td><span className={`badge ${badgeTone(String(u.status))}`}>{String(u.status)}</span></td>
                    <td><button type="button" className="btn btn-sm btn-danger" disabled={!canTeam} onClick={() => revokeSessions(String(u.id))}>Revoke Sessions</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "overrides" && (
        <div className="grid-2">
          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Propose Admin Role Change (2-Person Approval)</h3>
            <form onSubmit={proposeRoleChange} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <select className="select" value={selectedAdminId} onChange={(e) => setSelectedAdminId(e.target.value)}>
                {data.admin_users.map((u) => (
                  <option key={String(u.id)} value={String(u.id)}>{String(u.full_name)} ({String(u.email)})</option>
                ))}
              </select>
              <select className="select" value={nextRole} onChange={(e) => setNextRole(e.target.value as AdminRoleKey)}>
                {data.roles.map((r) => (
                  <option key={r.key} value={r.key}>{r.label} ({r.key})</option>
                ))}
              </select>
              <input className="input" placeholder="Governance justification (min 5 chars)..." value={roleReason} onChange={(e) => setRoleReason(e.target.value)} required />
              <button type="submit" className="btn btn-primary" disabled={!canTeam || !selectedAdminId}>Propose Role Assignment</button>
            </form>
          </div>

          <div className="card">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Propose Granular Permission Override / Temporary Access</h3>
            <form onSubmit={proposeOverride} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <select className="select" value={selectedAdminId} onChange={(e) => setSelectedAdminId(e.target.value)}>
                {data.admin_users.map((u) => (
                  <option key={String(u.id)} value={String(u.id)}>{String(u.full_name)} ({String(u.email)})</option>
                ))}
              </select>
              <div className="grid-2">
                <select className="select" value={ovPerm} onChange={(e) => setOvPerm(e.target.value as PermissionKey)}>
                  {data.permissions.map((p) => (
                    <option key={p.key} value={p.key}>{p.key}</option>
                  ))}
                </select>
                <select className="select" value={ovEffect} onChange={(e) => setOvEffect(e.target.value as "allow" | "deny")}>
                  <option value="allow">Allow (Grant)</option>
                  <option value="deny">Deny (Explicit Block)</option>
                </select>
              </div>
              <input className="input num" type="number" placeholder="Temp expiry in hours (0 = permanent)" value={ovHours} onChange={(e) => setOvHours(e.target.value)} />
              <input className="input" placeholder="Override justification..." value={ovReason} onChange={(e) => setOvReason(e.target.value)} required />
              <button type="submit" className="btn btn-primary" disabled={!canTeam || !selectedAdminId}>Propose Permission Override</button>
            </form>
          </div>
        </div>
      )}

      {tab === "sessions" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card table-wrap">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>Registered Staff Devices &amp; Sessions</h3>
            <p className="kpi-meta">Sessions appear after a staff member completes email/password and Cloudflare biometric sign-in. Remove one device here, or revoke every device from the Team Directory.</p>
            <table>
              <thead><tr><th>Staff</th><th>Device / Browser</th><th>Authentication</th><th>Last MFA</th><th>Expires</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {data.sessions.length === 0 ? (
                  <tr><td colSpan={7} className="kpi-meta">No administrator device sessions have been recorded yet.</td></tr>
                ) : data.sessions.map((session) => {
                  const staff = data.admin_users.find((u) => String(u.id) === String(session.admin_user_id));
                  const expired = new Date(String(session.expires_at)).getTime() <= Date.now();
                  const status = session.revoked_at ? "Revoked" : expired ? "Expired" : "Active";
                  const tone = status === "Active" ? "success" : status === "Revoked" ? "danger" : "warning";
                  return (
                    <tr key={String(session.id)}>
                      <td><strong>{String(staff?.full_name ?? "Unknown staff")}</strong><div className="kpi-meta">{String(staff?.email ?? session.admin_user_id)}</div></td>
                      <td>{String(session.device_label ?? "Unknown device")}<div className="kpi-meta">{String(session.ip_address ?? "IP unavailable")}</div></td>
                      <td>{String(session.auth_method ?? "Unknown")}</td>
                      <td>{session.mfa_verified_at ? formatDateTime(String(session.mfa_verified_at)) : "Not recorded"}</td>
                      <td>{session.expires_at ? formatDateTime(String(session.expires_at)) : "Unknown"}</td>
                      <td><span className={`badge ${tone}`}>{status}</span></td>
                      <td><button type="button" className="btn btn-sm btn-danger" disabled={!canTeam || status !== "Active"} onClick={() => revokeSession(String(session.id))}>Remove Device</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="card table-wrap">
            <h3 style={{ marginTop: 0, fontSize: 15 }}>11-Role Default RBAC Matrix</h3>
            <table>
              <thead><tr><th>Role Key</th><th>Label</th><th>Privileged</th><th>Granted Permissions Count</th></tr></thead>
              <tbody>
                {data.roles.map((r) => (
                  <tr key={r.key}>
                    <td className="mono">{r.key}</td>
                    <td><strong>{r.label}</strong></td>
                    <td><span className={`badge ${r.privileged ? "warning" : "neutral"}`}>{r.privileged ? "Yes (Privileged)" : "Standard"}</span></td>
                    <td className="num">{ROLE_PERMISSION_MATRIX[r.key].length} / {data.permissions.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {approvalModal ? (
        <ReasonActionModal
          title={`${approvalModal.decision === "approve" ? "Co-Approve & Execute" : "Reject"} Request (${shortId(approvalModal.id)})`}
          confirmLabel={approvalModal.decision === "approve" ? "Co-Approve & Execute" : "Reject Request"}
          danger={approvalModal.decision === "reject"}
          requireReason={false}
          onClose={() => setApprovalModal(null)}
          onConfirm={confirmApprovalDecision}
        />
      ) : null}
    </>
  );
}

/* ============================================================================
 * 15) Immutable Audit Logs Explorer (Section O — Before/After Diff Viewer)
 * ========================================================================== */
export function AuditLogsPage() {
  const [moduleKey, setModuleKey] = useState("all");
  const [resultFilter, setResultFilter] = useState("all");
  const [logs, setLogs] = useState<Array<Record<string, unknown>>>([]);
  const [diffRow, setDiffRow] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      if (moduleKey !== "all") params.set("module_key", moduleKey);
      if (resultFilter !== "all") params.set("result", resultFilter);
      const res = await apiRequest<{ logs: Array<Record<string, unknown>> }>(`/api/audit?${params.toString()}`);
      setLogs(res.logs ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Audit logs could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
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
            <option value="walk_earn">Walk &amp; Earn</option>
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

      {loading ? (
        <div className="card" role="status">Loading audit logs…</div>
      ) : loadError ? (
        <div className="card" role="alert">
          <strong>Audit logs could not be loaded.</strong>
          <p className="kpi-meta">{loadError}</p>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>Retry</button>
        </div>
      ) : (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Timestamp</th><th>Administrator</th><th>Action</th><th>Module</th><th>Target</th><th>Result</th><th>Changes</th></tr></thead>
            <tbody>
              {logs.map((l) => (
                <tr key={String(l.id)}>
                  <td className="num">{formatDateTime(String(l.created_at))}</td>
                  <td>{String(l.admin_email)} <span className="kpi-meta">({String(l.admin_role)})</span></td>
                  <td className="mono">{String(l.action)}</td>
                  <td>{String(l.module_key)}</td>
                  <td className="mono">{shortId(String(l.target_id || "—"))}</td>
                  <td><span className={`badge ${badgeTone(String(l.result))}`}>{String(l.result)}</span></td>
                  <td>
                    <button type="button" className="btn btn-sm" onClick={() => setDiffRow(l)}>Inspect</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {diffRow ? (
        <div className="modal-backdrop" onClick={() => setDiffRow(null)}>
          <div className="modal-card" style={{ width: "min(680px, 100%)" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>Audit Record: {String(diffRow.action)}</h3>
              <button type="button" className="icon-btn" onClick={() => setDiffRow(null)}><X size={16} /></button>
            </div>
            <KeyValueCard
              data={{
                admin: `${diffRow.admin_email} (${diffRow.admin_role})`,
                target: `${diffRow.target_project ?? "system"} / ${diffRow.target_id ?? "—"}`,
                reason: diffRow.reason || diffRow.error_detail || "—",
                timestamp: diffRow.created_at,
              }}
            />
            <div className="grid-2">
              <KeyValueCard title="Previous Value" data={diffRow.previous_value as Record<string, unknown>} emptyMessage="No previous state captured." />
              <KeyValueCard title="New Value" data={diffRow.new_value as Record<string, unknown>} emptyMessage="No new state captured." />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/* ============================================================================
 * 16) Admin Profile & Passkey Session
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
        <KeyValueCard
          title="Signed-In Administrator"
          data={{
            full_name: identity.admin.full_name,
            email: identity.admin.email,
            role_key: identity.admin.role_key,
            auth_method: identity.cfAccess.authMethod,
            passkey_mfa_verified: identity.cfAccess.mfaVerified,
            country: identity.cfAccess.country ?? "—",
          }}
        />

        <div className="card">
          <div className="kpi-label" style={{ marginBottom: 10 }}>
            Effective Granted Permissions ({identity.effectivePermissions.length})
          </div>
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
