import React, { useEffect, useState } from "react";
import type { AdminIdentity, AdminModuleKey, PermissionKey } from "@medlive/admin-shared";
import {
  Activity,
  BarChart3,
  Bell,
  Bot,
  ChevronRight,
  Cpu,
  FileHeart,
  Footprints,
  HeadphonesIcon,
  LayoutDashboard,
  Lock,
  LogOut,
  type LucideIcon,
  Megaphone,
  Menu,
  PhoneCall,
  Search,
  ServerCog,
  ShieldCheck,
  Sliders,
  Stethoscope,
  UserCheck,
  Users,
  Wallet,
  X,
} from "lucide-react";
import {
  DEV_SWITCHER_ENABLED,
  apiRequest,
  badgeTone,
  getDevAdminEmail,
  setDevAdminEmail,
  shortId,
} from "../api/client";

export interface NavItemDef {
  key: AdminModuleKey;
  label: string;
  group: "Overview" | "Operations" | "Clinical & AI" | "Governance & System";
  requiredPermission?: PermissionKey;
  icon: LucideIcon;
}

export const ADMIN_NAV_ITEMS: NavItemDef[] = [
  { key: "overview", label: "Overview", group: "Overview", requiredPermission: "overview.view", icon: LayoutDashboard },
  { key: "patients", label: "Patient Management", group: "Operations", requiredPermission: "patients.view", icon: Users },
  { key: "doctors", label: "Doctor Management", group: "Operations", requiredPermission: "doctors.view", icon: Stethoscope },
  { key: "consultations", label: "Consultations & Calls", group: "Operations", requiredPermission: "consultations.view", icon: PhoneCall },
  { key: "finance", label: "Finance & Wallets", group: "Operations", requiredPermission: "finance.view", icon: Wallet },
  { key: "walk_earn", label: "Walk & Earn", group: "Operations", requiredPermission: "walk.view", icon: Footprints },
  { key: "medical_records", label: "Medical Records & Rx", group: "Clinical & AI", requiredPermission: "records.view_restricted", icon: FileHeart },
  { key: "carecore_ai", label: "CareCore AI", group: "Clinical & AI", requiredPermission: "ai.view", icon: Bot },
  { key: "communication", label: "Communication & Moderation", group: "Clinical & AI", requiredPermission: "comms.view", icon: Megaphone },
  { key: "support", label: "Support Centre", group: "Clinical & AI", requiredPermission: "support.view", icon: HeadphonesIcon },
  { key: "analytics", label: "Analytics & Reports", group: "Governance & System", requiredPermission: "analytics.view", icon: BarChart3 },
  { key: "app_config", label: "App Configuration", group: "Governance & System", requiredPermission: "config.view", icon: Sliders },
  { key: "infrastructure", label: "Infrastructure & Health", group: "Governance & System", requiredPermission: "infra.view", icon: ServerCog },
  { key: "security", label: "Security & Team", group: "Governance & System", requiredPermission: "security.approvals_review", icon: ShieldCheck },
  { key: "audit", label: "Audit Logs", group: "Governance & System", requiredPermission: "audit.view", icon: Activity },
  { key: "profile", label: "Admin Profile", group: "Governance & System", icon: UserCheck },
];

interface SearchResults {
  patients: Array<{ id: string; full_name?: string; phone?: string; locality?: string }>;
  doctors: Array<{ id: string; full_name?: string; verification_status?: string; registration_number?: string }>;
  consultations: Array<{ id: string; specialty?: string; status?: string; request_type?: string }>;
  transactions: Array<{ id: string; patient_id?: string; description?: string; amount_paise?: number }>;
  tickets: Array<{ id: string; subject?: string; category?: string; status?: string }>;
}

interface AdminShellProps {
  identity: AdminIdentity;
  activeModule: AdminModuleKey;
  onSelectModule: (m: AdminModuleKey) => void;
  onOpenPatient: (id: string) => void;
  onOpenDoctor: (id: string) => void;
  onOpenConsultation: (id: string) => void;
  onRefreshIdentity: () => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export function AdminShell({
  identity,
  activeModule,
  onSelectModule,
  onOpenPatient,
  onOpenDoctor,
  onOpenConsultation,
  onRefreshIdentity,
  onLogout,
  children,
}: AdminShellProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const clean = searchTerm.trim();
    if (clean.length < 2) {
      setSearchResults(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await apiRequest<SearchResults>(`/api/search?q=${encodeURIComponent(clean)}`);
        setSearchResults(res);
      } catch {
        setSearchResults(null);
      } finally {
        setSearching(false);
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  const canAccess = (item: NavItemDef): boolean => {
    if (!item.requiredPermission) return true;
    if (item.key === "security") {
      return (
        identity.effectivePermissions.includes("security.approvals_review") ||
        identity.effectivePermissions.includes("security.team_manage")
      );
    }
    return identity.effectivePermissions.includes(item.requiredPermission);
  };

  const groups: Array<NavItemDef["group"]> = ["Overview", "Operations", "Clinical & AI", "Governance & System"];

  return (
    <div className="admin-layout">
      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <h1 className="sidebar-brand-title">MEDLIVE ADMIN</h1>
            <button
              type="button"
              className="mobile-menu-btn"
              onClick={() => setSidebarOpen(false)}
              style={{ background: "transparent", border: "none", color: "#fff", cursor: "pointer" }}
            >
              <X size={18} />
            </button>
          </div>
          <div className="sidebar-brand-sub">
            <Cpu size={12} />
            <span>Private workspace</span>
          </div>
        </div>

        <nav className="sidebar-nav">
          {groups.map((grp) => (
            <React.Fragment key={grp}>
              <div className="sidebar-group-label">{grp}</div>
              {ADMIN_NAV_ITEMS.filter((i) => i.group === grp).map((item) => {
                const Icon = item.icon;
                const allowed = canAccess(item);
                const isActive = activeModule === item.key;
                const showPending = item.key === "security" && identity.pendingApprovalsCount > 0;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`nav-item ${isActive ? "active" : ""} ${!allowed ? "locked" : ""}`}
                    disabled={!allowed}
                    title={allowed ? item.label : `Requires permission: ${item.requiredPermission}`}
                    onClick={() => {
                      onSelectModule(item.key);
                      setSidebarOpen(false);
                    }}
                  >
                    <Icon size={16} />
                    <span>{item.label}</span>
                    {!allowed ? <Lock size={12} style={{ marginLeft: "auto" }} /> : null}
                    {allowed && showPending ? (
                      <span className="nav-badge num">{identity.pendingApprovalsCount}</span>
                    ) : null}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
        </nav>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn mobile-menu-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={17} />
            </button>
            <div className="search-box">
              <Search size={15} className="search-icon" />
              <input
                className="search-input"
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Global search across patient, doctor, consultation, transaction IDs..."
              />
              {searchTerm.trim().length >= 2 && (searchResults || searching) ? (
                <div className="search-results-popover">
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
                    <span className="kpi-label">{searching ? "Searching Medlive Supabase projects..." : "Global Search Results"}</span>
                    <button type="button" className="btn btn-sm" onClick={() => setSearchTerm("")}>
                      Close
                    </button>
                  </div>
                  {searchResults ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {searchResults.patients.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className="btn"
                          style={{ justifyContent: "space-between", width: "100%" }}
                          onClick={() => {
                            onOpenPatient(p.id);
                            setSearchTerm("");
                          }}
                        >
                          <span>Patient: {p.full_name || shortId(p.id)} ({p.phone || p.locality || "No phone"})</span>
                          <ChevronRight size={14} />
                        </button>
                      ))}
                      {searchResults.doctors.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          className="btn"
                          style={{ justifyContent: "space-between", width: "100%" }}
                          onClick={() => {
                            onOpenDoctor(d.id);
                            setSearchTerm("");
                          }}
                        >
                          <span>Dr. {d.full_name || shortId(d.id)} • Reg {d.registration_number || "N/A"}</span>
                          <span className={`badge ${badgeTone(d.verification_status)}`}>{d.verification_status}</span>
                        </button>
                      ))}
                      {searchResults.consultations.map((cs) => (
                        <button
                          key={cs.id}
                          type="button"
                          className="btn"
                          style={{ justifyContent: "space-between", width: "100%" }}
                          onClick={() => {
                            onOpenConsultation(cs.id);
                            setSearchTerm("");
                          }}
                        >
                          <span>Consultation: {cs.specialty || cs.request_type || shortId(cs.id)}</span>
                          <span className={`badge ${badgeTone(cs.status)}`}>{cs.status}</span>
                        </button>
                      ))}
                      {searchResults.transactions.map((tx) => (
                        <button
                          key={tx.id}
                          type="button"
                          className="btn"
                          style={{ justifyContent: "space-between", width: "100%" }}
                          onClick={() => {
                            onSelectModule("finance");
                            setSearchTerm("");
                          }}
                        >
                          <span>Wallet Tx: {tx.description || shortId(tx.id)}</span>
                          <ChevronRight size={14} />
                        </button>
                      ))}
                      {searchResults.tickets.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          className="btn"
                          style={{ justifyContent: "space-between", width: "100%" }}
                          onClick={() => {
                            onSelectModule("support");
                            setSearchTerm("");
                          }}
                        >
                          <span>Ticket: {t.subject || shortId(t.id)}</span>
                          <span className={`badge ${badgeTone(t.status)}`}>{t.status}</span>
                        </button>
                      ))}
                      {searchResults.patients.length === 0 &&
                      searchResults.doctors.length === 0 &&
                      searchResults.consultations.length === 0 &&
                      searchResults.transactions.length === 0 &&
                      searchResults.tickets.length === 0 ? (
                        <div className="kpi-meta">No matching records found across Medlive platforms.</div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className="topbar-right">
            {DEV_SWITCHER_ENABLED ? (
              <select
                className="select"
                value={getDevAdminEmail()}
                onChange={(e) => {
                  setDevAdminEmail(e.target.value);
                  onRefreshIdentity();
                }}
                title="Local development identity header (disabled in production)"
              >
                <option value="owner@medlive.in">Dev: owner@medlive.in</option>
                <option value="support@medlive.in">Dev: support@medlive.in</option>
                <option value="finance@medlive.in">Dev: finance@medlive.in</option>
                <option value="security@medlive.in">Dev: security@medlive.in</option>
              </select>
            ) : null}

            <button
              type="button"
              className="icon-btn"
              onClick={() => onSelectModule("security")}
              title="Two-person approvals notification centre"
            >
              <Bell size={15} />
              <span className="num">{identity.pendingApprovalsCount}</span>
            </button>

            <button type="button" className="icon-btn" onClick={onLogout} title="Sign out of Medlive Admin" aria-label="Sign out">
              <LogOut size={15} />
            </button>
            <button type="button" className="admin-pill" onClick={() => onSelectModule("profile")}>
              <span className="admin-avatar">
                {(identity.admin.full_name || identity.admin.email).slice(0, 1).toUpperCase()}
              </span>
              <span style={{ textAlign: "left" }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text-primary)" }}>
                  {identity.admin.full_name}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {identity.admin.role_key} • {identity.cfAccess.authMethod === "email_password" ? "Email + Password" : "Local Session"}
                </div>
              </span>
            </button>
          </div>
        </header>

        <main className="content-wrap">{children}</main>
      </div>
    </div>
  );
}
