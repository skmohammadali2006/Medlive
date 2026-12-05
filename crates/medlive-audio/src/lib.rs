//! Shared WebRTC audio-only JavaScript client and Dioxus bridge.
use dioxus::prelude::*;
use serde_json::Value;

pub const AUDIO_CALL_SCRIPT: &str = include_str!("../assets/audio-call.js");

/// Starts the trusted audio-only script and forwards its events into Dioxus signals.
pub fn launch_audio_client(
    config: &Value,
    mut status: Signal<String>,
    mut error: Signal<String>,
    mut muted: Signal<bool>,
    mut diag: Signal<String>,
) {
    diag.set(String::new());
    let mut eval = document::eval(AUDIO_CALL_SCRIPT);
    let serialized = match serde_json::to_string(config) {
        Ok(config) => config,
        Err(_) => {
            error.set("Audio call configuration could not be prepared.".to_string());
            return;
        }
    };

    if eval.send(serialized).is_err() {
        error.set("The audio engine could not be started in this app WebView.".to_string());
        return;
    }

    spawn(async move {
        loop {
            let raw = match eval.recv::<String>().await {
                Ok(raw) => raw,
                Err(_) => break,
            };
            let event: Value = match serde_json::from_str(&raw) {
                Ok(event) => event,
                Err(_) => continue,
            };
            let event_type = event.get("type").and_then(Value::as_str).unwrap_or("");
            match event_type {
                "status" => {
                    if let Some(value) = event.get("status").and_then(Value::as_str) {
                        let normalized = value.replace('-', " ");
                        if matches!(normalized.as_str(), "connected" | "remote audio connected") {
                            error.set(String::new());
                        }
                        status.set(normalized);
                    }
                }
                "connection" => {
                    if let Some(value) = event.get("state").and_then(Value::as_str) {
                        if value == "connected" {
                            error.set(String::new());
                        }
                        status.set(format!("connection {value}"));
                    }
                }
                "ice" => {
                    if let Some(value) = event.get("state").and_then(Value::as_str) {
                        if matches!(value, "connected" | "completed") {
                            error.set(String::new());
                        }
                        status.set(format!("network {value}"));
                    }
                }
                "tx-status" => {
                    if let Some(value) = event.get("message").and_then(Value::as_str) {
                        diag.set(value.to_string());
                    }
                }
                "diag" => {
                    if let Some(value) = event.get("text").and_then(Value::as_str) {
                        diag.set(value.to_string());
                    }
                }
                "muted" => {
                    muted.set(event.get("value").and_then(Value::as_bool).unwrap_or(false));
                }
                "warning" => {
                    if let Some(value) = event.get("message").and_then(Value::as_str) {
                        error.set(value.to_string());
                    }
                }
                "error" => {
                    if let Some(value) = event.get("message").and_then(Value::as_str) {
                        error.set(value.to_string());
                    }
                    status.set("call failed".to_string());
                }
                "ended" => {
                    let value = event.get("status").and_then(Value::as_str).unwrap_or("ended");
                    status.set(value.to_string());
                    muted.set(false);
                }
                "ready" => status.set("audio engine ready".to_string()),
                _ => {}
            }
        }
    });
}
