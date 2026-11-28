use dioxus::prelude::*;
use medlive_design_system::{MetricCard, SectionHeading, StatusPill};

#[derive(Clone, Copy, PartialEq, Eq)]
enum DoctorTab { Overview, Requests, Consultations, Earnings, Profile }

fn main() {
    dioxus::launch(App);
}

fn App() -> Element {
    let mut selected = use_signal(|| DoctorTab::Overview);
    let mut is_online = use_signal(|| false);
    let mut request_state = use_signal(|| 0_u8);
    let styles = include_str!("../../../crates/medlive-design-system/assets/medlive.css");

    let page = match selected() {
        DoctorTab::Overview => rsx! {
            section { class: "ml-care-main",
                div { class: "ml-care-greeting",
                    div { class: "ml-eyebrow", "MEDLIVE CARE" }
                    h1 { "Good morning, Doctor." }
                    p { "Your consultations, availability and clinical work in one place." }
                }
                div { class: if is_online() { "ml-availability is-online" } else { "ml-availability" },
                    div {
                        div { class: "ml-availability-title", if is_online() { "You are online" } else { "You are offline" } }
                        p { class: "ml-availability-description",
                            if is_online() { "Preview state only. Backend availability is not connected yet." } else { "Turn on availability when you are ready to accept requests." }
                        }
                    }
                    button {
                        class: if is_online() { "ml-switch is-on" } else { "ml-switch" },
                        "aria-label": if is_online() { "Go offline" } else { "Go online" },
                        "aria-pressed": "{is_online()}",
                        onclick: move |_| { let next = !is_online(); is_online.set(next); },
                        span {}
                    }
                }
                div { class: "ml-note", style: "margin-top:12px;",
                    "Local UI preview only. This does not publish your availability or send real patient requests."
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", "Today's overview" }
                        StatusPill { label: "Sample data".to_string(), tone: Some("info".to_string()) }
                    }
                    div { class: "ml-stat-grid",
                        MetricCard { label: "Requests".to_string(), value: "04".to_string(), helper: Some("Illustrative".to_string()) }
                        MetricCard { label: "Completed".to_string(), value: "08".to_string(), helper: Some("Illustrative".to_string()) }
                        MetricCard { label: "Patient rating".to_string(), value: "4.9".to_string(), helper: Some("Sample metric".to_string()) }
                        MetricCard { label: "Gross earnings".to_string(), value: "₹1,520".to_string(), helper: Some("8 × ₹190 gross entitlement".to_string()) }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", "Next request" }
                        button { class: "ml-section-link", onclick: move |_| selected.set(DoctorTab::Requests), "View queue" }
                    }
                    div { class: "ml-request-card",
                        div { class: "ml-request-head",
                            div {
                                strong { "General consultation" }
                                p { class: "ml-small ml-muted", "Patient details appear after an assigned request." }
                            }
                            StatusPill { label: "Preview".to_string(), tone: Some("warning".to_string()) }
                        }
                        div { class: "ml-soft-divider" }
                        div { class: "ml-small ml-muted", "Audio consultation · In-call text and photo attachments" }
                    }
                }
            }
        },
        DoctorTab::Requests => rsx! {
            section { class: "ml-care-main",
                SectionHeading { title: "Consultation requests".to_string(), subtitle: Some("Review and respond to incoming patient requests.".to_string()) }
                div { class: "ml-request-card",
                    div { class: "ml-request-head",
                        div {
                            div { class: "ml-eyebrow", "GENERAL MEDICINE" }
                            h2 { class: "ml-section-title", "New consultation request" }
                            p { class: "ml-small ml-muted", "Illustrative request. No real patient data." }
                        }
                        StatusPill {
                            label: match request_state() { 0 => "New", 1 => "Accepted (preview)", _ => "Declined (preview)" }.to_string(),
                            tone: Some(if request_state() == 1 { "success" } else if request_state() == 2 { "danger" } else { "warning" }.to_string())
                        }
                    }
                    div { class: "ml-soft-divider" }
                    p { class: "ml-small ml-muted", "Patient identity and medical details will only be shown after secure backend assignment and access checks." }
                    if request_state() == 0 {
                        div { class: "ml-request-actions",
                            button { class: "ml-button ml-button--primary", onclick: move |_| request_state.set(1), "Accept preview" }
                            button { class: "ml-button ml-button--secondary", onclick: move |_| request_state.set(2), "Decline preview" }
                        }
                    } else {
                        button { class: "ml-button ml-button--secondary ml-button--block", onclick: move |_| request_state.set(0), "Reset preview" }
                    }
                }
                section { class: "ml-section",
                    h2 { class: "ml-section-title", "Request handling" }
                    div { class: "ml-note", "Production matching will use verified speciality, approved locality coverage, active availability, capacity and atomic server-side assignment." }
                }
            }
        },
        DoctorTab::Consultations => rsx! {
            section { class: "ml-care-main",
                SectionHeading { title: "Consultations".to_string(), subtitle: Some("Audio-only clinical sessions and patient follow-up.".to_string()) }
                div { class: "ml-call-panel",
                    div { style: "text-align:center;",
                        div { class: "ml-eyebrow", style: "color:rgba(255,255,255,.75);", "AUDIO CONSULTATION PREVIEW" }
                        div { class: "ml-call-avatar", "PT" }
                        h2 { style: "margin:0;font-size:20px;", "Patient consultation" }
                        p { style: "margin:5px 0 0;color:rgba(255,255,255,.74);font-size:12px;", "No live call is connected in this build." }
                    }
                    div { class: "ml-call-controls",
                        button { class: "ml-call-control", "aria-label": "Microphone preview", "♩" span { "Mic" } }
                        button { class: "ml-call-control", "aria-label": "Speaker preview", "◖" span { "Speaker" } }
                        button { class: "ml-call-control", "aria-label": "End call preview", "×" span { "End" } }
                    }
                }
                section { class: "ml-section",
                    h2 { class: "ml-section-title", "In-call chat preview" }
                    div { class: "ml-list", style: "margin-top:12px;",
                        div { class: "ml-chat-message", "Doctor, I have attached my recent report." }
                        div { class: "ml-chat-message is-doctor", "Thank you. I will review the report during the consultation." }
                    }
                    div { class: "ml-chat-composer",
                        input { placeholder: "Write a message…", "aria-label": "Message preview" }
                        button { class: "ml-button ml-button--quiet", "aria-label": "Attach a photo preview", "＋" }
                        button { class: "ml-button ml-button--primary", "aria-label": "Send message preview", "➤" }
                    }
                    p { class: "ml-small ml-muted", style: "margin-top:10px;", "These are visual previews. WebRTC audio, authenticated chat, uploads and delivery states are part of backend integration." }
                }
                section { class: "ml-section",
                    h2 { class: "ml-section-title", "After the call" }
                    div { class: "ml-card ml-list",
                        div { "Review AI-generated clinical summary" }
                        div { "Edit and approve consultation notes" }
                        div { "Create and digitally sign prescription" }
                        div { "Set follow-up instructions" }
                    }
                }
            }
        },
        DoctorTab::Earnings => rsx! {
            section { class: "ml-care-main",
                SectionHeading { title: "Earnings".to_string(), subtitle: Some("Your consultation entitlements and payout history.".to_string()) }
                div { class: "ml-card",
                    div { class: "ml-eyebrow", "GROSS DOCTOR ENTITLEMENT" }
                    h2 { class: "ml-heading", "₹190" }
                    p { class: "ml-subtitle", "Per eligible completed standard consultation, before applicable tax or settlement adjustments." }
                }
                section { class: "ml-section",
                    div { class: "ml-stat-grid",
                        MetricCard { label: "This month".to_string(), value: "₹1,520".to_string(), helper: Some("Illustrative only".to_string()) }
                        MetricCard { label: "Completed calls".to_string(), value: "08".to_string(), helper: Some("Sample data".to_string()) }
                    }
                }
                section { class: "ml-section",
                    h2 { class: "ml-section-title", "Settlement information" }
                    div { class: "ml-note", "The payment ledger, gateway reconciliation, refunds and payouts are not connected yet. ₹190 is the agreed gross doctor entitlement, not a guaranteed net bank credit." }
                }
            }
        },
        DoctorTab::Profile => rsx! {
            section { class: "ml-care-main",
                SectionHeading { title: "Doctor profile".to_string(), subtitle: Some("Your verified professional identity and practice settings.".to_string()) }
                div { class: "ml-card",
                    div { class: "ml-doctor-row",
                        div { class: "ml-doctor-avatar", "DR" }
                        div {
                            strong { "Doctor account" }
                            p { class: "ml-small ml-muted", "Verification details will load from the secure backend." }
                        }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-card ml-list",
                        div { class: "ml-profile-row", "Professional registration" }
                        div { class: "ml-profile-row", "Qualifications and speciality" }
                        div { class: "ml-profile-row", "Languages and locality coverage" }
                        div { class: "ml-profile-row", "Working hours and capacity" }
                        div { class: "ml-profile-row", "Bank and payout details" }
                        div { class: "ml-profile-row", "Security and devices" }
                        div { class: "ml-profile-row", "Help and support" }
                    }
                }
            }
        },
    };

    rsx! {
        style { "{styles}" }
        div { class: "ml-care-app",
            header { class: "ml-care-topbar",
                div { class: "ml-brand",
                    span { class: "ml-brand-mark", "M" }
                    div {
                        div { "Medlive Care" }
                        p { class: "ml-care-subtitle", "Doctor workspace" }
                    }
                }
                StatusPill { label: if is_online() { "ONLINE".to_string() } else { "OFFLINE".to_string() }, tone: if is_online() { Some("success".to_string()) } else { Some("neutral".to_string()) } }
            }
            html::main { {page} }
            nav { class: "ml-care-nav", "aria-label": "Doctor navigation",
                button { class: if selected() == DoctorTab::Overview { "ml-care-nav-item is-active" } else { "ml-care-nav-item" }, onclick: move |_| selected.set(DoctorTab::Overview), span { class: "ml-care-nav-icon", "⌂" } span { "Home" } }
                button { class: if selected() == DoctorTab::Requests { "ml-care-nav-item is-active" } else { "ml-care-nav-item" }, onclick: move |_| selected.set(DoctorTab::Requests), span { class: "ml-care-nav-icon", "↗" } span { "Requests" } }
                button { class: if selected() == DoctorTab::Consultations { "ml-care-nav-item is-active" } else { "ml-care-nav-item" }, onclick: move |_| selected.set(DoctorTab::Consultations), span { class: "ml-care-nav-icon", "◉" } span { "Calls" } }
                button { class: if selected() == DoctorTab::Earnings { "ml-care-nav-item is-active" } else { "ml-care-nav-item" }, onclick: move |_| selected.set(DoctorTab::Earnings), span { class: "ml-care-nav-icon", "₹" } span { "Earnings" } }
                button { class: if selected() == DoctorTab::Profile { "ml-care-nav-item is-active" } else { "ml-care-nav-item" }, onclick: move |_| selected.set(DoctorTab::Profile), span { class: "ml-care-nav-icon", "◉" } span { "Profile" } }
            }
        }
    }
}
