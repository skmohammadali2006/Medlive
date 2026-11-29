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
            div { class: "ml-category-symbol", "＋" }
            h2 { class: "ml-section-title", "{title}" }
            p { class: "ml-subtitle", "{description}" }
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
