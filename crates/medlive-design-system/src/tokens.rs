//! Pure-Rust clinical design tokens, MedLive color system, symptom triage catalog,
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
    clinical_indigo: "#23338E",
    clinical_indigo_deep: "#182469",
    clinical_cyan: "#14BEF0",
    text_primary: "#0F172A",
    text_secondary: "#475569",
    text_tertiary: "#64748B",
    text_disabled: "#94A3B8",
    background_body: "#EFF3F9",
    background_surface: "#FFFFFF",
    background_card: "#FFFFFF",
    background_muted: "#EFF4FA",
    border: "#DFE7F1",
    border_emphasized: "#BDCBDE",
    success: "#059669",
    success_muted: "#ECFDF5",
    warning: "#D97706",
    warning_muted: "#FFFBEB",
    error: "#DC2626",
    error_muted: "#FEF2F2",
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

/// Symptom and specialty quick-triage item for concern tiles,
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
  --color-primary: {accent};
  --color-background-subtle: {background_muted};
  --color-background-canvas: {background_body};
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
  --font-family-body: 'Camphor', 'Plus Jakarta Sans', 'Lato', 'Roboto', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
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
  font-variant-numeric: tabular-nums;
  line-height: 1.48;
  letter-spacing: -0.005em;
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
  padding-bottom: calc(96px + env(safe-area-inset-bottom, 0px));
  background: linear-gradient(180deg, color-mix(in srgb, var(--color-info-muted) 92%, #FFFFFF) 0%, var(--color-background-body) 280px, var(--color-background-body) 100%);
}}
.ml-main, .ml-care-main {{
  width: 100%;
  flex: 1 0 auto;
  padding: 12px 14px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: mlOnboardArtIn 420ms cubic-bezier(.22, 1, .36, 1) both;
}}
.ml-main.is-subtab, .ml-care-main.is-subtab {{
  padding-top: calc(16px + env(safe-area-inset-top, 0px));
}}

/* Borderless Top Bar & Search Row */
.ml-topbar, .ml-care-topbar {{
  position: sticky;
  top: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 8px;
  background: color-mix(in srgb, var(--color-info-muted) 72%, var(--color-background-surface));
  backdrop-filter: blur(12px);
}}
.ml-loc-row {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-loc-pill {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  padding: 2px 0;
  color: var(--color-text-primary);
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.015em;
  cursor: pointer;
}}
.ml-loc-pill svg {{ color: var(--color-clinical-indigo); }}
.ml-search-action-row {{
  display: flex;
  align-items: center;
  gap: 8px;
}}
.ml-search-bar {{
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 2px 12px;
  border-radius: 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 8px rgba(18, 34, 71, 0.04);
}}
.ml-search-bar svg {{ color: var(--color-text-tertiary); }}
.ml-right-pill {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 14px;
  background: var(--color-background-surface);
  border: 1.5px solid color-mix(in srgb, var(--color-clinical-cyan) 45%, var(--color-border));
  box-shadow: 0 2px 8px rgba(18, 34, 71, 0.04);
  font-size: 12px;
  font-weight: 800;
  color: var(--color-clinical-indigo);
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
}}
.ml-right-pill--danger {{
  border-color: color-mix(in srgb, var(--color-error) 35%, var(--color-border));
  color: var(--color-error);
}}
.ml-right-pill--online {{
  border-color: color-mix(in srgb, var(--color-success) 55%, transparent);
  background: var(--color-success-muted);
  color: var(--color-success);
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

/* Hero Bento Sheet, Peeking Carousels & Concern Grid */
.ml-bento-sheet {{
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border-radius: 22px;
  background: color-mix(in srgb, var(--color-background-surface) 88%, transparent);
  border: 1px solid var(--color-border);
  box-shadow: 0 4px 18px rgba(18, 34, 71, 0.05);
}}
.ml-bento-hero-grid {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}}
.ml-bento-hero-tile {{
  position: relative;
  overflow: hidden;
  min-height: 104px;
  padding: 12px;
  border-radius: 16px;
  border: 1px solid #DAE6F6;
  background: linear-gradient(135deg, #E8F2FC 0%, #F7FAFF 100%);
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  transition: transform var(--duration-fast) var(--ease-standard);
}}
.ml-bento-hero-tile:active {{ transform: scale(.98); }}
.ml-bento-hero-tile.is-online {{
  border-color: color-mix(in srgb, var(--color-success) 45%, #DAE6F6);
  background: linear-gradient(135deg, #E6F7EE 0%, #F4FBF7 100%);
}}
.ml-bento-hero-title {{
  position: relative;
  z-index: 2;
  max-width: 65%;
  font-size: 14px;
  font-weight: 800;
  line-height: 1.22;
  letter-spacing: -0.015em;
  color: #0F172A;
  white-space: pre-line;
}}
.ml-bento-hero-sub {{
  position: relative;
  z-index: 2;
  margin-top: 4px;
  max-width: 62%;
  font-size: 11px;
  font-weight: 700;
  color: var(--color-accent);
}}
.ml-bento-hero-img {{
  position: absolute;
  right: 0;
  bottom: 0;
  width: 78px;
  height: 78px;
  object-fit: cover;
  border-top-left-radius: 14px;
  z-index: 1;
  pointer-events: none;
}}
.ml-bento-sub-grid {{
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 7px;
  padding-bottom: 6px;
}}
.ml-bento-sub-tile {{
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 82px;
  padding: 9px 4px 10px;
  border-radius: 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 6px rgba(18, 34, 71, 0.04);
  text-align: center;
  cursor: pointer;
  color: var(--color-text-primary);
  text-decoration: none;
  transition: transform var(--duration-fast) var(--ease-standard);
}}
.ml-bento-sub-tile:active {{ transform: scale(.97); }}
.ml-bento-sub-tile svg {{ color: var(--color-text-primary); }}
.ml-bento-sub-tile.is-navy {{
  background: linear-gradient(160deg, #0D1C57 0%, #1C3182 100%);
  border-color: #16286B;
  color: #FFFFFF;
}}
.ml-bento-sub-tile.is-navy svg {{ color: #FBBF24; }}
.ml-bento-sub-label {{
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.2;
  white-space: pre-line;
}}
.ml-bento-tag-pill {{
  position: absolute;
  bottom: -8px;
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 7px;
  border-radius: 7px;
  background: #DCFCE7;
  color: #15803D;
  font-size: 9.5px;
  font-weight: 800;
  white-space: nowrap;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12);
}}
.ml-bento-tag-pill.is-sos {{
  background: #FEE2E2;
  color: #B91C1C;
}}

/* Horizontal Peeking Promo / Live Banner Rail */
.ml-live-carousel {{
  display: flex;
  flex-direction: column;
  gap: 8px;
}}
.ml-peek-rail {{
  position: relative;
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scroll-behavior: smooth;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  padding: 2px 0 4px;
}}
.ml-peek-rail::-webkit-scrollbar, .ml-concern-rail::-webkit-scrollbar, .ml-feed-rail::-webkit-scrollbar {{ display: none; }}
.ml-peek-banner {{
  flex: 0 0 86%;
  scroll-snap-align: start;
  min-height: 122px;
  border-radius: 18px;
  padding: 15px 15px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: #FFFFFF;
  box-shadow: 0 8px 20px rgba(24, 58, 128, 0.14);
  cursor: pointer;
}}
.ml-peek-banner.is-blue {{ background: linear-gradient(125deg, #2176E8 0%, #44A1FF 100%); }}
.ml-peek-banner.is-purple {{ background: linear-gradient(125deg, #5B2CE0 0%, #7C4DFF 100%); }}
.ml-peek-banner.is-teal {{ background: linear-gradient(125deg, #0D7A72 0%, #159A8F 100%); }}
.ml-peek-banner-copy {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 7px;
}}
.ml-peek-banner-title {{
  margin: 0;
  font-size: 16.5px;
  font-weight: 800;
  line-height: 1.18;
  color: #FFFFFF;
}}
.ml-peek-banner-cta {{
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius-full);
  background: #FFFFFF;
  color: #0F172A;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}}
.ml-peek-banner-foot {{
  margin: 0;
  font-size: 10.5px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.9);
}}
.ml-banner-thumbs {{
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex-shrink: 0;
}}
.ml-banner-thumbs-row {{
  display: flex;
  gap: 5px;
}}
.ml-banner-thumb {{
  width: 44px;
  height: 44px;
  border-radius: 10px;
  object-fit: cover;
  border: 2px solid rgba(255, 255, 255, 0.85);
  background: #FFFFFF;
}}
.ml-live-pill-mini {{
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.18);
  font-size: 10px;
  font-weight: 800;
  color: #FFFFFF;
}}
.ml-live-dot {{
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #FFFFFF;
  box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.28);
  animation: mlLiveDot 1.6s ease-in-out infinite;
}}
@keyframes mlLiveDot {{
  0%, 100% {{ opacity: 1; transform: scale(1); }}
  50% {{ opacity: 0.55; transform: scale(0.85); }}
}}
.ml-live-dots {{
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}}
.ml-live-dot-btn {{
  width: 5px;
  height: 5px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--color-border-emphasized);
  cursor: pointer;
}}
.ml-live-dot-btn.is-active {{
  width: 16px;
  background: var(--color-text-primary);
}}

/* Specialty Rounded Sheet + Segmented Pill Switch + 3.3 Peeking Tiles */
.ml-specialty-sheet {{
  border-radius: 20px;
  padding: 12px 12px 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 3px 12px rgba(18, 34, 71, 0.04);
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-segmented {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding: 3px;
  border-radius: var(--radius-full);
  border: 1px solid var(--color-border);
  background: var(--color-background-muted);
}}
.ml-seg-btn {{
  min-height: 36px;
  border: 0;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 13px;
  font-weight: 680;
  cursor: pointer;
}}
.ml-seg-btn.is-active {{
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  font-weight: 800;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08);
}}
.ml-concern-rail {{
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: calc(30.5% - 6px);
  gap: 10px;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  padding-bottom: 2px;
}}
.ml-concern-tile {{
  scroll-snap-align: start;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  border: 0;
  background: transparent;
  padding: 0;
  cursor: pointer;
  text-align: center;
}}
.ml-concern-img-wrap {{
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 14px;
  overflow: hidden;
  background: #F4F7FB;
  border: 2px solid transparent;
  display: grid;
  place-items: center;
}}
.ml-concern-tile.is-selected .ml-concern-img-wrap {{
  border-color: var(--color-clinical-indigo);
  box-shadow: 0 4px 12px rgba(35, 51, 142, 0.18);
}}
.ml-concern-img {{
  width: 100%;
  height: 100%;
  object-fit: cover;
}}
.ml-concern-label {{
  font-size: 12px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--color-text-primary);
}}

/* Peeking Recent Care Feed + Query Bar + Brand Wordmark Footer */
.ml-feed-rail {{
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
}}
.ml-feed-card {{
  flex: 0 0 82%;
  scroll-snap-align: start;
  border-radius: 16px;
  padding: 13px 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 8px rgba(18, 34, 71, 0.04);
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
  text-align: left;
}}
.ml-strip-cta {{
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 16px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 8px rgba(18, 34, 71, 0.04);
  text-align: left;
  cursor: pointer;
}}
.ml-strip-icon-bubble {{
  width: 36px;
  height: 36px;
  border-radius: 12px;
  background: #EAF3FF;
  color: #1976D2;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-strip-arrow {{
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: #1976D2;
  color: #FFFFFF;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-call-concern-grid {{
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px 8px;
}}
.ml-brand-footer {{
  margin: 14px -14px 0;
  padding: 2px 0 0;
}}
.ml-brand-footer-canvas {{
  position: relative;
  min-height: 184px;
  padding: 28px 22px 26px;
  background: linear-gradient(180deg, #F3F5F8 0%, #F7F9FB 100%);
  border-top: 1px solid #E2E8F0;
  overflow: hidden;
  display: flex;
  align-items: center;
}}
.ml-footer-bg-art {{
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
  opacity: 0.96;
}}
.ml-brand-footer-fg {{
  position: relative;
  z-index: 1;
  display: grid;
  gap: 13px;
  text-align: left;
}}
.ml-footer-hashtag {{
  font-size: clamp(32px, 8.2vw, 40px);
  font-weight: 900;
  font-style: italic;
  letter-spacing: -0.04em;
  line-height: 0.98;
  color: #93A0B3;
}}
.ml-footer-origin-list {{
  display: grid;
  gap: 7px;
}}
.ml-footer-origin-row {{
  display: inline-flex;
  align-items: center;
  gap: 9px;
}}
.ml-footer-origin-em {{
  font-size: 16px;
  line-height: 1;
}}
.ml-footer-origin-txt {{
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: #64748B;
}}
@media (prefers-color-scheme: dark) {{
  .ml-brand-footer-canvas {{
  background: linear-gradient(180deg, #101827 0%, #0B1220 100%);
  border-top-color: rgba(148, 163, 184, 0.14);
  }}
}}
@media (prefers-color-scheme: dark) {{
  .ml-footer-bg-art {{
  opacity: 0.14;
  }}
}}
@media (prefers-color-scheme: dark) {{
  .ml-footer-hashtag {{
  color: #64748B;
  }}
}}
@media (prefers-color-scheme: dark) {{
  .ml-footer-origin-txt {{
  color: #94A3B8;
  }}
}}

/* Ask CareCore AI Topbar Pill & Doctor Tactile Duty Toggle */
.ml-ai-ask-btn {{
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 4px 11px;
  border-radius: 14px;
  border: 1.5px solid color-mix(in srgb, var(--color-clinical-cyan) 55%, var(--color-clinical-indigo));
  background: var(--color-background-surface);
  box-shadow: 0 2px 10px rgba(20, 190, 240, 0.12);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  line-height: 1.08;
}}
.ml-ai-ask-top {{
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 9.5px;
  font-weight: 700;
  color: var(--color-text-secondary);
}}
.ml-ai-ask-top svg {{ color: var(--color-clinical-cyan); }}
.ml-ai-ask-brand {{
  font-size: 11.5px;
  font-weight: 800;
  background: linear-gradient(90deg, #23338E 0%, #0EA5E9 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}}
.ml-duty-switch {{
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 3px 10px 3px 5px;
  border-radius: var(--radius-full);
  border: 1px solid var(--color-border-emphasized);
  background: var(--color-background-surface);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: all 220ms cubic-bezier(.22, 1, .36, 1);
}}
.ml-duty-switch.is-online {{
  border-color: transparent;
  background: linear-gradient(135deg, #059669 0%, #10B981 100%);
  color: #FFFFFF;
  box-shadow: 0 4px 14px rgba(16, 185, 129, 0.30);
}}
.ml-duty-switch-track {{
  position: relative;
  width: 34px;
  height: 20px;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--color-text-tertiary) 30%, transparent);
  transition: background 220ms ease;
}}
.ml-duty-switch.is-online .ml-duty-switch-track {{
  background: rgba(255, 255, 255, 0.28);
}}
.ml-duty-switch-thumb {{
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #FFFFFF;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.22);
  transition: transform 220ms cubic-bezier(.22, 1, .36, 1);
}}
.ml-duty-switch.is-online .ml-duty-switch-thumb {{
  transform: translateX(14px);
}}
.ml-duty-switch-label {{
  font-size: 12px;
  font-weight: 800;
  color: var(--color-text-primary);
}}
.ml-duty-switch.is-online .ml-duty-switch-label {{
  color: #FFFFFF;
}}

/* Live Interactive Search Results Panel */
.ml-search-panel {{
  border-radius: 18px;
  padding: 12px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-medium);
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.ml-search-panel-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--color-text-tertiary);
}}
.ml-search-result {{
  width: 100%;
  padding: 10px 12px;
  border-radius: 14px;
  border: 1px solid var(--color-border);
  background: var(--color-background-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  text-align: left;
  cursor: pointer;
}}
.ml-search-doc-avatar {{
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: var(--color-info-muted);
  color: var(--color-clinical-indigo);
  font-size: 13px;
  font-weight: 800;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}

/* Free Doctor Q&A Rail & Strip */
.ml-qa-rail {{
  display: flex;
  gap: 10px;
  overflow-x: auto;
  scroll-snap-type: x proximity;
  scrollbar-width: none;
  padding: 2px 0 4px;
}}
.ml-qa-rail::-webkit-scrollbar {{ display: none; }}
.ml-qa-card {{
  flex: 0 0 82%;
  scroll-snap-align: start;
  border-radius: 18px;
  padding: 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
  display: flex;
  flex-direction: column;
  gap: 10px;
  text-align: left;
  cursor: pointer;
}}
.ml-qa-card-top {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}}
.ml-qa-qtext {{
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--color-text-primary);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}}
.ml-qa-doc-row {{
  display: flex;
  align-items: center;
  gap: 8px;
}}
.ml-qa-doc-avatar {{
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--color-info-muted);
  color: var(--color-clinical-indigo);
  font-size: 11px;
  font-weight: 800;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-qa-foot {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 8px;
  border-top: 1px solid var(--color-border);
  font-size: 11.5px;
  color: var(--color-text-tertiary);
}}
.ml-qa-strip {{
  width: 100%;
  border-radius: 16px;
  padding: 12px 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  text-align: left;
  cursor: pointer;
}}
.ml-qa-free-badge {{
  padding: 2px 7px;
  border-radius: var(--radius-full);
  background: #F59E0B;
  color: #FFFFFF;
  font-size: 10px;
  font-weight: 800;
}}
.ml-qa-arrow-btn {{
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--color-accent);
  color: #FFFFFF;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}

/* CareCore AI Assistant Screen */
.ml-ai-shell {{
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-ai-header {{
  display: flex;
  align-items: center;
  gap: 12px;
  padding-top: 2px;
}}
.ml-ai-header-copy {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}}
.ml-ai-header-title-row {{
  display: flex;
  align-items: center;
  gap: 8px;
}}
.ml-ai-title {{
  margin: 0;
  font-size: 19px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--color-text-primary);
  line-height: 1.2;
}}
.ml-ai-badge {{
  font-size: 10.5px;
  font-weight: 750;
  letter-spacing: 0.03em;
  padding: 2px 8px;
  border-radius: 999px;
  color: var(--color-clinical-indigo);
  background: color-mix(in srgb, var(--color-clinical-cyan) 16%, transparent);
}}
.ml-ai-subtitle {{
  margin: 0;
  font-size: 12.5px;
  color: var(--color-text-secondary);
  line-height: 1.35;
}}
.ml-ai-safety-note {{
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 11px;
  border-radius: 999px;
  background: var(--color-background-subtle);
  color: var(--color-text-secondary);
  font-size: 11.5px;
  line-height: 1.35;
  align-self: flex-start;
}}
.ml-ai-safety-note svg {{
  color: var(--color-clinical-indigo);
  flex-shrink: 0;
}}
.ml-ai-canvas {{
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 14px;
}}
.ml-ai-welcome {{
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 18px 8px 8px;
}}
.ml-ai-orb {{
  width: 52px;
  height: 52px;
  border-radius: 17px;
  background: linear-gradient(135deg, #23338E 0%, #14BEF0 100%);
  color: #FFFFFF;
  display: grid;
  place-items: center;
  box-shadow: 0 12px 26px rgba(35, 51, 142, 0.22), 0 0 0 6px color-mix(in srgb, var(--color-clinical-cyan) 14%, transparent);
  margin-bottom: 4px;
}}
.ml-ai-welcome-title {{
  margin: 0;
  font-size: 20px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--color-text-primary);
  max-width: 280px;
  line-height: 1.25;
}}
.ml-ai-welcome-sub {{
  margin: 0;
  font-size: 13.5px;
  color: var(--color-text-secondary);
  max-width: 295px;
  line-height: 1.45;
}}
.ml-ai-starters {{
  width: 100%;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
  margin-top: 10px;
}}
.ml-ai-starter {{
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px;
  border-radius: 15px;
  border: 1px solid var(--color-border);
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  font-size: 12.5px;
  font-weight: 650;
  line-height: 1.3;
  text-align: left;
  cursor: pointer;
  box-shadow: 0 1px 4px rgba(16, 30, 90, 0.04);
  transition: border-color 140ms ease, background 140ms ease;
}}
.ml-ai-starter:active {{
  border-color: var(--color-clinical-indigo);
  background: color-mix(in srgb, var(--color-clinical-indigo) 5%, var(--color-background-surface));
}}
.ml-ai-starter-icon {{
  width: 30px;
  height: 30px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--color-clinical-indigo) 8%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
  flex-shrink: 0;
}}
.ml-ai-thread {{
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-bottom: 6px;
}}
.ml-ai-msg-user {{
  align-self: flex-end;
  max-width: 84%;
  padding: 10px 14px;
  border-radius: 18px 18px 5px 18px;
  background: linear-gradient(135deg, #23338E 0%, #1D4ED8 100%);
  color: #FFFFFF;
  font-size: 13.8px;
  line-height: 1.45;
  box-shadow: 0 6px 16px rgba(35, 51, 142, 0.16);
}}
.ml-ai-msg-bot {{
  align-self: flex-start;
  width: 100%;
  padding: 14px 15px;
  border-radius: 18px 18px 18px 6px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 4px 14px rgba(16, 30, 90, 0.05);
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.ml-ai-bot-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}}
.ml-ai-bot-brand {{
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 750;
  color: var(--color-clinical-indigo);
}}
.ml-ai-bot-dot {{
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: linear-gradient(135deg, #23338E 0%, #14BEF0 100%);
  color: #FFFFFF;
  display: grid;
  place-items: center;
}}
.ml-ai-bot-body {{
  margin: 0;
  font-size: 14px;
  line-height: 1.56;
  color: var(--color-text-primary);
}}
.ml-ai-spec-row {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--color-border);
}}
.ml-ai-spec-cta {{
  border-radius: 999px !important;
  padding: 7px 13px !important;
  font-size: 12.5px !important;
}}
.ml-ai-spec-qa {{
  background: transparent;
  border: 0;
  padding: 6px 4px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--color-clinical-indigo);
  cursor: pointer;
  margin-left: auto;
}}
.ml-ai-composer-dock {{
  position: sticky;
  top: 4px;
  z-index: 20;
  padding: 2px 0 4px;
  background: var(--color-background-body);
}}
.ml-ai-composer-form {{
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 6px 6px 14px;
  border-radius: 24px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 8px 24px rgba(16, 30, 90, 0.08);
}}
.ml-ai-composer-form:focus-within {{
  border-color: var(--color-clinical-indigo);
}}
.ml-ai-composer-input {{
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--color-text-primary);
  font-size: 14px;
  font-family: inherit;
  padding: 8px 0;
  outline: none;
}}
.ml-ai-composer-input::placeholder {{
  color: var(--color-text-tertiary);
}}
.ml-ai-send-btn {{
  width: 40px;
  height: 40px;
  border-radius: 999px;
  border: 0;
  background: linear-gradient(135deg, #23338E 0%, #14BEF0 100%);
  color: #FFFFFF;
  display: grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: opacity 140ms ease, transform 120ms ease;
}}
.ml-ai-send-btn:disabled {{
  opacity: 0.42;
  cursor: default;
}}
.ml-ai-send-btn:not(:disabled):active {{
  transform: scale(0.95);
}}
@media (prefers-color-scheme: dark) {{
.ml-ai-badge,
.ml-ai-bot-brand,
.ml-ai-spec-qa {{
  color: #7DD3FC;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-ai-starter-icon {{
  background: #1E293B;
  color: #7DD3FC;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-ai-composer-form {{
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
}}
}}

/* Account / Profile Experience */
.ml-acct-hero {{
  border-radius: 18px;
  padding: 16px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 8px rgba(18, 34, 71, 0.04);
  display: flex;
  flex-direction: column;
  gap: 14px;
}}
.ml-acct-hero-top {{
  display: flex;
  align-items: center;
  gap: 12px;
}}
.ml-acct-avatar {{
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--color-clinical-indigo);
  color: #FFFFFF;
  font-size: 20px;
  font-weight: 800;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-acct-identity {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}}
.ml-acct-name {{
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.015em;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.ml-acct-sub {{
  margin: 0;
  font-size: 12.5px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.ml-acct-edit-btn {{
  border: 1px solid var(--color-border-emphasized);
  background: var(--color-background-surface);
  color: var(--color-clinical-indigo);
  border-radius: var(--radius-full);
  padding: 7px 13px;
  font-size: 12px;
  font-weight: 750;
  cursor: pointer;
  flex-shrink: 0;
}}
.ml-acct-meta-strip {{
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding-top: 12px;
  border-top: 1px solid var(--color-border);
}}
.ml-acct-meta-cell {{
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 0 8px;
  min-width: 0;
}}
.ml-acct-meta-cell:first-child {{ padding-left: 0; }}
.ml-acct-meta-cell + .ml-acct-meta-cell {{
  border-left: 1px solid var(--color-border);
}}
.ml-acct-meta-label {{
  font-size: 10.5px;
  font-weight: 700;
  color: var(--color-text-tertiary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}}
.ml-acct-meta-val {{
  font-size: 12.5px;
  font-weight: 750;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.ml-acct-group-title {{
  margin: 4px 2px -6px;
  font-size: 11.5px;
  font-weight: 750;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
}}
.ml-acct-menu {{
  border-radius: 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 8px rgba(18, 34, 71, 0.04);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}}
.ml-acct-row {{
  width: 100%;
  border: 0;
  border-bottom: 1px solid var(--color-border);
  background: transparent;
  padding: 14px 16px;
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-standard);
}}
.ml-acct-row:active {{
  background: #F8FAFC;
}}
.ml-acct-menu > :last-child {{
  border-bottom: 0;
}}
.ml-acct-row-icon {{
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: transparent;
  color: #1E293B;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-acct-row-copy {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}}
.ml-acct-row-title {{
  font-size: 14px;
  font-weight: 650;
  color: var(--color-text-primary);
}}
.ml-acct-row-sub {{
  font-size: 12px;
  color: var(--color-text-secondary);
}}
.ml-acct-row-badge {{
  padding: 3px 9px;
  border-radius: var(--radius-full);
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  font-size: 11px;
  font-weight: 650;
  flex-shrink: 0;
}}
.ml-acct-chev {{
  color: var(--color-text-tertiary);
  display: grid;
  place-items: center;
  transition: transform var(--duration-fast) var(--ease-standard);
}}
.ml-acct-chev.is-open {{
  transform: rotate(90deg);
  color: var(--color-text-primary);
}}
.ml-acct-drawer {{
  padding: 14px;
  border-bottom: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-background-muted) 65%, var(--color-background-surface));
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.ml-acct-lang-row {{
  padding: 14px 16px;
  border-bottom: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-acct-lang-pills {{
  display: inline-flex;
  gap: 4px;
  padding: 3px;
  border-radius: var(--radius-full);
  background: var(--color-background-muted);
  border: 1px solid var(--color-border);
}}
.ml-acct-lang-chip {{
  border: 0;
  background: transparent;
  padding: 5px 10px;
  border-radius: var(--radius-full);
  font-size: 11.5px;
  font-weight: 700;
  color: var(--color-text-secondary);
  cursor: pointer;
}}
.ml-acct-lang-chip.is-active {{
  background: var(--color-clinical-indigo);
  color: #FFFFFF;
}}
.ml-acct-logout {{
  width: 100%;
  min-height: 48px;
  border-radius: 16px;
  border: 1px solid #DC2626;
  background: linear-gradient(135deg, #EF4444 0%, #DC2626 100%);
  color: #FFFFFF;
  font-size: 14px;
  font-weight: 750;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  box-shadow: 0 6px 16px rgba(220, 38, 38, 0.24);
  cursor: pointer;
  transition: transform 140ms ease, box-shadow 140ms ease;
}}
.ml-acct-logout:active {{
  transform: scale(0.985);
  box-shadow: 0 3px 8px rgba(220, 38, 38, 0.22);
}}
.ml-acct-delete {{
  width: 100%;
  min-height: 44px;
  border-radius: 14px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-error);
  font-size: 13px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
}}
.ml-modal-backdrop {{
  position: fixed;
  inset: 0;
  z-index: 9998;
  background: rgba(15, 23, 42, 0.56);
  backdrop-filter: blur(6px);
  display: grid;
  place-items: center;
  padding: 20px;
  animation: mlFadeOverlay 180ms ease both;
}}
.ml-modal-sheet {{
  width: 100%;
  max-width: 400px;
  border-radius: 22px;
  padding: 20px 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.28);
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-modal-title {{
  margin: 0;
  font-size: 18px;
  font-weight: 800;
  color: var(--color-text-primary);
  letter-spacing: -0.02em;
}}
.ml-modal-copy {{
  margin: 0;
  font-size: 13.5px;
  color: var(--color-text-secondary);
  line-height: 1.48;
}}
.ml-modal-actions {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 2px;
}}
.ml-acct-version {{
  margin: 0;
  text-align: center;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-text-tertiary);
  padding-bottom: 6px;
}}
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
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 700;
  padding: 4px 9px;
  border-radius: var(--radius-full);
  cursor: pointer;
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
.ml-trust-chip svg {{ color: #334155; }}
@media (prefers-color-scheme: dark) {{
.ml-trust-chip svg {{ color: #CBD5E1; }}
}}

/* Symptom & Concern Grid */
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
.ml-support-email-card {{
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 13px;
  border-radius: 14px;
  text-decoration: none;
  border: 1px solid color-mix(in srgb, var(--color-clinical-indigo) 24%, var(--color-border));
  background: color-mix(in srgb, var(--color-clinical-indigo) 5%, var(--color-background-surface));
  color: var(--color-text-primary);
  margin-top: 4px;
}}
.ml-support-email-icon {{
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--color-clinical-indigo) 12%, transparent);
  color: var(--color-clinical-indigo);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-support-email-copy {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}}
.ml-support-email-label {{
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-text-secondary);
}}
.ml-support-email-addr {{
  font-size: 14.5px;
  font-weight: 750;
  color: var(--color-clinical-indigo);
  letter-spacing: -0.01em;
}}
.ml-support-email-arrow {{
  color: var(--color-text-tertiary);
  display: inline-flex;
  flex-shrink: 0;
}}
@media (prefers-color-scheme: dark) {{
.ml-support-email-icon {{
  background: #1E293B;
  color: #7DD3FC;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-support-email-addr {{
  color: #7DD3FC;
}}
}}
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
input:not([type="checkbox"]):not([type="file"]):not(.ml-auth-input-ctrl), textarea, select, .ml-input, .ml-textarea, .ml-settings-select {{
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
input:not([type="checkbox"]):not([type="file"]):not(.ml-auth-input-ctrl):focus, textarea:focus, select:focus {{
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

/* Status Pills & High-Craft Semantic Alerts */
.ml-pill {{
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3.5px 9px;
  border-radius: var(--radius-full);
  font-size: 11px;
  font-weight: 750;
  letter-spacing: 0.015em;
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  border: 1px solid var(--color-border);
  white-space: nowrap;
}}
.ml-pill--warning,
.ml-pill--danger {{
  position: relative;
}}
.ml-pill--warning::before,
.ml-pill--danger::before {{
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex-shrink: 0;
}}
.ml-pill--success {{
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  border-color: var(--color-border);
}}
.ml-pill--warning {{
  background: rgba(217, 119, 6, 0.09);
  color: #B45309;
  border-color: rgba(217, 119, 6, 0.24);
}}
.ml-pill--danger {{
  background: rgba(220, 38, 38, 0.08);
  color: #B91C1C;
  border-color: rgba(220, 38, 38, 0.22);
}}
.ml-pill--info {{
  background: rgba(25, 118, 210, 0.09);
  color: #1D4ED8;
  border-color: rgba(25, 118, 210, 0.22);
}}
.ml-pill--neutral {{
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  border-color: var(--color-border);
}}
.ml-alert, .ml-note, .ml-info-draft {{
  padding: 11px 14px 11px 15px;
  border-radius: 14px;
  font-size: 13px;
  font-weight: 550;
  line-height: 1.45;
  border: 1px solid var(--color-border);
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  box-shadow: 0 3px 12px rgba(15, 23, 42, 0.045);
}}
.ml-alert--success {{
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  border-color: rgba(5, 150, 105, 0.24);
  border-left: 3.5px solid #059669;
}}
.ml-alert--warning {{
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  border-color: rgba(217, 119, 6, 0.26);
  border-left: 3.5px solid #D97706;
}}
.ml-alert--error {{
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  border-color: rgba(220, 38, 38, 0.24);
  border-left: 3.5px solid #DC2626;
}}
@media (prefers-color-scheme: dark) {{
.ml-pill--success {{
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  border-color: var(--color-border);
}}
.ml-pill--warning {{
  background: rgba(245, 158, 11, 0.14);
  color: #FBBF24;
  border-color: rgba(251, 191, 36, 0.25);
}}
.ml-pill--danger {{
  background: rgba(248, 113, 113, 0.14);
  color: #FCA5A5;
  border-color: rgba(248, 113, 113, 0.25);
}}
.ml-pill--info {{
  background: rgba(96, 165, 250, 0.14);
  color: #93C5FD;
  border-color: rgba(147, 197, 253, 0.24);
}}
.ml-alert--success {{
  background: #141C26;
  color: #F1F5F9;
  border-color: rgba(52, 211, 153, 0.24);
  border-left: 3.5px solid #34D399;
}}
.ml-alert--warning {{
  background: #1B1914;
  color: #F1F5F9;
  border-color: rgba(251, 191, 36, 0.24);
  border-left: 3.5px solid #FBBF24;
}}
.ml-alert--error {{
  background: #1D1519;
  color: #F1F5F9;
  border-color: rgba(248, 113, 113, 0.24);
  border-left: 3.5px solid #F87171;
}}
}}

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

/* Clean Native Consultation Call Card & Audio Room Dock */
.ml-call-panel, .ml-audio-dock {{
  position: relative;
  border-radius: 18px;
  padding: 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  color: var(--color-text-primary);
  box-shadow: 0 4px 18px rgba(15, 23, 42, 0.05);
  display: flex;
  flex-direction: column;
  gap: 14px;
}}
.ml-call-panel .ml-eyebrow, .ml-audio-dock .ml-eyebrow {{ color: var(--color-accent); letter-spacing: 0.06em; }}
.ml-call-panel .ml-section-title, .ml-audio-dock .ml-section-title {{ color: var(--color-text-primary); font-size: 18px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.25; }}
.ml-call-panel .ml-muted, .ml-audio-dock .ml-muted {{ color: var(--color-text-secondary); }}
.ml-call-panel--ringing {{
  border: 1px solid var(--color-border);
  box-shadow: 0 4px 18px rgba(15, 23, 42, 0.05);
}}
.ml-call-top {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-call-top-label {{
  font-size: 13px;
  font-weight: 700;
  color: var(--color-text-secondary);
}}
.ml-call-fee-label {{
  font-size: 15px;
  font-weight: 800;
  color: var(--color-text-primary);
}}
.ml-call-pill-live {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--radius-full);
  background: var(--color-success-muted);
  border: 1px solid color-mix(in srgb, var(--color-success) 24%, transparent);
  font-size: 11.5px;
  font-weight: 700;
  color: var(--color-success);
}}
.ml-call-hero-row {{
  display: flex;
  align-items: center;
  gap: 14px;
}}
.ml-call-icon-orb {{
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--color-clinical-indigo) 7%, #F8FAFF);
  border: 1px solid color-mix(in srgb, var(--color-clinical-indigo) 12%, transparent);
  color: var(--color-clinical-indigo);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
@media (prefers-color-scheme: dark) {{
.ml-call-icon-orb {{
  background: #1E293B;
  border-color: #334155;
  color: #93C5FD;
}}
}}
.ml-call-meta-chip {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-radius: 12px;
  background: var(--color-background-muted);
  border: 1px solid var(--color-border);
  font-size: 12.5px;
  color: var(--color-text-secondary);
}}
.ml-call-split-strip {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: center;
  border-radius: 12px;
  background: color-mix(in srgb, var(--color-background-muted) 88%, transparent);
  border: 1px solid var(--color-border);
}}
.ml-call-split-cell {{
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-text-primary);
  min-width: 0;
}}
.ml-call-split-cell svg {{
  color: var(--color-text-secondary);
  flex-shrink: 0;
}}
.ml-call-split-cell.is-wallet svg {{
  color: #0B7A47;
}}
@media (prefers-color-scheme: dark) {{
.ml-call-split-cell.is-wallet svg {{
  color: #34D399;
}}
}}
.ml-call-split-cell + .ml-call-split-cell {{
  border-left: 1px solid var(--color-border);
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
  gap: 8px;
  min-height: 44px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--color-border-emphasized);
  background: var(--color-background-muted);
  color: var(--color-text-primary);
  font-size: 13.5px;
  font-weight: 700;
  cursor: pointer;
}}
.ml-call-control.is-muted {{
  background: var(--color-clinical-indigo);
  border-color: var(--color-clinical-indigo);
  color: #FFFFFF;
}}
.ml-call-control--accept {{
  background: #0B7A47;
  border-color: #0B7A47;
  color: #FFFFFF;
}}
.ml-call-control--soft-danger {{
  background: var(--color-background-surface);
  border: 1px solid color-mix(in srgb, var(--color-error) 28%, var(--color-border));
  color: #C8403A;
}}
@media (prefers-color-scheme: dark) {{
.ml-call-control--soft-danger {{
  background: color-mix(in srgb, var(--color-error) 12%, var(--color-background-surface));
  color: #FCA5A5;
}}
}}
.ml-call-control--danger {{
  background: var(--color-error);
  border-color: var(--color-error);
  color: #FFFFFF;
}}

/* Native-Ready Styled File Picker Trigger */
.ml-file-trigger {{
  width: 100%;
  min-height: 48px;
  padding: 11px 14px;
  border-radius: 14px;
  border: 1.5px dashed color-mix(in srgb, var(--color-clinical-indigo) 38%, var(--color-border));
  background: color-mix(in srgb, var(--color-info-muted) 65%, var(--color-background-surface));
  color: var(--color-clinical-indigo);
  font-size: 13.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  cursor: pointer;
  text-align: center;
}}
.ml-file-input-hidden {{
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}}

/* Clinical EMR Workspace & Structured Rx Pad */
.ml-emr-header {{
  border-radius: 18px;
  padding: 14px 16px;
  background: linear-gradient(135deg, #F0F6FF 0%, var(--color-background-surface) 100%);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}}
.ml-soap-card {{
  border-radius: 18px;
  padding: 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-soap-row {{
  display: flex;
  flex-direction: column;
  gap: 6px;
}}
.ml-soap-label-row {{
  display: flex;
  align-items: center;
  gap: 8px;
}}
.ml-soap-badge {{
  width: 24px;
  height: 24px;
  border-radius: 8px;
  background: var(--color-accent-muted);
  color: var(--color-clinical-indigo);
  font-size: 12px;
  font-weight: 800;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-rx-chip-bar {{
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}}
.ml-rx-chip {{
  border: 1px solid var(--color-border);
  background: var(--color-background-muted);
  color: var(--color-text-secondary);
  border-radius: var(--radius-full);
  padding: 6px 11px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}}
.ml-rx-chip.is-active {{
  border-color: var(--color-clinical-indigo);
  background: var(--color-clinical-indigo);
  color: #FFFFFF;
}}
.ml-rx-med-card {{
  border-radius: 14px;
  padding: 10px 12px;
  background: color-mix(in srgb, var(--color-info-muted) 45%, var(--color-background-surface));
  border: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-rx-remove {{
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 0;
  background: var(--color-error-muted);
  color: var(--color-error);
  font-size: 15px;
  font-weight: 800;
  cursor: pointer;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}

/* Clean Consultation Completed & Earnings Settlement Modal */
.ml-celebrate-overlay {{
  position: fixed;
  inset: 0;
  z-index: 9998;
  background: rgba(15, 23, 42, 0.56);
  backdrop-filter: blur(8px);
  display: grid;
  place-items: center;
  padding: 20px;
  animation: mlFadeOverlay 180ms ease both;
}}
@keyframes mlFadeOverlay {{
  from {{ opacity: 0; }}
  to {{ opacity: 1; }}
}}
.ml-celebrate-card {{
  position: relative;
  width: 100%;
  max-width: 390px;
  border-radius: 24px;
  padding: 24px 20px 20px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 24px 56px rgba(15, 23, 42, 0.28);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  text-align: left;
  gap: 18px;
  animation: mlCelebratePop 260ms cubic-bezier(.16, 1, .3, 1) both;
}}
@keyframes mlCelebratePop {{
  0% {{ opacity: 0; transform: scale(0.95) translateY(10px); }}
  100% {{ opacity: 1; transform: scale(1) translateY(0); }}
}}
.ml-celebrate-head {{
  display: flex;
  align-items: center;
  gap: 14px;
}}
.ml-celebrate-badge {{
  width: 48px;
  height: 48px;
  border-radius: 15px;
  background: #ECFDF5;
  border: 1px solid color-mix(in srgb, #10B981 30%, transparent);
  color: #059669;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
@media (prefers-color-scheme: dark) {{
.ml-celebrate-badge {{
  background: rgba(16, 185, 129, 0.14);
  color: #34D399;
}}
}}
.ml-celebrate-check {{
  stroke-dasharray: 48;
  stroke-dashoffset: 48;
  animation: mlCheckDraw 420ms 100ms cubic-bezier(.2, .8, .2, 1) forwards;
}}
@keyframes mlCheckDraw {{
  to {{ stroke-dashoffset: 0; }}
}}
.ml-celebrate-eyebrow {{
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #059669;
}}
@media (prefers-color-scheme: dark) {{
.ml-celebrate-eyebrow {{
  color: #34D399;
}}
}}
.ml-celebrate-title {{
  margin: 2px 0 0;
  font-size: 20px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--color-text-primary);
}}
.ml-celebrate-sub {{
  margin: 3px 0 0;
  font-size: 13.5px;
  color: var(--color-text-secondary);
}}
.ml-celebrate-receipt {{
  width: 100%;
  border-radius: 16px;
  padding: 14px 16px;
  background: var(--color-background-subtle);
  border: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-celebrate-row {{
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}}
.ml-celebrate-label {{
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
}}
.ml-celebrate-amount {{
  font-size: 23px;
  font-weight: 850;
  letter-spacing: -0.025em;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  color: #059669;
}}
@media (prefers-color-scheme: dark) {{
.ml-celebrate-amount {{
  color: #34D399;
}}
}}
.ml-celebrate-balance {{
  font-size: 14.5px;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
}}
.ml-celebrate-divider {{
  height: 1px;
  background: var(--color-border);
}}
.ml-celebrate-actions {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  width: 100%;
}}
.ml-celebrate-actions .ml-button {{
  border-radius: 12px;
  min-height: 46px;
}}

/* PhonePe-Style Wallet & Earning Ledger List */
.ml-txn-list {{
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
  overflow: hidden;
}}
.ml-txn-row {{
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 15px;
}}
.ml-txn-row + .ml-txn-row {{
  border-top: 1px solid var(--color-border);
}}
.ml-txn-icon {{
  width: 42px;
  height: 42px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}}
.ml-txn-icon.is-credit {{
  background: #ECFDF5;
  color: #059669;
  border: 1px solid color-mix(in srgb, #10B981 24%, transparent);
}}
.ml-txn-icon.is-debit {{
  background: color-mix(in srgb, var(--color-clinical-indigo) 8%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
  border: 1px solid var(--color-border);
}}
@media (prefers-color-scheme: dark) {{
.ml-txn-icon.is-credit {{
  background: rgba(16, 185, 129, 0.14);
  color: #34D399;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-txn-icon.is-debit {{
  background: #1E293B;
  color: #93C5FD;
}}
}}
.ml-txn-body {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}}
.ml-txn-title {{
  font-size: 14.5px;
  font-weight: 700;
  color: var(--color-text-primary);
  line-height: 1.3;
  letter-spacing: -0.01em;
}}
.ml-txn-sub {{
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.35;
}}
.ml-txn-right {{
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  flex-shrink: 0;
  text-align: right;
}}
.ml-txn-amt {{
  font-size: 15.5px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
}}
.ml-txn-amt.is-credit {{
  color: var(--color-text-primary);
}}
.ml-txn-amt.is-debit {{
  color: var(--color-text-primary);
}}
@media (prefers-color-scheme: dark) {{
.ml-txn-amt.is-credit {{
  color: #F8FAFC;
}}
}}
.ml-txn-status {{
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 650;
  color: var(--color-text-secondary);
}}
.ml-txn-status.is-credit {{
  color: var(--color-text-secondary);
}}
@media (prefers-color-scheme: dark) {{
.ml-txn-status.is-credit {{
  color: var(--color-text-secondary);
}}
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

/* Patient Wallet (Obsidian & Champagne Gold Card) */
.ml-wallet-hero {{
  position: relative;
  overflow: hidden;
  border-radius: 22px;
  padding: 20px 20px 18px;
  background: radial-gradient(circle at 88% 12%, rgba(212, 175, 55, 0.18), transparent 46%),
              linear-gradient(142deg, #11161C 0%, #1B232B 56%, #13221F 100%);
  border: 1px solid rgba(212, 175, 55, 0.34);
  color: #F8FAFC;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: 0 14px 32px rgba(15, 23, 42, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}}
.ml-wallet-card-top {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-wallet-brand-lockup {{
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #E2C97D;
}}
.ml-wallet-chip {{
  width: 28px;
  height: 20px;
  border-radius: 5px;
  background: linear-gradient(135deg, #F3DE9A 0%, #C89E36 100%);
  box-shadow: inset 0 0 0 1px rgba(17, 22, 28, 0.35);
}}
.ml-wallet-balance {{
  margin: 0;
  font-size: 36px;
  font-weight: 850;
  letter-spacing: -0.03em;
  line-height: 1.05;
  color: #FFFFFF;
  font-variant-numeric: tabular-nums;
}}
.ml-wallet-meta-row {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.09);
  font-size: 12px;
  font-weight: 600;
  color: rgba(248, 250, 252, 0.78);
}}
.ml-wallet-presets {{
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}}
.ml-wallet-preset-chip {{
  min-height: 42px;
  border-radius: 12px;
  border: 1px solid var(--color-border-emphasized);
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  font-size: 13px;
  font-weight: 750;
  cursor: pointer;
}}
.ml-wallet-preset-chip.is-active {{
  border-color: #B4831D;
  background: #FEF9EC;
  color: #8A610C;
}}
.ml-wallet-bar {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 13px;
  border-radius: 14px;
  background: #F8FAFC;
  border: 1px solid var(--color-border);
}}
.ml-wallet-bar.is-low {{
  background: #FFF7ED;
  border-color: #FED7AA;
}}
.ml-wallet-tx-credit {{
  color: #059669;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}}
@media (prefers-color-scheme: dark) {{
.ml-wallet-tx-credit {{
  color: #34D399;
}}
}}
.ml-wallet-tx-debit {{
  color: var(--color-text-primary);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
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
  border-color: rgba(5, 150, 105, 0.35);
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, var(--color-background-surface) 65%);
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
.ml-auth-shell {{
  min-height: 100dvh;
  width: 100%;
  background:
    radial-gradient(circle at 12% 4%, rgba(35, 51, 142, 0.11) 0%, transparent 44%),
    radial-gradient(circle at 90% 10%, rgba(190, 29, 60, 0.08) 0%, transparent 38%),
    var(--color-background-canvas);
}}
@media (prefers-color-scheme: dark) {{
.ml-auth-shell {{
  background:
    radial-gradient(circle at 14% 4%, rgba(96, 128, 255, 0.16) 0%, transparent 45%),
    radial-gradient(circle at 90% 12%, rgba(225, 29, 72, 0.12) 0%, transparent 38%),
    var(--color-background-canvas);
}}
}}
.ml-auth-main {{
  width: 100%;
  max-width: 480px;
  margin: 0 auto;
  padding: calc(18px + env(safe-area-inset-top, 0px)) 16px calc(36px + env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  gap: 16px;
  animation: mlOnboardArtIn 420ms cubic-bezier(.22, 1, .36, 1) both;
}}
.ml-auth-hero {{
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 6px 8px 2px;
}}
.ml-auth-eyebrow-pill {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-clinical-indigo) 10%, var(--color-background-surface));
  border: 1px solid color-mix(in srgb, var(--color-clinical-indigo) 20%, var(--color-border));
  color: var(--color-clinical-indigo);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}}
.ml-auth-eyebrow-pill.is-doctor {{
  background: color-mix(in srgb, var(--color-accent) 10%, var(--color-background-surface));
  border-color: color-mix(in srgb, var(--color-accent) 22%, var(--color-border));
  color: var(--color-accent);
}}
.ml-auth-card {{
  background: var(--color-background-surface);
  border: 1px solid color-mix(in srgb, var(--color-clinical-indigo) 12%, var(--color-border));
  border-radius: 26px;
  padding: 20px 18px;
  box-shadow: 0 22px 52px rgba(16, 30, 90, 0.08), 0 4px 14px rgba(15, 23, 42, 0.04);
  display: flex;
  flex-direction: column;
  gap: 14px;
}}
@media (prefers-color-scheme: dark) {{
.ml-auth-card {{
  box-shadow: 0 22px 52px rgba(0, 0, 0, 0.36);
}}
}}
.ml-auth-seg {{
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: 16px;
  background: var(--color-background-subtle);
  border: 1px solid var(--color-border);
}}
.ml-auth-seg-btn {{
  min-height: 40px;
  border: none;
  border-radius: 12px;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 13.5px;
  font-weight: 700;
  cursor: pointer;
  transition: all 180ms cubic-bezier(.22, 1, .36, 1);
}}
.ml-auth-seg-btn.is-active {{
  background: var(--color-background-surface);
  color: var(--color-clinical-indigo);
  box-shadow: 0 3px 10px rgba(16, 30, 90, 0.09);
}}
@media (prefers-color-scheme: dark) {{
.ml-auth-seg-btn.is-active {{
  color: var(--color-text-primary);
}}
}}
.ml-auth-input-wrap {{
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 50px;
  padding: 0 13px;
  border-radius: 15px;
  background: var(--color-background-subtle);
  border: 1.5px solid var(--color-border);
  transition: border-color 160ms ease, box-shadow 160ms ease, background 160ms ease;
}}
.ml-auth-input-wrap:focus-within {{
  background: var(--color-background-surface);
  border-color: var(--color-clinical-indigo);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-clinical-indigo) 12%, transparent);
}}
.ml-auth-input-icon {{
  color: var(--color-text-tertiary);
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}}
.ml-auth-input-wrap:focus-within .ml-auth-input-icon {{
  color: var(--color-clinical-indigo);
}}
.ml-auth-input-ctrl {{
  flex: 1;
  min-width: 0;
  width: 100%;
  min-height: 46px;
  border: 0;
  outline: none;
  box-shadow: none;
  background: transparent;
  color: var(--color-text-primary);
  font-size: 14.5px;
  font-weight: 600;
  padding: 10px 0;
}}
.ml-auth-input-ctrl::placeholder {{
  color: var(--color-text-tertiary);
  font-weight: 500;
}}
.ml-auth-eye-btn {{
  border: none;
  background: transparent;
  padding: 6px;
  border-radius: 8px;
  color: var(--color-text-tertiary);
  font-size: 12px;
  font-weight: 750;
  cursor: pointer;
  flex-shrink: 0;
}}
.ml-auth-eye-btn:hover {{
  color: var(--color-text-primary);
}}
.ml-auth-strength-bar {{
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
  margin-top: 4px;
}}
.ml-auth-strength-seg {{
  height: 4px;
  border-radius: 999px;
  background: var(--color-border);
  transition: background 180ms ease;
}}
.ml-auth-strength-seg.is-weak {{ background: #EF4444; }}
.ml-auth-strength-seg.is-mid {{ background: #F59E0B; }}
.ml-auth-strength-seg.is-strong {{ background: #10B981; }}
.ml-auth-bento-strip {{
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}}
.ml-auth-bento-pill {{
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  padding: 13px 8px;
  border-radius: 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 6px 18px rgba(16, 30, 90, 0.04);
}}
.ml-auth-bento-pill strong {{
  font-size: 12px;
  font-weight: 750;
  color: var(--color-text-primary);
  line-height: 1.2;
}}
.ml-auth-bento-pill span {{
  font-size: 11px;
  color: var(--color-text-secondary);
  line-height: 1.25;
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
.ml-auth-brand.is-centered {{
  flex-direction: column;
  justify-content: center;
  text-align: center;
  gap: 10px;
  padding: 6px 0 4px;
}}
.ml-auth-brand-image {{
  width: 54px;
  height: 54px;
  border-radius: 16px;
  object-fit: cover;
  background: #FFFFFF;
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
}}
.ml-auth-brand.is-centered .ml-auth-brand-image {{
  width: 70px;
  height: 70px;
  border-radius: 22px;
  box-shadow: 0 14px 32px rgba(35, 51, 142, 0.16), 0 0 0 5px color-mix(in srgb, var(--color-clinical-indigo) 7%, transparent);
}}
.ml-auth-brand-name {{
  font-size: 24px;
  font-weight: 850;
  letter-spacing: -0.03em;
  color: var(--color-clinical-indigo);
  line-height: 1.15;
}}
.ml-auth-intro, .ml-auth-heading {{ display: flex; flex-direction: column; gap: 6px; }}
.ml-auth-intro.is-centered, .ml-auth-heading.is-centered {{ align-items: center; text-align: center; }}
.ml-auth-subtitle {{
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--color-text-secondary);
  max-width: 340px;
}}
.ml-inline-link-btn {{
  display: inline;
  border: 0;
  background: transparent;
  padding: 0;
  margin: 0;
  font: inherit;
  color: var(--color-accent);
  font-weight: 700;
  text-decoration: underline;
  cursor: pointer;
}}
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
  background: color-mix(in srgb, var(--color-clinical-indigo) 9%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
  display: grid;
  place-items: center;
  flex-shrink: 0;
  font-weight: 800;
}}
@media (prefers-color-scheme: dark) {{
.ml-auth-feature-icon {{
  background: #1E293B;
  color: #93C5FD;
}}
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
  border-radius: 15px;
  background: var(--color-error-muted);
  border: 1px solid color-mix(in srgb, var(--color-error) 20%, transparent);
  color: var(--color-error);
  font-size: 13px;
  font-weight: 800;
  text-decoration: none;
}}
.ml-auth-footnote {{ margin: 0; font-size: 12px; color: var(--color-text-tertiary); text-align: center; line-height: 1.45; }}
.ml-auth-success-icon {{
  width: 60px;
  height: 60px;
  border-radius: 20px;
  background: var(--color-accent-muted);
  color: var(--color-accent);
  display: grid;
  place-items: center;
  font-size: 26px;
}}
.ml-onboarding-back, .ml-auth-back, .ml-info-back {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--color-border) 88%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-background-surface) 94%, transparent);
  color: var(--color-text-primary);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.07);
  cursor: pointer;
  flex-shrink: 0;
  -webkit-tap-highlight-color: transparent;
  transition: transform 180ms cubic-bezier(.22, 1, .36, 1), background-color 180ms ease, border-color 180ms ease;
}}
.ml-onboarding-back:active, .ml-auth-back:active, .ml-info-back:active {{ transform: scale(0.96); }}
.ml-auth-back:hover, .ml-info-back:hover, .ml-onboarding-back:not(.is-hidden):hover {{
  background: var(--color-background-subtle);
  border-color: color-mix(in srgb, var(--color-clinical-indigo) 30%, var(--color-border));
}}

/* Full-Screen Brand Splash Screens */
.ml-splash {{
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: grid;
  place-items: center;
  padding: 32px;
}}
.ml-splash--patient {{
  background: radial-gradient(circle at 50% 42%, #FFFFFF 0%, #FFF7F7 70%, #FEE2E2 100%);
}}
.ml-splash--doctor {{
  background: radial-gradient(circle at 50% 42%, #DC2626 0%, #B91C1C 62%, #881313 100%);
}}
.ml-splash-inner {{
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  text-align: center;
}}
.ml-splash-logo {{
  width: 112px;
  height: 112px;
  border-radius: 28px;
  object-fit: cover;
  box-shadow: 0 20px 48px rgba(15, 23, 42, 0.22);
  animation: mlSplashReveal 420ms var(--ease-standard) both;
}}
.ml-splash-title {{
  font-size: 27px;
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.1;
  animation: mlSplashReveal 480ms var(--ease-standard) both;
}}
.ml-splash-title.is-patient {{
  color: #23338E;
}}
.ml-splash-title.is-doctor {{
  color: #FFFFFF;
  text-shadow: 0 2px 12px rgba(0, 0, 0, 0.18);
}}
@keyframes mlSplashReveal {{
  0% {{ opacity: 0; transform: scale(0.86); }}
  100% {{ opacity: 1; transform: scale(1); }}
}}

/* Floating White Capsule Bottom Navigation Bar with Solid Indigo Active Pill */
.ml-bottom-nav, .ml-care-nav {{
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: calc(10px + env(safe-area-inset-bottom, 0px));
  z-index: 45;
  width: calc(100% - 28px);
  max-width: 650px;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 2px;
  padding: 5px;
  border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.96);
  border: 1px solid var(--color-border);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12);
}}
.ml-nav-item, .ml-care-nav-item {{
  position: relative;
  border: 0;
  background: transparent;
  min-height: 46px;
  padding: 5px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  font-size: 10.5px;
  font-weight: 680;
  color: var(--color-text-secondary);
  cursor: pointer;
  border-radius: var(--radius-full);
  transition: background var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}}
.ml-nav-item.is-active, .ml-care-nav-item.is-active {{
  background: var(--color-clinical-indigo);
  color: #FFFFFF;
  font-weight: 750;
  box-shadow: 0 4px 12px rgba(35, 51, 142, 0.28);
}}
.ml-nav-icon, .ml-care-nav-icon {{
  display: grid;
  place-items: center;
  line-height: 1;
}}
.ml-nav-badge {{
  position: absolute;
  top: 4px;
  right: 12px;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: var(--radius-full);
  background: var(--color-error);
  color: #FFFFFF;
  font-size: 9.5px;
  font-weight: 800;
  display: grid;
  place-items: center;
}}

/* Help & Support Interactive FAQ Accordion */
.ml-faq-card {{
  display: grid;
  gap: 12px;
}}
.ml-faq-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}}
.ml-faq-head h2 {{
  margin: 0;
}}
.ml-faq-sub {{
  font-size: 11.5px;
  font-weight: 750;
  color: var(--color-clinical-indigo);
  background: color-mix(in srgb, var(--color-clinical-indigo) 10%, transparent);
  padding: 4px 9px;
  border-radius: 999px;
}}
.ml-faq-list {{
  display: grid;
  gap: 8px;
}}
.ml-faq-item {{
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-background-body);
  overflow: hidden;
}}
.ml-faq-item.is-open {{
  border-color: color-mix(in srgb, var(--color-clinical-indigo) 38%, var(--color-border));
  background: var(--color-background-surface);
}}
.ml-faq-q {{
  width: 100%;
  padding: 12px 13px;
  background: transparent;
  border: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  text-align: left;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--color-text-primary);
  cursor: pointer;
}}
.ml-faq-chev {{
  color: var(--color-text-tertiary);
  display: inline-flex;
  transition: transform 180ms ease;
  flex-shrink: 0;
}}
.ml-faq-chev.is-open {{
  transform: rotate(180deg);
  color: var(--color-clinical-indigo);
}}
.ml-faq-a {{
  margin: 0;
  padding: 0 13px 13px;
  font-size: 12.8px;
  line-height: 1.5;
  color: var(--color-text-secondary);
}}

/* Floating Walk & Earn Round Button */
.ml-walk-fab {{
  position: fixed;
  right: 16px;
  bottom: 92px;
  z-index: 94;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  transform: translateY(0) scale(1);
  opacity: 1;
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease;
}}
.ml-walk-fab.is-hidden {{
  transform: translateY(28px) scale(0.74);
  opacity: 0;
  pointer-events: none;
}}
.ml-walk-fab-orb {{
  position: relative;
  width: 60px;
  height: 60px;
  border-radius: 999px;
  padding: 2px;
  background: #FFFFFF;
  box-shadow: 0 10px 24px rgba(16, 30, 90, 0.18), 0 0 0 1.5px #E2E8F0;
  display: grid;
  place-items: center;
}}
.ml-walk-fab-img {{
  width: 100%;
  height: 100%;
  border-radius: 999px;
  object-fit: cover;
  display: block;
}}
.ml-walk-fab-label {{
  padding: 3px 9px;
  border-radius: 999px;
  background: #101E5A;
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: #FFFFFF;
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.01em;
  white-space: nowrap;
  box-shadow: 0 4px 12px rgba(16, 30, 90, 0.24);
}}

/* Walk & Earn Workspace (Flagship Clinical Fintech Fitness Surface) */
.ml-walk-topbar {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-walk-sensor-pill {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 750;
  background: #E8F7EE;
  color: #0F8A4B;
  border: 1px solid rgba(15, 138, 75, 0.18);
}}
.ml-walk-sensor-pill.is-pending {{
  background: #FEF5E7;
  color: #B45309;
  border-color: rgba(180, 83, 9, 0.22);
}}
.ml-walk-sensor-dot {{
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
  box-shadow: 0 0 0 3px rgba(15, 138, 75, 0.18);
}}
.ml-walk-hero {{
  position: relative;
  overflow: hidden;
  border-radius: 24px;
  padding: 18px;
  background: linear-gradient(155deg, #FFFFFF 0%, #F4F8FF 58%, #EAF3FF 100%);
  border: 1px solid #DCE6F4;
  color: var(--color-text-primary);
  display: grid;
  gap: 16px;
  box-shadow: 0 14px 32px rgba(16, 30, 90, 0.08);
}}
.ml-walk-hero-row {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}}
.ml-walk-ring-wrap {{
  position: relative;
  width: 116px;
  height: 116px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  background: #FFFFFF;
  border-radius: 999px;
  box-shadow: 0 8px 22px rgba(16, 30, 90, 0.10), inset 0 0 0 1px #E6EEF8;
}}
.ml-walk-ring-svg {{
  width: 116px;
  height: 116px;
  transform: rotate(-90deg);
}}
.ml-walk-ring-center {{
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
}}
.ml-walk-ring-val {{
  font-size: 21px;
  font-weight: 850;
  line-height: 1.04;
  color: #101E5A;
  font-variant-numeric: tabular-nums;
}}
.ml-walk-ring-cap {{
  font-size: 10px;
  font-weight: 700;
  color: var(--color-text-tertiary);
  letter-spacing: 0.02em;
  margin-top: 3px;
}}
.ml-walk-stats-col {{
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 7px;
}}
.ml-walk-eyebrow-row {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  padding: 4px 10px;
  border-radius: 999px;
  background: #FFFFFF;
  border: 1px solid #DCE7F5;
  font-size: 11.5px;
  font-weight: 750;
  color: #1976D2;
}}
.ml-walk-coin-row {{
  display: flex;
  align-items: center;
  gap: 8px;
}}
.ml-walk-coin-val {{
  margin: 0;
  font-size: 27px;
  font-weight: 850;
  letter-spacing: -0.025em;
  line-height: 1.08;
  color: #0F172A;
  font-variant-numeric: tabular-nums;
}}
.ml-walk-coin-sub {{
  font-size: 12px;
  font-weight: 650;
  color: var(--color-text-secondary);
}}
.ml-walk-milestone-wrap {{
  display: grid;
  gap: 4px;
  margin-top: 2px;
}}
.ml-walk-milestone-track {{
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: #E2EAF4;
  overflow: hidden;
}}
.ml-walk-milestone-fill {{
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #101E5A 0%, #0AA6D8 100%);
  transition: width 280ms var(--ease-standard);
}}
.ml-walk-kpi-row {{
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border-radius: 15px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid #E3EBF5;
  overflow: hidden;
}}
.ml-walk-kpi-cell {{
  padding: 10px 6px;
  display: grid;
  gap: 2px;
  text-align: center;
}}
.ml-walk-kpi-cell + .ml-walk-kpi-cell {{
  border-left: 1px solid #E8EEF5;
}}
.ml-walk-kpi-cell strong {{
  font-size: 14px;
  font-weight: 850;
  color: #101E5A;
  font-variant-numeric: tabular-nums;
}}
.ml-walk-kpi-cell span {{
  font-size: 10px;
  font-weight: 650;
  color: var(--color-text-tertiary);
}}
.ml-walk-quick-chips {{
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}}
.ml-walk-quick-chip {{
  border: 1px solid #DBE4F0;
  background: #F8FAFC;
  color: #101E5A;
  border-radius: 999px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 750;
  cursor: pointer;
}}
.ml-walk-quick-chip:active {{
  background: #EAF3FF;
  border-color: #1976D2;
}}
.ml-walk-quick-chip.is-active {{
  background: #101E5A;
  color: #FFFFFF;
  border-color: #101E5A;
}}
.ml-walk-manual-toggle {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 12px;
  border-radius: 10px;
  border: 1px dashed #CBD5E1;
  background: #F8FAFC;
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}}
.ml-walk-day-bar {{
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: #E2E8F0;
  overflow: hidden;
  margin-top: 3px;
}}
.ml-walk-day-bar > span {{
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #101E5A, #0AA6D8);
}}

/* Segmented Capsule Switcher (7D | 14D | 30D & Channels) */
.ml-seg-control {{
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 999px;
  background: #F1F5F9;
  border: 1px solid #E2E8F0;
  gap: 2px;
}}
.ml-seg-control.is-full {{
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  width: 100%;
}}
.ml-seg-btn {{
  min-height: 30px;
  padding: 0 11px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #64748B;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
  transition: background 160ms ease, color 160ms ease, box-shadow 160ms ease;
  white-space: nowrap;
}}
.ml-seg-btn.is-active {{
  background: #FFFFFF;
  color: #101E5A;
  font-weight: 800;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08);
}}

/* Interactive SVG Activity Graph */
.ml-walk-chart-card {{
  display: grid;
  gap: 14px;
}}
.ml-walk-tooltip {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 14px;
  background: #F6F9FE;
  border: 1px solid #E2EBF8;
}}
.ml-walk-tooltip-val {{
  font-size: 15px;
  font-weight: 850;
  color: #101E5A;
  font-variant-numeric: tabular-nums;
}}
.ml-walk-svg-chart {{
  width: 100%;
  height: auto;
  display: block;
  overflow: visible;
}}
.ml-walk-date-strip {{
  display: flex;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding-bottom: 2px;
}}
.ml-walk-date-strip::-webkit-scrollbar {{ display: none; }}
.ml-walk-date-pill {{
  flex: 0 0 auto;
  min-width: 72px;
  padding: 8px 10px;
  border-radius: 12px;
  border: 1px solid var(--color-border);
  background: var(--color-background-surface);
  display: grid;
  gap: 2px;
  text-align: center;
  cursor: pointer;
  transition: border-color 150ms ease, background 150ms ease;
}}
.ml-walk-date-pill.is-active {{
  border-color: var(--color-clinical-indigo);
  background: #EEF2FF;
}}
.ml-walk-date-pill strong {{
  font-size: 12px;
  font-weight: 800;
  color: var(--color-text-primary);
}}
.ml-walk-date-pill span {{
  font-size: 10.5px;
  font-weight: 650;
  color: var(--color-clinical-indigo);
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-hero {{
  background: linear-gradient(180deg, #162033 0%, #111827 50%);
  border-color: rgba(148, 163, 184, 0.16);
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-ring-wrap {{
  background: #0F172A;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-ring-val,
.ml-walk-coin-val,
.ml-walk-kpi-cell strong {{
  color: #F8FAFC;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-kpi-row,
.ml-walk-tooltip,
.ml-seg-control {{
  background: #1E293B;
  border-color: rgba(148, 163, 184, 0.18);
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-kpi-cell + .ml-walk-kpi-cell {{
  border-left-color: rgba(148, 163, 184, 0.16);
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-seg-btn.is-active {{
  background: #0F172A;
  color: #FFFFFF;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-eyebrow-row,
.ml-walk-quick-chip,
.ml-walk-manual-toggle,
.ml-walk-date-pill {{
  background: #1E293B;
  border-color: rgba(148, 163, 184, 0.22);
  color: #E2E8F0;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-date-pill.is-active {{
  background: #1E3A5F;
  border-color: #0AA6D8;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-date-pill span {{
  color: #38BDF8;
}}
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-milestone-track,
.ml-walk-day-bar {{
  background: #334155;
}}
}}

/* Live Multilingual Audio Transcriber & Conversation Summary */
.ml-tx-card {{
  border-radius: 18px;
  border: 1px solid var(--color-border);
  background: var(--color-background-surface);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.05);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}}
.ml-tx-header {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}}
.ml-tx-title-wrap {{
  display: flex;
  align-items: center;
  gap: 8px;
}}
.ml-tx-live-badge {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: rgba(16, 185, 129, 0.12);
  color: #047857;
}}
.ml-tx-live-badge.is-paused {{
  background: rgba(100, 116, 139, 0.14);
  color: var(--color-text-secondary);
}}
.ml-tx-live-dot {{
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #10B981;
  animation: ml-pulse 1.5s ease-in-out infinite;
}}
.ml-tx-lang-row {{
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}}
.ml-tx-lang-btn {{
  border: 1px solid var(--color-border);
  background: var(--color-background-subtle);
  color: var(--color-text-secondary);
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  transition: all 140ms ease;
}}
.ml-tx-lang-btn.is-active {{
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: #FFFFFF;
}}
.ml-tx-stream {{
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 260px;
  overflow-y: auto;
  padding: 4px 2px;
}}
.ml-tx-turn {{
  border-radius: 12px;
  padding: 9px 11px;
  border: 1px solid var(--color-border);
  background: var(--color-background-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}}
.ml-tx-turn--doctor {{
  border-left: 3px solid #23338E;
  background: rgba(35, 51, 142, 0.045);
}}
.ml-tx-turn--patient {{
  border-left: 3px solid #0F766E;
  background: rgba(15, 118, 110, 0.045);
}}
.ml-tx-turn-meta {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}}
.ml-tx-role-pill {{
  font-weight: 800;
  color: var(--color-text-primary);
}}
.ml-tx-turn--doctor .ml-tx-role-pill {{ color: #23338E; }}
.ml-tx-turn--patient .ml-tx-role-pill {{ color: #0F766E; }}
.ml-tx-lang-tag {{
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.16);
  color: var(--color-text-secondary);
}}
.ml-tx-text {{
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  color: var(--color-text-primary);
}}
.ml-tx-gloss {{
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  color: var(--color-text-secondary);
  font-style: italic;
}}
.ml-tx-summary-card {{
  border-radius: 12px;
  padding: 10px 12px;
  border: 1px solid rgba(35, 51, 142, 0.16);
  background: rgba(35, 51, 142, 0.04);
  display: flex;
  flex-direction: column;
  gap: 5px;
}}
.ml-tx-summary-title {{
  font-size: 11px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-primary);
}}
.ml-tx-summary-list {{
  margin: 2px 0 0 16px;
  padding: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
}}
@media (prefers-color-scheme: dark) {{
.ml-tx-turn--doctor .ml-tx-role-pill {{ color: #93C5FD; }}
}}
@media (prefers-color-scheme: dark) {{
.ml-tx-turn--patient .ml-tx-role-pill {{ color: #5EEAD4; }}
}}
@media (prefers-color-scheme: dark) {{
.ml-tx-summary-card {{ background: rgba(30, 58, 138, 0.18); border-color: rgba(147, 197, 253, 0.22); }}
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

/* MedLive Clinical Call Stage, Activity Timeline & Visit Summary (exact palette tokens) */
.ml-call-stage {{
  position: relative;
  border-radius: var(--radius-card);
  padding: 20px 18px 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  border-top: 3px solid var(--color-clinical-indigo);
  color: var(--color-text-primary);
  box-shadow: var(--shadow-medium);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
}}
.ml-call-stage-top {{
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 700;
  color: var(--color-text-secondary);
}}
.ml-call-avatar-halo {{
  width: 70px;
  height: 70px;
  border-radius: 50%;
  background: var(--color-info-muted);
  border: 1.5px solid color-mix(in srgb, var(--color-clinical-indigo) 26%, var(--color-border));
  box-shadow: 0 0 0 8px color-mix(in srgb, var(--color-accent-muted) 65%, transparent);
  display: grid;
  place-items: center;
  color: var(--color-clinical-indigo);
  font-size: 24px;
  font-weight: 800;
}}
.ml-call-stage-title {{
  margin: 0;
  font-size: 19px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--color-text-primary);
}}
.ml-call-stage-sub {{
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}}
.ml-call-wave {{
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 16px;
}}
.ml-call-wave span {{
  display: block;
  width: 3px;
  border-radius: 999px;
  background: var(--color-clinical-indigo);
  animation: ml-wave-bar 1.1s ease-in-out infinite;
}}
.ml-call-wave span:nth-child(1) {{ height: 7px; animation-delay: 0ms; }}
.ml-call-wave span:nth-child(2) {{ height: 14px; animation-delay: 160ms; }}
.ml-call-wave span:nth-child(3) {{ height: 10px; animation-delay: 320ms; }}
.ml-call-wave span:nth-child(4) {{ height: 15px; animation-delay: 480ms; }}
.ml-call-wave span:nth-child(5) {{ height: 8px; animation-delay: 640ms; }}
@keyframes ml-wave-bar {{
  0%, 100% {{ transform: scaleY(0.55); opacity: 0.65; }}
  50% {{ transform: scaleY(1.15); opacity: 1; }}
}}
.ml-call-deck {{
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding-top: 4px;
}}
.ml-call-deck-btn {{
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  background: transparent;
  border: none;
  color: var(--color-text-secondary);
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
  padding: 4px 0;
}}
.ml-call-deck-orb {{
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--color-background-muted);
  border: 1px solid var(--color-border-emphasized);
  display: grid;
  place-items: center;
  color: var(--color-text-primary);
  transition: transform 140ms ease, background 140ms ease;
}}
.ml-call-deck-btn.is-active .ml-call-deck-orb {{
  background: var(--color-clinical-indigo);
  border-color: var(--color-clinical-indigo);
  color: var(--color-on-accent);
}}
.ml-call-deck-btn.is-hangup .ml-call-deck-orb {{
  background: var(--color-error);
  border-color: var(--color-error);
  color: var(--color-on-accent);
  box-shadow: 0 6px 16px color-mix(in srgb, var(--color-error) 34%, transparent);
}}
.ml-filter-bar {{
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 2px;
  scrollbar-width: none;
}}
.ml-filter-bar::-webkit-scrollbar {{ display: none; }}
.ml-filter-chip {{
  flex-shrink: 0;
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid var(--color-border);
  background: var(--color-background-surface);
  color: var(--color-text-secondary);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  transition: all 140ms ease;
}}
.ml-filter-chip.is-active {{
  background: var(--color-clinical-indigo);
  border-color: var(--color-clinical-indigo);
  color: #FFFFFF;
}}
.ml-visit-card {{
  border-radius: 20px;
  padding: 15px 16px;
  background: var(--color-background-card);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-low);
  display: flex;
  flex-direction: column;
  gap: 11px;
}}
.ml-visit-card.is-live {{
  border-color: color-mix(in srgb, var(--color-clinical-indigo) 38%, var(--color-border));
  background: color-mix(in srgb, var(--color-info-muted) 28%, var(--color-background-card));
}}
.ml-visit-head {{
  display: flex;
  align-items: center;
  gap: 12px;
}}
.ml-visit-avatar {{
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--color-clinical-indigo) 12%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
  display: grid;
  place-items: center;
  font-size: 16px;
  font-weight: 800;
  flex-shrink: 0;
}}
.ml-visit-meta {{
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}}
.ml-visit-title {{
  margin: 0;
  font-size: 15px;
  font-weight: 800;
  color: var(--color-text-primary);
}}
.ml-visit-sub {{
  margin: 0;
  font-size: 12.5px;
  color: var(--color-text-secondary);
}}
.ml-visit-tag {{
  font-size: 11px;
  font-weight: 700;
  color: var(--color-text-secondary);
  background: var(--color-background-subtle);
  padding: 4px 10px;
  border-radius: 999px;
  flex-shrink: 0;
}}
.ml-step-strip {{
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}}
.ml-step-pill {{
  border-radius: 14px;
  padding: 10px 8px;
  background: var(--color-background-subtle);
  border: 1px solid var(--color-border);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}}
.ml-step-pill strong {{ font-size: 11.5px; color: var(--color-text-primary); }}
.ml-step-pill span {{ font-size: 10.5px; color: var(--color-text-secondary); }}
.ml-symptom-quick-row {{
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}}
.ml-symptom-quick-chip {{
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--color-border);
  background: var(--color-background-subtle);
  color: var(--color-text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}}
.ml-soap-summary-grid {{
  display: grid;
  gap: 8px;
}}
.ml-soap-summary-item {{
  padding: 10px 12px;
  border-radius: 14px;
  background: var(--color-background-subtle);
  border: 1px solid var(--color-border);
  display: grid;
  gap: 2px;
}}

/* First-Time 3-Slide Minimalist Editorial Onboarding (Screenshot-Inspired + MedLive Design Tokens) */
@keyframes mlOnboardArtIn {{
  from {{
    opacity: 0;
    transform: translate3d(0, 12px, 0) scale(0.965);
  }}
  to {{
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }}
}}
@keyframes mlOnboardTitleIn {{
  from {{
    opacity: 0;
    transform: translate3d(0, 10px, 0);
  }}
  to {{
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }}
}}
.ml-onboarding-shell {{
  position: fixed;
  inset: 0;
  z-index: 10000;
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  min-height: 100vh;
  min-height: 100svh;
  max-height: 100dvh;
  max-width: none;
  margin: 0;
  padding: calc(12px + env(safe-area-inset-top, 0px)) max(20px, calc((100vw - 480px) / 2 + 22px)) calc(14px + env(safe-area-inset-bottom, 0px));
  display: grid;
  grid-template-rows: auto minmax(148px, 1fr) auto;
  gap: clamp(8px, 1.4dvh, 14px);
  box-sizing: border-box;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  transition: background-color 320ms ease;
}}
.ml-onboarding-shell.is-slide-0 {{ background: #F2F7FC; }}
.ml-onboarding-shell.is-slide-1 {{ background: #FDF6F2; }}
.ml-onboarding-shell.is-slide-2 {{ background: #F3F3FD; }}
@media (prefers-color-scheme: dark) {{
.ml-onboarding-shell.is-slide-0 {{ background: #0E1729; }}
}}
@media (prefers-color-scheme: dark) {{
.ml-onboarding-shell.is-slide-1 {{ background: #16141F; }}
}}
@media (prefers-color-scheme: dark) {{
.ml-onboarding-shell.is-slide-2 {{ background: #11152A; }}
}}
.ml-onboarding-navrow {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 40px;
}}
.ml-onboarding-back {{
  width: 40px;
  height: 40px;
  padding: 0;
}}
.ml-onboarding-back.is-hidden {{
  visibility: hidden;
  pointer-events: none;
}}
.ml-onboarding-skip {{
  border: none;
  background: transparent;
  color: var(--color-text-secondary);
  padding: 6px 8px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}}
.ml-onboarding-brandlock {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  margin: 2px auto 0;
}}
.ml-onboarding-brandicon {{
  width: 30px;
  height: 30px;
  border-radius: 10px;
  object-fit: cover;
  background: #FFFFFF;
  box-shadow: 0 4px 12px rgba(16, 30, 90, 0.12);
}}
.ml-onboarding-brandname {{
  font-size: 20px;
  font-weight: 800;
  letter-spacing: -0.025em;
  color: var(--color-clinical-indigo);
}}
@media (prefers-color-scheme: dark) {{
.ml-onboarding-brandname {{
  color: #E2E8F0;
}}
}}
.ml-onboarding-artstage {{
  width: 100%;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 0;
  min-height: clamp(148px, 26dvh, 240px);
}}
.ml-onboarding-artimg {{
  width: min(100%, min(34dvh, 288px));
  max-width: 288px;
  max-height: 100%;
  aspect-ratio: 1 / 1;
  object-fit: contain;
  border-radius: 28px;
  animation: mlOnboardArtIn 420ms cubic-bezier(.22, 1, .36, 1) both;
}}
.ml-onboarding-artsvg {{
  width: min(100%, min(34dvh, 288px));
  max-width: 288px;
  max-height: 100%;
  aspect-ratio: 1 / 1;
  display: block;
  animation: mlOnboardArtIn 420ms cubic-bezier(.22, 1, .36, 1) both;
}}
.ml-onboarding-bottom {{
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: clamp(10px, 1.8dvh, 18px);
  padding-bottom: 4px;
}}
.ml-onboarding-title {{
  margin: 0;
  max-width: 300px;
  font-size: 23.5px;
  line-height: 1.24;
  font-weight: 800;
  letter-spacing: -0.025em;
  color: var(--color-text-primary);
  white-space: pre-line;
  animation: mlOnboardTitleIn 340ms cubic-bezier(.22, 1, .36, 1) both;
}}
.ml-onboarding-sub {{
  margin: -10px 0 0;
  max-width: 290px;
  font-size: 13.5px;
  line-height: 1.45;
  color: var(--color-text-secondary);
}}
.ml-onboarding-dots {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
}}
.ml-onboarding-dot {{
  width: 7px;
  height: 7px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--color-clinical-indigo) 24%, transparent);
  cursor: pointer;
  transition: all 220ms ease;
}}
.ml-onboarding-dot.is-active {{
  width: 20px;
  background: var(--color-clinical-indigo);
}}
.ml-onboarding-cta {{
  min-width: 210px;
  min-height: 50px;
  padding: 0 32px;
  border: none;
  border-radius: 999px;
  font-size: 15.5px;
  font-weight: 750;
  letter-spacing: -0.01em;
  cursor: pointer;
  transition: transform 150ms ease, filter 150ms ease;
}}
.ml-onboarding-cta:active {{
  transform: scale(0.97);
}}
.ml-onboarding-cta.is-slide-0 {{
  background: #DCEEFB;
  color: #101E5A;
}}
.ml-onboarding-cta.is-slide-1 {{
  background: #FCE3D7;
  color: #101E5A;
}}
.ml-onboarding-cta.is-slide-2 {{
  background: #E0E2FB;
  color: #101E5A;
}}
.ml-onboarding-cta.is-doctor.is-slide-2 {{
  background: var(--color-clinical-indigo);
  color: #FFFFFF;
}}
@media (prefers-color-scheme: dark) {{
.ml-onboarding-cta {{
  background: var(--color-clinical-indigo);
  color: #FFFFFF;
}}
}}

.ml-onboarding-header {{
  display: grid;
  gap: 6px;
  min-width: 0;
}}

@media (max-height: 620px) {{
  .ml-onboarding-shell {{
    padding-top: calc(8px + env(safe-area-inset-top, 0px));
    padding-bottom: calc(8px + env(safe-area-inset-bottom, 0px));
    gap: 6px;
    grid-template-rows: auto minmax(120px, 1fr) auto;
  }}
  .ml-onboarding-artstage {{ min-height: 120px; }}
  .ml-onboarding-bottom {{ gap: 9px; }}
  .ml-onboarding-title {{ font-size: 21px; }}
  .ml-onboarding-sub {{ font-size: 12.5px; }}
}}

/*
 * From Uiverse.io by Shoh2008 - https://uiverse.io/Shoh2008/brown-bulldog-12
 * MIT License, Copyright (c) Shoh2008 (c0der)
 */
.ml-online-morph-control {{
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
}}
.ml-online-morph-wrapper {{
  --size: 52px;
  display: inline-flex;
  align-items: center;
}}
.ml-online-morph-input {{
  -webkit-appearance: none;
  appearance: none;
  width: var(--size);
  height: calc(var(--size) / 2);
  background-color: #fff;
  border: 2.5px solid #222;
  border-radius: 30px 100px 100px 100px;
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.16);
  outline: none;
  cursor: pointer;
  position: relative;
  margin: 0;
  flex-shrink: 0;
  transition: all 0.5s;
}}
.ml-online-morph-input::before {{
  content: "";
  position: absolute;
  width: calc(var(--size) / 2);
  height: calc(var(--size) / 2);
  left: 0;
  top: 50%;
  transform: translateY(-50%) scale(0.7);
  border: 2.5px solid #222;
  border-radius: 30px 100px 100px 100px;
  background-color: #10B981;
  box-sizing: border-box;
  transition: all 0.5s;
}}
.ml-online-morph-input:checked {{
  background-color: #10B981;
  border-radius: 100px 100px 30px 100px;
}}
.ml-online-morph-input:checked::before {{
  left: 50%;
  background-color: #fff;
  border-radius: 100px 100px 30px 100px;
}}
.ml-online-morph-input:disabled {{
  opacity: 0.55;
  cursor: not-allowed;
}}
.ml-online-morph-label {{
  font-size: 11.5px;
  font-weight: 800;
  color: var(--color-text-secondary);
  white-space: nowrap;
  cursor: pointer;
}}
.ml-online-morph-label.is-online {{
  color: #059669;
}}
@media (prefers-color-scheme: dark) {{
.ml-online-morph-label.is-online {{
  color: #34D399;
}}
}}

/* Mobbin-inspired Clinical Queue & Workspace Grouped Surfaces */
.ml-care-group-head {{
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 2px 0;
}}
.ml-care-group-title {{
  margin: 0;
  font-size: 12.5px;
  font-weight: 800;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--color-text-secondary);
}}
.ml-care-group-count {{
  font-size: 12px;
  font-weight: 700;
  color: var(--color-text-secondary);
}}
.ml-care-offer-card {{
  border-radius: 20px;
  padding: 16px;
  background: var(--color-background-surface);
  border: 1.5px solid color-mix(in srgb, var(--color-clinical-indigo) 32%, var(--color-border));
  box-shadow: 0 8px 24px rgba(35, 51, 142, 0.08);
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-care-offer-top {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-care-live-pill {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 800;
  background: color-mix(in srgb, var(--color-clinical-indigo) 10%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
}}
.ml-care-live-pill.is-ringing {{
  background: color-mix(in srgb, var(--color-clinical-indigo) 12%, var(--color-background-surface));
  color: var(--color-clinical-indigo);
}}
.ml-care-live-dot {{
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
  flex-shrink: 0;
}}
.ml-care-symptoms-chip {{
  border-radius: 12px;
  padding: 10px 12px;
  background: var(--color-background-subtle);
  border: 1px solid var(--color-border);
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--color-text-primary);
}}
.ml-care-list {{
  display: flex;
  flex-direction: column;
  border-radius: 20px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.035);
  overflow: hidden;
}}
.ml-care-row {{
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: transparent;
  border: 0;
  text-align: left;
  font-family: inherit;
  color: inherit;
  transition: background-color 140ms ease;
}}
button.ml-care-row {{
  cursor: pointer;
}}
button.ml-care-row:active {{
  background: var(--color-background-subtle);
}}
.ml-care-row + .ml-care-row {{
  border-top: 1px solid var(--color-border);
}}
.ml-care-avatar {{
  width: 42px;
  height: 42px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  font-size: 15.5px;
  font-weight: 800;
  flex-shrink: 0;
  background: color-mix(in srgb, var(--color-clinical-indigo) 10%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
}}
.ml-care-avatar.is-completed {{
  background: var(--color-background-subtle);
  color: var(--color-text-primary);
}}
.ml-care-avatar.is-closed {{
  background: var(--color-background-subtle);
  color: var(--color-text-secondary);
}}
.ml-care-row-body {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}}
.ml-care-row-top {{
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}}
.ml-care-row-name {{
  font-size: 14.5px;
  font-weight: 750;
  color: var(--color-text-primary);
  line-height: 1.3;
  letter-spacing: -0.01em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}}
.ml-care-row-sub {{
  font-size: 12.5px;
  color: var(--color-text-secondary);
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}}
.ml-care-row-meta {{
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--color-text-secondary);
}}
.ml-care-status-badge {{
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.01em;
  flex-shrink: 0;
}}
.ml-care-status-badge.is-completed {{
  background: var(--color-background-subtle);
  color: var(--color-text-secondary);
}}
.ml-care-status-badge.is-live {{
  background: color-mix(in srgb, var(--color-clinical-indigo) 11%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
}}
.ml-care-status-badge.is-closed {{
  background: var(--color-background-subtle);
  color: var(--color-text-secondary);
}}
.ml-care-row-end {{
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}}
.ml-care-fee {{
  font-size: 14.5px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
  letter-spacing: -0.015em;
}}
.ml-care-fee.is-paid {{
  color: var(--color-text-primary);
}}
.ml-care-fee.is-muted {{
  color: var(--color-text-secondary);
  font-weight: 700;
}}
.ml-care-row-chev {{
  color: var(--color-text-secondary);
  opacity: 0.65;
  display: grid;
  place-items: center;
}}
.ml-care-empty {{
  border-radius: 20px;
  padding: 26px 18px;
  background: var(--color-background-surface);
  border: 1px dashed var(--color-border);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}}
.ml-care-empty-icon {{
  width: 46px;
  height: 46px;
  border-radius: 15px;
  background: color-mix(in srgb, var(--color-clinical-indigo) 9%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
  display: grid;
  place-items: center;
}}
.ml-care-empty-title {{
  margin: 0;
  font-size: 15.5px;
  font-weight: 800;
  color: var(--color-text-primary);
}}
.ml-care-empty-sub {{
  margin: 0;
  max-width: 30ch;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--color-text-secondary);
}}
@media (prefers-color-scheme: dark) {{
.ml-care-offer-card {{
  border-color: rgba(147, 197, 253, 0.28);
  box-shadow: 0 10px 26px rgba(2, 6, 23, 0.42);
}}
.ml-care-live-pill {{
  background: rgba(59, 130, 246, 0.16);
  color: #93C5FD;
}}
.ml-care-live-pill.is-ringing {{
  background: rgba(59, 130, 246, 0.20);
  color: #93C5FD;
}}
.ml-care-avatar.is-completed {{
  background: rgba(148, 163, 184, 0.14);
  color: #E2E8F0;
}}
.ml-care-status-badge.is-completed {{
  background: rgba(148, 163, 184, 0.14);
  color: #CBD5E1;
}}
.ml-care-status-badge.is-live {{
  background: rgba(59, 130, 246, 0.18);
  color: #93C5FD;
}}
.ml-care-fee.is-paid {{
  color: #F8FAFC;
}}
}}

/* Hallmark Clinical Register Architecture (Doctor Queue & Clinical Workspace) */
.ml-hallmark-trays {{
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}}
.ml-hallmark-tray {{
  border-radius: 14px;
  padding: 11px 12px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7), 0 1px 2px rgba(15, 23, 42, 0.04);
  display: flex;
  flex-direction: column;
  gap: 3px;
}}
.ml-hallmark-tray.is-tint-indigo {{
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.92), rgba(238, 242, 255, 0.75));
  border-color: rgba(35, 51, 142, 0.16);
}}
.ml-hallmark-tray.is-tint-cyan {{
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.92), rgba(236, 254, 255, 0.78));
  border-color: rgba(20, 190, 240, 0.22);
}}
.ml-hallmark-tray-code {{
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}}
.ml-hallmark-tray-val {{
  font-size: 18px;
  font-weight: 850;
  letter-spacing: -0.025em;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}}
.ml-hallmark-slip {{
  border-radius: 18px;
  padding: 15px 16px;
  background: var(--color-background-surface);
  border: 1px solid color-mix(in srgb, var(--color-clinical-indigo) 26%, var(--color-border));
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.055), inset 0 1px 0 rgba(255, 255, 255, 0.85);
  display: flex;
  flex-direction: column;
  gap: 12px;
}}
.ml-hallmark-slip-head {{
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 10px;
  border-bottom: 1px dashed var(--color-border);
}}
.ml-hallmark-slip-tag {{
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-clinical-indigo);
}}
.ml-hallmark-stamp {{
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border: 1.5px solid color-mix(in srgb, var(--color-clinical-indigo) 55%, transparent);
  border-radius: 6px;
  font-size: 12px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--color-clinical-indigo);
}}
.ml-hallmark-slip-meta {{
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 12px;
  color: var(--color-text-secondary);
}}
.ml-hallmark-register {{
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.035);
  overflow: hidden;
}}
.ml-hallmark-row {{
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: transparent;
  border: 0;
  text-align: left;
  font-family: inherit;
  color: inherit;
  transition: background-color 140ms ease;
}}
button.ml-hallmark-row {{
  cursor: pointer;
}}
button.ml-hallmark-row:active {{
  background: var(--color-background-subtle);
}}
.ml-hallmark-row + .ml-hallmark-row {{
  border-top: 1px solid var(--color-border);
}}
.ml-hallmark-idx {{
  width: 28px;
  flex-shrink: 0;
  font-size: 11.5px;
  font-weight: 800;
  letter-spacing: 0.04em;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-tertiary);
}}
.ml-hallmark-row-body {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}}
.ml-hallmark-row-top {{
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}}
.ml-hallmark-row-name {{
  font-size: 14.5px;
  font-weight: 750;
  letter-spacing: -0.015em;
  color: var(--color-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}}
.ml-hallmark-row-sub {{
  font-size: 12.5px;
  color: var(--color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}}
.ml-hallmark-row-meta {{
  font-size: 11.5px;
  color: var(--color-text-tertiary);
  font-variant-numeric: tabular-nums;
}}
.ml-hallmark-row-end {{
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}}
.ml-hallmark-fee {{
  font-size: 14px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
  letter-spacing: -0.01em;
}}
.ml-hallmark-fee.is-muted {{
  color: var(--color-text-tertiary);
  font-weight: 700;
}}
.ml-hallmark-emr-bar {{
  border-radius: 18px;
  padding: 14px 16px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 3px 12px rgba(15, 23, 42, 0.04);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}}
@media (prefers-color-scheme: dark) {{
.ml-hallmark-tray {{
  box-shadow: none;
}}
.ml-hallmark-tray.is-tint-indigo {{
  background: rgba(30, 41, 75, 0.55);
  border-color: rgba(147, 197, 253, 0.22);
}}
.ml-hallmark-tray.is-tint-cyan {{
  background: rgba(15, 42, 58, 0.55);
  border-color: rgba(56, 189, 248, 0.22);
}}
.ml-hallmark-slip {{
  box-shadow: 0 8px 24px rgba(2, 6, 23, 0.42);
  border-color: rgba(147, 197, 253, 0.26);
}}
.ml-hallmark-slip-tag,
.ml-hallmark-stamp {{
  color: #93C5FD;
  border-color: rgba(147, 197, 253, 0.36);
}}
}}

/* Offline / No Internet State Screen */
.ml-offline-shell {{
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 18px;
  background: var(--color-background-body);
}}
.ml-offline-card {{
  width: 100%;
  max-width: 390px;
  border-radius: 24px;
  padding: 28px 22px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 14px;
}}
.ml-offline-orb {{
  width: 68px;
  height: 68px;
  border-radius: 20px;
  background: color-mix(in srgb, var(--color-clinical-indigo) 9%, var(--color-background-subtle));
  color: var(--color-clinical-indigo);
  display: grid;
  place-items: center;
}}
.ml-offline-title {{
  margin: 0;
  font-size: 20px;
  font-weight: 850;
  letter-spacing: -0.025em;
  color: var(--color-text-primary);
}}
.ml-offline-sub {{
  margin: 0;
  font-size: 13.5px;
  line-height: 1.5;
  color: var(--color-text-secondary);
  max-width: 32ch;
}}
@media (prefers-color-scheme: dark) {{
.ml-offline-orb {{
  background: rgba(59, 130, 246, 0.16);
  color: #93C5FD;
}}
}}

/* Mobbin / Apple-Fitness-Inspired Walk & Earn Summary & Bento Grid */
.ml-walk-header {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.ml-walk-header-left {{
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}}
.ml-walk-header-copy {{
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}}
.ml-walk-header-title {{
  margin: 0;
  font-size: 20px;
  font-weight: 850;
  letter-spacing: -0.025em;
  line-height: 1.15;
  color: var(--color-text-primary);
}}
.ml-walk-header-sub {{
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-text-secondary);
}}
.ml-walk-week-strip {{
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  padding: 10px 8px;
  border-radius: 18px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.035);
}}
.ml-walk-week-day {{
  border: 0;
  background: transparent;
  padding: 6px 2px;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: var(--color-text-secondary);
  transition: background-color 140ms ease;
}}
.ml-walk-week-day.is-active {{
  background: color-mix(in srgb, var(--color-clinical-indigo) 9%, var(--color-background-subtle));
  color: var(--color-text-primary);
}}
.ml-walk-week-label {{
  font-size: 10.5px;
  font-weight: 750;
  letter-spacing: 0.01em;
}}
.ml-walk-mini-ring {{
  width: 28px;
  height: 28px;
  transform: rotate(-90deg);
}}
.ml-walk-summary-card {{
  border-radius: 24px;
  padding: 18px;
  background: linear-gradient(160deg, #FFFFFF 0%, #F5F8FF 100%);
  border: 1px solid #DFE7F5;
  box-shadow: 0 10px 28px rgba(16, 30, 90, 0.06);
  display: flex;
  flex-direction: column;
  gap: 16px;
}}
.ml-walk-ring-hero {{
  display: flex;
  align-items: center;
  gap: 16px;
}}
.ml-walk-ring-stage {{
  position: relative;
  width: 128px;
  height: 128px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: 999px;
  background: #FFFFFF;
  box-shadow: 0 8px 20px rgba(16, 30, 90, 0.08), inset 0 0 0 1px #E6EEF8;
}}
.ml-walk-ring-summary {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}}
.ml-walk-eyebrow-pill {{
  display: inline-flex;
  align-items: center;
  gap: 5px;
  width: fit-content;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(25, 118, 210, 0.09);
  color: var(--color-clinical-indigo);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}}
.ml-walk-steps-big {{
  margin: 0;
  font-size: 30px;
  font-weight: 850;
  letter-spacing: -0.03em;
  line-height: 1.04;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}}
.ml-walk-goal-sub {{
  font-size: 12.5px;
  font-weight: 600;
  color: var(--color-text-secondary);
}}
.ml-walk-bento-grid {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}}
.ml-walk-bento-tile {{
  border-radius: 20px;
  padding: 14px;
  background: var(--color-background-surface);
  border: 1px solid var(--color-border);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.035);
  display: flex;
  flex-direction: column;
  gap: 6px;
}}
.ml-walk-bento-top {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}}
.ml-walk-bento-label {{
  font-size: 11.5px;
  font-weight: 750;
  color: var(--color-text-secondary);
}}
.ml-walk-bento-val {{
  font-size: 21px;
  font-weight: 850;
  letter-spacing: -0.025em;
  line-height: 1.1;
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
}}
.ml-walk-bento-meta {{
  font-size: 11.5px;
  font-weight: 650;
  color: var(--color-text-secondary);
}}
.ml-walk-bento-meta.is-accent {{
  color: #059669;
  font-weight: 750;
}}
.ml-walk-ledger-list {{
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  background: var(--color-background-subtle);
  border: 1px solid var(--color-border);
  overflow: hidden;
}}
.ml-walk-ledger-row {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  background: var(--color-background-surface);
}}
.ml-walk-ledger-row + .ml-walk-ledger-row {{
  border-top: 1px solid var(--color-border);
}}
@media (prefers-color-scheme: dark) {{
.ml-walk-summary-card {{
  background: linear-gradient(160deg, #162033 0%, #111827 100%);
  border-color: rgba(148, 163, 184, 0.18);
}}
.ml-walk-ring-stage {{
  background: #0F172A;
  box-shadow: 0 8px 22px rgba(2, 6, 23, 0.45), inset 0 0 0 1px rgba(148, 163, 184, 0.16);
}}
.ml-walk-eyebrow-pill {{
  background: rgba(59, 130, 246, 0.18);
  color: #93C5FD;
}}
.ml-walk-bento-meta.is-accent {{
  color: #34D399;
}}
}}

@media (prefers-reduced-motion: reduce) {{
  .ml-main, .ml-care-main, .ml-auth-main, .ml-call-panel--ringing, .ml-call-wave span,
  .ml-onboarding-artimg, .ml-onboarding-artsvg, .ml-onboarding-title {{ animation: none !important; }}
  .ml-triage-chip, .ml-service-tile, .ml-button, .ml-call-deck-orb,
  .ml-onboarding-back, .ml-auth-back, .ml-info-back, .ml-onboarding-dot,
  .ml-onboarding-cta, .ml-online-morph-input, .ml-online-morph-input::before {{ transition: none !important; }}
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
    )
}
