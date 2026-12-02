import React, { useEffect, useState } from "react";
import type { AdminIdentity, AdminModuleKey } from "@medlive/admin-shared";
import { ShieldAlert } from "lucide-react";
import { apiRequest } from "./api/client";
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
  const [loading, setLoading] = useState(true);
  const [activeModule, setActiveModule] = useState<AdminModuleKey>("overview");

  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string | null>(null);
  const [selectedConsultationId, setSelectedConsultationId] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadIdentity = async () => {
    setLoading(true);
    setAuthError(null);
    try {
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
      setAuthError(err instanceof Error ? err.message : "Cloudflare Access verification failed.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadIdentity();
  }, []);

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
          <h2 style={{ marginTop: 0 }}>MEDLIVE ADMIN</h2>
          <p className="kpi-meta">Verifying Cloudflare Access passkey assertion &amp; role permissions...</p>
        </div>
      </div>
    );
  }

  if (!identity) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
        <div className="card" style={{ maxWidth: 480 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <ShieldAlert size={22} color="#991b1b" />
            <h2 style={{ margin: 0, fontSize: 18 }}>Access Restricted — Medlive Admin</h2>
          </div>
          <p className="kpi-meta" style={{ lineHeight: 1.5 }}>
            {authError || "Only invited Medlive team members authenticated via Cloudflare Access passkeys may enter."}
          </p>
          <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} onClick={loadIdentity}>
            Retry Verification
          </button>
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
      onOpenConsultation={setSelectedConsultationId}
      onRefreshIdentity={loadIdentity}
    >
      {activeModule === "overview" && <OverviewPage key={refreshTick} onOpenConsultation={setSelectedConsultationId} onSelectModule={setActiveModule} />}
      {activeModule === "patients" && <PatientsPage key={refreshTick} identity={identity} onOpenPatient={setSelectedPatientId} />}
      {activeModule === "doctors" && <DoctorsPage key={refreshTick} onOpenDoctor={setSelectedDoctorId} />}
      {activeModule === "consultations" && <ConsultationsPage key={refreshTick} onOpenConsultation={setSelectedConsultationId} />}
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
          identity={identity}
          onClose={() => setSelectedConsultationId(null)}
          onUpdated={() => setRefreshTick((n) => n + 1)}
        />
      ) : null}
    </AdminShell>
  );
}
