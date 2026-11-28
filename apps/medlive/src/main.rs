use dioxus::prelude::*;
use medlive_design_system::tokens;

#[derive(Clone, Copy, PartialEq, Eq)]
enum UserTab {
    Home,
    Doctors,
    Activity,
    Health,
    Profile,
}

fn main() {
    dioxus::launch(App);
}

fn App() -> Element {
    let mut selected = use_signal(|| UserTab::Home);
    let styles = include_str!("../../../crates/medlive-design-system/assets/medlive.css");

    let page = match selected() {
        UserTab::Home => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "Your health, in one place" }
                    h1 { class: "ml-heading", "Care that keeps up with you." }
                    p { class: "ml-subtitle", "Find a verified doctor, get guidance and keep your health information together." }
                }

                section { class: "ml-hero",
                    div { class: "ml-hero-kicker", "MEDLIVE CARE NETWORK" }
                    h2 { class: "ml-hero-title", "Talk to a doctor, wherever you are." }
                    p { class: "ml-hero-copy", "Connect with a verified medical professional through a secure audio consultation." }
                    button {
                        class: "ml-button ml-button--on-blue",
                        onclick: move |_| selected.set(UserTab::Doctors),
                        "Explore doctors"
                        span { "→" }
                    }
                }

                section { class: "ml-section",
                    div { class: "ml-emergency",
                        div {
                            h3 { class: "ml-emergency-title", "Need emergency help?" }
                            p { class: "ml-emergency-copy", "For a life-threatening emergency, contact India's emergency number." }
                        }
                        a { class: "ml-button ml-button--danger", href: "tel:112", "Call 112" }
                    }
                }

                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", "Explore healthcare" }
                        button { class: "ml-section-link", onclick: move |_| selected.set(UserTab::Doctors), "View all" }
                    }
                    div { class: "ml-grid-3",
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors),
                            span { class: "ml-category-symbol", "✚" }
                            span { class: "ml-category-label", "General physician" }
                        }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors),
                            span { class: "ml-category-symbol", "♡" }
                            span { class: "ml-category-label", "Cardiology" }
                        }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors),
                            span { class: "ml-category-symbol", "✿" }
                            span { class: "ml-category-label", "Dermatology" }
                        }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors),
                            span { class: "ml-category-symbol", "⌂" }
                            span { class: "ml-category-label", "Paediatrics" }
                        }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors),
                            span { class: "ml-category-symbol", "☼" }
                            span { class: "ml-category-label", "Women's health" }
                        }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors),
                            span { class: "ml-category-symbol", "＋" }
                            span { class: "ml-category-label", "All specialities" }
                        }
                    }
                }

                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", "Your care network" }
                        span { class: "ml-pill", "15 verified doctors" }
                    }
                    div { class: "ml-card",
                        div { class: "ml-doctor-row",
                            div { class: "ml-doctor-avatar", "MD" }
                            div { style: "flex:1",
                                strong { "A growing network of verified clinicians" }
                                p { class: "ml-small ml-muted", "Doctor availability will be shown live after account integration." }
                            }
                        }
                    }
                }

                section { class: "ml-section",
                    div { class: "ml-card ml-list",
                        div { class: "ml-section-head",
                            h2 { class: "ml-section-title", "Your health records" }
                            span { class: "ml-muted ml-small", "Private" }
                        }
                        p { class: "ml-subtitle", "Keep prescriptions, reports and consultation summaries organised in one secure place." }
                        button { class: "ml-button ml-button--secondary ml-button--block", onclick: move |_| selected.set(UserTab::Health), "Open health records" }
                    }
                }
            }
        },
        UserTab::Doctors => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "MEDLIVE DOCTOR NETWORK" }
                    h1 { class: "ml-page-heading", "Find the right doctor." }
                    p { class: "ml-page-description", "Browse specialities and request an audio consultation." }
                }
                div { class: "ml-search",
                    span { class: "ml-muted", "⌕" }
                    input { type: "search", placeholder: "Search doctors or specialities", "aria-label": "Search doctors or specialities" }
                }
                section { class: "ml-section",
                    h2 { class: "ml-section-title", "Popular specialities" }
                    div { class: "ml-grid-2",
                        div { class: "ml-card",
                            span { class: "ml-category-symbol", "✚" }
                            h3 { class: "ml-section-title", "General medicine" }
                            p { class: "ml-small ml-muted", "Common health concerns and first consultations." }
                        }
                        div { class: "ml-card",
                            span { class: "ml-category-symbol", "♡" }
                            h3 { class: "ml-section-title", "Cardiology" }
                            p { class: "ml-small ml-muted", "Heart and cardiovascular health." }
                        }
                        div { class: "ml-card",
                            span { class: "ml-category-symbol", "✿" }
                            h3 { class: "ml-section-title", "Dermatology" }
                            p { class: "ml-small ml-muted", "Skin, hair and nail concerns." }
                        }
                        div { class: "ml-card",
                            span { class: "ml-category-symbol", "⌂" }
                            h3 { class: "ml-section-title", "Paediatrics" }
                            p { class: "ml-small ml-muted", "Healthcare for infants and children." }
                        }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-note", "Live doctor availability, locality matching, consultation booking and payment will be connected in the backend integration phase. The cards on this build are navigation and layout foundations, not live provider listings." }
                }
            }
        },
        UserTab::Activity => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "WELLNESS" }
                    h1 { class: "ml-page-heading", "Your daily activity." }
                    p { class: "ml-page-description", "A simple view of your movement and wellness progress." }
                }
                div { class: "ml-card",
                    div { class: "ml-eyebrow", "TODAY'S STEPS" }
                    h2 { class: "ml-heading", "Connect your health data" }
                    p { class: "ml-subtitle", "Step tracking will use Health Connect on Android and HealthKit on iOS, with explicit permission. No step data is read in this UI foundation." }
                }
                section { class: "ml-section",
                    h2 { class: "ml-section-title", "Wellness programme" }
                    div { class: "ml-note", "Activity challenges and loyalty points will be added after the health-data permissions, reward rules and privacy controls are implemented." }
                }
            }
        },
        UserTab::Health => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "PERSONAL HEALTH" }
                    h1 { class: "ml-page-heading", "Your health records." }
                    p { class: "ml-page-description", "A private place for your care history and medical documents." }
                }
                div { class: "ml-card ml-empty",
                    div { class: "ml-category-symbol", "＋" }
                    h2 { class: "ml-section-title", "Your health locker" }
                    p { class: "ml-subtitle", "Prescriptions, reports, allergies and consultation summaries will appear here after secure backend integration." }
                }
            }
        },
        UserTab::Profile => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "ACCOUNT" }
                    h1 { class: "ml-page-heading", "Your profile." }
                    p { class: "ml-page-description", "Manage your account, family access and privacy preferences." }
                }
                div { class: "ml-card ml-list",
                    div { class: "ml-doctor-row",
                        div { class: "ml-avatar", "ML" }
                        div {
                            strong { "Medlive member" }
                            p { class: "ml-small ml-muted", "Account setup will be connected to Supabase Auth." }
                        }
                    }
                    div { class: "ml-divider" }
                    div { "Personal information" }
                    div { "Family profiles" }
                    div { "Emergency contacts" }
                    div { "Privacy and permissions" }
                    div { "Language and accessibility" }
                    div { "Help and support" }
                }
            }
        },
    };

    rsx! {
        style { "{styles}" }
        div { class: "ml-app",
            header { class: "ml-topbar",
                div { class: "ml-brand",
                    span { class: "ml-brand-mark", "M" }
                    span { "{tokens::BRAND_NAME}" }
                }
                button { class: "ml-avatar", "aria-label": "Open profile", onclick: move |_| selected.set(UserTab::Profile), "ML" }
            }

            html::main { {page} }

            nav { class: "ml-bottom-nav", "aria-label": "Main navigation",
                button {
                    class: if selected() == UserTab::Home { "ml-nav-item is-active" } else { "ml-nav-item" },
                    "aria-label": "Home",
                    onclick: move |_| selected.set(UserTab::Home),
                    span { class: "ml-nav-icon", "⌂" }
                    span { "Home" }
                }
                button {
                    class: if selected() == UserTab::Doctors { "ml-nav-item is-active" } else { "ml-nav-item" },
                    "aria-label": "Doctors",
                    onclick: move |_| selected.set(UserTab::Doctors),
                    span { class: "ml-nav-icon", "⌕" }
                    span { "Doctors" }
                }
                button {
                    class: if selected() == UserTab::Activity { "ml-nav-item is-active" } else { "ml-nav-item" },
                    "aria-label": "Activity",
                    onclick: move |_| selected.set(UserTab::Activity),
                    span { class: "ml-nav-icon", "↗" }
                    span { "Activity" }
                }
                button {
                    class: if selected() == UserTab::Health { "ml-nav-item is-active" } else { "ml-nav-item" },
                    "aria-label": "Health records",
                    onclick: move |_| selected.set(UserTab::Health),
                    span { class: "ml-nav-icon", "▤" }
                    span { "Health" }
                }
                button {
                    class: if selected() == UserTab::Profile { "ml-nav-item is-active" } else { "ml-nav-item" },
                    "aria-label": "Profile",
                    onclick: move |_| selected.set(UserTab::Profile),
                    span { class: "ml-nav-icon", "◉" }
                    span { "Profile" }
                }
            }
        }
    }
}
