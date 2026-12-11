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
        let mut recent_transcript_lines: Vec<String> = Vec::new();
        let mut last_diag = String::new();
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
                        last_diag = value.to_string();
                        let transcript = recent_transcript_lines.join("\n");
                        diag.set(if transcript.is_empty() {
                            last_diag.clone()
                        } else if last_diag.is_empty() {
                            transcript
                        } else {
                            format!("{last_diag}\n{transcript}")
                        });
                    }
                }
                "diag" => {
                    if let Some(value) = event.get("text").and_then(Value::as_str) {
                        last_diag = value.to_string();
                        let transcript = recent_transcript_lines.join("\n");
                        diag.set(if transcript.is_empty() {
                            last_diag.clone()
                        } else {
                            format!("{last_diag}\n{transcript}")
                        });
                    }
                }
                "transcript-segment" => {
                    if let Some(segment) = event.get("segment") {
                        let spoken = segment
                            .get("transcript_text")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .trim();
                        let translated = segment
                            .get("english_translation")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .trim();
                        let speaker = segment
                            .get("speaker_name")
                            .and_then(Value::as_str)
                            .filter(|value| !value.trim().is_empty())
                            .unwrap_or("Speaker");
                        let language = segment
                            .get("detected_language")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        let text = if !translated.is_empty() && translated != spoken {
                            format!("{speaker} ({language}): {spoken} / {translated}")
                        } else if !spoken.is_empty() {
                            format!("{speaker} ({language}): {spoken}")
                        } else {
                            String::new()
                        };
                        if !text.is_empty() {
                            recent_transcript_lines.push(text);
                            if recent_transcript_lines.len() > 4 {
                                recent_transcript_lines.remove(0);
                            }
                            let transcript = recent_transcript_lines.join("\n");
                            diag.set(if last_diag.is_empty() {
                                transcript
                            } else {
                                format!("{last_diag}\n{transcript}")
                            });
                        }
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
                    // The JavaScript call loop has completed. Drop the Eval
                    // receiver so the per-call Rust task and JS context can end.
                    break;
                }
                "ready" => status.set("audio engine ready".to_string()),
                _ => {}
            }
        }
    });
}
