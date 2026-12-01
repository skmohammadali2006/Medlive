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
        "success" => "ml-pill ml-pill--success",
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

/// Practo-inspired rounded symptom/specialty triage tile.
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

/// Large sky-tinted Practo hero bento tile with editorial artwork anchored bottom-right.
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
            img { class: "ml-bento-hero-img", src: image, alt: "" }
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

/// Visual color variant for Practo's horizontal peeking live banner rail.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PeekBannerTone {
    Blue,
    Purple,
    Teal,
}

/// Single peeking horizontal banner card matching Practo's blue/purple promo/live cards.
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
    rsx! {
        div { class: "ml-live-carousel",
            div { class: "ml-peek-rail",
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
                                            img { class: "ml-banner-thumb", src: t1, alt: "" }
                                        }
                                        if let Some(t2) = slide.thumb_2 {
                                            img { class: "ml-banner-thumb", src: t2, alt: "" }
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

/// Clean Practo-inspired closing brand & clinical trust showcase card.
#[component]
pub fn ClinicalWordmarkFooter(
    wordmark: String,
    logo: Asset,
    badge_label: String,
    pillars: Vec<(ClinicalIcon, String, String)>,
    #[props(default = None)] tagline: Option<String>,
) -> Element {
    rsx! {
        footer { class: "ml-brand-footer",
            div { class: "ml-footer-card",
                div { class: "ml-footer-brand-row",
                    div { class: "ml-footer-brand-left",
                        img { class: "ml-footer-logo", src: logo, alt: "{wordmark}" }
                        div { class: "ml-footer-brand-meta",
                            div { class: "ml-footer-name-line",
                                span { class: "ml-footer-cyan-dot" }
                                strong { class: "ml-footer-wordmark", "{wordmark}" }
                                span { class: "ml-footer-cyan-dot" }
                            }
                            if let Some(ref sub) = tagline {
                                span { class: "ml-footer-tagline", "{sub}" }
                            }
                        }
                    }
                    span { class: "ml-footer-badge", "{badge_label}" }
                }
                div { class: "ml-footer-divider" }
                div { class: "ml-footer-pillars",
                    for (pillar_icon, headline, caption) in pillars {
                        div { class: "ml-footer-tile",
                            div { class: "ml-footer-tile-icon",
                                SvgIcon { icon: pillar_icon, size: 15 }
                            }
                            span { class: "ml-footer-tile-val", "{headline}" }
                            span { class: "ml-footer-tile-cap", "{caption}" }
                        }
                    }
                }
                p { class: "ml-footer-note", "Private · Confidential · Encrypted healthcare platform" }
            }
        }
    }
}

/// Practo-style grouped account/profile list row with tinted icon bubble and chevron.
#[component]
pub fn PractoAccountMenuRow(
    icon: ClinicalIcon,
    #[props(default = String::from("is-blue"))] icon_tone: String,
    title: String,
    #[props(default = None)] subtitle: Option<String>,
    #[props(default = None)] trailing_badge: Option<String>,
    #[props(default = false)] expanded: bool,
    on_click: EventHandler<()>,
) -> Element {
    let icon_cls = format!("ml-acct-row-icon {icon_tone}");
    let chev_cls = if expanded {
        "ml-acct-chev is-open"
    } else {
        "ml-acct-chev"
    };
    rsx! {
        button {
            class: "ml-acct-row",
            onclick: move |_| on_click.call(()),
            div { class: "{icon_cls}",
                SvgIcon { icon, size: 18 }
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
pub fn ChatBubble(body: String, own: bool, attachment_url: Option<String>) -> Element {
    let class_name = if own { "ml-chat-message is-doctor" } else { "ml-chat-message" };
    rsx! {
        div { class: class_name,
            if !body.is_empty() { p { "{body}" } }
            if let Some(url) = attachment_url {
                a { href: "{url}", target: "_blank", rel: "noopener", "Open attachment" }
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
pub fn InformationPage(page: String, on_back: EventHandler<()>) -> Element {
    let title = match page.as_str() {
        "about" => "About Medlive",
        "privacy" => "Privacy policy",
        _ => "Terms and conditions",
    };

    rsx! {
        section { class: "ml-main ml-info-page",
            button {
                class: "ml-info-back",
                onclick: move |_| on_back.call(()),
                SvgIcon { icon: ClinicalIcon::Back, size: 16 }
                span { "Back" }
            }
            div { class: "ml-page-top",
                h1 { class: "ml-page-heading", "{title}" }
            }
            if page == "about" {
                div { class: "ml-info-card",
                    h2 { "What Medlive is" }
                    p { "Medlive is a patient application and Medlive Care is the companion workspace for doctors. The service is being developed to help patients discover doctors, request consultations, communicate by audio and chat, and keep relevant medical documents together." }
                    p { "The apps are separate. A patient signs in to Medlive. A doctor signs in to Medlive Care. Consultation records are linked through the service so that only the assigned participants can access the relevant consultation information." }
                }
                div { class: "ml-info-card",
                    h2 { "How consultations work" }
                    p { "Consultations are designed for audio calls only. The apps do not offer video calling. A separate consultation chat supports text and approved document or image attachments." }
                    p { "Patients can browse doctors marked as verified by Medlive, save doctors, request care and manage their health documents. Doctors can manage availability, review assigned requests, record clinical notes and prepare prescriptions." }
                }
                div { class: "ml-info-card",
                    h2 { "A note about emergencies" }
                    p { "Medlive is not an emergency dispatch service. Do not wait for an app response when someone may be seriously ill or injured. In India, call 112 or go to the nearest emergency department." }
                    a {
                        class: "ml-inline-link",
                        href: "tel:112",
                        onclick: move |evt| {
                            if medlive_location::open_dialer("112") {
                                evt.prevent_default();
                            }
                        },
                        "Call India's emergency number, 112"
                    }
                }
                div { class: "ml-info-card",
                    h2 { "Our current release" }
                    p { "Some integrations are still being completed and tested, including payment processing, push notifications and native secure session storage. Features that are not active are identified in the app and must not be relied on as available services." }
                }
            } else if page == "privacy" {
                div { class: "ml-info-draft", "PRE-RELEASE DRAFT. This policy needs review and completion by the legal entity operating Medlive before public launch." }
                div { class: "ml-info-card",
                    h2 { "1. Information we handle" }
                    p { "Account information may include your name, email address, phone number, date of birth and locality. Doctor accounts may also contain professional profile details, registration information and documents submitted for verification." }
                    p { "When you use the service, the apps may process consultation requests, symptoms you choose to share, messages, clinical notes, prescription details, uploaded health records, support requests and basic technical information required to operate and secure the service." }
                }
                div { class: "ml-info-card",
                    h2 { "2. Location and device permissions" }
                    p { "Location is optional. When you choose nearby doctor search or location-based matching, the app requests device location permission. The current matching flow sends the coordinates for that request and does not save the patient's precise coordinates in the consultation record. Your profile locality may be stored separately." }
                    p { "Microphone access is requested for an audio consultation. The apps do not provide video calls and do not request camera access for calling. Selecting a file uses the platform file picker and only the file you select is uploaded." }
                }
                div { class: "ml-info-card",
                    h2 { "3. How information is used" }
                    p { "Information is used to authenticate accounts, maintain profiles, show available doctors, route consultation requests, support audio and chat, deliver medical documents to the authorised participants, respond to support requests, protect the service and meet applicable legal obligations." }
                }
                div { class: "ml-info-card",
                    h2 { "4. Storage and service providers" }
                    p { "Medlive uses Supabase for authentication, database and application APIs. Private medical files, prescription documents, doctor credentials and consultation attachments are designed to be stored in a private Cloudflare R2 bucket. Access is mediated by the service and uses short-lived authorised links." }
                    p { "Audio media is intended to travel through WebRTC between participants, directly where possible or through a relay where necessary. The current app does not provide call recording. Network and signaling information may be processed to establish and maintain a call." }
                }
                div { class: "ml-info-card",
                    h2 { "5. Who can access information" }
                    p { "Consultation information is intended for the patient and the doctor assigned to that consultation, plus authorised service personnel where support, safety, verification or legal obligations require access. Information may also be processed by infrastructure providers operating the service on our instructions." }
                    p { "Do not share another person's medical information unless you have the authority and consent required by law." }
                }
                div { class: "ml-info-card",
                    h2 { "6. Retention, security and your choices" }
                    p { "The service uses authentication, database access controls and private object storage. No internet service can guarantee absolute security. The final retention schedule, account deletion process, export process and backup deletion periods must be published by the operating entity before launch." }
                    p { "You can use the in-app Contact us page to ask about your information, request help or report a privacy concern. The app currently supports deletion of patient health-record entries, but this is not the same as complete account erasure." }
                }
                div { class: "ml-info-card",
                    h2 { "7. Changes and contact" }
                    p { "This is a development draft. The final version must identify the legal entity, registered address, privacy contact, applicable jurisdiction, retention periods and effective date. Material changes should be communicated in the service." }
                }
            } else {
                div { class: "ml-info-draft", "PRE-RELEASE DRAFT. These terms need legal review and confirmation of the operating entity before public launch." }
                div { class: "ml-info-card",
                    h2 { "1. Acceptance and eligibility" }
                    p { "By creating or using a Medlive or Medlive Care account, you agree to the final terms and privacy policy published by the service. You must provide accurate information and use only an account you are authorised to control. Doctor accounts are for registered practitioners who are permitted to practise in their jurisdiction." }
                }
                div { class: "ml-info-card",
                    h2 { "2. Scope of the service" }
                    p { "Medlive helps patients discover doctors, request consultations, exchange messages and manage health documents. Medlive Care provides doctors with tools for assigned requests, availability, clinical notes and prescriptions. The service is not an ambulance, emergency hotline or substitute for emergency or in-person care." }
                    p { "The apps support audio consultations only. Video calling is not offered. Audio and chat availability depends on device permissions, network conditions and service availability." }
                }
                div { class: "ml-info-card",
                    h2 { "3. Medical decisions and emergencies" }
                    p { "A doctor is responsible for professional decisions, diagnosis, treatment and prescriptions made during a consultation. Patients must provide accurate information and seek in-person assessment when advised. Do not delay emergency care to use the app. In India, call 112 for an emergency." }
                    p { "A prescription generated in the app records a doctor's approval in the service. Unless a legally recognised digital signature process is expressly provided, the PDF must not be represented as a cryptographic e-signature certificate." }
                }
                div { class: "ml-info-card",
                    h2 { "4. Requests, fees and payments" }
                    p { "The intended standard consultation price is ₹200. The intended gross doctor entitlement is ₹190 and the platform fee is ₹10. The emergency request flow does not require the standard upfront payment. Any payable amount, taxes, payment method and cancellation rules must be shown before a paid request is confirmed." }
                    p { "Payment checkout, refunds and payout processing are not yet active in this development build. A payment must not be described as collected unless the app confirms it through the authorised payment service." }
                }
                div { class: "ml-info-card",
                    h2 { "5. Your responsibilities" }
                    p { "Keep your credentials private, provide accurate information, use respectful communication and upload only material you are authorised to share. Do not misuse the service, impersonate a practitioner, interfere with another user's access or attempt to bypass security controls." }
                }
                div { class: "ml-info-card",
                    h2 { "6. Availability and limitations" }
                    p { "The service may be unavailable due to maintenance, network interruption, device incompatibility or third-party service failures. A displayed doctor or availability state is not a guarantee that a doctor will accept a request or that a consultation can be completed." }
                }
                div { class: "ml-info-card",
                    h2 { "7. Account suspension and disputes" }
                    p { "The service may restrict access where required for security, safety, suspected fraud, misuse or legal compliance. The final terms must specify the governing law, dispute process, limitation of liability, termination rights and the operating entity's legal details." }
                }
            }
            p { class: "ml-info-footer", "Document version: pre-release draft, November 29, 2026. Use Contact us for questions or corrections." }
        }
    }
}

/// Shared, accessible support form used by both mobile applications.
#[component]
pub fn ContactPage(
    on_back: EventHandler<()>,
    on_submit: EventHandler<ContactRequestData>,
    busy: bool,
    error: Option<String>,
    notice: Option<String>,
) -> Element {
    let mut category = use_signal(|| "account".to_string());
    let mut subject = use_signal(String::new);
    let mut message = use_signal(String::new);
    let can_submit = subject().trim().chars().count() >= 4
        && subject().trim().chars().count() <= 120
        && message().trim().chars().count() >= 10
        && message().trim().chars().count() <= 4000;

    rsx! {
        section { class: "ml-main ml-info-page",
            button {
                class: "ml-info-back",
                onclick: move |_| on_back.call(()),
                SvgIcon { icon: ClinicalIcon::Back, size: 16 }
                span { "Back" }
            }
            div { class: "ml-page-top",
                h1 { class: "ml-page-heading", "Contact us" }
            }
            div { class: "ml-info-card ml-contact-form",
                label { class: "ml-field-label", "What do you need help with?" }
                select {
                    value: "{category}",
                    oninput: move |e| category.set(e.value()),
                    option { value: "account", "Account and sign-in" }
                    option { value: "consultation", "Consultation or audio call" }
                    option { value: "medical_records", "Medical records or prescription" }
                    option { value: "doctor_verification", "Doctor profile or verification" }
                    option { value: "billing", "Billing or payment" }
                    option { value: "privacy", "Privacy or data request" }
                    option { value: "other", "Other" }
                }
                label { class: "ml-field-label", "Subject" }
                input {
                    class: "ml-input",
                    maxlength: "120",
                    value: "{subject}",
                    placeholder: "A short description",
                    oninput: move |e| subject.set(e.value())
                }
                label { class: "ml-field-label", "Message" }
                textarea {
                    class: "ml-textarea",
                    rows: 6,
                    maxlength: "4000",
                    value: "{message}",
                    placeholder: "Describe the issue and include the steps that led to it.",
                    oninput: move |e| message.set(e.value())
                }
                p { class: "ml-field-help", "{message().chars().count()} / 4,000 characters. Never send passwords or one-time codes." }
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
                    if busy { "Sending request…" } else { "Send support request" }
                }
            }
            div { class: "ml-info-card",
                h2 { "For urgent medical problems" }
                p { "Contact us is not an emergency service. Call 112 in India or seek immediate local emergency care." }
                a {
                    class: "ml-inline-link",
                    href: "tel:112",
                    onclick: move |evt| {
                        if medlive_location::open_dialer("112") {
                            evt.prevent_default();
                        }
                    },
                    "Call 112"
                }
            }
        }
    }
}
