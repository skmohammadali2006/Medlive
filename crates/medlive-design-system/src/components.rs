use dioxus::prelude::*;
use crate::icons::{ClinicalIcon, SvgIcon};
use crate::tokens::ClinicalConcern;

/// Shared page heading used by Medlive and Medlive Care.
#[component]
pub fn SectionHeading(title: String, subtitle: Option<String>) -> Element {
    rsx! {
        div { class: "ml-page-top",
            h1 { class: "ml-page-heading", "{title}" }
            if let Some(description) = subtitle {
                p { class: "ml-page-description", "{description}" }
            }
        }
    }
}

/// Status is communicated with text as well as colour.
#[component]
pub fn StatusPill(label: String, tone: Option<String>) -> Element {
    let class_name = match tone.as_deref().unwrap_or("neutral") {
        "warning" => "ml-pill ml-pill--warning",
        "danger" => "ml-pill ml-pill--danger",
        "info" => "ml-pill ml-pill--info",
        _ => "ml-pill ml-pill--neutral",
    };
    rsx! { span { class: class_name, "{label}" } }
}

/// Compact metric card with an optional helper label.
#[component]
pub fn MetricCard(label: String, value: String, helper: Option<String>) -> Element {
    rsx! {
        div { class: "ml-card ml-metric-card",
            p { class: "ml-stat-label", "{label}" }
            p { class: "ml-stat-value", "{value}" }
            if let Some(detail) = helper {
                p { class: "ml-metric-helper", "{detail}" }
            }
        }
    }
}

/// Accessible inline feedback used by patient and doctor workflows.
#[component]
pub fn InlineAlert(message: String, tone: Option<String>) -> Element {
    let tone = tone.unwrap_or_else(|| "info".to_string());
    let class_name = match tone.as_str() {
        "success" => "ml-alert ml-alert--success",
        "warning" => "ml-alert ml-alert--warning",
        "error" => "ml-alert ml-alert--error",
        _ => "ml-alert",
    };
    let role = if tone == "error" { "alert" } else { "status" };
    rsx! {
        div { class: class_name, role: "{role}", "{message}" }
    }
}

/// Full-screen offline notice shown automatically in both apps when internet connectivity is lost.
#[component]
pub fn NoInternetScreen(
    checking: bool,
    #[props(default = None)] status_message: Option<String>,
    #[props(default = false)] show_emergency: bool,
    on_retry: EventHandler<()>,
    #[props(default = None)] on_emergency: Option<EventHandler<()>>,
) -> Element {
    rsx! {
        div { class: "ml-offline-shell",
            div { class: "ml-offline-card", role: "alert",
                div { class: "ml-offline-orb",
                    svg {
                        width: "32",
                        height: "32",
                        view_box: "0 0 24 24",
                        fill: "none",
                        stroke: "currentColor",
                        stroke_width: "2",
                        stroke_linecap: "round",
                        stroke_linejoin: "round",
                        "aria-hidden": "true",
                        line { x1: "2", y1: "2", x2: "22", y2: "22" }
                        path { d: "M8.5 16.5a5 5 0 0 1 7 0" }
                        path { d: "M2 8.82a15 15 0 0 1 4.17-2.65" }
                        path { d: "M10.66 5c4.01-.36 8.14.9 11.34 3.76" }
                        path { d: "M16.85 11.25a10 10 0 0 1 2.22 1.68" }
                        path { d: "M5 13a10 10 0 0 1 5.24-2.76" }
                        line { x1: "12", y1: "20", x2: "12.01", y2: "20" }
                    }
                }
                h1 { class: "ml-offline-title", "No internet connection" }
                p { class: "ml-offline-sub", "MedLive needs an active Wi-Fi or mobile data connection to sync consultations and clinical records." }
                if let Some(msg) = status_message.filter(|s| !s.trim().is_empty()) {
                    div { class: "ml-alert ml-alert--warning", style: "width:100%;text-align:left;", "{msg}" }
                }
                button {
                    r#type: "button",
                    class: "ml-button ml-button--primary ml-button--block",
                    disabled: checking,
                    onclick: move |_| on_retry.call(()),
                    if checking { "Checking connection…" } else { "Try again" }
                }
                if show_emergency {
                    if let Some(handler) = on_emergency {
                        button {
                            r#type: "button",
                            class: "ml-auth-emergency",
                            style: "width:100%;justify-content:center;cursor:pointer;",
                            onclick: move |_| handler.call(()),
                            SvgIcon { icon: ClinicalIcon::Emergency, size: 15 }
                            span { "Call emergency services · 112" }
                        }
                    }
                }
            }
        }
    }
}

/// Consistent empty-state composition with a title and next-step explanation.
#[component]
pub fn EmptyState(title: String, description: String) -> Element {
    rsx! {
        div { class: "ml-card ml-empty",
            div { class: "ml-category-symbol", SvgIcon { icon: ClinicalIcon::Records, size: 22 } }
            h2 { class: "ml-section-title", "{title}" }
            p { class: "ml-subtitle", "{description}" }
        }
    }
}

/// Three compact trust indicators anchored under the primary consultation hero.
#[component]
pub fn TrustStrip(verified_label: String, location_label: String, locker_label: String) -> Element {
    rsx! {
        div { class: "ml-trust-row",
            div { class: "ml-trust-chip",
                SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 15 }
                span { "{verified_label}" }
            }
            div { class: "ml-trust-chip",
                SvgIcon { icon: ClinicalIcon::Location, size: 15 }
                span { "{location_label}" }
            }
            div { class: "ml-trust-chip",
                SvgIcon { icon: ClinicalIcon::Prescription, size: 15 }
                span { "{locker_label}" }
            }
        }
    }
}

/// MedLive rounded symptom and specialty triage tile.
#[component]
pub fn SymptomTriageChip(
    concern: ClinicalConcern,
    label: String,
    selected: bool,
    on_select: EventHandler<()>,
) -> Element {
    let class_name = if selected { "ml-triage-chip is-selected" } else { "ml-triage-chip" };
    let icon_style = format!("background:{}; color:{};", concern.tint_bg, concern.tint_fg);
    rsx! {
        button {
            class: class_name,
            onclick: move |_| on_select.call(()),
            div { class: "ml-triage-icon", style: "{icon_style}",
                SvgIcon { icon: concern.icon, size: 22 }
            }
            span { class: "ml-triage-label", "{label}" }
        }
    }
}

/// Two-column quick service shortcut card used on home workspaces.
#[component]
pub fn CareShortcutTile(
    icon: ClinicalIcon,
    title: String,
    subtitle: String,
    on_click: EventHandler<()>,
) -> Element {
    rsx! {
        button {
            class: "ml-service-tile",
            onclick: move |_| on_click.call(()),
            div { class: "ml-service-badge", SvgIcon { icon, size: 20 } }
            div {
                span { class: "ml-service-title", "{title}" }
                span { class: "ml-service-sub", "{subtitle}" }
            }
        }
    }
}

/// Shared urgent emergency escalation banner wired to native Android 112 dialer.
#[component]
pub fn Emergency112Banner(title: String, copy: String, cta_label: String) -> Element {
    rsx! {
        div { class: "ml-emergency",
            div {
                h3 { class: "ml-emergency-title", "{title}" }
                p { class: "ml-emergency-copy", "{copy}" }
            }
            a {
                class: "ml-button ml-button--danger",
                href: "tel:112",
                onclick: move |evt| {
                    if medlive_location::open_dialer("112") {
                        evt.prevent_default();
                    }
                },
                SvgIcon { icon: ClinicalIcon::PhoneCall, size: 16 }
                span { "{cta_label}" }
            }
        }
    }
}

/// Large sky-tinted MedLive hero bento tile with editorial artwork anchored bottom-right.
#[component]
pub fn BentoHeroTile(
    title: String,
    #[props(default = None)] subtitle: Option<String>,
    image: Asset,
    #[props(default = false)] is_online: bool,
    on_click: EventHandler<()>,
) -> Element {
    let cls = if is_online {
        "ml-bento-hero-tile is-online"
    } else {
        "ml-bento-hero-tile"
    };
    rsx! {
        button {
            class: "{cls}",
            onclick: move |_| on_click.call(()),
            span { class: "ml-bento-hero-title", "{title}" }
            if let Some(sub) = subtitle {
                span { class: "ml-bento-hero-sub", "{sub}" }
            }
            img { class: "ml-bento-hero-img", src: image, alt: "", decoding: "async" }
        }
    }
}

/// Compact square action tile positioned in the 4-column lower bento row.
#[component]
pub fn BentoSubTile(
    icon: ClinicalIcon,
    label: String,
    #[props(default = false)] highlight_navy: bool,
    #[props(default = None)] tag: Option<String>,
    #[props(default = false)] tag_sos: bool,
    on_click: EventHandler<()>,
) -> Element {
    let cls = if highlight_navy {
        "ml-bento-sub-tile is-navy"
    } else {
        "ml-bento-sub-tile"
    };
    let tag_cls = if tag_sos {
        "ml-bento-tag-pill is-sos"
    } else {
        "ml-bento-tag-pill"
    };
    rsx! {
        button {
            class: "{cls}",
            onclick: move |_| on_click.call(()),
            SvgIcon { icon, size: 22 }
            span { class: "ml-bento-sub-label", "{label}" }
            if let Some(tag_text) = tag {
                span { class: "{tag_cls}", "{tag_text}" }
            }
        }
    }
}

/// Visual color variant for the horizontal peeking live banner rail.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PeekBannerTone {
    Blue,
    Purple,
    Teal,
}

/// Single peeking horizontal live banner card.
#[derive(Clone, PartialEq, Debug)]
pub struct PeekBannerItem {
    pub title: String,
    pub cta_label: String,
    pub footer: String,
    pub tone: PeekBannerTone,
    pub is_live: bool,
    pub live_label: Option<String>,
    pub thumb_1: Option<Asset>,
    pub thumb_2: Option<Asset>,
    pub icon: ClinicalIcon,
}

/// Horizontal peeking live banner rail (`86%` card width) with live dot indicator & framed thumbnails.
#[component]
pub fn PeekLiveBannerRail(
    slides: Vec<PeekBannerItem>,
    active_index: usize,
    on_select: EventHandler<usize>,
    on_cta: EventHandler<usize>,
) -> Element {
    if slides.is_empty() {
        return rsx! {};
    }
    let idx = active_index % slides.len();
    let real_count = slides.len().to_string();
    let loop_clones: Vec<PeekBannerItem> = if slides.len() > 1 {
        vec![slides[0].clone(), slides[1 % slides.len()].clone()]
    } else {
        Vec::new()
    };
    rsx! {
        div { class: "ml-live-carousel",
            div { class: "ml-peek-rail", "data-real-count": "{real_count}",
                {slides.iter().enumerate().map(|(slide_idx, slide)| {
                    let cls = match slide.tone {
                        PeekBannerTone::Blue => "ml-peek-banner is-blue",
                        PeekBannerTone::Purple => "ml-peek-banner is-purple",
                        PeekBannerTone::Teal => "ml-peek-banner is-teal",
                    };
                    rsx! {
                        div {
                            key: "{slide_idx}",
                            class: "{cls}",
                            onclick: move |_| {
                                on_select.call(slide_idx);
                                on_cta.call(slide_idx);
                            },
                            div { class: "ml-peek-banner-copy",
                                h2 { class: "ml-peek-banner-title", "{slide.title}" }
                                button {
                                    class: "ml-peek-banner-cta",
                                    onclick: move |evt| {
                                        evt.stop_propagation();
                                        on_cta.call(slide_idx);
                                    },
                                    "{slide.cta_label}"
                                }
                                p { class: "ml-peek-banner-foot", "{slide.footer}" }
                            }
                            div { class: "ml-banner-thumbs",
                                if slide.is_live {
                                    span { class: "ml-live-pill-mini",
                                        span { class: "ml-live-dot" }
                                        span { {slide.live_label.clone().unwrap_or_else(|| "LIVE".to_string())} }
                                    }
                                }
                                if slide.thumb_1.is_some() || slide.thumb_2.is_some() {
                                    div { class: "ml-banner-thumbs-row",
                                        if let Some(t1) = slide.thumb_1 {
                                            img { class: "ml-banner-thumb", src: t1, alt: "", decoding: "async" }
                                        }
                                        if let Some(t2) = slide.thumb_2 {
                                            img { class: "ml-banner-thumb", src: t2, alt: "", decoding: "async" }
                                        }
                                    }
                                } else {
                                    div { class: "ml-banner-thumbs-row",
                                        div {
                                            class: "ml-banner-thumb",
                                            style: "display:grid;place-items:center;color:#23338E;",
                                            SvgIcon { icon: slide.icon, size: 22 }
                                        }
                                    }
                                }
                            }
                        }
                    }
                })}
                {loop_clones.into_iter().enumerate().map(|(clone_offset, slide)| {
                    let target_idx = clone_offset % slides.len();
                    let cls = match slide.tone {
                        PeekBannerTone::Blue => "ml-peek-banner is-blue",
                        PeekBannerTone::Purple => "ml-peek-banner is-purple",
                        PeekBannerTone::Teal => "ml-peek-banner is-teal",
                    };
                    let clone_key = format!("clone-{real_count}-{clone_offset}");
                    rsx! {
                        div {
                            key: "{clone_key}",
                            class: "{cls}",
                            aria_hidden: "true",
                            onclick: move |_| {
                                on_select.call(target_idx);
                                on_cta.call(target_idx);
                            },
                            div { class: "ml-peek-banner-copy",
                                h2 { class: "ml-peek-banner-title", "{slide.title}" }
                                button {
                                    class: "ml-peek-banner-cta",
                                    onclick: move |evt| {
                                        evt.stop_propagation();
                                        on_cta.call(target_idx);
                                    },
                                    "{slide.cta_label}"
                                }
                                p { class: "ml-peek-banner-foot", "{slide.footer}" }
                            }
                            div { class: "ml-banner-thumbs",
                                if slide.is_live {
                                    span { class: "ml-live-pill-mini",
                                        span { class: "ml-live-dot" }
                                        span { {slide.live_label.clone().unwrap_or_else(|| "LIVE".to_string())} }
                                    }
                                }
                                if slide.thumb_1.is_some() || slide.thumb_2.is_some() {
                                    div { class: "ml-banner-thumbs-row",
                                        if let Some(t1) = slide.thumb_1 {
                                            img { class: "ml-banner-thumb", src: t1, alt: "", decoding: "async" }
                                        }
                                        if let Some(t2) = slide.thumb_2 {
                                            img { class: "ml-banner-thumb", src: t2, alt: "", decoding: "async" }
                                        }
                                    }
                                } else {
                                    div { class: "ml-banner-thumbs-row",
                                        div {
                                            class: "ml-banner-thumb",
                                            style: "display:grid;place-items:center;color:#23338E;",
                                            SvgIcon { icon: slide.icon, size: 22 }
                                        }
                                    }
                                }
                            }
                        }
                    }
                })}
            }
            if slides.len() > 1 {
                div { class: "ml-live-dots",
                    {(0..slides.len()).map(|dot_idx| {
                        let cls = if dot_idx == idx { "ml-live-dot-btn is-active" } else { "ml-live-dot-btn" };
                        let label = format!("Banner {}", dot_idx + 1);
                        rsx! {
                            button {
                                key: "{dot_idx}",
                                class: "{cls}",
                                aria_label: "{label}",
                                onclick: move |_| {
                                    document::eval(&crate::scroll_carousel_to_js(dot_idx, true));
                                    on_select.call(dot_idx);
                                },
                            }
                        }
                    })}
                }
            }
        }
    }
}

/// MedLive editorial hashtag & monochrome medical line-art watermark footer.
#[component]
pub fn ClinicalWordmarkFooter(
    wordmark: String,
    #[props(default = Vec::new())] stats: Vec<(String, String)>,
    #[props(default = String::from("en"))] language: String,
) -> Element {
    let _ = &stats;
    let trimmed = wordmark.trim();
    let hashtag = if trimmed.starts_with('#') {
        trimmed.to_string()
    } else {
        format!("#{trimmed}")
    };
    rsx! {
        footer { class: "ml-brand-footer",
            div { class: "ml-brand-footer-canvas",
                svg {
                    class: "ml-footer-bg-art",
                    view_box: "0 0 380 220",
                    fill: "none",
                    preserve_aspect_ratio: "xMidYMid slice",
                    "aria-hidden": "true",
                    // Dashed route paths
                    path { d: "M18 46 H132 V108 H238", stroke: "#DCE3EC", stroke_width: "1.4", stroke_dasharray: "5 5" }
                    path { d: "M248 26 V88 H345", stroke: "#DCE3EC", stroke_width: "1.4", stroke_dasharray: "5 5" }
                    path { d: "M156 170 H292 V204", stroke: "#DCE3EC", stroke_width: "1.4", stroke_dasharray: "5 5" }
                    // Left location pin + clinic dome silhouette
                    path { d: "M34 36 C34 25 50 25 50 36 C50 45 42 54 42 54 C42 54 34 45 34 36 Z", stroke: "#CBD5E1", stroke_width: "1.5" }
                    circle { cx: "42", cy: "36", r: "3.5", stroke: "#CBD5E1", stroke_width: "1.4" }
                    rect { x: "72", y: "14", width: "44", height: "34", rx: "6", stroke: "#D5DDE7", stroke_width: "1.4" }
                    path { d: "M94 24 V38 M87 31 H101", stroke: "#CBD5E1", stroke_width: "1.8", stroke_linecap: "round" }
                    // Stethoscope & tablet center-top
                    path { d: "M154 24 C154 42 178 42 178 24", stroke: "#CBD5E1", stroke_width: "1.6", stroke_linecap: "round" }
                    path { d: "M166 38 V58 C166 68 180 68 180 56 V50", stroke: "#CBD5E1", stroke_width: "1.5", stroke_linecap: "round" }
                    circle { cx: "180", cy: "47", r: "4", stroke: "#CBD5E1", stroke_width: "1.4" }
                    // Mobile phone & ECG pulse wave
                    rect { x: "204", y: "20", width: "30", height: "48", rx: "6", transform: "rotate(-10 204 20)", stroke: "#CBD5E1", stroke_width: "1.5" }
                    path { d: "M212 42 H217 L220 35 L224 48 L227 42 H231", stroke: "#CBD5E1", stroke_width: "1.4", stroke_linecap: "round", stroke_linejoin: "round" }
                    // Top-right ambulance / care van silhouette
                    path { d: "M274 44 H322 L334 56 V70 H274 Z", stroke: "#CBD5E1", stroke_width: "1.5", stroke_linejoin: "round" }
                    circle { cx: "288", cy: "71", r: "5.5", fill: "#F3F5F8", stroke: "#CBD5E1", stroke_width: "1.5" }
                    circle { cx: "320", cy: "71", r: "5.5", fill: "#F3F5F8", stroke: "#CBD5E1", stroke_width: "1.5" }
                    path { d: "M294 52 V62 M289 57 H299", stroke: "#CBD5E1", stroke_width: "1.5", stroke_linecap: "round" }
                    // Lower right hospital arch & heart-shield silhouette
                    rect { x: "272", y: "102", width: "68", height: "42", rx: "4", stroke: "#D5DDE7", stroke_width: "1.4" }
                    path { d: "M295 144 V120 C295 113 317 113 317 120 V144", stroke: "#CBD5E1", stroke_width: "1.4" }
                    path { d: "M220 128 C220 120 232 120 232 128 C232 135 226 142 226 142 C226 142 220 135 220 128 Z", stroke: "#CBD5E1", stroke_width: "1.4" }
                    // Capsule pill & shield bottom-right
                    rect { x: "184", y: "176", width: "36", height: "16", rx: "8", transform: "rotate(-18 184 176)", stroke: "#CBD5E1", stroke_width: "1.4" }
                    path { d: "M304 166 L326 174 V190 C326 202 315 210 304 214 C293 210 282 202 282 190 V174 Z", stroke: "#CBD5E1", stroke_width: "1.4" }
                    path { d: "M298 189 L303 194 L312 184", stroke: "#CBD5E1", stroke_width: "1.5", stroke_linecap: "round", stroke_linejoin: "round" }
                }
                div { class: "ml-brand-footer-fg",
                    span { class: "ml-footer-hashtag", "{hashtag}" }
                    div { class: "ml-footer-origin-list",
                        div { class: "ml-footer-origin-row",
                            span { class: "ml-footer-origin-em", "🇮🇳" }
                            span { class: "ml-footer-origin-txt", {crate::i18n::ui_tr(&language, "Made for India")} }
                        }
                        div { class: "ml-footer-origin-row",
                            span { class: "ml-footer-origin-em ml-footer-origin-heart", "❤️" }
                            span { class: "ml-footer-origin-txt", {crate::i18n::ui_tr(&language, "Crafted in India")} }
                        }
                    }
                }
            }
        }
    }
}

/// Grouped MedLive account and profile list row with monochrome outline icon and chevron.
#[component]
pub fn AccountMenuRow(
    icon: ClinicalIcon,
    title: String,
    #[props(default = None)] subtitle: Option<String>,
    #[props(default = None)] trailing_badge: Option<String>,
    #[props(default = false)] expanded: bool,
    on_click: EventHandler<()>,
) -> Element {
    let chev_cls = if expanded {
        "ml-acct-chev is-open"
    } else {
        "ml-acct-chev"
    };
    rsx! {
        button {
            class: "ml-acct-row",
            onclick: move |_| on_click.call(()),
            div { class: "ml-acct-row-icon",
                SvgIcon { icon, size: 19 }
            }
            div { class: "ml-acct-row-copy",
                span { class: "ml-acct-row-title", "{title}" }
                if let Some(sub) = subtitle {
                    span { class: "ml-acct-row-sub", "{sub}" }
                }
            }
            if let Some(badge) = trailing_badge {
                span { class: "ml-acct-row-badge", "{badge}" }
            }
            span { class: "{chev_cls}",
                SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
            }
        }
    }
}

/// Reusable fixed bottom-bar navigation tab button with pure-Rust SVG icon and optional badge.
#[component]
pub fn BottomTabButton(
    icon: ClinicalIcon,
    label: String,
    active: bool,
    #[props(default = String::from("ml-nav-item"))] base_class: String,
    #[props(default = String::from("ml-nav-icon"))] icon_wrap_class: String,
    #[props(default = None)] badge_count: Option<usize>,
    #[props(default = None)] aria_label: Option<String>,
    on_click: EventHandler<()>,
) -> Element {
    let class_name = if active {
        format!("{base_class} is-active")
    } else {
        base_class
    };
    let aria = aria_label.unwrap_or_else(|| label.clone());
    rsx! {
        button {
            class: "{class_name}",
            aria_label: "{aria}",
            onclick: move |_| on_click.call(()),
            span { class: "{icon_wrap_class}",
                SvgIcon { icon, size: 19 }
            }
            span { "{label}" }
            if let Some(count) = badge_count.filter(|c| *c > 0) {
                span { class: "ml-nav-badge", "{count}" }
            }
        }
    }
}

/// Shared patient/doctor message bubble. Attachment URLs are short-lived signed links.
#[component]
pub fn ChatBubble(
    body: String,
    own: bool,
    attachment_url: Option<String>,
    #[props(default = String::from("en"))] language: String,
) -> Element {
    let class_name = if own { "ml-chat-message is-doctor" } else { "ml-chat-message" };
    rsx! {
        div { class: class_name,
            if !body.is_empty() { p { "{body}" } }
            if let Some(url) = attachment_url {
                a { href: "{url}", target: "_blank", rel: "noopener", {crate::i18n::ui_tr(&language, "Open attachment")} }
            }
        }
    }
}

/// Reusable compact metadata row for private document lists.
#[component]
pub fn DocumentRow(title: String, subtitle: String, state: Option<String>) -> Element {
    rsx! {
        div { class: "ml-profile-row",
            div { style: "flex:1",
                strong { "{title}" }
                p { class: "ml-small ml-muted", "{subtitle}" }
            }
            if let Some(label) = state {
                span { class: "ml-pill", "{label}" }
            }
        }
    }
}


/// Support request data collected by the shared Contact page.
#[derive(Clone, PartialEq, Eq)]
pub struct ContactRequestData {
    pub category: String,
    pub subject: String,
    pub message: String,
}

/// Shared informational pages for both Medlive applications.
/// Text is a pre-release draft and must be checked against the operating entity's final legal terms.
#[component]
pub fn InformationPage(
    page: String,
    on_back: EventHandler<()>,
    #[props(default = String::from("en"))] language: String,
) -> Element {
    let title_key = match page.as_str() {
        "about" => "About Medlive",
        "privacy" => "Privacy policy",
        _ => "Terms and conditions",
    };
    let title = crate::i18n::ui_tr(&language, title_key);

    rsx! {
        section { class: "ml-main ml-info-page",
            button {
                r#type: "button",
                class: "ml-info-back",
                aria_label: crate::i18n::ui_tr(&language, "Back"),
                onclick: move |_| on_back.call(()),
                SvgIcon { icon: ClinicalIcon::Back, size: 18 }
            }
            div { class: "ml-page-top",
                h1 { class: "ml-page-heading", "{title}" }
            }
            if page == "about" {
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "What Medlive is")} }
                    p { {crate::i18n::ui_tr(&language, "Medlive is a patient application and Medlive Care is the companion workspace for doctors. The service is being developed to help patients discover doctors, request consultations, communicate by audio and chat, and keep relevant medical documents together.")} }
                    p { {crate::i18n::ui_tr(&language, "The apps are separate. A patient signs in to Medlive. A doctor signs in to Medlive Care. Consultation records are linked through the service so that only the assigned participants can access the relevant consultation information.")} }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "How consultations work")} }
                    p { {crate::i18n::ui_tr(&language, "Consultations are designed for audio calls only. The apps do not offer video calling. A separate consultation chat supports text and approved document or image attachments.")} }
                    p { {crate::i18n::ui_tr(&language, "Patients can browse doctors marked as verified by Medlive, save doctors, request care and manage their health documents. Doctors can manage availability, review assigned requests, record clinical notes and prepare prescriptions.")} }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "A note about emergencies")} }
                    p { {crate::i18n::ui_tr(&language, "Medlive is not an emergency dispatch service. Do not wait for an app response when someone may be seriously ill or injured. In India, call 112 or go to the nearest emergency department.")} }
                    a {
                        class: "ml-inline-link",
                        href: "tel:112",
                        onclick: move |evt| {
                            if medlive_location::open_dialer("112") {
                                evt.prevent_default();
                            }
                        },
                        {crate::i18n::ui_tr(&language, "Call India's emergency number, 112")}
                    }
                }
            } else if page == "privacy" {
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "1. Information we handle")} }
                    p { "Account information may include your name, email address, phone number, date of birth and locality. Doctor accounts may also contain professional profile details, registration information and documents submitted for verification." }
                    p { "When you use the service, the apps may process consultation requests, symptoms you choose to share, messages, clinical notes, prescription details, uploaded health records, Walk&Earn activity logs, support requests and technical telemetry needed to secure the service." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "2. Location and device permissions")} }
                    p { "Location is optional. When you choose nearby doctor search or location-based matching, the app requests device location permission. When you enable Walk&Earn step tracking, Android activity recognition permission is requested only to read your daily step counter." }
                    p { "Microphone access is requested during an audio consultation. Video calling is disabled. Selecting a file uses the system document picker and uploads only the document or photo you choose." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "3. How information is used")} }
                    p { "Information is used to authenticate accounts, maintain profiles, match nearby verified doctors, manage MedLive Wallet transactions and Walk&Earn rewards, deliver prescriptions and support requests, protect the service and satisfy legal obligations." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "4. Storage and service providers")} }
                    p { "Medlive uses Supabase for authentication, database and application APIs. Private medical files, prescription PDFs, doctor credentials and consultation attachments are stored in encrypted private object storage with short-lived signed access links." }
                    p { "Audio consultations travel via encrypted WebRTC channels between participants and do not record consultation audio." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "5. Who can access information")} }
                    p { "Consultation records are scoped to the assigned patient and verified doctor on that consultation, plus authorised support personnel when safety, verification or compliance requires review." }
                    p { {crate::i18n::ui_tr(&language, "Do not upload another person's medical records unless you have explicit legal authority or consent.")} }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "6. Retention, security and your choices")} }
                    p { "The service enforces database access controls, encrypted device storage and private document access links. Medical and ledger entries are retained strictly as needed for care continuity, billing auditability and statutory medical record rules." }
                    p { "You can permanently delete your account from Profile -> Account, remove uploaded health vault files, or message our team via Help & Support for privacy inquiries." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "7. Updates and privacy contact")} }
                    p { {crate::i18n::ui_tr(&language, "Material updates to this Privacy Policy are communicated inside the Medlive apps. For privacy or data requests, use the Help & Support screen.")} }
                }
            } else {
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "1. Acceptance and eligibility")} }
                    p { "By creating or using a Medlive or Medlive Care account, you agree to these Terms of Service and our Privacy Policy. You must provide accurate information and use an account you are authorised to operate. Doctor accounts are restricted to verified practitioners licensed in their jurisdiction." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "2. Scope of the service")} }
                    p { "Medlive helps patients consult verified doctors, manage health records, top up MedLive Wallet, earn daily walking rewards and access AI triage guidance. Medlive Care gives doctors online dispatch controls, clinical notes, consultation chat and digital prescriptions." }
                    p { "Consultations are audio-only with secure text and attachment chat. The platform is not a physical hospital or emergency dispatch service." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "3. Medical decisions and emergencies")} }
                    p { "Independent doctors remain solely responsible for clinical judgment, diagnosis, care advice and prescriptions issued during consultations. Never delay emergency medical care to wait for an app response—call 112 in India immediately." }
                    p { {crate::i18n::ui_tr(&language, "CareCore AI provides structured triage guidance only and is not a substitute for consultation with a qualified doctor.")} }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "4. Wallet, consultation fees and rewards")} }
                    p { "Standard verified audio consultations carry a ₹200 fee debited from the patient's MedLive Wallet when requesting care and automatically refunded if the request expires or is cancelled before a doctor accepts. Completed consultations credit the doctor's verified ledger automatically." }
                    p { "Walk&Earn awards 20 coins per 1,000 synced steps (10 coins = ₹1.00), redeemable directly to MedLive Wallet or eligible withdrawal channels subject to minimum thresholds." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "5. Your responsibilities")} }
                    p { "Keep credentials private, maintain truthful profile and medical information, treat care participants respectfully, and do not attempt to bypass payment, step verification or security checks." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "6. Availability and limitations")} }
                    p { "Service availability depends on network connectivity, verified doctor availability and device permissions. Display of doctors in a specialty indicates verified credentials on the platform, not guaranteed immediate pickup." }
                }
                div { class: "ml-info-card",
                    h2 { {crate::i18n::ui_tr(&language, "7. Account suspension and support")} }
                    p { "Accounts involved in fraud, impersonation, abusive conduct or automated coin abuse may be suspended. Reach out via Help & Support for account or billing assistance." }
                }
            }
        }
    }
}

/// Shared, accessible support form used by both mobile applications.
#[derive(Clone, PartialEq, Eq)]
pub struct TranscriptTurnView {
    pub id: String,
    pub speaker_role: String,
    pub speaker_name: String,
    pub detected_language: String,
    pub transcript_text: String,
    pub english_translation: Option<String>,
    pub time_label: String,
}

#[derive(Clone, PartialEq, Eq)]
pub struct TranscriptSummaryView {
    pub chief_complaint: Option<String>,
    pub summary_text: String,
    pub key_points: Vec<String>,
}

fn lang_badge_label(code: &str) -> &'static str {
    match code {
        "bn" => "বাংলা",
        "hi" => "हिन्दी",
        _ => "EN",
    }
}

/// Shared live multilingual (English, Bengali, Hindi) audio transcriber & conversation summary card.
#[component]
pub fn LiveAudioTranscriberCard(
    turns: Vec<TranscriptTurnView>,
    summary: Option<TranscriptSummaryView>,
    language_mode: String,
    is_live: bool,
    is_paused: bool,
    summarizing: bool,
    #[props(default = false)] show_language_controls: bool,
    #[props(default = false)] can_summarize: bool,
    #[props(default = String::new())] status_note: String,
    #[props(default = String::from("en"))] language: String,
    on_select_language: Option<EventHandler<String>>,
    on_toggle_pause: Option<EventHandler<()>>,
    on_summarize: Option<EventHandler<()>>,
) -> Element {
    let lang_options = [
        ("auto", "Auto · EN/বাং/हिं"),
        ("en", crate::i18n::ui_tr(&language, "English")),
        ("bn", "বাংলা"),
        ("hi", "हिन्दी"),
    ];
    let has_turns = !turns.is_empty();
    rsx! {
        div { class: "ml-tx-card",
            div { class: "ml-tx-header",
                div { class: "ml-tx-title-wrap",
                    SvgIcon { icon: ClinicalIcon::Chat, size: 16 }
                    strong { style: "font-size:13px;", {crate::i18n::ui_tr(&language, "Live Audio Transcriber")} }
                }
                div { style: "display:flex;align-items:center;gap:6px;",
                    if let Some(toggle) = on_toggle_pause {
                        if is_live {
                            button {
                                class: "ml-tx-lang-btn",
                                onclick: move |_| toggle.call(()),
                                if is_paused {
                                    {crate::i18n::ui_tr(&language, "Resume")}
                                } else {
                                    {crate::i18n::ui_tr(&language, "Pause")}
                                }
                            }
                        }
                    }
                }
            }

            if show_language_controls {
                if let Some(on_lang) = on_select_language {
                    div { class: "ml-tx-lang-row",
                        for (code, label) in lang_options {
                            {
                                let code_s = code.to_string();
                                let active = language_mode == code;
                                rsx! {
                                    button {
                                        key: "{code}",
                                        class: if active { "ml-tx-lang-btn is-active" } else { "ml-tx-lang-btn" },
                                        onclick: move |_| on_lang.call(code_s.clone()),
                                        "{label}"
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if has_turns {
                div { class: "ml-tx-stream",
                    for turn in turns {
                        {
                            let turn_cls = if turn.speaker_role == "doctor" {
                                "ml-tx-turn ml-tx-turn--doctor"
                            } else {
                                "ml-tx-turn ml-tx-turn--patient"
                            };
                            let lang_tag = lang_badge_label(&turn.detected_language);
                            rsx! {
                                div { key: "{turn.id}", class: "{turn_cls}",
                                    div { class: "ml-tx-turn-meta",
                                        span { class: "ml-tx-role-pill", "{turn.speaker_name}" }
                                        div { style: "display:flex;align-items:center;gap:6px;",
                                            span { class: "ml-tx-lang-tag", "{lang_tag}" }
                                            if !turn.time_label.is_empty() {
                                                span { class: "ml-muted", "{turn.time_label}" }
                                            }
                                        }
                                    }
                                    p { class: "ml-tx-text", "{turn.transcript_text}" }
                                    if let Some(gloss) = turn.english_translation {
                                        p { class: "ml-tx-gloss", "EN: {gloss}" }
                                    }
                                }
                            }
                        }
                    }
                }
            } else {
                div { style: "display:grid;gap:4px;",
                    p { class: "ml-small ml-muted", style: "margin:2px 0;",
                        if is_live {
                            {crate::i18n::ui_tr(&language, "Speak naturally in English, বাংলা, or हिन्दी. Each doctor and patient sentence appears here in real time.")}
                        } else {
                            {crate::i18n::ui_tr(&language, "No live audio speech segments were recorded during this consultation.")}
                        }
                    }
                    if is_live && !status_note.trim().is_empty() {
                        p { class: "ml-small ml-muted", style: "margin:0;font-size:11.5px;opacity:0.85;", "{status_note}" }
                    }
                }
            }

            if let Some(sum) = summary {
                div { class: "ml-tx-summary-card",
                    div { class: "ml-tx-summary-title", {crate::i18n::ui_tr(&language, "Conversation Summary")} }
                    if let Some(cc) = sum.chief_complaint {
                        if !cc.trim().is_empty() {
                            p { class: "ml-small", style: "margin:0;font-weight:700;", {format!("{}: {cc}", crate::i18n::ui_tr(&language, "Chief Concern"))} }
                        }
                    }
                    p { class: "ml-small", style: "margin:0;", "{sum.summary_text}" }
                    if !sum.key_points.is_empty() {
                        ul { class: "ml-tx-summary-list",
                            for pt in sum.key_points {
                                li { "{pt}" }
                            }
                        }
                    }
                }
            } else if can_summarize {
                if let Some(summarize_cb) = on_summarize {
                    if has_turns {
                        button {
                            class: "ml-button ml-button--secondary",
                            disabled: summarizing,
                            onclick: move |_| summarize_cb.call(()),
                            if summarizing {
                                {crate::i18n::ui_tr(&language, "Summarizing conversation…")}
                            } else {
                                {crate::i18n::ui_tr(&language, "Generate Conversation Summary")}
                            }
                        }
                    }
                }
            }
        }
    }
}

#[component]
pub fn ContactPage(
    on_back: EventHandler<()>,
    on_submit: EventHandler<ContactRequestData>,
    busy: bool,
    error: Option<String>,
    notice: Option<String>,
    #[props(default = String::from("patient"))] app_role: String,
    #[props(default = String::from("en"))] language: String,
) -> Element {
    let mut category = use_signal(|| "account".to_string());
    let mut subject = use_signal(String::new);
    let mut message = use_signal(String::new);
    let mut open_faq = use_signal(|| Some(0usize));
    let can_submit = subject().trim().chars().count() >= 4
        && subject().trim().chars().count() <= 120
        && message().trim().chars().count() >= 10
        && message().trim().chars().count() <= 4000;

    let faqs: Vec<(&'static str, &'static str)> = if app_role == "doctor" {
        vec![
            (
                "How do I start receiving nearby patient audio calls?",
                "Toggle Online in the top-right header bar. Medlive Care verifies your active clinic GPS or saved clinic location and routes nearby verified patient requests directly to your Incoming Desk.",
            ),
            (
                "How are consultation earnings credited to my Wallet?",
                "Patients pay ₹200 upfront via MedLive Wallet before requesting a paid consultation. Once you mark a consultation completed, ₹190 is credited straight to your verified Doctor Wallet ledger—no pending UPI verification required.",
            ),
            (
                "How do I send a digital prescription?",
                "Open the active consultation workspace, record clinical findings and medications (Medicine | Dose | Frequency | Duration), verify every field, and tap Issue Prescription to generate and share the signed PDF with the patient.",
            ),
            (
                "What happens if I miss or decline an incoming call?",
                "If no online doctor accepts within the matching window, the patient is refunded ₹200 automatically to their MedLive Wallet. Declining requests when busy helps maintain fast patient wait times.",
            ),
            (
                "How do Free Doctor Q&A answers work?",
                "Open the Q&A Desk from Home to view open patient health questions and publish concise educational guidance. Answered questions appear under Free Doctor Q&A in the MedLive app with your verified doctor attribution.",
            ),
        ]
    } else {
        vec![
            (
                "How do MedLive Wallet & instant doctor calls work?",
                "Add money to your MedLive Wallet from Profile -> Wallet before placing a paid call. Standard doctor audio consultations deduct ₹200 when a doctor connects, and automatically refund ₹200 back to your wallet if a request is cancelled or unanswered.",
            ),
            (
                "How does Walk&Earn pay coins and real money?",
                "Allow activity recognition permission, tap Walk&Earn on Home, and sync your daily device steps. You earn 20 coins per 1,000 steps (10 coins = ₹1.00). Redeem coins instantly into MedLive Wallet (min 50 coins) or request a UPI/Bank payout (min 200 coins).",
            ),
            (
                "What can I ask CareCore AI?",
                "Tap Ask CareCore AI on the Home bar to describe symptoms or medicines in plain words. CareCore AI guides urgency, recommends the right specialist (e.g. Cardiology, Dermatology, General Medicine), and helps you connect faster.",
            ),
            (
                "Where are my Prescriptions & Medical Vault files stored?",
                "All doctor-issued digital prescriptions and uploaded lab reports live securely under Health records -> Medical Vault with encrypted private storage accessible only to you and the treating doctor.",
            ),
            (
                "What if I have an emergency?",
                "Medlive is not an ambulance or physical emergency room. For chest pain, breathing trouble, severe bleeding or unconsciousness, immediately call 112 in India or visit the nearest hospital.",
            ),
        ]
    };

    rsx! {
        section { class: "ml-main ml-info-page",
            button {
                r#type: "button",
                class: "ml-info-back",
                aria_label: crate::i18n::ui_tr(&language, "Back"),
                onclick: move |_| on_back.call(()),
                SvgIcon { icon: ClinicalIcon::Back, size: 18 }
            }
            div { class: "ml-page-top",
                h1 { class: "ml-page-heading", {crate::i18n::ui_tr(&language, "Help & Support")} }
            }
            div { class: "ml-info-card ml-faq-card",
                div { class: "ml-faq-head",
                    h2 { {crate::i18n::ui_tr(&language, "Frequently asked questions")} }
                }
                div { class: "ml-faq-list",
                    for (idx, (q, a)) in faqs.iter().enumerate() {
                        {
                            let is_open = open_faq() == Some(idx);
                            let q_text = crate::i18n::ui_tr(&language, q);
                            let a_text = crate::i18n::ui_tr(&language, a);
                            rsx! {
                                div {
                                    key: "{idx}",
                                    class: if is_open { "ml-faq-item is-open" } else { "ml-faq-item" },
                                    button {
                                        r#type: "button",
                                        class: "ml-faq-q",
                                        onclick: move |_| {
                                            if open_faq() == Some(idx) {
                                                open_faq.set(None);
                                            } else {
                                                open_faq.set(Some(idx));
                                            }
                                        },
                                        span { "{q_text}" }
                                        span { class: if is_open { "ml-faq-chev is-open" } else { "ml-faq-chev" },
                                            SvgIcon { icon: ClinicalIcon::ChevronDown, size: 16 }
                                        }
                                    }
                                    if is_open {
                                        p { class: "ml-faq-a", "{a_text}" }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            div { class: "ml-info-card ml-contact-form",
                h2 { {crate::i18n::ui_tr(&language, "Contact support")} }
                label { class: "ml-field-label", {crate::i18n::ui_tr(&language, "What do you need help with?")} }
                select {
                    value: "{category}",
                    oninput: move |e| category.set(e.value()),
                    option { value: "account", {crate::i18n::ui_tr(&language, "Account and sign-in")} }
                    option { value: "consultation", {crate::i18n::ui_tr(&language, "Consultation or audio call")} }
                    option { value: "medical_records", {crate::i18n::ui_tr(&language, "Medical records or prescription")} }
                    option { value: "doctor_verification", {crate::i18n::ui_tr(&language, "Doctor profile or verification")} }
                    option { value: "billing", {crate::i18n::ui_tr(&language, "Billing or payment")} }
                    option { value: "privacy", {crate::i18n::ui_tr(&language, "Privacy or data request")} }
                    option { value: "other", {crate::i18n::ui_tr(&language, "Other")} }
                }
                label { class: "ml-field-label", {crate::i18n::ui_tr(&language, "Subject")} }
                input {
                    class: "ml-input",
                    maxlength: "120",
                    value: "{subject}",
                    placeholder: {crate::i18n::ui_tr(&language, "A short description")},
                    oninput: move |e| subject.set(e.value())
                }
                label { class: "ml-field-label", {crate::i18n::ui_tr(&language, "Message")} }
                textarea {
                    class: "ml-textarea",
                    rows: 6,
                    maxlength: "4000",
                    value: "{message}",
                    placeholder: {crate::i18n::ui_tr(&language, "Describe the issue and include the steps that led to it.")},
                    oninput: move |e| message.set(e.value())
                }
                p { class: "ml-field-help", "{message().chars().count()} / 4,000" }
                if let Some(error) = error {
                    div { class: "ml-alert ml-alert--error", role: "alert", "{error}" }
                }
                if let Some(notice) = notice {
                    div { class: "ml-alert ml-alert--success", role: "status", "{notice}" }
                }
                button {
                    class: "ml-button ml-button--primary ml-button--block",
                    disabled: busy || !can_submit,
                    onclick: move |_| {
                        on_submit.call(ContactRequestData {
                            category: category(),
                            subject: subject().trim().to_string(),
                            message: message().trim().to_string(),
                        });
                    },
                    if busy {
                        {crate::i18n::ui_tr(&language, "Sending request…")}
                    } else {
                        {crate::i18n::ui_tr(&language, "Send support request")}
                    }
                }
                a {
                    class: "ml-support-email-card",
                    href: "mailto:support@medlive.tech",
                    onclick: move |evt| {
                        if medlive_location::open_email("support@medlive.tech") {
                            evt.prevent_default();
                        }
                    },
                    span { class: "ml-support-email-icon",
                        svg {
                            width: "18",
                            height: "18",
                            view_box: "0 0 24 24",
                            fill: "none",
                            stroke: "currentColor",
                            stroke_width: "2",
                            stroke_linecap: "round",
                            stroke_linejoin: "round",
                            rect { x: "2", y: "4", width: "20", height: "16", rx: "3" }
                            path { d: "m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" }
                        }
                    }
                    div { class: "ml-support-email-copy",
                        span { class: "ml-support-email-label", {crate::i18n::ui_tr(&language, "Email support directly")} }
                        strong { class: "ml-support-email-addr", "support@medlive.tech" }
                    }
                    span { class: "ml-support-email-arrow",
                        SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                    }
                }
            }
            div { class: "ml-info-card",
                h2 { {crate::i18n::ui_tr(&language, "For urgent medical problems")} }
                p { {crate::i18n::ui_tr(&language, "Contact us is not an emergency service. Call 112 in India or seek immediate local emergency care.")} }
                a {
                    class: "ml-inline-link",
                    href: "tel:112",
                    onclick: move |evt| {
                        if medlive_location::open_dialer("112") {
                            evt.prevent_default();
                        }
                    },
                    {crate::i18n::ui_tr(&language, "Call 112")}
                }
            }
        }
    }
}

/// Slide definition for the 3-slide first-time onboarding showcase.
#[derive(Clone, PartialEq)]
pub struct OnboardingSlide {
    pub title: String,
    pub description: String,
    pub hero_image: Option<Asset>,
}

/// Minimalist 3-slide editorial onboarding flow matching MedLive's clinical design system.
#[component]
pub fn OnboardingCarousel(
    brand_title: String,
    #[props(default = None)] brand_icon: Option<Asset>,
    slides: Vec<OnboardingSlide>,
    #[props(default = false)] doctor_variant: bool,
    #[props(default = "Skip".to_string())] skip_label: String,
    #[props(default = "Continue".to_string())] next_label: String,
    #[props(default = "Get Started".to_string())] done_label: String,
    on_finish: EventHandler<()>,
) -> Element {
    let mut active_idx = use_signal(|| 0usize);
    let mut touch_start_x = use_signal(|| None::<f64>);
    let mut touch_last_x = use_signal(|| None::<f64>);
    let total = slides.len().max(1);
    let idx = active_idx().min(total - 1);
    let current = slides.get(idx).cloned();
    let is_last = idx + 1 >= total;
    let slide_tone_cls = match idx % 3 {
        0 => "is-slide-0",
        1 => "is-slide-1",
        _ => "is-slide-2",
    };

    rsx! {
        div {
            class: "ml-onboarding-shell {slide_tone_cls}",
            ontouchstart: move |evt| {
                if let Some(t) = evt.touches().first() {
                    let x = t.client_coordinates().x;
                    touch_start_x.set(Some(x));
                    touch_last_x.set(Some(x));
                }
            },
            ontouchmove: move |evt| {
                if let Some(t) = evt.touches().first() {
                    touch_last_x.set(Some(t.client_coordinates().x));
                }
            },
            ontouchend: move |_| {
                if let (Some(start_x), Some(end_x)) = (*touch_start_x.peek(), *touch_last_x.peek()) {
                    let dx = end_x - start_x;
                    if dx < -42.0 && idx + 1 < total {
                        active_idx.set(idx + 1);
                    } else if dx > 42.0 && idx > 0 {
                        active_idx.set(idx - 1);
                    }
                }
                touch_start_x.set(None);
                touch_last_x.set(None);
            },
            div { class: "ml-onboarding-header",
                div { class: "ml-onboarding-navrow",
                    button {
                        r#type: "button",
                        class: if idx > 0 { "ml-onboarding-back" } else { "ml-onboarding-back is-hidden" },
                        aria_label: "Previous slide",
                        onclick: move |_| active_idx.set(idx.saturating_sub(1)),
                        SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                    }
                    button {
                        r#type: "button",
                        class: "ml-onboarding-skip",
                        onclick: move |_| on_finish.call(()),
                        "{skip_label}"
                    }
                }
                div { class: "ml-onboarding-brandlock",
                    if let Some(icon_asset) = brand_icon {
                        img { class: "ml-onboarding-brandicon", src: icon_asset, alt: "{brand_title}", decoding: "async" }
                    } else {
                        SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 22 }
                    }
                    span { class: "ml-onboarding-brandname", "{brand_title}" }
                }
            }
            if let Some(slide) = current {
                div { class: "ml-onboarding-artstage",
                    if let Some(img_asset) = slide.hero_image {
                        img {
                            key: "onboard-art-{idx}",
                            class: "ml-onboarding-artimg",
                            src: img_asset,
                            alt: "",
                            decoding: "async",
                        }
                    } else {
                        svg {
                            key: "onboard-svg-{idx}",
                            class: "ml-onboarding-artsvg",
                            view_box: "0 0 320 320",
                            fill: "none",
                            "aria-hidden": "true",
                            // Soft periwinkle ambient blob backdrop
                            path {
                                d: "M48 164c-14-46 18-92 66-98 44-5 74-26 116-14 48 14 70 64 56 108-12 38-36 74-86 80-48 6-66-14-106-22-24-5-38-28-46-54z",
                                fill: "#DCE1FA",
                            }
                            path {
                                d: "M72 224c28-14 78-18 118-6 36 11 58 2 76-18",
                                stroke: "#818CF8",
                                stroke_width: "10",
                                stroke_linecap: "round",
                                opacity: "0.35",
                            }
                            // Minimalist house outline
                            path {
                                d: "M82 140L160 82L238 140V236H82V140Z",
                                fill: "#FFFFFF",
                                stroke: "#101E5A",
                                stroke_width: "3",
                                stroke_linejoin: "round",
                            }
                            path {
                                d: "M100 132L160 88L220 132",
                                stroke: "#38BDF8",
                                stroke_width: "5",
                                stroke_linecap: "round",
                            }
                            // Patient figure relaxing indoors holding device
                            circle { cx: "136", cy: "152", r: "16", fill: "#FDBA9A", stroke: "#101E5A", stroke_width: "2.8" }
                            path {
                                d: "M121 149c4-11 26-12 30 1-5-4-11-4-16-2-5 2-9 3-14 1z",
                                fill: "#101E5A",
                            }
                            path {
                                d: "M110 212c2-24 14-36 27-36s24 12 26 36H110Z",
                                fill: "#F48C72",
                                stroke: "#101E5A",
                                stroke_width: "2.8",
                                stroke_linejoin: "round",
                            }
                            // Cozy armchair silhouette
                            rect { x: "94", y: "184", width: "16", height: "52", rx: "6", fill: "#E0E7FF", stroke: "#101E5A", stroke_width: "2.5" }
                            // Laptop on table
                            path { d: "M166 204h48l8 16h-62l6-16Z", fill: "#818CF8", stroke: "#101E5A", stroke_width: "2.6", stroke_linejoin: "round" }
                            rect { x: "162", y: "220", width: "64", height: "16", rx: "4", fill: "#F1F5F9", stroke: "#101E5A", stroke_width: "2.5" }
                            // Floating follow-up telehealth doctor card
                            rect { x: "176", y: "126", width: "92", height: "54", rx: "12", fill: "#FFFFFF", stroke: "#101E5A", stroke_width: "2.6" }
                            circle { cx: "200", cy: "153", r: "12", fill: "#DCEEFB", stroke: "#101E5A", stroke_width: "2.2" }
                            rect { x: "220", y: "142", width: "36", height: "6", rx: "3", fill: "#818CF8" }
                            rect { x: "220", y: "155", width: "26", height: "6", rx: "3", fill: "#CBD5E1" }
                            // Base horizon line + tiny sparkles
                            line { x1: "54", y1: "236", x2: "268", y2: "236", stroke: "#101E5A", stroke_width: "3", stroke_linecap: "round" }
                            circle { cx: "70", cy: "106", r: "6", fill: "#F48C72", opacity: "0.7" }
                            circle { cx: "256", cy: "98", r: "5", fill: "#818CF8", opacity: "0.75" }
                        }
                    }
                }
                div { class: "ml-onboarding-bottom",
                    div { key: "onboard-title-{idx}", style: "display:grid;gap:14px;justify-items:center;",
                        h1 { class: "ml-onboarding-title", "{slide.title}" }
                        if !slide.description.trim().is_empty() {
                            p { class: "ml-onboarding-sub", "{slide.description}" }
                        }
                    }
                    div { class: "ml-onboarding-dots", role: "tablist",
                        for dot_i in 0..total {
                            {
                                rsx! {
                                    button {
                                        key: "onboard-dot-{dot_i}",
                                        r#type: "button",
                                        role: "tab",
                                        aria_selected: dot_i == idx,
                                        aria_label: format!("Slide {}", dot_i + 1),
                                        class: if dot_i == idx { "ml-onboarding-dot is-active" } else { "ml-onboarding-dot" },
                                        onclick: move |_| active_idx.set(dot_i),
                                    }
                                }
                            }
                        }
                    }
                    button {
                        r#type: "button",
                        class: if doctor_variant { "ml-onboarding-cta is-doctor {slide_tone_cls}" } else { "ml-onboarding-cta {slide_tone_cls}" },
                        onclick: move |_| {
                            if is_last {
                                on_finish.call(());
                            } else {
                                active_idx.set((idx + 1).min(total - 1));
                            }
                        },
                        if is_last { "{done_label}" } else { "{next_label}" }
                    }
                }
            }
        }
    }
}

/*
 * From Uiverse.io by Shoh2008 - https://uiverse.io/Shoh2008/brown-bulldog-12
 * MIT License, Copyright (c) Shoh2008 (c0der)
 */
#[component]
pub fn OnlineStatusMorphSwitch(
    online: bool,
    disabled: bool,
    #[props(default = "Online".to_string())] online_label: String,
    #[props(default = "Offline".to_string())] offline_label: String,
    on_toggle: EventHandler<()>,
) -> Element {
    let status_text = if online { online_label } else { offline_label };
    let aria = if online { "Go offline" } else { "Go online" };
    rsx! {
        div { class: "ml-online-morph-control",
            div { class: "ml-online-morph-wrapper",
                input {
                    r#type: "checkbox",
                    class: "ml-online-morph-input",
                    checked: online,
                    disabled: disabled,
                    aria_label: "{aria}",
                    onchange: move |_| {
                        if !disabled {
                            on_toggle.call(());
                        }
                    },
                }
            }
            span {
                class: if online { "ml-online-morph-label is-online" } else { "ml-online-morph-label" },
                onclick: move |_| {
                    if !disabled {
                        on_toggle.call(());
                    }
                },
                "{status_text}"
            }
        }
    }
}
