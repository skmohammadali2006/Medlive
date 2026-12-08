import React, { useEffect, useState } from "react";
import type { AdminIdentity, AdminModuleKey } from "@medlive/admin-shared";
import { ShieldAlert } from "lucide-react";
import { ApiError, apiRequest, captureAuthRedirect, getAccessToken, setPasswordForInvite, signInWithPassword, signOut } from "./api/client";
import { ADMIN_NAV_ITEMS, AdminShell } from "./components/AdminShell";
import {
  ConsultationDetailDrawer,
  DoctorDetailDrawer,
  PatientDetailDrawer,
} from "./components/DetailDrawers";
import {
  ConsultationsPage,
  DoctorsPage,
  FinancePage,
  OverviewPage,
  PatientsPage,
} from "./pages/CoreOperationsPages";
import {
  AnalyticsPage,
  AppConfigPage,
  AuditLogsPage,
  CareCoreAiPage,
  CommunicationsPage,
  InfrastructurePage,
  MedicalRecordsPage,
  ProfilePage,
  SecurityPage,
  SupportPage,
  WalkEarnPage,
} from "./pages/GovernanceAndPlatformPages";

export default function App() {
  const [identity, setIdentity] = useState<AdminIdentity | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [invitationPending, setInvitationPending] = useState(false);
  const [inviteTokenInput, setInviteTokenInput] = useState("");
  const [invitePassword, setInvitePassword] = useState("");
  const [confirmInvitePassword, setConfirmInvitePassword] = useState("");
  const [email, setEmail] = useState("connect@skmohammadali.in");
  const [password, setPassword] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activeModule, setActiveModule] = useState<AdminModuleKey>("overview");

  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string | null>(null);
  const [selectedConsultationId, setSelectedConsultationId] = useState<string | null>(null);
  const [selectedConsultationTab, setSelectedConsultationTab] = useState<"Request" | "Transcript & Summary">("Request");
  const [refreshTick, setRefreshTick] = useState(0);

  const loadIdentity = async () => {
    setLoading(true);
    setAuthError(null);
    setInvitationPending(false);
    try {
      const token = await getAccessToken();
      if (!token) { setIdentity(null); setLoading(false); return; }
      const me = await apiRequest<AdminIdentity>("/api/me");
      setIdentity(me);
      const currentNav = ADMIN_NAV_ITEMS.find((i) => i.key === activeModule);
      if (currentNav?.requiredPermission && !me.effectivePermissions.includes(currentNav.requiredPermission)) {
        const fallback = ADMIN_NAV_ITEMS.find(
          (i) => !i.requiredPermission || me.effectivePermissions.includes(i.requiredPermission),
        );
        if (fallback) setActiveModule(fallback.key);
      }
    } catch (err) {
      setIdentity(null);
      setInvitationPending(err instanceof ApiError && err.invitationPending);
      setAuthError(err instanceof Error ? err.message : "Unable to verify your Medlive admin session.");
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setAuthError(null);
    try {
      await signInWithPassword(email, password);
      setPassword("");
      await loadIdentity();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Login failed. Check your email and password.");
    } finally { setLoggingIn(false); }
  };

  const handleLogout = async () => {
    await signOut();
    setIdentity(null);
    setAuthError(null);
  };

  const acceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (invitePassword.length < 12) {
      setAuthError("Create a password with at least 12 characters.");
      return;
    }
    if (invitePassword !== confirmInvitePassword) {
      setAuthError("The password and confirmation do not match.");
      return;
    }
    if (!inviteTokenInput.trim()) {
      setAuthError("The one-time invitation token is missing. Open the original invitation link.");
      return;
    }
    try {
      await setPasswordForInvite(invitePassword);
      await apiRequest("/api/security/invitations/accept", {
        method: "POST",
        body: JSON.stringify({ token: inviteTokenInput.trim() }),
      });
      setInviteTokenInput("");
      setInvitePassword("");
      setConfirmInvitePassword("");
      window.history.replaceState({}, document.title, window.location.pathname);
      await loadIdentity();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Failed to activate your administrator account.");
    }
  };

  useEffect(() => {
    const invitationToken = captureAuthRedirect();
    if (invitationToken) setInviteTokenInput(invitationToken);
    void loadIdentity();
  }, []);

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
          <h2 style={{ marginTop: 0 }}>MEDLIVE ADMIN</h2>
          <p className="kpi-meta">Checking your Medlive administrator session...</p>
        </div>
      </div>
    );
  }

  if (!identity) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div className="card" style={{ maxWidth: 480, width: "100%" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <ShieldAlert size={22} color="#1976d2" />
            <h2 style={{ margin: 0, fontSize: 18 }}>
              {invitationPending ? "Accept Medlive Admin Invitation" : "MEDLIVE ADMIN SIGN IN"}
            </h2>
          </div>
          <p className="kpi-meta" style={{ lineHeight: 1.5 }}>
            {authError || "Sign in with your Medlive administrator email and password."}
          </p>
          {invitationPending ? (
            <form onSubmit={acceptInvite} style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
              <p className="kpi-meta">Your invitation has verified your email. Create your own Medlive password, then complete biometric verification through Cloudflare Access.</p>
              <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 600 }}>
                Create password
                <input className="input" type="password" autoComplete="new-password" minLength={12}
                  value={invitePassword} onChange={(e) => setInvitePassword(e.target.value)} required />
              </label>
              <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 600 }}>
                Confirm password
                <input className="input" type="password" autoComplete="new-password" minLength={12}
                  value={confirmInvitePassword} onChange={(e) => setConfirmInvitePassword(e.target.value)} required />
              </label>
              {inviteTokenInput ? null : (
                <input className="input mono" placeholder="One-time invitation token..."
                  value={inviteTokenInput} onChange={(e) => setInviteTokenInput(e.target.value)} required />
              )}
              <button type="submit" className="btn btn-primary">Set Password &amp; Activate Account</button>
            </form>
          ) : (
            <form onSubmit={handleLogin} style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 18 }}>
              <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 600 }}>
                Email address
                <input className="input" type="email" autoComplete="username" value={email}
                  onChange={(e) => setEmail(e.target.value)} required />
              </label>
              <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 600 }}>
                Password
                <input className="input" type="password" autoComplete="current-password" value={password}
                  onChange={(e) => setPassword(e.target.value)} required />
              </label>
              <button type="submit" className="btn btn-primary" disabled={loggingIn}>
                {loggingIn ? "Signing in..." : "Sign in"}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <AdminShell
      identity={identity}
      activeModule={activeModule}
      onSelectModule={setActiveModule}
      onOpenPatient={setSelectedPatientId}
      onOpenDoctor={setSelectedDoctorId}
      onOpenConsultation={(id) => {
        setSelectedConsultationTab("Request");
        setSelectedConsultationId(id);
      }}
      onRefreshIdentity={loadIdentity}
      onLogout={handleLogout}
    >
      {activeModule === "overview" && (
        <OverviewPage
          key={refreshTick}
          onOpenConsultation={(id) => {
            setSelectedConsultationTab("Request");
            setSelectedConsultationId(id);
          }}
          onSelectModule={setActiveModule}
        />
      )}
      {activeModule === "patients" && <PatientsPage key={refreshTick} identity={identity} onOpenPatient={setSelectedPatientId} />}
      {activeModule === "doctors" && <DoctorsPage key={refreshTick} onOpenDoctor={setSelectedDoctorId} />}
      {activeModule === "consultations" && (
        <ConsultationsPage
          key={refreshTick}
          onOpenConsultation={(id, tabName) => {
            setSelectedConsultationTab(tabName === "Transcript & Summary" ? "Transcript & Summary" : "Request");
            setSelectedConsultationId(id);
          }}
        />
      )}
      {activeModule === "finance" && <FinancePage key={refreshTick} identity={identity} />}
      {activeModule === "walk_earn" && <WalkEarnPage key={refreshTick} identity={identity} />}
      {activeModule === "medical_records" && <MedicalRecordsPage key={refreshTick} />}
      {activeModule === "carecore_ai" && <CareCoreAiPage key={refreshTick} identity={identity} />}
      {activeModule === "communication" && <CommunicationsPage key={refreshTick} identity={identity} />}
      {activeModule === "support" && <SupportPage key={refreshTick} identity={identity} />}
      {activeModule === "analytics" && <AnalyticsPage key={refreshTick} identity={identity} />}
      {activeModule === "app_config" && <AppConfigPage key={refreshTick} identity={identity} />}
      {activeModule === "infrastructure" && <InfrastructurePage key={refreshTick} />}
      {activeModule === "security" && <SecurityPage key={refreshTick} identity={identity} onIdentityRefresh={loadIdentity} />}
      {activeModule === "audit" && <AuditLogsPage key={refreshTick} />}
      {activeModule === "profile" && <ProfilePage identity={identity} />}

      {selectedPatientId ? (
        <PatientDetailDrawer
          patientId={selectedPatientId}
          identity={identity}
          onClose={() => setSelectedPatientId(null)}
          onUpdated={() => setRefreshTick((n) => n + 1)}
        />
      ) : null}

      {selectedDoctorId ? (
        <DoctorDetailDrawer
          doctorId={selectedDoctorId}
          identity={identity}
          onClose={() => setSelectedDoctorId(null)}
          onUpdated={() => setRefreshTick((n) => n + 1)}
        />
      ) : null}

      {selectedConsultationId ? (
        <ConsultationDetailDrawer
          consultationId={selectedConsultationId}
          initialTab={selectedConsultationTab}
          identity={identity}
          onClose={() => setSelectedConsultationId(null)}
          onUpdated={() => setRefreshTick((n) => n + 1)}
        />
      ) : null}
    </AdminShell>
  );
}
