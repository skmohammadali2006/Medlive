//! Pure-Rust clinical design tokens, Practo-inspired color system, symptom triage catalog,
//! and generated stylesheet for Medlive and Medlive Care.

use crate::icons::ClinicalIcon;

/// Semantic clinical color palette rendered in both light and dark modes.
pub struct ClinicalPalette {
    pub accent: &'static str,
    pub accent_hover: &'static str,
    pub accent_muted: &'static str,
    pub on_accent: &'static str,
    pub clinical_indigo: &'static str,
    pub clinical_indigo_deep: &'static str,
    pub clinical_cyan: &'static str,
    pub text_primary: &'static str,
    pub text_secondary: &'static str,
    pub text_tertiary: &'static str,
    pub text_disabled: &'static str,
    pub background_body: &'static str,
    pub background_surface: &'static str,
    pub background_card: &'static str,
    pub background_muted: &'static str,
    pub border: &'static str,
    pub border_emphasized: &'static str,
    pub success: &'static str,
    pub success_muted: &'static str,
    pub warning: &'static str,
    pub warning_muted: &'static str,
    pub error: &'static str,
    pub error_muted: &'static str,
    pub info: &'static str,
    pub info_muted: &'static str,
    pub shadow_low: &'static str,
    pub shadow_medium: &'static str,
    pub shadow_high: &'static str,
}

pub const LIGHT_PALETTE: ClinicalPalette = ClinicalPalette {
    accent: "#1976D2",
    accent_hover: "#125CA8",
    accent_muted: "#EAF3FF",
    on_accent: "#FFFFFF",
    clinical_indigo: "#28328C",
    clinical_indigo_deep: "#1B2369",
    clinical_cyan: "#14BEF0",
    text_primary: "#0F172A",
    text_secondary: "#475569",
    text_tertiary: "#64748B",
    text_disabled: "#94A3B8",
    background_body: "#F4F7FB",
    background_surface: "#FFFFFF",
    background_card: "#FFFFFF",
    background_muted: "#EFF4FA",
    border: "#DFE7F1",
    border_emphasized: "#BDCBDE",
    success: "#0F8A4B",
    success_muted: "#E8F7EE",
    warning: "#B45309",
    warning_muted: "#FEF5E7",
    error: "#D92D20",
    error_muted: "#FFF0EF",
    info: "#1976D2",
    info_muted: "#EAF3FF",
    shadow_low: "0 1px 3px rgba(15, 23, 42, 0.06)",
    shadow_medium: "0 10px 28px rgba(40, 50, 140, 0.08)",
    shadow_high: "0 18px 44px rgba(15, 23, 42, 0.14)",
};

pub const DARK_PALETTE: ClinicalPalette = ClinicalPalette {
    accent: "#4CA3FF",
    accent_hover: "#73B8FF",
    accent_muted: "#142B47",
    on_accent: "#071423",
    clinical_indigo: "#202A70",
    clinical_indigo_deep: "#131948",
    clinical_cyan: "#29C5F6",
    text_primary: "#E5EAF2",
    text_secondary: "#B3BDCC",
    text_tertiary: "#8E99AA",
    text_disabled: "#687385",
    background_body: "#0F1218",
    background_surface: "#181C24",
    background_card: "#1B2029",
    background_muted: "#222834",
    border: "#2D3544",
    border_emphasized: "#444F64",
    success: "#4CC38A",
    success_muted: "#142E22",
    warning: "#F5B85C",
    warning_muted: "#332512",
    error: "#F96255",
    error_muted: "#381819",
    info: "#4CA3FF",
    info_muted: "#142B47",
    shadow_low: "0 1px 3px rgba(0, 0, 0, 0.25)",
    shadow_medium: "0 10px 28px rgba(0, 0, 0, 0.34)",
    shadow_high: "0 18px 44px rgba(0, 0, 0, 0.45)",
};

pub mod color {
    pub const ACCENT: &str = "#1976D2";
    pub const CLINICAL_INDIGO: &str = "#28328C";
    pub const CLINICAL_CYAN: &str = "#14BEF0";
    pub const TEXT_PRIMARY: &str = "#0F172A";
    pub const TEXT_SECONDARY: &str = "#475569";
    pub const SURFACE: &str = "#FFFFFF";
    pub const BODY: &str = "#F4F7FB";
    pub const SUCCESS: &str = "#0F8A4B";
    pub const WARNING: &str = "#B45309";
    pub const ERROR: &str = "#D92D20";
}

pub mod spacing {
    pub const BASE_PX: u8 = 4;
    pub const XS: u8 = 4;
    pub const SM: u8 = 8;
    pub const MD: u8 = 16;
    pub const LG: u8 = 24;
    pub const XL: u8 = 32;
}

pub mod radius {
    pub const INNER_PX: u8 = 6;
    pub const ELEMENT_PX: u8 = 10;
    pub const CONTAINER_PX: u8 = 14;
    pub const CARD_PX: u8 = 18;
    pub const PAGE_PX: u8 = 24;
}

pub mod motion {
    pub const INSTANT_MS: u16 = 0;
    pub const FAST_MS: u16 = 140;
    pub const NORMAL_MS: u16 = 220;
    pub const SLOW_MS: u16 = 320;
    pub const PAGE_ENTER_MS: u16 = 260;
}

pub mod status {
    pub const ONLINE: &str = "online";
    pub const BUSY: &str = "busy";
    pub const OFFLINE: &str = "offline";
    pub const PENDING: &str = "pending";
    pub const FAILED: &str = "failed";
}

/// Symptom / specialty quick-triage item inspired by Practo's concern tiles,
/// routed directly to Medlive's automatic nearest-doctor call matching.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct ClinicalConcern {
    pub id: &'static str,
    pub label: &'static str,
    pub specialty: &'static str,
    pub tint_bg: &'static str,
    pub tint_fg: &'static str,
    pub keywords: &'static [&'static str],
    pub icon: ClinicalIcon,
}

pub const CLINICAL_CONCERNS: &[ClinicalConcern] = &[
    ClinicalConcern {
        id: "fever",
        label: "Fever & Flu",
        specialty: "General Medicine",
        tint_bg: "#FFF1F2",
        tint_fg: "#E11D48",
        keywords: &["fever", "temp", "flu", "chills", "body ache", "viral", "weakness"],
        icon: ClinicalIcon::Fever,
    },
    ClinicalConcern {
        id: "cough",
        label: "Cold & Cough",
        specialty: "General Medicine",
        tint_bg: "#EFF6FF",
        tint_fg: "#1D4ED8",
        keywords: &["cold", "cough", "sore throat", "throat", "breathing", "sinus", "allergy"],
        icon: ClinicalIcon::Cough,
    },
    ClinicalConcern {
        id: "skin",
        label: "Skin & Hair",
        specialty: "Dermatology",
        tint_bg: "#FDF2F8",
        tint_fg: "#BE185D",
        keywords: &["skin", "rash", "acne", "itch", "hair", "allergy", "dermatology"],
        icon: ClinicalIcon::Skin,
    },
    ClinicalConcern {
        id: "stomach",
        label: "Stomach Care",
        specialty: "Gastroenterology",
        tint_bg: "#FEF3C7",
        tint_fg: "#B45309",
        keywords: &["stomach", "acidity", "gas", "pain", "nausea", "vomit", "digestion"],
        icon: ClinicalIcon::Stomach,
    },
    ClinicalConcern {
        id: "child",
        label: "Child Care",
        specialty: "Pediatrics",
        tint_bg: "#ECFDF5",
        tint_fg: "#047857",
        keywords: &["child", "baby", "kid", "pediatric", "infant", "vaccination"],
        icon: ClinicalIcon::ChildCare,
    },
    ClinicalConcern {
        id: "heart",
        label: "BP & Heart",
        specialty: "Cardiology",
        tint_bg: "#FFE4E6",
        tint_fg: "#BE123C",
        keywords: &["bp", "blood pressure", "heart", "pulse", "chest", "hypertension"],
        icon: ClinicalIcon::HeartBp,
    },
    ClinicalConcern {
        id: "mental",
        label: "Stress & Sleep",
        specialty: "Psychiatry",
        tint_bg: "#F3E8FF",
        tint_fg: "#7E22CE",
        keywords: &["stress", "anxiety", "sleep", "insomnia", "mental", "mood"],
        icon: ClinicalIcon::MentalCare,
    },
    ClinicalConcern {
        id: "pain",
        label: "Headache & Pain",
        specialty: "Neurology",
        tint_bg: "#E0F2FE",
        tint_fg: "#0369A1",
        keywords: &["headache", "migraine", "pain", "dizziness", "back pain", "joint"],
        icon: ClinicalIcon::Pain,
    },
];

/// Matches clinical concern tiles in pure Rust based on symptom or specialty keywords.
pub fn filter_concerns(query: &str) -> Vec<&'static ClinicalConcern> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return CLINICAL_CONCERNS.iter().collect();
    }
    CLINICAL_CONCERNS
        .iter()
        .filter(|item| {
            item.label.to_ascii_lowercase().contains(&q)
                || item.specialty.to_ascii_lowercase().contains(&q)
                || item.keywords.iter().any(|kw| kw.contains(q.as_str()) || q.contains(kw))
        })
        .collect()
}

/// Maps free-text symptom notes to a best-fit clinical specialty in pure Rust.
pub fn infer_specialty_for_query(query: &str) -> Option<&'static str> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return None;
    }
    CLINICAL_CONCERNS
        .iter()
        .find(|item| {
            item.label.to_ascii_lowercase().contains(&q)
                || item.specialty.to_ascii_lowercase().contains(&q)
                || item.keywords.iter().any(|kw| q.contains(kw))
        })
        .map(|item| item.specialty)
}

fn palette_vars(p: &ClinicalPalette) -> String {
    format!(
        "  --color-accent: {accent};
  --color-accent-hover: {accent_hover};
  --color-accent-muted: {accent_muted};
  --color-on-accent: {on_accent};
  --color-clinical-indigo: {clinical_indigo};
  --color-clinical-indigo-deep: {clinical_indigo_deep};
  --color-clinical-cyan: {clinical_cyan};
  --color-text-primary: {text_primary};
  --color-text-secondary: {text_secondary};
  --color-text-tertiary: {text_tertiary};
  --color-text-disabled: {text_disabled};
  --color-background-body: {background_body};
  --color-background-surface: {background_surface};
  --color-background-card: {background_card};
  --color-background-muted: {background_muted};
  --color-border: {border};
  --color-border-emphasized: {border_emphasized};
  --color-success: {success};
  --color-success-muted: {success_muted};
  --color-warning: {warning};
  --color-warning-muted: {warning_muted};
  --color-error: {error};
  --color-error-muted: {error_muted};
  --color-info: {info};
  --color-info-muted: {info_muted};
  --shadow-low: {shadow_low};
  --shadow-medium: {shadow_medium};
  --shadow-high: {shadow_high};",
        accent = p.accent,
        accent_hover = p.accent_hover,
        accent_muted = p.accent_muted,
        on_accent = p.on_accent,
        clinical_indigo = p.clinical_indigo,
        clinical_indigo_deep = p.clinical_indigo_deep,
        clinical_cyan = p.clinical_cyan,
        text_primary = p.text_primary,
        text_secondary = p.text_secondary,
        text_tertiary = p.text_tertiary,
        text_disabled = p.text_disabled,
        background_body = p.background_body,
        background_surface = p.background_surface,
        background_card = p.background_card,
        background_muted = p.background_muted,
        border = p.border,
        border_emphasized = p.border_emphasized,
        success = p.success,
        success_muted = p.success_muted,
        warning = p.warning,
        warning_muted = p.warning_muted,
        error = p.error,
        error_muted = p.error_muted,
        info = p.info,
        info_muted = p.info_muted,
        shadow_low = p.shadow_low,
        shadow_medium = p.shadow_medium,
        shadow_high = p.shadow_high,
    )
}

/// Generates the full clinical UI stylesheet directly in Rust from `LIGHT_PALETTE`,
/// `DARK_PALETTE`, and semantic spacing/radius/motion constants.
pub fn clinical_stylesheet() -> String {
    let light_vars = palette_vars(&LIGHT_PALETTE);
    let dark_vars = palette_vars(&DARK_PALETTE);

    format!(
        r#"/* Medlive Clinical Design System — generated directly in Rust */
:root {{
  color-scheme: light;
{light_vars}
  --spacing-1: {sp_xs}px;
  --spacing-2: {sp_sm}px;
  --spacing-3: 12px;
  --spacing-4: {sp_md}px;
  --spacing-5: 20px;
  --spacing-6: {sp_lg}px;
  --spacing-8: {sp_xl}px;
  --spacing-10: 40px;
  --spacing-12: 48px;
  --radius-inner: {r_inner}px;
  --radius-element: {r_elem}px;
  --radius-container: {r_cont}px;
  --radius-card: {r_card}px;
  --radius-page: {r_page}px;
  --radius-full: 999px;
  --font-family-body: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --text-xs: 12px;
  --text-sm: 14px;
  --text-base: 15px;
  --text-lg: 17px;
  --text-xl: 21px;
  --text-2xl: 26px;
  --text-3xl: 32px;
  --duration-fast: {m_fast}ms;
  --duration-medium: {m_norm}ms;
  --ease-standard: cubic-bezier(.2, .8, .2, 1);
}}

@media (prefers-color-scheme: dark) {{
  :root {{
    color-scheme: dark;
{dark_vars}
  }}
}}

* {{ box-sizing: border-box; -webkit-tap-highlight-color: transparent; }}
html {{ min-width: 320px; background: var(--color-background-body); }}
body {{
  margin: 0;
  color: var(--color-text-primary);
  background: var(--color-background-body);
  font-family: var(--font-family-body);
  font-size: var(--text-base);
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}}
button, input, textarea, select {{ font: inherit; }}
button {{ color: inherit; }}
button:focus-visible, a:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible {{
  outline: 3px solid color-mix(in srgb, var(--color-accent) 48%, transparent);
  outline-offset: 2px;
}}
button:disabled {{ cursor: not-allowed; opacity: .55; }}
.ml-svg-icon {{ display: inline-block; flex-shrink: 0; vertical-align: middle; }}

/* App Shell */
.ml-app, .ml-care-app {{
  width: 100%;
  min-height: 100vh;
  max-width: 680px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  padding-bottom: calc(92px + env(safe-area-inset-bottom, 0px));
  background: var(--color-background-body);
}}
.ml-main, .ml-care-main {{
  width: 100%;
  flex: 1 0 auto;
  padding: 16px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  animation: mlEnter {m_enter}ms var(--ease-standard) both;
}}
@keyframes mlEnter {{
  from {{ opacity: 0; transform: translateY(6px); }}
  to {{ opacity: 1; transform: translateY(0); }}
}}

/* Sticky Top Clinical Bar */
.ml-topbar, .ml-care-topbar {{
  position: sticky;
  top: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 62px;
  padding: calc(10px + env(safe-area-inset-top, 0px)) 16px 10px;
  background: color-mix(in srgb, var(--color-background-surface) 94%, transparent);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--color-border);
}}
.ml-brand {{
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}}
.ml-brand-logo {{
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  border-radius: 10px;
  object-fit: cover;
  background: #FFFFFF;
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
}}
.ml-brand-stack {{
  display: flex;
  flex-direction: column;
  min-width: 0;
}}
.ml-brand-name {{
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.15;
  color: var(--color-text-primary);
}}
.ml-brand-sub {{
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.ml-topbar-actions {{
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}}
.ml-sos-chip {{
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 34px;
  padding: 0 11px;
  border-radius: var(--radius-full);
  background: var(--color-error-muted);
  color: var(--color-error);
  border: 1px solid color-mix(in srgb, var(--color-error) 28%, transparent);
  font-size: 12px;
  font-weight: 800;
  text-decoration: none;
  cursor: pointer;
}}
.ml-avatar {{
  width: 38px;
  height: 38px;
  border-radius: var(--radius-full);
  border: 1.5px solid color-mix(in srgb, var(--color-accent) 28%, transparent);
  background: var(--color-accent-muted);
  color: var(--color-accent);
  font-size: 13px;
  font-weight: 800;
  display: grid;
  place-items: center;
  cursor: pointer;
}}

/* Practo-Inspired Clean Search + Live Editorial Banner Carousel */
.ml-practo-search-card {{
  border-radius: 20px;
  padding: 16px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-practo-card-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-practo-card-title {{
  margin: 0;
  font-size: 19px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--color-text-primary);
}}
.ml-search-pill {{
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 46px;
  padding: 4px 12px 4px 14px;
  border-radius: 13px;
  background: var(--color-background-muted);
  border: 1px solid var(--color-border);
  color: var(--color-text-primary);
}}
.ml-search-pill svg {{ color: var(--color-text-tertiary); }}
.ml-search-input {{
  flex: 1;
  min-width: 0;
  border: 0 !important;
  outline: none !important;
  background: transparent !important;
  padding: 6px 0 !important;
  min-height: 36px !important;
  font-size: 14px;
  color: var(--color-text-primary) !important;
}}
.ml-search-clear {{
  border: 0;
  background: var(--color-background-surface);
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 700;
  padding: 4px 9px;
  border-radius: var(--radius-full);
  cursor: pointer;
}}
.ml-live-carousel {{
  display: flex;
  flex-direction: column;
  gap: 8px;
}}
.ml-live-slide {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-height: 124px;
  padding: 16px 18px;
  border-radius: 18px;
  color: #FFFFFF;
  box-shadow: var(--shadow-medium);
  transition: background 220ms var(--ease-standard);
}}
.ml-live-slide.is-navy {{ background: #232C7D; }}
.ml-live-slide.is-teal {{ background: #0E5E5C; }}
.ml-live-slide.is-crimson {{ background: #961F28; }}
.ml-live-slide.is-slate {{ background: #1B2A47; }}
.ml-live-copy {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
}}
.ml-live-tag {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.16);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #FFFFFF;
}}
.ml-live-dot {{
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #4ADE80;
  box-shadow: 0 0 0 3px rgba(74, 222, 128, 0.28);
  animation: mlLiveDot 1.6s ease-in-out infinite;
}}
@keyframes mlLiveDot {{
  0%, 100% {{ opacity: 1; transform: scale(1); }}
  50% {{ opacity: 0.55; transform: scale(0.85); }}
}}
.ml-live-title {{
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  line-height: 1.22;
  letter-spacing: -0.015em;
  color: #FFFFFF;
}}
.ml-live-sub {{
  margin: 0;
  font-size: 12.5px;
  line-height: 1.38;
  color: rgba(255, 255, 255, 0.86);
}}
.ml-live-cta {{
  margin-top: 4px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 13px;
  border: 0;
  border-radius: var(--radius-full);
  background: #FFFFFF;
  color: #151E4D;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
  text-decoration: none;
}}
.ml-live-emblem {{
  width: 68px;
  height: 68px;
  flex: 0 0 68px;
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.13);
  border: 1px solid rgba(255, 255, 255, 0.2);
  display: grid;
  place-items: center;
  color: #FFFFFF;
}}
.ml-live-dots {{
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}}
.ml-live-dot-btn {{
  width: 7px;
  height: 7px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--color-border-emphasized);
  cursor: pointer;
  transition: width 180ms ease, background 180ms ease;
}}
.ml-live-dot-btn.is-active {{
  width: 20px;
  background: var(--color-clinical-indigo);
}}
.ml-button--indigo {{
  background: var(--color-clinical-indigo);
  color: #FFFFFF;
}}
.ml-button--indigo:hover {{
  background: var(--color-clinical-indigo-deep);
}}
.ml-trust-row {{
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}}
.ml-trust-chip {{
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 8px;
  border-radius: 12px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  font-size: 11px;
  font-weight: 700;
  color: var(--color-text-secondary);
  text-align: center;
}}
.ml-trust-chip svg {{ color: var(--color-accent); }}

/* Practo Symptom & Concern Grid */
.ml-triage-grid {{
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}}
@media (max-width: 390px) {{
  .ml-triage-grid {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }}
}}
.ml-triage-chip {{
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 12px 6px;
  border-radius: 16px;
  border: 1.5px solid var(--color-border);
  background: var(--color-background-card);
  box-shadow: var(--shadow-low);
  cursor: pointer;
  text-align: center;
  transition: transform var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), box-shadow var(--duration-fast) var(--ease-standard);
}}
.ml-triage-chip:active {{ transform: scale(.965); }}
.ml-triage-chip.is-selected {{
  border-color: var(--color-accent);
  background: var(--color-accent-muted);
  box-shadow: 0 6px 16px color-mix(in srgb, var(--color-accent) 18%, transparent);
}}
.ml-triage-icon {{
  width: 42px;
  height: 42px;
  border-radius: 13px;
  display: grid;
  place-items: center;
}}
.ml-triage-label {{
  font-size: 12px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--color-text-primary);
}}

/* Quick Care Shortcuts Grid */
.ml-service-grid {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}}
.ml-service-tile {{
  display: flex;
  align-items: flex-start;
  gap: 11px;
  padding: 14px;
  border-radius: 16px;
  background: var(--color-background-card);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
  text-align: left;
  cursor: pointer;
  transition: transform var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard);
}}
.ml-service-tile:active {{ transform: scale(.98); }}
.ml-service-badge {{
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: var(--color-accent-muted);
  color: var(--color-accent);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-service-title {{
  display: block;
  font-size: 14px;
  font-weight: 750;
  color: var(--color-text-primary);
  line-height: 1.25;
}}
.ml-service-sub {{
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.3;
}}

/* Typography & Section Headers */
.ml-page-top, .ml-care-greeting {{
  display: flex;
  flex-direction: column;
  gap: 4px;
}}
.ml-page-heading, .ml-heading, .ml-care-greeting h1, .ml-auth-title {{
  margin: 0;
  font-size: 23px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: -0.025em;
  color: var(--color-text-primary);
}}
.ml-page-description, .ml-subtitle, .ml-care-greeting p {{
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}}
.ml-section {{
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.ml-section-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-section-title {{
  margin: 0;
  font-size: 16px;
  font-weight: 750;
  letter-spacing: -0.01em;
  color: var(--color-text-primary);
}}
.ml-section-link {{
  border: 0;
  background: transparent;
  padding: 4px 6px;
  color: var(--color-accent);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}}
.ml-eyebrow {{
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-accent);
}}
.ml-small {{ margin: 0; font-size: 13px; line-height: 1.45; }}
.ml-muted {{ color: var(--color-text-secondary); }}
.ml-field-label, .ml-form-field label, .ml-card label, .ml-list label, .ml-care-main label {{
  display: block;
  font-size: 13px;
  font-weight: 700;
  color: var(--color-text-secondary);
  margin-bottom: 4px;
}}
.ml-field-help {{
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--color-text-tertiary);
}}

/* Cards & Lists */
.ml-card, .ml-request-card, .ml-info-card, .ml-form-card {{
  border-radius: var(--radius-card);
  padding: 16px;
  background: var(--color-background-card);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
}}
.ml-list {{
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-empty {{
  text-align: center;
  padding: 24px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}}
.ml-category-symbol {{
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: var(--color-accent-muted);
  color: var(--color-accent);
  display: grid;
  place-items: center;
  font-size: 20px;
  font-weight: 800;
}}
.ml-request-card {{
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.ml-request-head {{
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}}
.ml-request-actions {{
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 4px;
}}
.ml-grid {{ display: grid; gap: 10px; }}
.ml-grid--2, .ml-stat-grid {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}}
.ml-metric-card {{ display: flex; flex-direction: column; gap: 4px; }}
.ml-stat-label {{ margin: 0; font-size: 12px; font-weight: 700; color: var(--color-text-secondary); }}
.ml-stat-value {{ margin: 0; font-size: 22px; font-weight: 800; color: var(--color-text-primary); letter-spacing: -0.02em; }}
.ml-metric-helper {{ margin: 0; font-size: 11px; color: var(--color-text-tertiary); }}
.ml-divider {{ height: 1px; background: var(--color-border); margin: 4px 0; }}
.ml-doctor-row {{ display: flex; align-items: center; gap: 12px; }}
.ml-info-page {{ display: flex; flex-direction: column; gap: 12px; }}
.ml-info-card h2 {{ margin: 0 0 6px; font-size: 16px; font-weight: 750; color: var(--color-text-primary); }}
.ml-info-card p {{ margin: 6px 0 0; font-size: 14px; color: var(--color-text-secondary); line-height: 1.5; }}
.ml-info-footer {{ margin: 4px 0 0; font-size: 12px; color: var(--color-text-tertiary); text-align: center; }}
.ml-contact-form {{ display: flex; flex-direction: column; gap: 10px; }}
.ml-profile-detail, .ml-profile-row {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 0;
  font-size: 14px;
}}
.ml-profile-label {{ color: var(--color-text-secondary); font-size: 13px; }}
.ml-profile-link-grid {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}}
.ml-profile-link {{
  min-height: 44px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--color-border);
  background: var(--color-background-muted);
  color: var(--color-text-primary);
  font-size: 13px;
  font-weight: 680;
  text-align: left;
  cursor: pointer;
}}
.ml-inline-link {{ color: var(--color-accent); font-weight: 700; text-decoration: none; }}
.ml-inline-button {{ border: 0; background: transparent; padding: 0; color: var(--color-accent); font-weight: 700; cursor: pointer; }}
.ml-forgot-link {{ align-self: flex-end; font-size: 13px; }}

/* Inputs */
input:not([type="checkbox"]):not([type="file"]), textarea, select, .ml-input, .ml-textarea, .ml-settings-select {{
  width: 100%;
  min-height: 46px;
  padding: 10px 13px;
  border-radius: 12px;
  border: 1.5px solid var(--color-border);
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  font-size: 15px;
  transition: border-color var(--duration-fast) var(--ease-standard);
}}
input:not([type="checkbox"]):not([type="file"]):focus, textarea:focus, select:focus {{
  border-color: var(--color-accent);
  outline: none;
}}
textarea, .ml-textarea {{ min-height: 88px; resize: vertical; }}
input[type="file"] {{
  width: 100%;
  padding: 10px;
  border-radius: 12px;
  border: 1.5px dashed var(--color-border-emphasized);
  background: var(--color-background-muted);
  font-size: 13px;
}}
.ml-form-field {{ display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }}
.ml-settings-field {{ display: flex; flex-direction: column; gap: 6px; font-size: 13px; font-weight: 700; color: var(--color-text-secondary); }}
.ml-consent-row {{
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: 13px;
  color: var(--color-text-primary);
  cursor: pointer;
  margin: 4px 0 8px;
}}
.ml-consent-row input[type="checkbox"] {{ width: 18px; height: 18px; margin-top: 2px; flex-shrink: 0; accent-color: var(--color-accent); }}

/* Buttons */
.ml-button {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 46px;
  padding: 10px 16px;
  border-radius: 13px;
  border: 1px solid transparent;
  font-size: 14px;
  font-weight: 750;
  letter-spacing: -0.01em;
  text-decoration: none;
  cursor: pointer;
  transition: transform var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard);
}}
.ml-button:active {{ transform: scale(.98); }}
.ml-button--block {{ width: 100%; }}
.ml-button--primary {{
  background: var(--color-accent);
  color: var(--color-on-accent);
  box-shadow: 0 4px 12px color-mix(in srgb, var(--color-accent) 28%, transparent);
}}
.ml-button--primary:hover {{ background: var(--color-accent-hover); }}
.ml-button--secondary {{
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  border-color: var(--color-border-emphasized);
}}
.ml-button--danger {{
  background: var(--color-error);
  color: #FFFFFF;
}}
.ml-button--on-blue {{
  background: #FFFFFF;
  color: var(--color-clinical-indigo);
  width: 100%;
  min-height: 48px;
  font-weight: 800;
  box-shadow: 0 8px 20px rgba(10, 18, 45, 0.22);
}}
.ml-button--emerald {{
  background: var(--color-success);
  color: #FFFFFF;
}}

/* Status Pills & Alerts */
.ml-pill {{
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.03em;
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  white-space: nowrap;
}}
.ml-pill--success {{ background: var(--color-success-muted); color: var(--color-success); }}
.ml-pill--warning {{ background: var(--color-warning-muted); color: var(--color-warning); }}
.ml-pill--danger {{ background: var(--color-error-muted); color: var(--color-error); }}
.ml-pill--info {{ background: var(--color-info-muted); color: var(--color-info); }}
.ml-pill--neutral {{ background: var(--color-background-muted); color: var(--color-text-secondary); }}
.ml-alert, .ml-note, .ml-info-draft {{
  padding: 12px 14px;
  border-radius: 13px;
  font-size: 13px;
  line-height: 1.45;
  border: 1px solid var(--color-border);
  background: var(--color-background-muted);
  color: var(--color-text-primary);
}}
.ml-alert--success {{ background: var(--color-success-muted); color: var(--color-success); border-color: color-mix(in srgb, var(--color-success) 32%, transparent); }}
.ml-alert--warning {{ background: var(--color-warning-muted); color: var(--color-warning); border-color: color-mix(in srgb, var(--color-warning) 32%, transparent); }}
.ml-alert--error {{ background: var(--color-error-muted); color: var(--color-error); border-color: color-mix(in srgb, var(--color-error) 32%, transparent); }}

/* Emergency 112 Banner */
.ml-emergency {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 18px;
  background: var(--color-error-muted);
  border: 1px solid color-mix(in srgb, var(--color-error) 28%, transparent);
}}
.ml-emergency-title {{ margin: 0; font-size: 15px; font-weight: 800; color: var(--color-error); }}
.ml-emergency-copy {{ margin: 2px 0 0; font-size: 12px; color: var(--color-text-secondary); }}

/* Live Audio Call Dock & Doctor Offer Ring Card */
.ml-call-panel, .ml-audio-dock {{
  border-radius: 20px;
  padding: 16px;
  background: linear-gradient(135deg, #132145 0%, #0E172E 100%);
  color: #FFFFFF;
  box-shadow: var(--shadow-high);
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.ml-call-panel .ml-eyebrow, .ml-audio-dock .ml-eyebrow {{ color: #7DD3FC; }}
.ml-call-panel .ml-section-title, .ml-audio-dock .ml-section-title {{ color: #FFFFFF; }}
.ml-call-panel .ml-muted, .ml-audio-dock .ml-muted {{ color: rgba(255, 255, 255, 0.78); }}
.ml-call-panel--ringing {{
  border: 2px solid #22C55E;
  animation: mlRingPulse 1.3s ease-in-out infinite;
}}
@keyframes mlRingPulse {{
  0%, 100% {{ box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.45), var(--shadow-high); }}
  50% {{ box-shadow: 0 0 0 10px rgba(34, 197, 94, 0.0), var(--shadow-high); }}
}}
.ml-call-controls {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}}
.ml-call-control {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 44px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.12);
  color: #FFFFFF;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}}
.ml-call-control--danger {{
  background: #DC2626;
  border-color: #DC2626;
}}

/* Chat */
.ml-chat-message {{
  max-width: 84%;
  align-self: flex-start;
  padding: 10px 13px;
  border-radius: 14px 14px 14px 4px;
  background: var(--color-background-muted);
  border: 1px solid var(--color-border);
  font-size: 14px;
}}
.ml-chat-message p {{ margin: 0; }}
.ml-chat-message.is-doctor {{
  align-self: flex-end;
  border-radius: 14px 14px 4px 14px;
  background: var(--color-accent-muted);
  border-color: color-mix(in srgb, var(--color-accent) 26%, transparent);
}}
.ml-chat-composer {{
  display: flex;
  gap: 8px;
  align-items: center;
}}
.ml-chat-composer input {{ flex: 1; }}
.ml-chat-composer button {{ width: auto; min-width: 82px; }}

/* UPI QR */
.ml-upi-qr {{
  display: block;
  width: 220px;
  height: 220px;
  max-width: 100%;
  margin: 6px auto;
  border-radius: 14px;
  border: 1px solid var(--color-border);
  background: #FFFFFF;
  padding: 8px;
}}

/* Doctor Availability & Switch */
.ml-availability {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px;
  border-radius: 18px;
  background: var(--color-background-surface);
  border: 1.5px solid var(--color-border);
  box-shadow: var(--shadow-low);
}}
.ml-availability.is-online {{
  border-color: color-mix(in srgb, var(--color-success) 55%, transparent);
  background: var(--color-success-muted);
}}
.ml-availability-title {{ font-size: 16px; font-weight: 800; color: var(--color-text-primary); }}
.ml-availability-description {{ margin: 2px 0 0; font-size: 13px; color: var(--color-text-secondary); }}
.ml-switch {{
  width: 54px;
  height: 31px;
  border-radius: var(--radius-full);
  border: 0;
  padding: 3px;
  background: var(--color-border-emphasized);
  display: flex;
  align-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-fast) var(--ease-standard);
}}
.ml-switch span {{
  width: 25px;
  height: 25px;
  border-radius: 50%;
  background: #FFFFFF;
  box-shadow: var(--shadow-low);
  transition: transform var(--duration-fast) var(--ease-standard);
}}
.ml-switch.is-on {{ background: var(--color-success); }}
.ml-switch.is-on span {{ transform: translateX(23px); }}

/* Auth & Onboarding */
.ml-auth-main {{
  width: 100%;
  max-width: 480px;
  margin: 0 auto;
  padding: calc(20px + env(safe-area-inset-top, 0px)) 16px 36px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}}
.ml-auth-centred {{ text-align: center; align-items: center; }}
.ml-auth-brand {{
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 20px;
  font-weight: 800;
  color: var(--color-text-primary);
}}
.ml-auth-brand-image {{
  width: 48px;
  height: 48px;
  border-radius: 14px;
  object-fit: cover;
  background: #FFFFFF;
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
}}
.ml-auth-intro, .ml-auth-heading {{ display: flex; flex-direction: column; gap: 6px; }}
.ml-auth-feature-list {{ display: flex; flex-direction: column; gap: 10px; }}
.ml-auth-feature {{
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 13px 14px;
  border-radius: 15px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
}}
.ml-auth-feature-icon {{
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--color-accent-muted);
  color: var(--color-accent);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  font-weight: 800;
}}
.ml-auth-feature p {{ margin: 2px 0 0; font-size: 13px; color: var(--color-text-secondary); }}
.ml-auth-actions {{ display: flex; flex-direction: column; gap: 10px; }}
.ml-auth-secondary {{ margin-top: 0; }}
.ml-care-auth-main {{ max-width: 480px; }}
.ml-auth-switch {{ margin: 0; text-align: center; font-size: 14px; color: var(--color-text-secondary); }}
.ml-auth-emergency {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 44px;
  border-radius: 13px;
  background: var(--color-error-muted);
  color: var(--color-error);
  font-size: 13px;
  font-weight: 800;
  text-decoration: none;
}}
.ml-auth-footnote {{ margin: 0; font-size: 12px; color: var(--color-text-tertiary); text-align: center; }}
.ml-auth-success-icon {{
  width: 56px;
  height: 56px;
  border-radius: 18px;
  background: var(--color-accent-muted);
  color: var(--color-accent);
  display: grid;
  place-items: center;
  font-size: 24px;
}}
.ml-auth-back, .ml-info-back {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-full);
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}}

/* Restore Splash */
.ml-session-restore {{
  flex: 1;
  min-height: 75vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  text-align: center;
  padding: 24px;
}}
.ml-session-logo {{
  width: 72px;
  height: 72px;
  border-radius: 20px;
  object-fit: cover;
  background: #FFFFFF;
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-medium);
}}

/* Bottom Navigation Bar */
.ml-bottom-nav, .ml-care-nav {{
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0;
  z-index: 40;
  width: 100%;
  max-width: 680px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  padding: 6px 6px calc(8px + env(safe-area-inset-bottom, 0px));
  background: color-mix(in srgb, var(--color-background-surface) 96%, transparent);
  backdrop-filter: blur(14px);
  border-top: 1px solid var(--color-border);
  box-shadow: 0 -4px 18px rgba(15, 23, 42, 0.06);
}}
.ml-nav-item, .ml-care-nav-item {{
  position: relative;
  border: 0;
  background: transparent;
  padding: 6px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 680;
  color: var(--color-text-tertiary);
  cursor: pointer;
  border-radius: 12px;
}}
.ml-nav-item.is-active, .ml-care-nav-item.is-active {{
  color: var(--color-accent);
  font-weight: 800;
}}
.ml-nav-icon, .ml-care-nav-icon {{
  width: 42px;
  height: 28px;
  border-radius: var(--radius-full);
  display: grid;
  place-items: center;
  transition: background var(--duration-fast) var(--ease-standard);
}}
.ml-nav-item.is-active .ml-nav-icon, .ml-care-nav-item.is-active .ml-care-nav-icon {{
  background: var(--color-accent-muted);
}}
.ml-nav-badge {{
  position: absolute;
  top: 4px;
  right: 14px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--radius-full);
  background: var(--color-error);
  color: #FFFFFF;
  font-size: 10px;
  font-weight: 800;
  display: grid;
  place-items: center;
}}

/* Pull-to-refresh Indicator */
.ml-ptr-indicator {{
  position: fixed;
  top: 0;
  left: 50%;
  transform: translate(-50%, -110%);
  z-index: 9999;
  padding: 8px 16px;
  border-radius: var(--radius-full);
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-medium);
  color: var(--color-text-primary);
  font-size: 12px;
  font-weight: 700;
  pointer-events: none;
  opacity: 0;
  transition: transform 160ms ease, opacity 160ms ease;
}}
.ml-ptr-indicator.is-visible {{ opacity: 1; }}
@media (prefers-reduced-motion: reduce) {{
  .ml-main, .ml-care-main, .ml-call-panel--ringing {{ animation: none !important; }}
  .ml-triage-chip, .ml-service-tile, .ml-button {{ transition: none !important; }}
}}
"#,
        light_vars = light_vars,
        dark_vars = dark_vars,
        sp_xs = spacing::XS,
        sp_sm = spacing::SM,
        sp_md = spacing::MD,
        sp_lg = spacing::LG,
        sp_xl = spacing::XL,
        r_inner = radius::INNER_PX,
        r_elem = radius::ELEMENT_PX,
        r_cont = radius::CONTAINER_PX,
        r_card = radius::CARD_PX,
        r_page = radius::PAGE_PX,
        m_fast = motion::FAST_MS,
        m_norm = motion::NORMAL_MS,
        m_enter = motion::PAGE_ENTER_MS,
    )
}
