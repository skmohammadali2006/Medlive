use dioxus::prelude::*;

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
