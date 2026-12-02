//! Pure-Rust vector SVG icons for Medlive and Medlive Care.

use dioxus::prelude::*;

/// Identifier for crisp clinical SVG icons rendered cleanly in Rust/Dioxus.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum ClinicalIcon {
    Home,
    PhoneCall,
    Activity,
    Records,
    User,
    Search,
    Location,
    ShieldCheck,
    Clock,
    ChevronRight,
    Mic,
    MicOff,
    PhoneOff,
    Chat,
    Paperclip,
    Send,
    Wallet,
    Queue,
    Stethoscope,
    Prescription,
    Emergency,
    Back,
    Fever,
    Cough,
    Skin,
    Stomach,
    ChildCare,
    HeartBp,
    MentalCare,
    Pain,
    Sparkles,
    Users,
    Eye,
    Globe,
    HelpCircle,
    Info,
    Lock,
    Footprints,
    Award,
    ChevronDown,
}

/// Renders a crisp 24x24 clinical SVG icon in pure Rust RSX.
#[component]
pub fn SvgIcon(
    icon: ClinicalIcon,
    #[props(default = 20)] size: u16,
    #[props(default = String::from("ml-svg-icon"))] class: String,
) -> Element {
    let dim = size.to_string();
    rsx! {
        svg {
            class: "{class}",
            width: "{dim}",
            height: "{dim}",
            view_box: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            stroke_width: "1.9",
            stroke_linecap: "round",
            stroke_linejoin: "round",
            "aria-hidden": "true",
            match icon {
                ClinicalIcon::Home => rsx! {
                    path { d: "M3 10.5 12 3l9 7.5" }
                    path { d: "M5 9.5V20a1 1 0 0 0 1 1h4.5v-5.5a1.5 1.5 0 0 1 3 0V21H18a1 1 0 0 0 1-1V9.5" }
                },
                ClinicalIcon::PhoneCall => rsx! {
                    path { d: "M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.37 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.33 1.85.57 2.81.7A2 2 0 0 1 22 16.92Z" }
                },
                ClinicalIcon::Activity => rsx! {
                    path { d: "M3 12h4l3-7 4 14 3-7h4" }
                },
                ClinicalIcon::Records => rsx! {
                    path { d: "M7 3h7l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" }
                    path { d: "M14 3v5h5" }
                    path { d: "M9.5 13h5" }
                    path { d: "M9.5 17h3.5" }
                },
                ClinicalIcon::User => rsx! {
                    circle { cx: "12", cy: "8", r: "4" }
                    path { d: "M4 20c1.6-3.4 4.4-5 8-5s6.4 1.6 8 5" }
                },
                ClinicalIcon::Search => rsx! {
                    circle { cx: "11", cy: "11", r: "7" }
                    path { d: "m20 20-3.5-3.5" }
                },
                ClinicalIcon::Location => rsx! {
                    path { d: "M12 21s7-5.7 7-11a7 7 0 1 0-14 0c0 5.3 7 11 7 11Z" }
                    circle { cx: "12", cy: "10", r: "2.5" }
                },
                ClinicalIcon::ShieldCheck => rsx! {
                    path { d: "M12 3 4.5 6.2v5.3c0 4.9 3.2 8.9 7.5 10.2 4.3-1.3 7.5-5.3 7.5-10.2V6.2L12 3Z" }
                    path { d: "m9.2 12.2 2 2 4-4.2" }
                },
                ClinicalIcon::Clock => rsx! {
                    circle { cx: "12", cy: "12", r: "9" }
                    path { d: "M12 7v5l3.2 2" }
                },
                ClinicalIcon::ChevronRight => rsx! {
                    path { d: "m9 6 6 6-6 6" }
                },
                ClinicalIcon::Mic => rsx! {
                    rect { x: "9", y: "3", width: "6", height: "11", rx: "3" }
                    path { d: "M5 11a7 7 0 0 0 14 0" }
                    path { d: "M12 18v3" }
                },
                ClinicalIcon::MicOff => rsx! {
                    path { d: "m3 3 18 18" }
                    path { d: "M9 9v2a3 3 0 0 0 5.1 2.1" }
                    path { d: "M15 9V6a3 3 0 0 0-5.6-1.5" }
                    path { d: "M5 11a7 7 0 0 0 11.9 5" }
                    path { d: "M12 18v3" }
                },
                ClinicalIcon::PhoneOff => rsx! {
                    path { d: "M10.7 13.3 9 15a16 16 0 0 1-5-5l1.7-1.7a2 2 0 0 0 .4-2.1L5.4 3.4A2 2 0 0 0 3.5 2H2v2a19 19 0 0 0 9.4 16.4" }
                    path { d: "m3 3 18 18" }
                    path { d: "M17.2 14.2 19 15a2 2 0 0 1 1.4 2.2v2.4a2 2 0 0 1-2.2 2 18 18 0 0 1-4.8-1.1" }
                },
                ClinicalIcon::Chat => rsx! {
                    path { d: "M21 12a8 8 0 0 1-8 8H6l-3 2v-6a8 8 0 1 1 18-4Z" }
                    path { d: "M8.5 11.5h7" }
                    path { d: "M8.5 14.5h4.5" }
                },
                ClinicalIcon::Paperclip => rsx! {
                    path { d: "m21 11.5-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" }
                },
                ClinicalIcon::Send => rsx! {
                    path { d: "M22 2 11 13" }
                    path { d: "M22 2 15 22l-4-9-9-4 20-7Z" }
                },
                ClinicalIcon::Wallet => rsx! {
                    rect { x: "3", y: "5", width: "18", height: "14", rx: "2.5" }
                    path { d: "M3 9.5h18" }
                    circle { cx: "16.5", cy: "14", r: "1" }
                },
                ClinicalIcon::Queue => rsx! {
                    rect { x: "4", y: "4", width: "16", height: "5", rx: "1.5" }
                    rect { x: "4", y: "11.5", width: "16", height: "5", rx: "1.5" }
                    path { d: "M6 20h12" }
                },
                ClinicalIcon::Stethoscope => rsx! {
                    path { d: "M4.5 4v5.5a4.5 4.5 0 0 0 9 0V4" }
                    path { d: "M9 14v2.5a4.5 4.5 0 0 0 9 0V12" }
                    circle { cx: "18", cy: "10", r: "2" }
                },
                ClinicalIcon::Prescription => rsx! {
                    rect { x: "5", y: "3", width: "14", height: "18", rx: "2" }
                    path { d: "M9 8h4a2 2 0 0 1 0 4H9V8Z" }
                    path { d: "m12 12 4 4" }
                    path { d: "m16 12-4 4" }
                },
                ClinicalIcon::Emergency => rsx! {
                    circle { cx: "12", cy: "12", r: "9" }
                    path { d: "M12 7v10" }
                    path { d: "M7 12h10" }
                },
                ClinicalIcon::Back => rsx! {
                    path { d: "M15 6 9 12l6 6" }
                },
                ClinicalIcon::Fever => rsx! {
                    path { d: "M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0Z" }
                    circle { cx: "12", cy: "17.5", r: "1.2" }
                },
                ClinicalIcon::Cough => rsx! {
                    path { d: "M12 4v6" }
                    path { d: "M12 10c-2 0-5 2.5-6.5 6-.8 2 .8 4 2.8 4H10" }
                    path { d: "M12 10c2 0 5 2.5 6.5 6 .8 2-.8 4-2.8 4H14" }
                },
                ClinicalIcon::Skin => rsx! {
                    circle { cx: "12", cy: "12", r: "8" }
                    path { d: "M9.5 10.5h.01" }
                    path { d: "M14.5 10.5h.01" }
                    path { d: "M9 15c.9.8 2 1.2 3 1.2s2.1-.4 3-1.2" }
                },
                ClinicalIcon::Stomach => rsx! {
                    path { d: "M9 4c0 3 2 4 4 4 3 0 5 2.5 5 6a6 6 0 0 1-6 6c-3 0-5-1.5-6-4.5" }
                },
                ClinicalIcon::ChildCare => rsx! {
                    circle { cx: "12", cy: "12", r: "8.5" }
                    path { d: "M9.5 10.5h.01" }
                    path { d: "M14.5 10.5h.01" }
                    path { d: "M9.5 14.5a3.5 3.5 0 0 0 5 0" }
                    path { d: "M12 3.5c0 1.4.8 2.2 2 2.2" }
                },
                ClinicalIcon::HeartBp => rsx! {
                    path { d: "M12 20s-7-4.6-8.5-9.2A5 5 0 0 1 12 6.5a5 5 0 0 1 8.5 4.3C19 15.4 12 20 12 20Z" }
                    path { d: "M7.5 12h2.2l1.4-2.4 1.8 4.4 1.3-2h2.3" }
                },
                ClinicalIcon::MentalCare => rsx! {
                    circle { cx: "12", cy: "12", r: "8.5" }
                    path { d: "M7 13c1.2-2 2.8-2 4 0s2.8 2 4 0 1.8-1 2 0" }
                },
                ClinicalIcon::Pain => rsx! {
                    path { d: "M13 3 6 13h5l-1 8 8-11h-5l0-7Z" }
                },
                ClinicalIcon::Sparkles => rsx! {
                    path { d: "m12 3 1.7 4.7L18.5 9.5l-4.8 1.8L12 16l-1.7-4.7-4.8-1.8 4.8-1.8L12 3Z" }
                    path { d: "M19 15l.8 2.1L22 18l-2.2.9L19 21l-.8-2.1L16 18l2.2-.9L19 15Z" }
                },
                ClinicalIcon::Users => rsx! {
                    path { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }
                    circle { cx: "9", cy: "7", r: "4" }
                    path { d: "M22 21v-2a4 4 0 0 0-3-3.87" }
                    path { d: "M16 3.13a4 4 0 0 1 0 7.75" }
                },
                ClinicalIcon::Eye => rsx! {
                    path { d: "M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" }
                    circle { cx: "12", cy: "12", r: "2.5" }
                },
                ClinicalIcon::Globe => rsx! {
                    circle { cx: "12", cy: "12", r: "9" }
                    path { d: "M3.5 9h17" }
                    path { d: "M3.5 15h17" }
                    path { d: "M12 3a11 11 0 0 1 0 18" }
                    path { d: "M12 3a11 11 0 0 0 0 18" }
                },
                ClinicalIcon::HelpCircle => rsx! {
                    circle { cx: "12", cy: "12", r: "9" }
                    path { d: "M9.5 9.2a2.6 2.6 0 0 1 5 .8c0 1.8-2.5 2.4-2.5 4" }
                    path { d: "M12 17.5h.01" }
                },
                ClinicalIcon::Info => rsx! {
                    circle { cx: "12", cy: "12", r: "9" }
                    path { d: "M12 16v-4.5" }
                    path { d: "M12 8h.01" }
                },
                ClinicalIcon::Lock => rsx! {
                    rect { x: "5", y: "11", width: "14", height: "9", rx: "2" }
                    path { d: "M8 11V8a4 4 0 0 1 8 0v3" }
                },
                ClinicalIcon::Footprints => rsx! {
                    path { d: "M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z" }
                    path { d: "M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z" }
                },
                ClinicalIcon::Award => rsx! {
                    circle { cx: "12", cy: "8", r: "6" }
                    path { d: "M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" }
                },
                ClinicalIcon::ChevronDown => rsx! {
                    path { d: "m6 9 6 6 6-6" }
                },
            }
        }
    }
}

/// Rich multi-layer editorial SVG illustration card artwork (`120x120`) for concerns
/// that use pure-Rust vector studio artwork alongside raster concern thumbnails.
#[component]
pub fn ConcernArtwork(icon: ClinicalIcon) -> Element {
    match icon {
        ClinicalIcon::HeartBp => rsx! {
            svg {
                class: "ml-concern-img",
                view_box: "0 0 120 120",
                fill: "none",
                "aria-hidden": "true",
                rect { x: "0", y: "0", width: "120", height: "120", fill: "#FFF1F4" }
                circle { cx: "92", cy: "28", r: "34", fill: "#FFE0E7", opacity: "0.75" }
                circle { cx: "28", cy: "96", r: "28", fill: "#FFD2DC", opacity: "0.55" }
                rect { x: "18", y: "22", width: "84", height: "76", rx: "20", fill: "#FFFFFF", stroke: "#FECDD6", stroke_width: "1.5" }
                path {
                    d: "M60 80C60 80 34 64.5 34 48.2C34 39.8 40.6 33.5 48.6 33.5C53.6 33.5 58 36.2 60 40C62 36.2 66.4 33.5 71.4 33.5C79.4 33.5 86 39.8 86 48.2C86 64.5 60 80 60 80Z",
                    fill: "#F43F5E",
                    opacity: "0.14",
                    stroke: "#E11D48",
                    stroke_width: "2.4",
                    stroke_linejoin: "round",
                }
                path {
                    d: "M31 56H44L49.5 44L56.5 68L63 51L67.5 56H89",
                    stroke: "#E11D48",
                    stroke_width: "2.8",
                    stroke_linecap: "round",
                    stroke_linejoin: "round",
                }
                circle { cx: "82", cy: "34", r: "6", fill: "#10B981", opacity: "0.18" }
                circle { cx: "82", cy: "34", r: "2.6", fill: "#10B981" }
            }
        },
        ClinicalIcon::MentalCare => rsx! {
            svg {
                class: "ml-concern-img",
                view_box: "0 0 120 120",
                fill: "none",
                "aria-hidden": "true",
                rect { x: "0", y: "0", width: "120", height: "120", fill: "#F5F0FF" }
                circle { cx: "32", cy: "26", r: "34", fill: "#E9DDFF", opacity: "0.7" }
                circle { cx: "94", cy: "94", r: "30", fill: "#DDD6FE", opacity: "0.65" }
                circle { cx: "60", cy: "60", r: "38", fill: "#FFFFFF", stroke: "#DDD6FE", stroke_width: "1.5" }
                circle { cx: "60", cy: "60", r: "26", fill: "#EDE9FE", opacity: "0.7" }
                path {
                    d: "M66.5 39C56.8 40.5 49.5 48.9 49.5 59C49.5 70.3 58.7 79.5 70 79.5C73.8 79.5 77.3 78.4 80.3 76.6C76.2 81.8 69.8 85.2 62.6 85.2C50.2 85.2 40.2 75.2 40.2 62.8C40.2 50.8 49.6 41 61.5 40.3C63.2 40.2 64.9 39.8 66.5 39Z",
                    fill: "#7C3AED",
                    opacity: "0.88",
                }
                circle { cx: "76", cy: "45", r: "3", fill: "#A78BFA" }
                circle { cx: "84", cy: "56", r: "2", fill: "#C4B5FD" }
                path {
                    d: "M42 74C49 69 57 69 64 74C70 78.5 76 78.5 82 74",
                    stroke: "#6D28D9",
                    stroke_width: "2.4",
                    stroke_linecap: "round",
                }
            }
        },
        ClinicalIcon::Pain => rsx! {
            svg {
                class: "ml-concern-img",
                view_box: "0 0 120 120",
                fill: "none",
                "aria-hidden": "true",
                rect { x: "0", y: "0", width: "120", height: "120", fill: "#EEF6FF" }
                circle { cx: "90", cy: "26", r: "34", fill: "#DBEAFE", opacity: "0.8" }
                circle { cx: "28", cy: "94", r: "28", fill: "#BAE6FD", opacity: "0.55" }
                rect { x: "18", y: "20", width: "84", height: "80", rx: "22", fill: "#FFFFFF", stroke: "#BFDBFE", stroke_width: "1.5" }
                circle { cx: "60", cy: "56", r: "24", fill: "#E0F2FE", stroke: "#38BDF8", stroke_width: "1.8", opacity: "0.85" }
                circle { cx: "60", cy: "56", r: "14", fill: "#BAE6FD", opacity: "0.9" }
                path {
                    d: "M63 34L47 59H59L56 86L75 55H62.5L63 34Z",
                    fill: "#0284C7",
                    stroke: "#0369A1",
                    stroke_width: "1.5",
                    stroke_linejoin: "round",
                }
                path {
                    d: "M32 45C36 41 36 35 32 31",
                    stroke: "#38BDF8",
                    stroke_width: "2.2",
                    stroke_linecap: "round",
                }
                path {
                    d: "M88 45C84 41 84 35 88 31",
                    stroke: "#38BDF8",
                    stroke_width: "2.2",
                    stroke_linecap: "round",
                }
            }
        },
        _ => rsx! {
            svg {
                class: "ml-concern-img",
                view_box: "0 0 120 120",
                fill: "none",
                "aria-hidden": "true",
                rect { x: "0", y: "0", width: "120", height: "120", fill: "#EFF6FF" }
                circle { cx: "60", cy: "60", r: "36", fill: "#DBEAFE" }
                g { transform: "translate(36, 36) scale(2)",
                    SvgIcon { icon, size: 24 }
                }
            }
        },
    }
}
