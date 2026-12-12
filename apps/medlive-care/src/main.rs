use dioxus::prelude::*;
use medlive_design_system::{
    clinical_stylesheet, BentoHeroTile, BentoSubTile, BottomTabButton, ChatBubble, ClinicalIcon,
    ClinicalWordmarkFooter, ContactPage, ContactRequestData, InformationPage,
    LiveAudioTranscriberCard, MetricCard, NoInternetScreen, OnboardingCarousel, OnboardingSlide,
    OnlineStatusMorphSwitch, PeekBannerItem, PeekBannerTone, PeekLiveBannerRail, AccountMenuRow,
    SectionHeading, StatusPill, SvgIcon, TranscriptSummaryView, TranscriptTurnView,
};
use medlive_location::{Geolocation, PositionOptions, SecureSessionStore};
use medlive_supabase::{
    AudioCallSession, AuthSession, ClinicalNote, ClinicalNoteInput, CommunityQaQuestion,
    ConsultationMessage, DoctorBankPayoutDetails, DoctorCredential, DoctorCredentialUpload,
    DoctorLedgerEntry, DoctorProfile, DoctorProfileInput, DoctorRequest, DoctorServiceArea,
    DoctorServiceAreaInput, DoctorSignatureUpload, DoctorWalletSummary, DoctorWithdrawalRequest,
    LiveCoordinateSample, Prescription, PrescriptionInput, SignUpOutcome, SupabaseClient,
    SupabaseError, TranscriptSegment, TranscriptSummary,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum DoctorTab { Overview, Requests, Consultations, Earnings, Profile }

fn doctor_endpoint_config() -> (String, String) {
    (
        option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string(),
        option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string(),
    )
}

fn doctor_now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Maps raw snake_case backend consultation statuses into crisp clinician-facing badges.
fn doctor_status_presentation(status: &str) -> (&'static str, &'static str) {
    match status {
        "offered" => ("Incoming offer", "is-live"),
        "in_progress" => ("In progress", "is-live"),
        "accepted" => ("Accepted", "is-live"),
        "completed" => ("Completed", "is-completed"),
        "declined" => ("Declined", "is-closed"),
        "cancelled" => ("Cancelled", "is-closed"),
        "expired" => ("Expired", "is-closed"),
        "pending" => ("Pending", "is-closed"),
        _ => ("Closed", "is-closed"),
    }
}

/// Formats doctor entitlement paise cleanly without noisy trailing zeros on whole rupees.
fn format_doctor_fee(paise: i32, settled: bool) -> String {
    if paise <= 0 {
        return String::new();
    }
    let prefix = if settled { "+₹" } else { "₹" };
    if paise % 100 == 0 {
        format!("{prefix}{}", paise / 100)
    } else {
        format!("{prefix}{:.2}", paise as f64 / 100.0)
    }
}

/// Formats an ISO timestamp from a consultation request into a short clinician-friendly label.
fn format_request_timestamp(item: &DoctorRequest) -> String {
    let raw = item
        .completed_at
        .as_deref()
        .or(item.accepted_at.as_deref())
        .or(item.created_at.as_deref())
        .unwrap_or("");
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        medlive_design_system::format_short_datetime(trimmed)
    }
}

async fn process_doctor_remote_notifications(
    cfg: &medlive_supabase::AppRemoteConfig,
    doctor_user_id: Option<&str>,
    mut active_admin_banner: Signal<Option<medlive_supabase::RecentAdminNotification>>,
) {
    let now_ms = doctor_now_unix_ms();
    for item in cfg.recent_notifications.iter().take(12) {
        let audience = item.audience.as_str();
        let targeted_match = match audience {
            "all_doctors" | "both_apps" | "emergency_broadcast" => true,
            "single_doctor" => doctor_user_id.is_some() && item.target_user_id.as_deref() == doctor_user_id,
            _ => false,
        };
        if !targeted_match || item.id.trim().is_empty() || item.title.trim().is_empty() {
            continue;
        }
        let recent_enough = item.created_at_ms <= 0
            || now_ms <= 0
            || now_ms.saturating_sub(item.created_at_ms) <= 43_200_000;
        let claimed = medlive_location::claim_unseen_notification_id_async(&item.id).await;
        if claimed && recent_enough {
            let urgent = item.priority == "urgent" || item.notification_type == "emergency_broadcast";
            let notif_type = if item.notification_type.trim().is_empty() {
                "announcement"
            } else {
                item.notification_type.as_str()
            };
            let deep = item.deep_link.as_deref().unwrap_or("home");
            let _ = medlive_location::show_local_notification_with_priority_async(
                notif_type,
                &item.title,
                &item.body,
                deep,
                urgent,
            )
            .await;
            active_admin_banner.set(Some(item.clone()));
        }
    }
}

static DOCTOR_BANNER_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const AUDIO_CTX_UNLOCK_JS: &str = r#"(() => { try { const C = window.AudioContext || window.webkitAudioContext; if (!C) return; if (!window.__medliveAudioUnlockCtx || window.__medliveAudioUnlockCtx.state === 'closed') { window.__medliveAudioUnlockCtx = new C(); } if (window.__medliveAudioUnlockCtx.state === 'suspended') { window.__medliveAudioUnlockCtx.resume().catch(() => {}); } } catch (_) {} })();"#;

fn human_doctor_call_status(status: &str) -> &'static str {
    match status {
        "connected" | "connection connected" | "remote audio connected" => "On call",
        "network connected" | "network completed" => "Audio connected",
        "network checking" | "connection connecting" => "Connecting…",
        "requesting microphone" => "Accessing microphone…",
        "offer sent" | "waiting for offer" => "Connecting audio room…",
        "audio engine ready" => "Ready",
        "ringing" => "Ringing…",
        "incoming call" => "Incoming patient call",
        "connecting" => "Connecting audio…",
        "reconnecting" => "Reconnecting…",
        "failed" | "call failed" => "Audio connection failed",
        "ended" | "call declined" => "Call ended",
        "not connected" => "Ready to connect audio",
        _ => "Audio consultation",
    }
}

fn doctor_ringtone_unlock_js() -> &'static str {
    r#"
    (() => {
      if (window.medliveDoctorRing) return;
      const sampleRate = 22050;
      const durationSec = 1.6;
      const numSamples = Math.floor(sampleRate * durationSec);
      const buffer = new ArrayBuffer(44 + numSamples * 2);
      const view = new DataView(buffer);
      const writeStr = (offset, s) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)); };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + numSamples * 2, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, numSamples * 2, true);
      for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        const on = (t < 0.42) || (t >= 0.56 && t < 0.98);
        const sample = on ? (Math.sin(2 * Math.PI * 660 * t) + Math.sin(2 * Math.PI * 880 * t) + Math.sin(2 * Math.PI * 1320 * t)) * 0.31 : 0;
        view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
      }
      const wavUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
      let audioEl = null;
      let ctx = null;
      let timer = null;
      let active = false;

      const ensureCtx = () => {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        if (!ctx) ctx = new AudioCtx();
        if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); }
        return ctx;
      };

      const pulseSynth = () => {
        try {
          if (navigator.vibrate) navigator.vibrate([500, 150, 500, 150, 400]);
        } catch (_) {}
        const ac = ensureCtx();
        if (!ac) return;
        const now = ac.currentTime;
        const playBurst = (startOffset) => {
          [660, 880, 1320].forEach((freq) => {
            const osc = ac.createOscillator();
            const gain = ac.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freq, now + startOffset);
            gain.gain.setValueAtTime(0.001, now + startOffset);
            gain.gain.exponentialRampToValueAtTime(0.32, now + startOffset + 0.02);
            gain.gain.setValueAtTime(0.32, now + startOffset + 0.38);
            gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + 0.42);
            osc.connect(gain);
            gain.connect(ac.destination);
            osc.start(now + startOffset);
            osc.stop(now + startOffset + 0.43);
          });
        };
        playBurst(0);
        playBurst(0.55);
      };

      const unlock = () => {
        ensureCtx();
        if (!audioEl) {
          audioEl = new Audio(wavUrl);
          audioEl.loop = true;
          audioEl.volume = 1.0;
        }
      };
      ['pointerdown', 'touchstart', 'click', 'keydown'].forEach((evt) => {
        window.addEventListener(evt, unlock, { passive: true });
      });

      window.medliveDoctorRing = {
        start() {
          if (active) return;
          active = true;
          unlock();
          try {
            if (audioEl) {
              audioEl.currentTime = 0;
              audioEl.volume = 1.0;
              audioEl.play().catch(() => {});
            }
          } catch (_) {}
          pulseSynth();
          timer = setInterval(() => {
            if (!active) return;
            pulseSynth();
          }, 1700);
        },
        stop() {
          active = false;
          if (timer) { clearInterval(timer); timer = null; }
          try { if (audioEl) { audioEl.pause(); audioEl.currentTime = 0; } } catch (_) {}
          try { if (navigator.vibrate) navigator.vibrate(0); } catch (_) {}
        }
      };
    })();
    "#
}

fn doctor_ringtone_eval(start: bool) -> String {
    format!(
        "{} window.medliveDoctorRing?.{}();",
        doctor_ringtone_unlock_js(),
        if start { "start" } else { "stop" }
    )
}

fn format_transcript_time_label(created_at: &str) -> String {
    let time = match created_at.get(11..19) {
        Some(time) => time,
        None => return String::new(),
    };
    let mut parts = time.split(':');
    let hour = parts.next().and_then(|v| v.parse::<i64>().ok());
    let minute = parts.next().and_then(|v| v.parse::<i64>().ok());
    if parts.next().is_none() || hour.is_none() || minute.is_none() {
        return String::new();
    }
    let (hour, minute) = (hour.unwrap_or(0), minute.unwrap_or(0));
    if !(0..24).contains(&hour) || !(0..60).contains(&minute) {
        return String::new();
    }

    // Database timestamps are UTC unless an explicit RFC3339 offset is present.
    let source_offset_minutes = created_at.get(19..).and_then(|suffix| {
        let offset_index = suffix.find(|ch| ch == '+' || ch == '-')?;
        let offset = suffix.get(offset_index..)?;
        let sign = if offset.starts_with('-') { -1 } else { 1 };
        let raw = offset.get(1..)?;
        let offset_hour = raw.get(..2)?.parse::<i64>().ok()?;
        let offset_minute = if raw.as_bytes().get(2) == Some(&b':') {
            raw.get(3..5)?.parse::<i64>().ok()?
        } else {
            raw.get(2..4)?.parse::<i64>().ok()?
        };
        if offset_hour > 23 || offset_minute > 59 {
            return None;
        }
        Some(sign * (offset_hour * 60 + offset_minute))
    }).unwrap_or(0);
    let ist_minutes = (hour * 60 + minute - source_offset_minutes + 330).rem_euclid(1440);
    format!("{:02}:{:02}", ist_minutes / 60, ist_minutes % 60)
}

fn to_transcript_turns(segments: &[TranscriptSegment]) -> Vec<TranscriptTurnView> {
    segments
        .iter()
        .map(|seg| TranscriptTurnView {
            id: seg.id.clone(),
            speaker_role: seg.speaker_role.clone(),
            speaker_name: seg.speaker_name.clone(),
            detected_language: seg.detected_language.clone(),
            transcript_text: seg.transcript_text.clone(),
            english_translation: seg.english_translation.clone(),
            time_label: format_transcript_time_label(&seg.created_at),
        })
        .collect()
}

fn to_transcript_summary_view(
    summary: Option<&TranscriptSummary>,
) -> Option<TranscriptSummaryView> {
    summary.map(|s| TranscriptSummaryView {
        chief_complaint: s.chief_complaint.clone(),
        summary_text: s.summary_text.clone(),
        key_points: s.key_points.clone(),
    })
}

#[cfg(test)]
mod transcript_time_tests {
    use super::format_transcript_time_label;

    #[test]
    fn transcript_timestamps_are_shown_in_ist() {
        assert_eq!(format_transcript_time_label("2026-12-11T18:30:00Z"), "00:00");
        assert_eq!(format_transcript_time_label("2026-12-11T10:15:00+05:30"), "10:15");
        assert_eq!(format_transcript_time_label("2026-12-11T10:15:00+00:00"), "15:45");
    }
}

#[allow(clippy::too_many_arguments)]
const TERMS_VERSION: &str = "medlive-doctor-terms-draft-v1";
const PRIVACY_VERSION: &str = "medlive-doctor-privacy-draft-v1";

async fn capture_silent_live_sample() -> Option<LiveCoordinateSample> {
    let position = medlive_location::Geolocation::get_current_position_silent_async(PositionOptions {
        enable_high_accuracy: false,
        timeout: 4000,
        maximum_age: 15000,
    })
    .await
    .ok()?;
    let latitude = position.coords.latitude;
    let longitude = position.coords.longitude;
    if !latitude.is_finite()
        || !(-90.0..=90.0).contains(&latitude)
        || !longitude.is_finite()
        || !(-180.0..=180.0).contains(&longitude)
    {
        return None;
    }
    Some(LiveCoordinateSample {
        latitude,
        longitude,
        accuracy_meters: if position.coords.accuracy.is_finite() && position.coords.accuracy >= 0.0 {
            Some(position.coords.accuracy)
        } else {
            None
        },
    })
}

async fn connect_doctor_audio_call(
    c: SupabaseClient,
    active_session: AuthSession,
    doctor_url: String,
    doctor_key: String,
    consultation_id: String,
    doctor_id: String,
    mut session: Signal<Option<AuthSession>>,
    mut active_audio_call: Signal<Option<AudioCallSession>>,
    mut audio_call_loading: Signal<bool>,
    mut audio_call_status: Signal<String>,
    mut audio_call_error: Signal<String>,
    audio_call_muted: Signal<bool>,
    audio_call_diag: Signal<String>,
) {
    audio_call_loading.set(true);
    audio_call_error.set(String::new());
    document::eval("try{const A=window.AudioContext||window.webkitAudioContext;if(A&&(!window.__medliveAudioUnlockCtx||window.__medliveAudioUnlockCtx.state==='closed')){window.__medliveAudioUnlockCtx=new A();}if(window.__medliveAudioUnlockCtx&&window.__medliveAudioUnlockCtx.state==='suspended'){window.__medliveAudioUnlockCtx.resume().catch(()=>{});}}catch(_){}");
    document::eval(&doctor_ringtone_eval(false));
    let _ = medlive_location::stop_native_call_ringtone_async().await;
    if !medlive_location::check_microphone_permission_async().await {
        let _ = medlive_location::request_microphone_permission_async().await;
        for _ in 0..35 {
            futures_timer::Delay::new(std::time::Duration::from_millis(350)).await;
            if medlive_location::check_microphone_permission_async().await {
                break;
            }
        }
        if !medlive_location::check_microphone_permission_async().await {
            audio_call_error.set("Microphone permission is required for live audio calls. Allow Microphone access and try again.".to_string());
            audio_call_loading.set(false);
            return;
        }
    }
    let live_sample = capture_silent_live_sample().await;
    let (mut current_session, call_result) =
        match c
            .start_audio_call_with_location(
                &active_session,
                &doctor_url,
                &doctor_key,
                &consultation_id,
                live_sample.clone(),
            )
            .await
        {
            Ok((next_session, call)) => (next_session, Ok(call)),
            Err(err) => (active_session.clone(), Err(err)),
        };

    match call_result {
        Ok(mut call) => {
            let role = if call.initiated_by.as_deref() == Some(doctor_id.as_str()) {
                "initiator"
            } else if call.status == "ringing" {
                match c
                    .accept_audio_call_with_location(
                        &current_session,
                        &doctor_url,
                        &doctor_key,
                        &call,
                        live_sample.clone(),
                    )
                    .await
                {
                    Ok((updated_session, accepted)) => {
                        current_session = updated_session;
                        call = accepted;
                        "answerer"
                    }
                    Err(err) => {
                        audio_call_error.set(err.to_string());
                        audio_call_loading.set(false);
                        return;
                    }
                }
            } else {
                "answerer"
            };
            let ice_result = if let Some(ice_servers) = call.ice_servers.take() {
                Ok((current_session.clone(), ice_servers))
            } else {
                c.get_audio_ice_servers(&current_session, &doctor_url, &doctor_key, &call).await
            };
            match ice_result {
                Ok((updated_session, ice_servers)) => {
                    let access_token = updated_session.access_token.clone();
                    if updated_session.access_token != active_session.access_token {
                        session.set(Some(updated_session));
                    }
                    let config = serde_json::json!({
                        "endpoint": format!("{}/functions/v1/audio-call", doctor_url.trim_end_matches('/')),
                        "transcriptEndpoint": format!("{}/functions/v1/consultation-transcript", doctor_url.trim_end_matches('/')),
                        "publishableKey": doctor_key,
                        "accessToken": access_token,
                        "call": call.clone(),
                        "role": role,
                        "iceServers": ice_servers,
                        "languageMode": "auto",
                        "transcriptEnabled": true,
                    });
                    active_audio_call.set(Some(call));
                    audio_call_status.set("connecting".to_string());
                    medlive_audio::launch_audio_client(
                        &config,
                        audio_call_status,
                        audio_call_error,
                        audio_call_muted,
                        audio_call_diag,
                    );
                }
                Err(err) => {
                    audio_call_error.set(err.to_string());
                    let end_sample = capture_silent_live_sample().await;
                    let _ = c
                        .end_audio_call_with_location(&current_session, &doctor_url, &doctor_key, &call, true, end_sample)
                        .await;
                }
            }
        }
        Err(err) => audio_call_error.set(err.to_string()),
    }
    audio_call_loading.set(false);
}

#[allow(clippy::too_many_arguments)]
async fn accept_and_answer_offer(
    c: Option<SupabaseClient>,
    active_session: Option<AuthSession>,
    id: String,
    doctor_id: String,
    mut session: Signal<Option<AuthSession>>,
    mut requests: Signal<Vec<DoctorRequest>>,
    mut active_consultation_id: Signal<Option<String>>,
    mut selected: Signal<DoctorTab>,
    mut request_action_busy: Signal<bool>,
    mut error: Signal<String>,
    active_audio_call: Signal<Option<AudioCallSession>>,
    audio_call_loading: Signal<bool>,
    audio_call_status: Signal<String>,
    audio_call_error: Signal<String>,
    audio_call_muted: Signal<bool>,
    audio_call_diag: Signal<String>,
) {
    request_action_busy.set(true);
    error.set(String::new());
    document::eval(AUDIO_CTX_UNLOCK_JS);
    document::eval(&doctor_ringtone_eval(false));
    let _ = medlive_location::stop_native_call_ringtone_async().await;
    let (doctor_url, doctor_key) = doctor_endpoint_config();
    if let (Some(c), Some(active_session)) = (c, active_session) {
        match c.accept_and_start_doctor_request(&active_session, &id).await {
            Ok(updated_session) => {
                session.set(Some(updated_session.clone()));
                {
                    let mut updated_rows = requests.peek().clone();
                    for item in updated_rows.iter_mut() {
                        if item.id == id {
                            item.status = "in_progress".to_string();
                        }
                    }
                    requests.set(updated_rows);
                }
                active_consultation_id.set(Some(id.clone()));
                selected.set(DoctorTab::Consultations);
                document::eval("window.scrollTo({top:0,behavior:'smooth'});");
                request_action_busy.set(false);
                let bg_client = c.clone();
                let bg_session = updated_session.clone();
                let loc_client = c.clone();
                let loc_session = updated_session.clone();
                let loc_cid = id.clone();
                let loc_doctor_url = doctor_url.clone();
                let loc_doctor_key = doctor_key.clone();
                spawn(async move {
                    if let Some(sample) = capture_silent_live_sample().await {
                        let _ = loc_client
                            .log_consultation_location(
                                &loc_session,
                                &loc_doctor_url,
                                &loc_doctor_key,
                                &loc_cid,
                                None,
                                "offer_accepted",
                                sample,
                            )
                            .await;
                    }
                });
                spawn(async move {
                    if let Ok((next_session, rows)) = bg_client.list_doctor_requests(&bg_session).await {
                        session.set(Some(next_session));
                        requests.set(rows);
                    }
                });
                connect_doctor_audio_call(
                    c,
                    updated_session,
                    doctor_url,
                    doctor_key,
                    id,
                    doctor_id,
                    session,
                    active_audio_call,
                    audio_call_loading,
                    audio_call_status,
                    audio_call_error,
                    audio_call_muted,
                    audio_call_diag,
                ).await;
                return;
            }
            Err(err) => error.set(err.to_string()),
        }
    } else {
        error.set("Sign in again before accepting this request.".to_string());
    }
    request_action_busy.set(false);
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct MedicineDraft {
    name: String,
    dose: String,
    frequency: String,
    duration: String,
}

fn parse_medicine_drafts(raw: &str) -> Vec<MedicineDraft> {
    if let Ok(entries) = serde_json::from_str::<Vec<MedicineDraft>>(raw) {
        return entries
            .into_iter()
            .filter(|entry| !entry.name.trim().is_empty())
            .collect();
    }

    // Backward compatibility for drafts from older builds. New drafts are JSON,
    // so separators inside medicine fields never shift the field positions.
    raw.lines()
        .filter_map(|line| {
            let delimiter = if line.contains(';') { ';' } else { '|' };
            let mut parts = line.splitn(4, delimiter).map(str::trim);
            let name = parts.next().unwrap_or_default();
            if name.is_empty() {
                return None;
            }
            Some(MedicineDraft {
                name: name.to_string(),
                dose: parts.next().unwrap_or_default().to_string(),
                frequency: parts.next().unwrap_or_default().to_string(),
                duration: parts.next().unwrap_or_default().to_string(),
            })
        })
        .collect()
}

fn encode_medicine_drafts(entries: &[MedicineDraft]) -> String {
    serde_json::to_string(entries).unwrap_or_else(|_| "[]".to_string())
}

fn medicine_payload(raw: &str) -> serde_json::Value {
    serde_json::Value::Array(
        parse_medicine_drafts(raw)
            .into_iter()
            .map(|entry| serde_json::json!({
                "name": entry.name,
                "dose": entry.dose,
                "frequency": entry.frequency,
                "duration": entry.duration,
            }))
            .collect(),
    )
}

#[cfg(test)]
mod medicine_draft_tests {
    use super::*;

    #[test]
    fn medicine_fields_keep_embedded_delimiters() {
        let entries = vec![MedicineDraft {
            name: "Drug | brand; variant".to_string(),
            dose: "10 mg | 20 mg".to_string(),
            frequency: "Morning; evening | after meals".to_string(),
            duration: "5 days | review".to_string(),
        }];
        let encoded = encode_medicine_drafts(&entries);
        assert_eq!(parse_medicine_drafts(&encoded), entries);

        let payload = medicine_payload(&encoded);
        assert_eq!(payload[0]["name"], "Drug | brand; variant");
        assert_eq!(payload[0]["dose"], "10 mg | 20 mg");
        assert_eq!(payload[0]["frequency"], "Morning; evening | after meals");
        assert_eq!(payload[0]["duration"], "5 days | review");
    }

    #[test]
    fn legacy_medicine_drafts_still_load() {
        let parsed = parse_medicine_drafts("Paracetamol | 500 mg | Twice daily | 3 days");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "Paracetamol");
        assert_eq!(parsed[0].duration, "3 days");
    }
}

fn decode_stored_doctor_bundle(raw: &str) -> Option<(AuthSession, Option<DoctorProfile>)> {
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    if let Some(session_val) = val.get("session") {
        let session = serde_json::from_value::<AuthSession>(session_val.clone()).ok()?;
        let profile = val
            .get("profile")
            .filter(|v| !v.is_null())
            .and_then(|v| serde_json::from_value::<DoctorProfile>(v.clone()).ok());
        Some((session, profile))
    } else {
        let session = serde_json::from_value::<AuthSession>(val).ok()?;
        Some((session, None))
    }
}

fn encode_stored_doctor_bundle(
    session: &AuthSession,
    profile: Option<&DoctorProfile>,
) -> Option<String> {
    serde_json::to_string(&serde_json::json!({
        "session": session,
        "profile": profile,
    }))
    .ok()
}

fn doctor_session_expiring_soon(session: &AuthSession) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(i64::MAX);
    session.expires_at.is_none_or(|exp| exp <= now + 90)
}

fn is_doctor_auth_invalid(err: &SupabaseError) -> bool {
    match err {
        SupabaseError::SessionExpired => true,
        SupabaseError::Api(msg) => {
            let lower = msg.to_ascii_lowercase();
            lower.contains("401")
                || lower.contains("403")
                || lower.contains("jwt")
                || lower.contains("expired")
                || lower.contains("invalid")
        }
        _ => false,
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_doctor_profile_fields(
    saved: &DoctorProfile,
    mut full_name: Signal<String>,
    mut phone: Signal<String>,
    mut bio: Signal<String>,
    mut years_experience: Signal<String>,
    mut registration_number: Signal<String>,
    mut registration_council: Signal<String>,
) {
    full_name.set(saved.full_name.clone());
    phone.set(saved.phone.clone().unwrap_or_default());
    bio.set(saved.bio.clone().unwrap_or_default());
    years_experience.set(saved.years_experience.to_string());
    registration_number.set(saved.registration_number.clone().unwrap_or_default());
    registration_council.set(saved.registration_council.clone().unwrap_or_default());
}

#[allow(clippy::too_many_arguments)]
fn spawn_doctor_secondary_fetches(
    c: SupabaseClient,
    base_session: AuthSession,
    mut session: Signal<Option<AuthSession>>,
    mut qa_questions: Signal<Vec<CommunityQaQuestion>>,
    mut requests: Signal<Vec<DoctorRequest>>,
    mut ledger: Signal<Vec<DoctorLedgerEntry>>,
    mut wallet: Signal<Option<DoctorWalletSummary>>,
    mut withdrawals: Signal<Vec<DoctorWithdrawalRequest>>,
    mut credentials: Signal<Vec<DoctorCredential>>,
    mut service_areas: Signal<Vec<DoctorServiceArea>>,
    mut error: Signal<String>,
) {
    let base_token = base_session.access_token.clone();
    {
        let c = c.clone();
        spawn(async move {
            if let Ok(qas) = c.list_community_qa(20).await {
                qa_questions.set(qas);
            }
        });
    }
    {
        let c = c.clone();
        let s = base_session.clone();
        let tok = base_token.clone();
        spawn(async move {
            match c.list_doctor_requests(&s).await {
                Ok((updated, rows)) => {
                    if updated.access_token != tok {
                        session.set(Some(updated));
                    }
                    requests.set(rows);
                }
                Err(err) => error.set(err.to_string()),
            }
        });
    }
    {
        let c = c.clone();
        let s = base_session.clone();
        let tok = base_token.clone();
        spawn(async move {
            match c.list_doctor_ledger(&s).await {
                Ok((updated, rows)) => {
                    if updated.access_token != tok {
                        session.set(Some(updated));
                    }
                    ledger.set(rows);
                }
                Err(err) => error.set(err.to_string()),
            }
        });
    }
    {
        let c = c.clone();
        let s = base_session.clone();
        let tok = base_token.clone();
        spawn(async move {
            match c.get_doctor_wallet_summary(&s).await {
                Ok((updated, summary)) => {
                    if updated.access_token != tok {
                        session.set(Some(updated));
                    }
                    wallet.set(Some(summary));
                }
                Err(err) => error.set(format!("Wallet summary unavailable: {err}")),
            }
        });
    }
    {
        let c = c.clone();
        let s = base_session.clone();
        let tok = base_token.clone();
        spawn(async move {
            match c.list_doctor_withdrawals(&s).await {
                Ok((updated, rows)) => {
                    if updated.access_token != tok {
                        session.set(Some(updated));
                    }
                    withdrawals.set(rows);
                }
                Err(err) => error.set(format!("Withdrawal history unavailable: {err}")),
            }
        });
    }
    {
        let c = c.clone();
        let s = base_session.clone();
        let tok = base_token.clone();
        spawn(async move {
            match c.list_doctor_credentials(&s).await {
                Ok((updated, rows)) => {
                    if updated.access_token != tok {
                        session.set(Some(updated));
                    }
                    credentials.set(rows);
                }
                Err(err) => error.set(err.to_string()),
            }
        });
    }
    {
        spawn(async move {
            match c.list_my_doctor_service_areas(&base_session).await {
                Ok((updated, rows)) => {
                    if updated.access_token != base_token {
                        session.set(Some(updated));
                    }
                    service_areas.set(rows);
                }
                Err(err) => error.set(err.to_string()),
            }
        });
    }
}

fn main() { dioxus::launch(App); }

fn App() -> Element {
    let client = use_signal(|| {
        match (
            option_env!("MEDLIVE_DOCTOR_SUPABASE_URL"),
            option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY"),
        ) {
            (Some(url), Some(key)) => SupabaseClient::new(url, key).ok(),
            _ => None,
        }
    });
    let mut session = use_signal(|| None::<AuthSession>);
    let mut auth_restoring = use_signal(|| true);
    let mut session_restore_complete = use_signal(|| false);
    let mut profile = use_signal(|| None::<DoctorProfile>);
    let mut requests = use_signal(Vec::<DoctorRequest>::new);
    let mut ledger = use_signal(Vec::<DoctorLedgerEntry>::new);
    let mut wallet = use_signal(|| None::<DoctorWalletSummary>);
    let mut withdrawals = use_signal(Vec::<DoctorWithdrawalRequest>::new);
    let mut withdrawal_amount = use_signal(String::new);
    let mut withdrawal_method = use_signal(|| "online_upi".to_string());
    let mut withdrawal_upi = use_signal(String::new);
    let mut withdrawal_bank_beneficiary = use_signal(String::new);
    let mut withdrawal_bank_name = use_signal(String::new);
    let mut withdrawal_bank_account = use_signal(String::new);
    let mut withdrawal_bank_ifsc = use_signal(String::new);
    let mut withdrawal_busy = use_signal(|| false);
    let mut withdrawal_error = use_signal(String::new);
    let mut withdrawal_notice = use_signal(String::new);
    let mut service_areas = use_signal(Vec::<DoctorServiceArea>::new);
    let mut geolocation = use_signal(Geolocation::new);
    let mut service_area_latitude = use_signal(String::new);
    let mut service_area_longitude = use_signal(String::new);
    let mut service_area_radius = use_signal(|| "15".to_string());
    let mut location_status = use_signal(String::new);
    let mut location_loading = use_signal(|| false);
    let mut service_area_saving = use_signal(|| false);
    let mut profile_saving = use_signal(|| false);
    let mut credentials = use_signal(Vec::<DoctorCredential>::new);
    let mut credential_title = use_signal(String::new);
    let mut credential_type = use_signal(|| "medical_registration".to_string());
    let mut credential_uploading = use_signal(|| false);
    let mut credential_error = use_signal(|| None::<String>);
    let mut credential_notice = use_signal(|| None::<String>);
    let mut credential_signed_url = use_signal(|| None::<String>);
    let mut prescription_signature_file = use_signal(|| None::<DoctorSignatureUpload>);
    let mut signature_upload_busy = use_signal(|| false);
    let mut signature_upload_error = use_signal(String::new);
    let mut signature_upload_notice = use_signal(String::new);
    let mut active_consultation_id = use_signal(|| None::<String>);
    let mut doctor_remote_poll_user_id = use_signal(|| None::<String>);
    let mut doctor_remote_poll_generation = use_signal(|| 0u64);
    let mut doctor_transcript_poll_call_id = use_signal(|| None::<String>);
    let mut doctor_request_poll_owner = use_signal(|| None::<String>);
    let mut doctor_request_poll_generation = use_signal(|| 0u64);
    let mut prescription_draft_consultation_id = use_signal(|| None::<String>);
    let mut active_audio_call = use_signal(|| None::<AudioCallSession>);
    let mut audio_call_loading = use_signal(|| false);
    let mut audio_call_status = use_signal(|| "not connected".to_string());
    let mut audio_call_error = use_signal(String::new);
    let mut audio_call_muted = use_signal(|| false);
    let mut audio_call_speaker = use_signal(|| true);
    let mut audio_call_diag = use_signal(String::new);
    let mut transcript_consultation_id = use_signal(|| None::<String>);
    let mut transcript_segments = use_signal(Vec::<TranscriptSegment>::new);
    let mut transcript_summary = use_signal(|| None::<TranscriptSummary>);
    let mut transcript_language = use_signal(|| "auto".to_string());
    let mut transcript_paused = use_signal(|| false);
    let mut transcript_summarizing = use_signal(|| false);
    let mut ringing_offer_id = use_signal(|| None::<String>);
    let mut clinical_note = use_signal(|| None::<ClinicalNote>);
    let mut prescriptions = use_signal(Vec::<Prescription>::new);
    let mut detail_pdf_url = use_signal(|| None::<String>);
    let mut chat_messages = use_signal(Vec::<ConsultationMessage>::new);
    let mut loaded_doctor_chat_id = use_signal(|| None::<String>);
    let mut patient_context = use_signal(|| None::<medlive_supabase::DoctorPatientContextResponse>);
    let mut patient_context_loading = use_signal(|| false);
    let mut patient_context_error = use_signal(|| None::<String>);
    let mut patient_context_refreshed_for_call = use_signal(|| None::<String>);
    let mut patient_vault_file_url = use_signal(|| None::<(String, String)>);
    let mut expanded_prior_visit_id = use_signal(|| None::<String>);
    let mut remote_app_config = use_signal(|| None::<medlive_supabase::AppRemoteConfig>);
    let mut active_admin_banner = use_signal(|| None::<medlive_supabase::RecentAdminNotification>);
    let mut chat_input = use_signal(String::new);
    let mut chat_sending = use_signal(|| false);
    let mut chat_attachment_sending = use_signal(|| false);
    let mut note_saving = use_signal(|| false);
    let mut prescription_saving = use_signal(|| false);
    let mut prescription_issuing = use_signal(|| false);
    let mut doctor_banner_idx = use_signal(|| 0usize);
    let mut request_query = use_signal(String::new);
    let mut doctor_search_results = use_signal(Vec::<DoctorRequest>::new);
    let mut doctor_search_busy = use_signal(|| false);
    let mut qa_questions = use_signal(Vec::<CommunityQaQuestion>::new);
    let mut qa_desk_open = use_signal(|| false);
    let mut qa_reply_target_id = use_signal(|| None::<String>);
    let mut qa_reply_text = use_signal(String::new);
    let mut qa_reply_busy = use_signal(|| false);
    let mut note_subjective = use_signal(String::new);
    let mut note_objective = use_signal(String::new);
    let mut note_assessment = use_signal(String::new);
    let mut note_plan = use_signal(String::new);
    let mut prescription_diagnosis = use_signal(String::new);
    let mut prescription_medicines = use_signal(String::new);
    let mut prescription_instructions = use_signal(String::new);
    let mut prescription_follow_up = use_signal(String::new);
    let mut selected = use_signal(|| DoctorTab::Overview);
    let mut profile_section = use_signal(|| None::<String>);
    let mut emr_tab = use_signal(|| "call".to_string());
    let mut requests_filter = use_signal(|| "all".to_string());
    let mut workspace_filter = use_signal(|| "all".to_string());
    let mut rx_med_name = use_signal(String::new);
    let mut rx_med_dose = use_signal(String::new);
    let mut rx_med_freq = use_signal(|| "Twice daily".to_string());
    let mut rx_med_duration = use_signal(|| "3 days".to_string());
    let mut completed_celebration = use_signal(|| None::<(String, i64, String)>);
    let mut info_page = use_signal(|| None::<String>);
    let mut detected_locality = use_signal(|| None::<String>);
    let mut detecting_location = use_signal(|| false);
    let mut delete_modal_open = use_signal(|| false);
    let mut delete_confirmed = use_signal(|| false);
    let mut delete_busy = use_signal(|| false);
    let mut support_busy = use_signal(|| false);
    let mut support_error = use_signal(|| None::<String>);
    let mut support_notice = use_signal(|| None::<String>);
    let mut loading = use_signal(|| false);
    let mut registered_push_user = use_signal(|| None::<String>);
    let mut registered_fcm_token = use_signal(|| None::<String>);
    let mut request_action_busy = use_signal(|| false);
    let mut onboarding_open = use_signal(|| false);
    let mut is_signup = use_signal(|| false);
    let mut consent_accepted = use_signal(|| false);
    let mut is_network_offline = use_signal(|| false);
    let mut offline_retry_busy = use_signal(|| false);
    let mut offline_status_msg = use_signal(|| None::<String>);
    let mut notice = use_signal(String::new);
    let mut error = use_signal(String::new);

    use_effect(move || {
        let _ = (
            onboarding_open(),
            is_signup(),
            session().is_some(),
            profile().is_some(),
            selected(),
            info_page(),
            qa_desk_open(),
            active_consultation_id(),
            profile_section(),
            emr_tab(),
        );
        document::eval(
            "try{var f=function(){window.scrollTo(0,0);if(document.documentElement)document.documentElement.scrollTop=0;if(document.body)document.body.scrollTop=0;document.querySelectorAll('.ml-care-shell,.ml-care-main,.ml-auth-main').forEach(function(e){e.scrollTop=0;});};f();requestAnimationFrame(f);}catch(_){}",
        );
    });

    let mut email = use_signal(String::new);
    let mut password = use_signal(String::new);
    let mut show_doctor_password = use_signal(|| false);
    let mut full_name = use_signal(String::new);
    let mut phone = use_signal(String::new);
    let mut registration_number = use_signal(String::new);

    let mut registration_council = use_signal(String::new);
    let mut specialty = use_signal(String::new);
    let mut service_locality_input = use_signal(String::new);
    let mut service_city_input = use_signal(String::new);
    let mut service_state_input = use_signal(String::new);
    let mut years_experience = use_signal(|| "0".to_string());
    let mut bio = use_signal(String::new);

    use_effect(move || {
        let auth_client = client.read().as_ref().cloned();
        spawn(async move {
            let stored = SecureSessionStore::load_async().await.ok().flatten();
            if stored.is_none() {
                if !medlive_location::has_completed_onboarding_async().await {
                    onboarding_open.set(true);
                }
            } else if !medlive_location::mark_completed_onboarding_async().await {
                onboarding_open.set(true);
            }
            if let (Some(auth_client), Some(serialized)) = (auth_client, stored) {
                if let Some((saved_session, cached_profile)) = decode_stored_doctor_bundle(&serialized) {
                    let has_cached_profile = cached_profile.is_some();
                    if let Some(ref saved_profile) = cached_profile {
                        apply_doctor_profile_fields(
                            saved_profile,
                            full_name,
                            phone,
                            bio,
                            years_experience,
                            registration_number,
                            registration_council,
                        );
                        profile.set(Some(saved_profile.clone()));
                        session.set(Some(saved_session.clone()));
                        session_restore_complete.set(true);
                        auth_restoring.set(false);
                    }

                    let needs_refresh = doctor_session_expiring_soon(&saved_session);
                    if !needs_refresh && has_cached_profile {
                        spawn_doctor_secondary_fetches(
                            auth_client.clone(),
                            saved_session.clone(),
                            session,
                            qa_questions,
                            requests,
                            ledger,
                            wallet,
                            withdrawals,
                            credentials,
                            service_areas,
                            error,
                        );
                    }

                    match auth_client.get_doctor_profile(&saved_session).await {
                        Ok((current_session, maybe_profile)) => {
                            if let Some(ref saved_profile) = maybe_profile {
                                apply_doctor_profile_fields(
                                    saved_profile,
                                    full_name,
                                    phone,
                                    bio,
                                    years_experience,
                                    registration_number,
                                    registration_council,
                                );
                                profile.set(Some(saved_profile.clone()));
                            }
                            session.set(Some(current_session.clone()));
                            if maybe_profile.is_some() && (needs_refresh || !has_cached_profile) {
                                spawn_doctor_secondary_fetches(
                                    auth_client,
                                    current_session,
                                    session,
                                    qa_questions,
                                    requests,
                                    ledger,
                                    wallet,
                                    withdrawals,
                                    credentials,
                                    service_areas,
                                    error,
                                );
                            }
                        }
                        Err(err) => {
                            if !has_cached_profile || is_doctor_auth_invalid(&err) {
                                profile.set(None);
                                session.set(None);
                                let _ = SecureSessionStore::clear_async().await;
                            }
                        }
                    }
                } else {
                    let _ = SecureSessionStore::clear_async().await;
                }
            }
            session_restore_complete.set(true);
            auth_restoring.set(false);
        });
    });

    use_effect(move || {
        if !session_restore_complete() { return; }
        let current = session();
        let current_profile = profile();
        spawn(async move {
            match current {
                Some(active) => {
                    if let Some(serialized) = encode_stored_doctor_bundle(&active, current_profile.as_ref()) {
                        let _ = SecureSessionStore::save_async(serialized).await;
                    }
                }
                None => {
                    let _ = SecureSessionStore::clear_async().await;
                }
            }
        });
    });

    use_effect(move || {
        let Some(c) = client.read().as_ref().cloned() else {
            return;
        };
        let uid = session().map(|s| s.user.id);
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        spawn(async move {
            if let Some(cfg) = c.get_app_remote_config(&doctor_url, &doctor_key, "medlive_doctor").await {
                remote_app_config.set(Some(cfg.clone()));
                process_doctor_remote_notifications(&cfg, uid.as_deref(), active_admin_banner).await;
            }
        });
    });

    // Periodic remote config + custom admin notification polling every 20s for Doctor app.
    use_effect(move || {
        let Some(active_session) = session() else {
            let generation = (*doctor_remote_poll_generation.peek()).wrapping_add(1);
            doctor_remote_poll_generation.set(generation);
            doctor_remote_poll_user_id.set(None);
            return;
        };
        let uid = active_session.user.id.clone();
        // A token refresh for the same clinician must not invalidate or fork
        // the active remote-config poll loop.
        if doctor_remote_poll_user_id.peek().as_deref() == Some(uid.as_str()) {
            return;
        }
        let generation = (*doctor_remote_poll_generation.peek()).wrapping_add(1);
        doctor_remote_poll_generation.set(generation);
        doctor_remote_poll_user_id.set(Some(uid.clone()));
        let Some(c) = client.read().as_ref().cloned() else {
            doctor_remote_poll_user_id.set(None);
            return;
        };
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        spawn(async move {
            loop {
                futures_timer::Delay::new(std::time::Duration::from_secs(20)).await;
                if *doctor_remote_poll_generation.peek() != generation
                    || session.peek().as_ref().map(|current| current.user.id.as_str()) != Some(uid.as_str())
                {
                    break;
                }
                if let Some(cfg) = c.get_app_remote_config(&doctor_url, &doctor_key, "medlive_doctor").await {
                    remote_app_config.set(Some(cfg.clone()));
                    process_doctor_remote_notifications(&cfg, Some(uid.as_str()), active_admin_banner).await;
                }
            }
        });
    });

    use_effect(move || {
        let _ = selected();
        audio_call_error.set(String::new());
        error.set(String::new());
    });

    // The unsigned prescription editor belongs to one consultation. Clear it
    // whenever the clinician changes the patient or exits the active record.
    use_effect(move || {
        let selected_id = active_consultation_id();
        if prescription_draft_consultation_id.peek().as_ref() != selected_id.as_ref() {
            prescription_diagnosis.set(String::new());
            prescription_medicines.set(String::new());
            prescription_instructions.set(String::new());
            prescription_follow_up.set(String::new());
            rx_med_name.set(String::new());
            rx_med_dose.set(String::new());
            rx_med_freq.set("Twice daily".to_string());
            rx_med_duration.set("3 days".to_string());
            prescription_draft_consultation_id.set(selected_id);
        }
    });

    use_effect(move || {
        let selected_id = active_consultation_id();
        let Some(active_session) = (*session.peek()).clone() else {
            loaded_doctor_chat_id.set(None);
            clinical_note.set(None);
            prescriptions.set(Vec::new());
            chat_messages.set(Vec::new());
            transcript_consultation_id.set(None);
            transcript_segments.set(Vec::new());
            transcript_summary.set(None);
            return;
        };
        let active_request_allows_chat = selected_id.as_ref().is_some_and(|id| {
            requests
                .peek()
                .iter()
                .any(|request| &request.id == id && matches!(request.status.as_str(), "accepted" | "in_progress" | "completed"))
        });
        if let Some(consultation_id) = selected_id {
            if loaded_doctor_chat_id.peek().as_deref() != Some(consultation_id.as_str()) {
                loaded_doctor_chat_id.set(None);
                chat_messages.set(Vec::new());
            }
            if transcript_consultation_id.peek().as_deref() != Some(consultation_id.as_str()) {
                transcript_consultation_id.set(None);
                transcript_segments.set(Vec::new());
                transcript_summary.set(None);
                transcript_summarizing.set(false);
                transcript_paused.set(false);
            }
            detail_pdf_url.set(None);
            patient_vault_file_url.set(None);
            patient_context_error.set(None);
            patient_context.set(None);
            patient_context_refreshed_for_call.set(None);
            expanded_prior_visit_id.set(None);
            patient_context_loading.set(true);
            let client = client.read().as_ref().cloned();
            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
            spawn(async move {
                if let Some(client) = client {
                    let mut latest_session = active_session.clone();
                    match client.get_active_audio_call(&latest_session, &doctor_url, &doctor_key, &consultation_id).await {
                        _ if active_consultation_id.peek().as_deref() != Some(consultation_id.as_str()) => return,
                        Ok((updated_session, call)) => {
                            latest_session = updated_session;
                            let state = call.as_ref().map(|call| {
                                if call.status == "ringing" && call.initiated_by.as_deref() != Some(active_session.user.id.as_str()) {
                                    "incoming call"
                                } else if call.status == "connected" {
                                    "call active"
                                } else {
                                    "not connected"
                                }
                            }).unwrap_or("not connected");
                            active_audio_call.set(call);
                            audio_call_status.set(state.to_string());
                        }
                        Err(err) => error.set(err.to_string()),
                    }
                    match client.get_clinical_note(&latest_session, &consultation_id).await {
                        _ if active_consultation_id.peek().as_deref() != Some(consultation_id.as_str()) => return,
                        Ok((updated_session, note)) => {
                            latest_session = updated_session;
                            if let Some(note) = note.clone() {
                                note_subjective.set(note.subjective.clone().unwrap_or_default());
                                note_objective.set(note.objective.clone().unwrap_or_default());
                                note_assessment.set(note.assessment.clone().unwrap_or_default());
                                note_plan.set(note.plan.clone().unwrap_or_default());
                            } else {
                                note_subjective.set(String::new());
                                note_objective.set(String::new());
                                note_assessment.set(String::new());
                                note_plan.set(String::new());
                            }
                            clinical_note.set(note);
                        }
                        Err(err) => error.set(err.to_string()),
                    }
                    match client.list_consultation_prescriptions(&latest_session, &consultation_id).await {
                        _ if active_consultation_id.peek().as_deref() != Some(consultation_id.as_str()) => return,
                        Ok((updated_session, rows)) => {
                            latest_session = updated_session;
                            prescriptions.set(rows);
                            if active_request_allows_chat {
                                match client.list_consultation_messages(&latest_session, &doctor_url, &doctor_key, &consultation_id).await {
                                    _ if active_consultation_id.peek().as_deref() != Some(consultation_id.as_str()) => return,
                                    Ok((updated_session, rows)) => {
                                        latest_session = updated_session;
                                        chat_messages.set(rows);
                                        loaded_doctor_chat_id.set(Some(consultation_id.clone()));
                                    }
                                    Err(err) => error.set(err.to_string()),
                                }
                            } else if loaded_doctor_chat_id.peek().as_deref() != Some(consultation_id.as_str()) {
                                chat_messages.set(Vec::new());
                            }
                        }
                        Err(err) => error.set(err.to_string()),
                    }
                    match client.list_consultation_transcript(&latest_session, &doctor_url, &doctor_key, &consultation_id, None).await {
                        _ if active_consultation_id.peek().as_deref() != Some(consultation_id.as_str()) => return,
                        Ok((updated_session, segs, summ)) => {
                            latest_session = updated_session;
                            transcript_consultation_id.set(Some(consultation_id.clone()));
                            transcript_segments.set(segs);
                            transcript_summary.set(summ);
                        }
                        Err(_) => {}
                    }
                    match client.get_doctor_patient_context(&latest_session, &consultation_id).await {
                        _ if active_consultation_id.peek().as_deref() != Some(consultation_id.as_str()) => return,
                        Ok((updated_session, ctx_res)) => {
                            latest_session = updated_session;
                            if let Some(first) = ctx_res.previous_consultations.first() {
                                expanded_prior_visit_id.set(Some(first.consultation.id.clone()));
                            }
                            patient_context.set(Some(ctx_res));
                            patient_context_error.set(None);
                        }
                        Err(err) => patient_context_error.set(Some(err.to_string())),
                    }
                    patient_context_loading.set(false);
                    // Persist a rotated token once at the end. An unchanged token
                    // must not retrigger this session-dependent loader indefinitely.
                    if latest_session.access_token != active_session.access_token {
                        session.set(Some(latest_session));
                    }
                }
            });
        } else {
            loaded_doctor_chat_id.set(None);
            detail_pdf_url.set(None);
            patient_vault_file_url.set(None);
            patient_context.set(None);
            patient_context_refreshed_for_call.set(None);
            patient_context_loading.set(false);
            patient_context_error.set(None);
            expanded_prior_visit_id.set(None);
            clinical_note.set(None);
            prescriptions.set(Vec::new());
            chat_messages.set(Vec::new());
            transcript_consultation_id.set(None);
            transcript_segments.set(Vec::new());
            transcript_summary.set(None);
        }
    });

    use_effect(move || {
        let Some(call) = active_audio_call() else {
            doctor_transcript_poll_call_id.set(None);
            return;
        };
        let cid = call.consultation_id.clone();
        if transcript_consultation_id.peek().as_deref() != Some(cid.as_str()) {
            transcript_consultation_id.set(Some(cid.clone()));
            transcript_segments.set(Vec::new());
            transcript_summary.set(None);
        }
        let lang = transcript_language.peek().clone();
        let enabled = !*transcript_paused.peek();
        document::eval(&format!(
            "window.__medlivePendingTxConfig={{language:'{lang}',enabled:{}}};window.medliveAudio?.setTranscriptLanguage('{lang}');window.medliveAudio?.setTranscriptEnabled({});",
            if enabled { "true" } else { "false" },
            if enabled { "true" } else { "false" }
        ));
        let call_id = call.id.clone();
        if doctor_transcript_poll_call_id.peek().as_deref() == Some(call_id.as_str()) {
            return;
        }
        doctor_transcript_poll_call_id.set(Some(call_id.clone()));
        let doctor_client = client.read().as_ref().cloned();
        let current_session = session();
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        if let (Some(c), Some(mut active_session)) = (doctor_client, current_session) {
            spawn(async move {
                let mut loc_tick: u32 = 0;
                loop {
                    if loc_tick % 15 == 0 {
                        if let Some(sample) = capture_silent_live_sample().await {
                            if let Ok(next_s) = c
                                .log_consultation_location(
                                    &active_session,
                                    &doctor_url,
                                    &doctor_key,
                                    &cid,
                                    Some(&call_id),
                                    "consulting_heartbeat",
                                    sample,
                                )
                                .await
                            {
                                if next_s.access_token != active_session.access_token {
                                    session.set(Some(next_s.clone()));
                                }
                                active_session = next_s;
                            }
                        }
                    }
                    loc_tick = loc_tick.wrapping_add(1);
                    if let Ok((updated_session, segs, summ)) = c
                        .list_consultation_transcript(&active_session, &doctor_url, &doctor_key, &cid, None)
                        .await
                    {
                        if updated_session.access_token != active_session.access_token {
                            session.set(Some(updated_session.clone()));
                        }
                        active_session = updated_session;
                        transcript_segments.set(segs);
                        transcript_summary.set(summ);
                    }
                    futures_timer::Delay::new(std::time::Duration::from_millis(2000)).await;
                    if active_audio_call
                        .peek()
                        .as_ref()
                        .is_none_or(|c| c.consultation_id != cid || c.id != call_id)
                    {
                        break;
                    }
                }
            });
        }
    });

    let poll_doctor_id = use_memo(move || {
        session().and_then(|active_session| {
            profile()
                .filter(|saved| saved.verification_status == "verified")
                .map(|_| active_session.user.id)
        })
    });

    use_effect(move || {
        let Some(verified_doctor_id) = poll_doctor_id() else {
            let generation = (*doctor_request_poll_generation.peek()).wrapping_add(1);
            doctor_request_poll_generation.set(generation);
            doctor_request_poll_owner.set(None);
            return;
        };
        // Do not advance the generation for a token refresh that keeps the
        // same clinician signed in. The existing polling task owns that user.
        if doctor_request_poll_owner.peek().as_deref() == Some(verified_doctor_id.as_str()) {
            return;
        }
        let generation = (*doctor_request_poll_generation.peek()).wrapping_add(1);
        doctor_request_poll_generation.set(generation);
        doctor_request_poll_owner.set(Some(verified_doctor_id.clone()));
        spawn(async move {
            loop {
                if *doctor_request_poll_generation.peek() != generation
                    || poll_doctor_id.peek().as_deref() != Some(verified_doctor_id.as_str())
                {
                    break;
                }
                let Some(request_client) = client.peek().as_ref().cloned() else {
                    break;
                };
                let Some(active_session) = session.peek().clone() else {
                    break;
                };
                if let Ok((mut latest_session, rows)) = request_client.list_doctor_requests(&active_session).await {
                    if *requests.peek() != rows {
                        requests.set(rows.clone());
                    }
                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                    let current_ringing_cid = active_audio_call
                        .peek()
                        .as_ref()
                        .filter(|c| c.status == "ringing")
                        .map(|c| c.consultation_id.clone());

                    if let Some(ring_cid) = current_ringing_cid {
                        if let Ok((updated_session, call)) = request_client
                            .get_active_audio_call(&latest_session, &doctor_url, &doctor_key, &ring_cid)
                            .await
                        {
                            latest_session = updated_session;
                            if call.is_none() {
                                active_audio_call.set(None);
                                audio_call_status.set("not connected".to_string());
                            } else if let Some(ref c_row) = call {
                                active_audio_call.set(call.clone());
                                if c_row.status == "connected" && matches!(audio_call_status.peek().as_str(), "not connected" | "ringing" | "incoming call" | "connecting") {
                                    audio_call_status.set("call active".to_string());
                                }
                            }
                        }
                    } else if active_audio_call.peek().is_none() {
                        // Scan active in-progress consultations globally so incoming calls appear on ANY tab.
                        let mut candidate_ids: Vec<String> = Vec::new();
                        if let Some(cid) = active_consultation_id.peek().clone() {
                            if rows.iter().any(|r| r.id == cid && r.status == "in_progress") {
                                candidate_ids.push(cid);
                            }
                        }
                        for r in rows.iter().filter(|r| r.status == "in_progress").take(4) {
                            if !candidate_ids.contains(&r.id) {
                                candidate_ids.push(r.id.clone());
                            }
                        }
                        for cid in candidate_ids {
                            if let Ok((updated_session, call)) = request_client
                                .get_active_audio_call(&latest_session, &doctor_url, &doctor_key, &cid)
                                .await
                            {
                                latest_session = updated_session;
                                if let Some(active) = call {
                                    let incoming_from_patient = active.status == "ringing"
                                        && active.initiated_by.as_deref() != Some(verified_doctor_id.as_str());
                                    let is_selected = active_consultation_id.peek().as_deref() == Some(cid.as_str());
                                    if incoming_from_patient || is_selected {
                                        let state = if incoming_from_patient {
                                            if active_consultation_id.peek().is_none() {
                                                active_consultation_id.set(Some(cid.clone()));
                                            }
                                            "incoming call"
                                        } else if active.status == "connected" {
                                            "call active"
                                        } else {
                                            "not connected"
                                        };
                                        active_audio_call.set(Some(active));
                                        audio_call_status.set(state.to_string());
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    if latest_session.access_token != active_session.access_token {
                        session.set(Some(latest_session));
                    }
                }
                futures_timer::Delay::new(std::time::Duration::from_secs(2)).await;
            }
        });
    });

    use_effect(move || {
        let st = audio_call_status();
        if matches!(st.as_str(), "connected" | "connection connected" | "remote audio connected") {
            audio_call_error.set(String::new());
            error.set(String::new());
            let spk = *audio_call_speaker.peek();
            spawn(async move {
                let _ = medlive_location::set_audio_communication_mode_async(true, spk).await;
            });

            // The consultation page can load before the patient accepts the audio call.
            // Refresh the locked context after WebRTC connects so the doctor sees the
            // Health Vault and prior visits without having to press Refresh manually.
            let connected_consultation_id = active_consultation_id.peek().clone();
            if let Some(consultation_id) = connected_consultation_id {
                let already_refreshed = patient_context_refreshed_for_call
                    .peek()
                    .as_deref()
                    == Some(consultation_id.as_str());
                if !already_refreshed {
                    patient_context_refreshed_for_call.set(Some(consultation_id.clone()));
                    patient_context_loading.set(true);
                    patient_context_error.set(None);
                    let context_client = client.read().as_ref().cloned();
                    let context_session = (*session.peek()).clone();
                    spawn(async move {
                        if let (Some(context_client), Some(context_session)) =
                            (context_client, context_session)
                        {
                            match context_client
                                .get_doctor_patient_context(&context_session, &consultation_id)
                                .await
                            {
                                Ok((updated_session, context)) => {
                                    session.set(Some(updated_session));
                                    if let Some(first) = context.previous_consultations.first() {
                                        expanded_prior_visit_id
                                            .set(Some(first.consultation.id.clone()));
                                    }
                                    patient_context.set(Some(context));
                                    patient_context_error.set(None);
                                }
                                Err(err) => {
                                    patient_context_error.set(Some(err.to_string()));
                                }
                            }
                        }
                        patient_context_loading.set(false);
                    });
                }
            }
        } else if matches!(st.as_str(), "ended" | "failed" | "call declined" | "call failed") {
            if active_audio_call.peek().is_some() {
                active_audio_call.set(None);
            }
            // Do not keep patient history visible after the active-call authorization
            // window closes. A later call to the same consultation can refresh it again.
            patient_context.set(None);
            patient_context_refreshed_for_call.set(None);
            patient_context_loading.set(false);
            patient_context_error.set(None);
            patient_vault_file_url.set(None);
            expanded_prior_visit_id.set(None);
            spawn(async move {
                let _ = medlive_location::stop_native_call_ringtone_async().await;
                let _ = medlive_location::set_audio_communication_mode_async(false, false).await;
            });
        }
    });

    use_effect(move || {
        document::eval(doctor_ringtone_unlock_js());
    });

    use_effect(move || {
        let current_doc = session().map(|s| s.user.id);
        let is_verified = current_doc.is_some()
            && profile().as_ref().is_some_and(|p| p.verification_status == "verified");
        let next_offer = if is_verified {
            requests().into_iter().find(|r| r.status == "offered")
        } else {
            None
        };
        let next_call = if is_verified {
            active_audio_call().filter(|c| {
                c.status == "ringing" && c.initiated_by.as_deref() != current_doc.as_deref()
            })
        } else {
            None
        };

        let next_ring: Option<(String, String, String, String, String)> = if let Some(offer) = next_offer {
            let pat = offer.patient_display_name.unwrap_or_else(|| "Medlive patient".to_string());
            let spec = offer.specialty.unwrap_or_else(|| "General consultation".to_string());
            Some((
                format!("offer:{}", offer.id),
                "incoming_offer".to_string(),
                "Incoming Patient Consultation".to_string(),
                format!("{pat} requested {spec}. Tap to accept."),
                offer.id,
            ))
        } else {
            next_call.map(|call| {
                (
                    format!("call:{}", call.id),
                    "incoming_call".to_string(),
                    "Incoming Patient Audio Call".to_string(),
                    "Your patient is calling on the encrypted audio room. Tap to answer.".to_string(),
                    call.consultation_id,
                )
            })
        };

        let next_key = next_ring.as_ref().map(|r| r.0.clone());
        let current_ring = ringing_offer_id.peek().clone();
        if next_key != current_ring {
            ringing_offer_id.set(next_key);
            document::eval(&doctor_ringtone_eval(next_ring.is_some()));
            spawn(async move {
                if let Some((key, push_type, title, body, cid)) = next_ring {
                    let _ = medlive_location::start_native_call_ringtone_async(
                        &key, &push_type, &title, &body, &cid,
                    )
                    .await;
                } else {
                    let _ = medlive_location::stop_native_call_ringtone_async().await;
                }
            });
        }
    });

    use_effect(move || {
        medlive_location::install_back_handler();
        if let Some(c) = client.peek().as_ref().cloned() {
            spawn(async move {
                if !c.is_reachable().await {
                    is_network_offline.set(true);
                }
            });
        }
        spawn(async move {
            let mut eval = document::eval(medlive_design_system::MOBILE_NAVIGATION_AND_PTR_JS);
            while let Ok(event) = eval.recv::<String>().await {
                match event.as_str() {
                    "back" => {
                        if *delete_modal_open.peek() && !*delete_busy.peek() {
                            delete_modal_open.set(false);
                            delete_confirmed.set(false);
                        } else if info_page.peek().is_some() {
                            info_page.set(None);
                        } else if active_consultation_id.peek().is_some() {
                            active_consultation_id.set(None);
                            chat_input.set(String::new());
                        } else if session.peek().is_none() && *is_signup.peek() {
                            is_signup.set(false);
                            error.set(String::new());
                            notice.set(String::new());
                        } else if session.peek().is_some() && profile.peek().is_some() && *selected.peek() != DoctorTab::Overview {
                            selected.set(DoctorTab::Overview);
                        } else {
                            medlive_location::move_task_to_back();
                        }
                    }
                    "refresh" => {
                        let Some(c) = client.read().as_ref().cloned() else {
                            continue;
                        };
                        let Some(mut active_session) = (*session.peek()).clone() else {
                            continue;
                        };
                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                        let active_chat_id = (*active_consultation_id.peek()).clone();
                        let active_tab = *selected.peek();
                        spawn(async move {
                            if let Ok((updated_session, doc_profile)) = c.get_doctor_profile(&active_session).await {
                                active_session = updated_session;
                                profile.set(doc_profile);
                            }
                            if let Ok((updated_session, rows)) = c.list_doctor_requests(&active_session).await {
                                active_session = updated_session;
                                requests.set(rows);
                            }
                            if let Some(consultation_id) = active_chat_id {
                                if let Ok((updated_session, rows)) = c.list_consultation_messages(&active_session, &doctor_url, &doctor_key, &consultation_id).await {
                                    active_session = updated_session;
                                    chat_messages.set(rows);
                                }
                            }
                            if active_tab == DoctorTab::Earnings {
                                if let Ok((updated_session, summary)) = c.get_doctor_wallet_summary(&active_session).await {
                                    active_session = updated_session;
                                    wallet.set(Some(summary));
                                }
                                if let Ok((updated_session, entries)) = c.list_doctor_ledger(&active_session).await {
                                    active_session = updated_session;
                                    ledger.set(entries);
                                }
                                if let Ok((updated_session, rows)) = c.list_doctor_withdrawals(&active_session).await {
                                    active_session = updated_session;
                                    withdrawals.set(rows);
                                }
                            }
                            if let Ok(qas) = c.list_community_qa(20).await {
                                qa_questions.set(qas);
                            }
                            if let Some(cfg) = c.get_app_remote_config(&doctor_url, &doctor_key, "medlive_doctor").await {
                                remote_app_config.set(Some(cfg.clone()));
                                process_doctor_remote_notifications(&cfg, Some(active_session.user.id.as_str()), active_admin_banner).await;
                            }
                            if active_session.access_token != (*session.peek()).as_ref().map(|s| s.access_token.as_str()).unwrap_or("") {
                                session.set(Some(active_session));
                            }
                        });
                    }
                    "net_offline" => {
                        is_network_offline.set(true);
                        offline_status_msg.set(None);
                    }
                    "net_online" => {
                        if let Some(c) = client.peek().as_ref().cloned() {
                            spawn(async move {
                                if c.is_reachable().await {
                                    is_network_offline.set(false);
                                    offline_status_msg.set(None);
                                }
                            });
                        } else {
                            is_network_offline.set(false);
                            offline_status_msg.set(None);
                        }
                    }
                    other if other.starts_with("push:") => {
                        let raw_json = other.strip_prefix("push:").unwrap_or("").to_string();
                        let Some(push) = medlive_location::parse_push_event(&raw_json) else {
                            continue;
                        };
                        let Some(c) = client.read().as_ref().cloned() else {
                            continue;
                        };
                        let Some(mut active_session) = (*session.peek()).clone() else {
                            continue;
                        };
                        let (doctor_url, doctor_key) = doctor_endpoint_config();
                        spawn(async move {
                            if push.notification_type == "fcm_token" && !push.fcm_token.trim().is_empty() {
                                let token = push.fcm_token.trim().to_string();
                                registered_fcm_token.set(Some(token.clone()));
                                if let Ok(updated) = c
                                    .register_push_token(
                                        &active_session,
                                        &doctor_url,
                                        &doctor_key,
                                        &token,
                                        Some("medlive-care-android"),
                                    )
                                    .await
                                {
                                    registered_push_user.set(Some(active_session.user.id.clone()));
                                    session.set(Some(updated));
                                }
                                return;
                            }

                            if push.notification_type == "doctor_verification" {
                                if let Ok((updated, doc_profile)) = c.get_doctor_profile(&active_session).await {
                                    active_session = updated;
                                    profile.set(doc_profile);
                                }
                            }

                            if matches!(
                                push.notification_type.as_str(),
                                "incoming_offer" | "incoming_call" | "call_ended" | "chat_message" | "chat_attachment"
                            ) {
                                if let Ok((updated, rows)) = c.list_doctor_requests(&active_session).await {
                                    active_session = updated;
                                    requests.set(rows);
                                }
                            }

                            let cid = push.consultation_id.trim().to_string();
                            if push.notification_type == "incoming_offer" && push.tapped {
                                selected.set(DoctorTab::Requests);
                            }

                            if !cid.is_empty() {
                                let active_chat = active_consultation_id.peek().clone();
                                if push.notification_type == "incoming_call"
                                    || (push.tapped && matches!(push.notification_type.as_str(), "chat_message" | "chat_attachment"))
                                {
                                    selected.set(DoctorTab::Consultations);
                                    active_consultation_id.set(Some(cid.clone()));
                                }
                                if push.notification_type == "incoming_call" {
                                    if let Ok((updated, call)) = c
                                        .get_active_audio_call(&active_session, &doctor_url, &doctor_key, &cid)
                                        .await
                                    {
                                        active_session = updated;
                                        active_audio_call.set(call);
                                    }
                                } else if push.notification_type == "call_ended" {
                                    active_audio_call.set(None);
                                }
                                if active_chat.as_deref() == Some(cid.as_str())
                                    || (push.tapped && matches!(push.notification_type.as_str(), "chat_message" | "chat_attachment"))
                                {
                                    if let Ok((updated, rows)) = c
                                        .list_consultation_messages(&active_session, &doctor_url, &doctor_key, &cid)
                                        .await
                                    {
                                        active_session = updated;
                                        chat_messages.set(rows);
                                    }
                                }
                            }

                            if push.notification_type == "withdrawal_update" {
                                if push.tapped {
                                    selected.set(DoctorTab::Earnings);
                                }
                                if let Ok((updated, summary)) = c.get_doctor_wallet_summary(&active_session).await {
                                    active_session = updated;
                                    wallet.set(Some(summary));
                                }
                                if let Ok((updated, rows)) = c.list_doctor_withdrawals(&active_session).await {
                                    active_session = updated;
                                    withdrawals.set(rows);
                                }
                            }

                            if matches!(
                                push.notification_type.as_str(),
                                "promotional" | "reminder" | "walk_earn" | "announcement" | "alert" | "emergency_broadcast" | "custom" | "general"
                            ) || push.notification_type.starts_with("custom_")
                            {
                                active_admin_banner.set(Some(medlive_supabase::RecentAdminNotification {
                                    id: format!("doc-push-{}", doctor_now_unix_ms()),
                                    title: push.title.clone(),
                                    body: push.body.clone(),
                                    notification_type: push.notification_type.clone(),
                                    audience: "all_doctors".to_string(),
                                    target_user_id: None,
                                    deep_link: if push.deep_link.is_empty() { None } else { Some(push.deep_link.clone()) },
                                    priority: if push.notification_type == "emergency_broadcast" { "urgent".to_string() } else { "standard".to_string() },
                                    created_at: String::new(),
                                    created_at_ms: doctor_now_unix_ms(),
                                }));
                            }

                            if push.tapped {
                                match push.deep_link.as_str() {
                                    "doctor_requests" => selected.set(DoctorTab::Requests),
                                    "doctor_consultations" => selected.set(DoctorTab::Consultations),
                                    "doctor_earnings" => selected.set(DoctorTab::Earnings),
                                    "doctor_profile" => selected.set(DoctorTab::Profile),
                                    "qa" => qa_desk_open.set(true),
                                    "home" => selected.set(DoctorTab::Overview),
                                    _ => {}
                                }
                            }

                            session.set(Some(active_session));
                        });
                    }
                    _ => {}
                }
            }
        });
    });

    use_effect(move || {
        let Some(active_session) = session() else {
            return;
        };
        if profile().is_none() {
            return;
        }
        let user_id = active_session.user.id.clone();
        if registered_push_user.peek().as_deref() == Some(user_id.as_str()) {
            return;
        }
        let Some(c) = client.read().as_ref().cloned() else {
            return;
        };
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        let project_id = option_env!("MEDLIVE_FIREBASE_PROJECT_ID").unwrap_or("");
        let api_key = option_env!("MEDLIVE_FIREBASE_API_KEY").unwrap_or("");
        let app_id = option_env!("MEDLIVE_DOCTOR_FIREBASE_APP_ID").unwrap_or("");
        let sender_id = option_env!("MEDLIVE_FIREBASE_MESSAGING_SENDER_ID").unwrap_or("");
        spawn(async move {
            if !medlive_location::check_notification_permission_async().await {
                let _ = medlive_location::request_notification_permission_async().await;
            } else if !medlive_location::check_microphone_permission_async().await {
                let _ = medlive_location::request_microphone_permission_async().await;
            }
            if let Ok(Some(fcm_token)) =
                medlive_location::init_fcm_and_get_token_async(project_id, api_key, app_id, sender_id).await
            {
                registered_fcm_token.set(Some(fcm_token.clone()));
                if let Ok(updated) = c
                    .register_push_token(
                        &active_session,
                        &doctor_url,
                        &doctor_key,
                        &fcm_token,
                        Some("medlive-care-android"),
                    )
                    .await
                {
                    registered_push_user.set(Some(user_id.clone()));
                    session.set(Some(updated));
                }
            }
            if let Some(pending_raw) = medlive_location::consume_pending_push_intent() {
                if let Some(push) = medlive_location::parse_push_event(&pending_raw) {
                    if push.notification_type == "incoming_offer" {
                        selected.set(DoctorTab::Requests);
                    } else if !push.consultation_id.trim().is_empty() {
                        selected.set(DoctorTab::Consultations);
                        active_consultation_id.set(Some(push.consultation_id));
                    } else {
                        match push.deep_link.as_str() {
                            "doctor_requests" => selected.set(DoctorTab::Requests),
                            "doctor_consultations" => selected.set(DoctorTab::Consultations),
                            "doctor_earnings" => selected.set(DoctorTab::Earnings),
                            "doctor_profile" => selected.set(DoctorTab::Profile),
                            "qa" => qa_desk_open.set(true),
                            "home" => selected.set(DoctorTab::Overview),
                            _ => if push.notification_type == "withdrawal_update" {
                                selected.set(DoctorTab::Earnings);
                            },
                        }
                    }
                }
            }
        });
    });

    use_effect(move || {
        let is_overview = session().is_some() && profile().is_some() && selected() == DoctorTab::Overview;
        let my_epoch = DOCTOR_BANNER_EPOCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        if !is_overview {
            return;
        }
        document::eval(&medlive_design_system::scroll_carousel_to_js(*doctor_banner_idx.peek(), true));
        spawn(async move {
            loop {
                futures_timer::Delay::new(std::time::Duration::from_millis(3800)).await;
                if DOCTOR_BANNER_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != my_epoch {
                    break;
                }
                if session.peek().is_none() || profile.peek().is_none() || *selected.peek() != DoctorTab::Overview {
                    break;
                }
                let slide_count = remote_app_config
                    .peek()
                    .as_ref()
                    .map(|c| c.live_banners.len())
                    .filter(|&n| n > 0)
                    .unwrap_or(3)
                    .max(1);
                let next = (*doctor_banner_idx.peek() + 1) % slide_count;
                doctor_banner_idx.set(next);
                document::eval(&medlive_design_system::scroll_carousel_to_js(next, false));
            }
        });
    });

    let styles = use_memo(clinical_stylesheet);

    if auth_restoring() {
        return rsx! {
            style { "{styles()}" }
            div { class: "ml-care-app",
                section { class: "ml-splash ml-splash--doctor",
                    div { class: "ml-splash-inner",
                        img { class: "ml-splash-logo", src: asset!("/assets/medlive-doctor-icon.png"), alt: "MedLive Care", decoding: "async" }
                        span { class: "ml-splash-title is-doctor", "MedLive Care" }
                    }
                }
            }
        };
    }

    if client.read().is_none() {
        return rsx! {
            style { "{styles()}" }
            div { class: "ml-care-app",
                div { class: "ml-care-main",
                    h1 { "MedLive Care setup required" }
                    p { "Add MEDLIVE_DOCTOR_SUPABASE_URL and MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY to the workspace .env file, then rebuild." }
                }
            }
        };
    }

    if is_network_offline() {
        return rsx! {
            style { "{styles()}" }
            div { class: "ml-care-app",
                NoInternetScreen {
                    checking: offline_retry_busy(),
                    status_message: offline_status_msg(),
                    show_emergency: false,
                    on_retry: move |_| {
                        if *offline_retry_busy.peek() {
                            return;
                        }
                        let c = client.read().as_ref().cloned();
                        let active_session = (*session.peek()).clone();
                        let active_tab = *selected.peek();
                        let active_chat_id = (*active_consultation_id.peek()).clone();
                        offline_retry_busy.set(true);
                        offline_status_msg.set(None);
                        spawn(async move {
                            let reachable = match c.as_ref() {
                                Some(client_ref) => client_ref.is_reachable().await,
                                None => false,
                            };
                            if reachable {
                                is_network_offline.set(false);
                                offline_status_msg.set(None);
                                if let (Some(c), Some(mut active_session)) = (c, active_session) {
                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                    let initial_token = active_session.access_token.clone();
                                    if let Ok((updated_session, doc_profile)) = c.get_doctor_profile(&active_session).await {
                                        active_session = updated_session;
                                        profile.set(doc_profile);
                                    }
                                    if let Ok((updated_session, rows)) = c.list_doctor_requests(&active_session).await {
                                        active_session = updated_session;
                                        requests.set(rows);
                                    }
                                    if let Some(consultation_id) = active_chat_id {
                                        if let Ok((updated_session, rows)) = c.list_consultation_messages(&active_session, &doctor_url, &doctor_key, &consultation_id).await {
                                            active_session = updated_session;
                                            chat_messages.set(rows);
                                        }
                                    }
                                    if active_tab == DoctorTab::Earnings {
                                        if let Ok((updated_session, summary)) = c.get_doctor_wallet_summary(&active_session).await {
                                            active_session = updated_session;
                                            wallet.set(Some(summary));
                                        }
                                        if let Ok((updated_session, entries)) = c.list_doctor_ledger(&active_session).await {
                                            active_session = updated_session;
                                            ledger.set(entries);
                                        }
                                        if let Ok((updated_session, rows)) = c.list_doctor_withdrawals(&active_session).await {
                                            active_session = updated_session;
                                            withdrawals.set(rows);
                                        }
                                    }
                                    if active_session.access_token != initial_token {
                                        session.set(Some(active_session));
                                    }
                                }
                            } else {
                                offline_status_msg.set(Some("Still offline. Check your Wi-Fi or mobile data and try again.".to_string()));
                            }
                            offline_retry_busy.set(false);
                        });
                    },
                }
            }
        };
    }

    if session().is_none() {
        let doctor_auth_screen_key = if is_signup() { "doctor-auth-signup" } else { "doctor-auth-signin" };
        return rsx! {
            style { "{styles()}" }
            div { class: "ml-care-app",
                if let Some(page_name) = info_page() {
                    main { class: "ml-care-main", key: "{201}",
                        InformationPage {
                            page: page_name,
                            on_back: move |_| { info_page.set(None); },
                        }
                    }
                } else if onboarding_open() {
                    OnboardingCarousel {
                        brand_title: "MedLive Care".to_string(),
                        brand_icon: Some(asset!("/assets/medlive-doctor-icon.png")),
                        slides: vec![
                            OnboardingSlide {
                                title: "Receive instant\npatient calls".to_string(),
                                description: "Toggle Online to connect with verified nearby patients in seconds.".to_string(),
                                hero_image: Some(asset!("/assets/onboard-doctor-1.jpg")),
                            },
                            OnboardingSlide {
                                title: "Full history & live\ncall transcripts".to_string(),
                                description: "Review prior visits, active-call Health Vault files & speech notes.".to_string(),
                                hero_image: Some(asset!("/assets/onboard-doctor-2.jpg")),
                            },
                            OnboardingSlide {
                                title: "Issue prescriptions\n& track payouts".to_string(),
                                description: "Sign verified digital prescriptions and settle earnings cleanly.".to_string(),
                                hero_image: Some(asset!("/assets/onboard-doctor-3.jpg")),
                            },
                        ],
                        doctor_variant: true,
                        on_finish: move |_| {
                            spawn(async move {
                                let persisted = medlive_location::mark_completed_onboarding_async().await;
                                onboarding_open.set(!persisted);
                            });
                        },
                    }
                } else {
                    main { class: "ml-auth-shell",
                        div { class: "ml-auth-main ml-care-auth-main", key: "{doctor_auth_screen_key}",
                            if is_signup() {
                                button {
                                    r#type: "button",
                                    class: "ml-auth-back",
                                    aria_label: "Back to sign in",
                                    onclick: move |_| { is_signup.set(false); error.set(String::new()); notice.set(String::new()); },
                                    SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                                }
                            }
                            div { class: "ml-auth-hero",
                                div { class: "ml-auth-brand is-centered",
                                    img { class: "ml-auth-brand-image", src: asset!("/assets/medlive-doctor-icon.png"), alt: "MedLive Care", decoding: "async" }
                                    span { class: "ml-auth-brand-name", "MedLive Care" }
                                }
                                h1 { class: "ml-auth-title", if is_signup() { "Create your doctor account" } else { "Welcome back, doctor" } }
                                p { class: "ml-auth-subtitle",
                                    if is_signup() {
                                        "Join verified physicians offering instant audio consultations."
                                    } else {
                                        "Sign in to open your consultation desk and patient workspace."
                                    }
                                }
                            }
                            div { class: "ml-auth-card",
                                div { class: "ml-auth-seg",
                                    button {
                                        r#type: "button",
                                        class: if !is_signup() { "ml-auth-seg-btn is-active" } else { "ml-auth-seg-btn" },
                                        onclick: move |_| { is_signup.set(false); error.set(String::new()); notice.set(String::new()); },
                                        "Sign in"
                                    }
                                    button {
                                        r#type: "button",
                                        class: if is_signup() { "ml-auth-seg-btn is-active" } else { "ml-auth-seg-btn" },
                                        onclick: move |_| { is_signup.set(true); error.set(String::new()); notice.set(String::new()); },
                                        "Register"
                                    }
                                }
                                if is_signup() {
                                    div { class: "ml-form-field",
                                        label { class: "ml-field-label", "Full name" }
                                        div { class: "ml-auth-input-wrap",
                                            span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::User, size: 17 } }
                                            input { class: "ml-auth-input-ctrl", value: "{full_name}", placeholder: "Dr. Full name", autocomplete: "name", oninput: move |e| full_name.set(e.value()) }
                                        }
                                    }
                                    div { class: "ml-form-field",
                                        label { class: "ml-field-label", "Phone number" }
                                        div { class: "ml-auth-input-wrap",
                                            span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::PhoneCall, size: 17 } }
                                            input { class: "ml-auth-input-ctrl", r#type: "tel", value: "{phone}", placeholder: "+91 98765 43210", autocomplete: "tel", oninput: move |e| phone.set(e.value()) }
                                        }
                                    }
                                }
                                div { class: "ml-form-field",
                                    label { class: "ml-field-label", "Email address" }
                                    div { class: "ml-auth-input-wrap",
                                        span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::Chat, size: 17 } }
                                        input { class: "ml-auth-input-ctrl", r#type: "email", value: "{email}", placeholder: "doctor@clinic.in", autocomplete: "email", oninput: move |e| email.set(e.value()) }
                                    }
                                }
                                div { class: "ml-form-field",
                                    label { class: "ml-field-label", "Password" }
                                    div { class: "ml-auth-input-wrap",
                                        span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 17 } }
                                        input {
                                            class: "ml-auth-input-ctrl",
                                            r#type: if show_doctor_password() { "text" } else { "password" },
                                            value: "{password}",
                                            placeholder: "Your password",
                                            autocomplete: if is_signup() { "new-password" } else { "current-password" },
                                            oninput: move |e| password.set(e.value()),
                                        }
                                        button {
                                            r#type: "button",
                                            class: "ml-auth-eye-btn",
                                            onclick: move |_| show_doctor_password.set(!show_doctor_password()),
                                            if show_doctor_password() { "Hide" } else { "Show" }
                                        }
                                    }
                                    if is_signup() {
                                        {
                                            let doc_pw_len = password().chars().count();
                                            rsx! {
                                                div { class: "ml-auth-strength-bar",
                                                    span { class: if doc_pw_len >= 12 { "ml-auth-strength-seg is-strong" } else if doc_pw_len >= 8 { "ml-auth-strength-seg is-mid" } else if doc_pw_len > 0 { "ml-auth-strength-seg is-weak" } else { "ml-auth-strength-seg" } }
                                                    span { class: if doc_pw_len >= 12 { "ml-auth-strength-seg is-strong" } else if doc_pw_len >= 8 { "ml-auth-strength-seg is-mid" } else { "ml-auth-strength-seg" } }
                                                    span { class: if doc_pw_len >= 12 { "ml-auth-strength-seg is-strong" } else { "ml-auth-strength-seg" } }
                                                }
                                            }
                                        }
                                    }
                                }
                                if is_signup() {
                                    label { class: "ml-consent-row",
                                        input {
                                            r#type: "checkbox",
                                            checked: consent_accepted(),
                                            onchange: move |event| consent_accepted.set(event.checked()),
                                            aria_label: "Accept MedLive Care Terms of Service and Privacy Policy",
                                        }
                                        span {
                                            "I agree to the "
                                            button {
                                                r#type: "button",
                                                class: "ml-inline-link-btn",
                                                onclick: move |evt: MouseEvent| {
                                                    evt.stop_propagation();
                                                    evt.prevent_default();
                                                    info_page.set(Some("terms".to_string()));
                                                },
                                                "Terms of Service"
                                            }
                                            " and "
                                            button {
                                                r#type: "button",
                                                class: "ml-inline-link-btn",
                                                onclick: move |evt: MouseEvent| {
                                                    evt.stop_propagation();
                                                    evt.prevent_default();
                                                    info_page.set(Some("privacy".to_string()));
                                                },
                                                "Privacy Policy"
                                            }
                                            "."
                                        }
                                    }
                                }
                                if !error().is_empty() { div { class: "ml-alert ml-alert--error", role: "alert", "{error}" } }
                                if !notice().is_empty() { div { class: "ml-alert ml-alert--success", role: "status", "{notice}" } }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: loading(),
                                    onclick: move |_| {
                                        if is_signup() && !consent_accepted() {
                                            error.set("Please accept the Terms of Service and Privacy Policy before creating an account.".to_string());
                                            return;
                                        }
                                        let c = client.read().as_ref().cloned();
                                        let e = email().trim().to_string();
                                        let p = password();
                                        let n = full_name().trim().to_string();
                                        let ph = phone().trim().to_string();
                                        loading.set(true); error.set(String::new()); notice.set(String::new());
                                    spawn(async move {
                                        if let Some(c) = c {
                                            let result = if is_signup() {
                                                c.sign_up(&e, &p, &n).await.map(|outcome| match outcome {
                                                    SignUpOutcome::Session(s) => Some(s),
                                                    SignUpOutcome::EmailConfirmationRequired => None,
                                                })
                                            } else {
                                                c.sign_in(&e, &p).await.map(Some)
                                            };
                                            match result {
                                                Ok(Some(s)) => {
                                                    let (current_session, current_profile) = match c.get_doctor_profile(&s).await {
                                                        Ok(v) => v,
                                                        Err(err) => { error.set(err.to_string()); loading.set(false); return; }
                                                    };
                                                    if let Some(ref saved) = current_profile {
                                                        apply_doctor_profile_fields(
                                                            saved,
                                                            full_name,
                                                            phone,
                                                            bio,
                                                            years_experience,
                                                            registration_number,
                                                            registration_council,
                                                        );
                                                    }
                                                    session.set(Some(current_session.clone()));
                                                    profile.set(current_profile);
                                                    spawn_doctor_secondary_fetches(
                                                        c,
                                                        current_session,
                                                        session,
                                                        qa_questions,
                                                        requests,
                                                        ledger,
                                                        wallet,
                                                        withdrawals,
                                                        credentials,
                                                        service_areas,
                                                        error,
                                                    );
                                                }
                                                Ok(None) => notice.set("Account created. Confirm your email, then sign in to complete professional verification.".to_string()),
                                                Err(err) => error.set(err.to_string()),
                                            }
                                        }
                                        password.set(String::new());
                                        loading.set(false);
                                    });
                                },
                                if loading() { "Please wait…" } else if is_signup() { "Create doctor account" } else { "Sign in" }
                            }
                        }
                        p { class: "ml-auth-switch",
                            if is_signup() { "Already registered? " } else { "New doctor? " }
                            button {
                                class: "ml-inline-button",
                                onclick: move |_| { is_signup.set(!is_signup()); error.set(String::new()); notice.set(String::new()); },
                                if is_signup() { "Sign in" } else { "Create a doctor account" }
                            }
                        }
                        p { class: "ml-auth-footnote", "New accounts remain pending until professional registration and submitted credentials are reviewed by an authorised administrator." }
                    }
                }
                }
            }
        };
    }

    if profile().is_none() {
        return rsx! {
            style { "{styles()}" }
            div { class: "ml-care-app",
                if let Some(page_name) = info_page() {
                    main { class: "ml-care-main", key: "{202}",
                        InformationPage {
                            page: page_name,
                            on_back: move |_| { info_page.set(None); },
                        }
                    }
                } else if onboarding_open() {
                    OnboardingCarousel {
                        brand_title: "MedLive Care".to_string(),
                        brand_icon: Some(asset!("/assets/medlive-doctor-icon.png")),
                        slides: vec![
                            OnboardingSlide {
                                title: "Receive instant\npatient calls".to_string(),
                                description: "Toggle Online to connect with verified nearby patients in seconds.".to_string(),
                                hero_image: Some(asset!("/assets/onboard-doctor-1.jpg")),
                            },
                            OnboardingSlide {
                                title: "Full history & live\ncall transcripts".to_string(),
                                description: "Review prior visits, active-call Health Vault files & speech notes.".to_string(),
                                hero_image: Some(asset!("/assets/onboard-doctor-2.jpg")),
                            },
                            OnboardingSlide {
                                title: "Issue prescriptions\n& track payouts".to_string(),
                                description: "Sign verified digital prescriptions and settle earnings cleanly.".to_string(),
                                hero_image: Some(asset!("/assets/onboard-doctor-3.jpg")),
                            },
                        ],
                        doctor_variant: true,
                        on_finish: move |_| {
                            spawn(async move {
                                let persisted = medlive_location::mark_completed_onboarding_async().await;
                                onboarding_open.set(!persisted);
                            });
                        },
                    }
                } else {
                    header { class: "ml-care-topbar",
                        div { class: "ml-brand",
                            img { class: "ml-brand-logo", src: asset!("/assets/medlive-doctor-icon.png"), alt: "MedLive Care", decoding: "async" }
                            div { class: "ml-brand-stack",
                                span { class: "ml-brand-name", "MedLive Care" }
                                span { class: "ml-brand-sub", "Professional onboarding" }
                            }
                        }
                        button { class: "ml-section-link", onclick: move |_| {
                            let c = client.read().as_ref().cloned(); let s = session();
                            spawn(async move { if let (Some(c), Some(s)) = (c, s) { let _ = c.sign_out(&s).await; } session.set(None); });
                        }, "Sign out" }
                    }
                main { class: "ml-care-main",
                    SectionHeading { title: "Complete your professional profile".to_string(), subtitle: Some("Your account remains pending until an authorised review is complete.".to_string()) }
                    label { "Full name" }
                    input { value: "{full_name}", placeholder: "Dr. Full name", oninput: move |e| full_name.set(e.value()) }
                    label { "Phone number" }
                    input { value: "{phone}", placeholder: "+91...", oninput: move |e| phone.set(e.value()) }
                    label { "Medical registration number" }
                    input { value: "{registration_number}", placeholder: "Registration number", oninput: move |e| registration_number.set(e.value()) }
                    label { "Registration council" }
                    input { value: "{registration_council}", placeholder: "State Medical Council / NMC", oninput: move |e| registration_council.set(e.value()) }
                    label { "Primary speciality" }
                    input { value: "{specialty}", placeholder: "General Medicine", oninput: move |e| specialty.set(e.value()) }
                    p { class: "ml-small ml-muted", "After creating your profile, add a GPS-verified clinic service area from Profile. Text-only areas cannot receive nearby patient matches." }
                    label { "Years of experience" }
                    input { r#type: "number", value: "{years_experience}", oninput: move |e| years_experience.set(e.value()) }
                    label { "Professional biography" }
                    textarea { value: "{bio}", placeholder: "Qualifications, clinical experience and practice focus", oninput: move |e| bio.set(e.value()) }
                    label { "Prescription signature (PNG or JPG, max 2 MB)" }
                    if medlive_location::is_native_file_picker_available() {
                        button {
                            class: "ml-file-trigger",
                            onclick: move |_| {
                                signature_upload_error.set(String::new());
                                signature_upload_notice.set(String::new());
                                prescription_signature_file.set(None);
                                spawn(async move {
                                    match medlive_location::pick_file_async(&["image/png", "image/jpeg"], 2 * 1024 * 1024).await {
                                        Ok(Some(picked)) => {
                                            prescription_signature_file.set(Some(DoctorSignatureUpload {
                                                file_name: picked.name,
                                                mime_type: picked.mime_type,
                                                bytes: picked.bytes,
                                            }));
                                            signature_upload_notice.set("Signature image selected.".to_string());
                                        }
                                        Ok(None) => {}
                                        Err(err) => signature_upload_error.set(err.to_string()),
                                    }
                                });
                            },
                            SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                            span { "Choose PNG or JPG signature" }
                        }
                    } else {
                        label { class: "ml-file-trigger",
                            SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                            span { "Choose PNG or JPG signature" }
                            input {
                                class: "ml-file-input-hidden",
                                r#type: "file",
                                accept: ".png,.jpg,.jpeg,image/png,image/jpeg",
                                onchange: move |event| {
                                    let files = event.files();
                                    signature_upload_error.set(String::new());
                                    signature_upload_notice.set(String::new());
                                    prescription_signature_file.set(None);
                                    if let Some(file) = files.into_iter().next() {
                                        if file.size() == 0 || file.size() > 2 * 1024 * 1024 {
                                            signature_upload_error.set("Choose a PNG or JPG signature image smaller than 2 MB.".to_string());
                                        } else {
                                            let file_name = file.name();
                                            let mime_type = file.content_type().unwrap_or_else(|| match file_name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
                                                "png" => "image/png".to_string(),
                                                "jpg" | "jpeg" => "image/jpeg".to_string(),
                                                _ => "application/octet-stream".to_string(),
                                            });
                                            if !matches!(mime_type.as_str(), "image/png" | "image/jpeg") {
                                                signature_upload_error.set("Only PNG and JPG signature images are accepted.".to_string());
                                            } else {
                                                spawn(async move {
                                                    match file.read_bytes().await {
                                                        Ok(bytes) => {
                                                            prescription_signature_file.set(Some(DoctorSignatureUpload {
                                                                file_name,
                                                                mime_type,
                                                                bytes: bytes.to_vec(),
                                                            }));
                                                            signature_upload_notice.set("Signature image selected.".to_string());
                                                        }
                                                        Err(_) => signature_upload_error.set("The selected signature image could not be read.".to_string()),
                                                    }
                                                });
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if prescription_signature_file().is_some() {
                        p { class: "ml-small ml-muted", "Your signature image is ready to save with your professional profile." }
                    }
                    if !signature_upload_error().is_empty() { div { class: "ml-alert ml-alert--error", role: "alert", "{signature_upload_error}" } }
                    if !signature_upload_notice().is_empty() { div { class: "ml-alert ml-alert--success", role: "status", "{signature_upload_notice}" } }
                    div { class: "ml-info-card",
                        label { class: "ml-consent-row",
                            input {
                                r#type: "checkbox",
                                checked: consent_accepted(),
                                onchange: move |event| consent_accepted.set(event.checked()),
                                aria_label: "Accept MedLive Care Terms of Service and Privacy Policy",
                            }
                            span {
                                "I have read and accept the MedLive Care "
                                button {
                                    r#type: "button",
                                    class: "ml-inline-link-btn",
                                    onclick: move |evt: MouseEvent| {
                                        evt.stop_propagation();
                                        evt.prevent_default();
                                        info_page.set(Some("terms".to_string()));
                                    },
                                    "Terms of Service"
                                }
                                " and "
                                button {
                                    r#type: "button",
                                    class: "ml-inline-link-btn",
                                    onclick: move |evt: MouseEvent| {
                                        evt.stop_propagation();
                                        evt.prevent_default();
                                        info_page.set(Some("privacy".to_string()));
                                    },
                                    "Privacy Policy"
                                }
                                "."
                            }
                        }
                    }
                    if !error().is_empty() { div { class: "ml-alert ml-alert--error", role: "alert", "{error}" } }
                    button {
                        class: "ml-button ml-button--primary ml-button--block",
                        disabled: loading(),
                        onclick: move |_| {
                            document::eval(AUDIO_CTX_UNLOCK_JS);
                            let c = client.read().as_ref().cloned(); let s = session();
                            let input = DoctorProfileInput {
                                full_name: full_name().trim().to_string(),
                                phone: if phone().trim().is_empty() { None } else { Some(phone().trim().to_string()) },
                                bio: if bio().trim().is_empty() { None } else { Some(bio().trim().to_string()) },
                                years_experience: years_experience().parse::<i16>().unwrap_or(0).clamp(0, 70),
                                registration_number: registration_number().trim().to_string(),
                                registration_council: registration_council().trim().to_string(),
                            };
                            let chosen_specialty = specialty().trim().to_string();
                            let accepted_consent = consent_accepted();
                            let selected_signature = prescription_signature_file();
                            loading.set(true); error.set(String::new());
                            spawn(async move {
                                if !accepted_consent {
                                    error.set("Read and accept the Terms and Privacy Policy before continuing.".to_string());
                                } else if input.full_name.len() < 2 || input.registration_number.is_empty() || input.registration_council.is_empty() || chosen_specialty.len() < 2 {
                                    error.set("Enter your name, registration number, registration council and speciality.".to_string());
                                } else if selected_signature.is_none() {
                                    error.set("Upload your prescription signature before submitting your doctor profile.".to_string());
                                } else if let (Some(c), Some(s)) = (c, s) {
                                    let consented_session = match c.record_doctor_initial_consents(&s, TERMS_VERSION, PRIVACY_VERSION).await {
                                        Ok(updated_session) => updated_session,
                                        Err(err) => {
                                            error.set(format!("Your consent could not be recorded. No profile was submitted. {err}"));
                                            loading.set(false);
                                            return;
                                        }
                                    };
                                    session.set(Some(consented_session.clone()));
                                    match c.create_doctor_profile(&consented_session, &input).await {
                                        Ok((created_session, created_profile)) => {
                                            let signature_input = selected_signature.as_ref().expect("signature was validated before profile submission").clone();
                                            match c.upload_doctor_signature(&created_session, &signature_input).await {
                                                Ok((signature_session, signed_profile)) => {
                                                    profile.set(Some(signed_profile));
                                                    prescription_signature_file.set(None);
                                                    session.set(Some(signature_session.clone()));
                                                    let s = match c.add_doctor_specialty(&signature_session, &chosen_specialty).await {
                                                        Ok(s) => s,
                                                        Err(err) => { session.set(Some(signature_session)); error.set(format!("Profile and signature saved, but speciality submission failed: {err}")); loading.set(false); return; }
                                                    };
                                                    session.set(Some(s));
                                                    notice.set("Profile submitted with your prescription signature. Verification is pending. Add a GPS-verified clinic area from Profile to receive nearby matches.".to_string());
                                                }
                                                Err(err) => {
                                                    session.set(Some(created_session));
                                                    profile.set(Some(created_profile));
                                                    error.set(format!("Your profile was saved, but the prescription signature could not be stored. Upload it again from your profile. {err}"));
                                                    loading.set(false);
                                                    return;
                                                }
                                            }
                                        }
                                        Err(err) => error.set(err.to_string()),
                                    }
                                } else {
                                    error.set("Sign in again to submit your professional profile.".to_string());
                                }
                                loading.set(false);
                            });
                        },
                        if loading() { "Submitting…" } else { "Submit for verification" }
                    }
                    p { class: "ml-small ml-muted", "Upload of registration certificates, identity proof, degree documents and administrator review controls are managed in the verification workflow. Do not upload documents over an untrusted public link." }
                }
                }
            }
        };
    }

    let current_profile = profile().unwrap();
    let request_rows = requests();
    let ledger_rows = ledger();
    let prescription_rows = prescriptions();
    let chat_message_rows = chat_messages();
    let withdrawal_rows = withdrawals();
    let credential_rows = credentials();
    let service_area_rows: Vec<_> = service_areas().into_iter().filter(|area| {
        let (Some(latitude), Some(longitude)) = (area.latitude, area.longitude) else {
            return false;
        };
        latitude.is_finite()
            && (-90.0..=90.0).contains(&latitude)
            && longitude.is_finite()
            && (-180.0..=180.0).contains(&longitude)
            && area.radius_km.is_finite()
            && (1.0..=100.0).contains(&area.radius_km)
    }).collect();
    let has_geolocated_service_areas = !service_area_rows.is_empty();
    let is_online = current_profile.is_accepting_requests;
    let pending_count = request_rows.iter().filter(|r| r.status == "pending" || r.status == "offered").count();
    let completed_count = request_rows.iter().filter(|r| r.status == "completed").count();
    let gross_paise: i64 = ledger_rows.iter().map(|e| if e.entry_type == "payout" { -(e.amount_paise as i64).abs() } else { e.amount_paise as i64 }).sum();
    let gross_display = format!("₹{:.2}", gross_paise as f64 / 100.0);
    let wallet_available_display = format!("₹{:.2}", wallet().as_ref().map(|v| v.available_paise).unwrap_or(0) as f64 / 100.0);
    let wallet_pending_display = format!("₹{:.2}", wallet().as_ref().map(|v| v.pending_withdrawal_paise).unwrap_or(0) as f64 / 100.0);
    let wallet_earned_display = format!("₹{:.2}", wallet().as_ref().map(|v| v.earned_paise).unwrap_or(0) as f64 / 100.0);
    let wallet_paid_display = format!("₹{:.2}", wallet().as_ref().map(|v| v.paid_out_paise).unwrap_or(0) as f64 / 100.0);
    let doctor_phone = current_profile.phone.clone().unwrap_or_else(|| "Not added".to_string());
    let doctor_registration = current_profile.registration_number.clone().unwrap_or_else(|| "Pending".to_string());
    let doctor_council = current_profile.registration_council.clone().unwrap_or_else(|| "Pending".to_string());
    let profile_registration_for_update = current_profile.registration_number.clone().unwrap_or_default();
    let profile_council_for_update = current_profile.registration_council.clone().unwrap_or_default();
    let active_request = active_consultation_id().and_then(|id| requests().into_iter().find(|request| request.id == id));
    let active_patient_id = active_request.as_ref().map(|request| request.patient_id.clone()).unwrap_or_default();
    let active_patient_name = active_request.as_ref().and_then(|request| request.patient_display_name.clone()).unwrap_or_else(|| "Patient".to_string());
    let live_offer = request_rows.iter().find(|r| r.status == "offered").cloned();
    let doctor_id_for_offer_action = current_profile.id.clone();

    let incoming_offer_banner = live_offer.map(|offer| {
        let accept_id = offer.id.clone();
        let decline_id = offer.id.clone();
        let patient_label = offer.patient_display_name.clone().unwrap_or_else(|| "Patient".to_string());
        let specialty_label = offer.specialty.clone().unwrap_or_else(|| "General consultation".to_string());
        let offer_kind = if offer.request_type == "emergency" {
            "Urgent consultation".to_string()
        } else {
            "Standard consultation".to_string()
        };
        let symptoms_label = offer.symptoms_summary.clone();
        let doctor_id_copy = doctor_id_for_offer_action.clone();
        rsx! {
            div { class: "ml-call-panel ml-call-panel--ringing", role: "alert",
                div { class: "ml-call-top",
                    span { class: "ml-call-top-label", "Incoming patient call" }
                    span { class: "ml-call-fee-label",
                        if offer.request_type == "emergency" { "Emergency" } else { "₹190" }
                    }
                }
                div { class: "ml-call-hero-row",
                    div { class: "ml-call-icon-orb",
                        SvgIcon { icon: ClinicalIcon::User, size: 24 }
                    }
                    div { style: "min-width:0;flex:1;",
                        h2 { class: "ml-section-title", "{patient_label}" }
                        p { class: "ml-small ml-muted", "{specialty_label} · {offer_kind}" }
                    }
                }
                if let Some(symptoms) = symptoms_label {
                    div { class: "ml-call-meta-chip",
                        SvgIcon { icon: ClinicalIcon::Activity, size: 14 }
                        span { "{symptoms}" }
                    }
                }
                div { class: "ml-call-controls",
                    button {
                        class: "ml-call-control ml-call-control--accept",
                        disabled: request_action_busy() || !is_online || current_profile.verification_status != "verified",
                        onclick: move |_| {
                            document::eval(AUDIO_CTX_UNLOCK_JS);
                            let c = client.read().as_ref().cloned();
                            let active_session = session();
                            let id = accept_id.clone();
                            let doctor_id = doctor_id_copy.clone();
                            spawn(async move {
                                accept_and_answer_offer(
                                    c,
                                    active_session,
                                    id,
                                    doctor_id,
                                    session,
                                    requests,
                                    active_consultation_id,
                                    selected,
                                    request_action_busy,
                                    error,
                                    active_audio_call,
                                    audio_call_loading,
                                    audio_call_status,
                                    audio_call_error,
                                    audio_call_muted,
                                    audio_call_diag,
                                ).await;
                            });
                        },
                        SvgIcon { icon: ClinicalIcon::PhoneCall, size: 16 }
                        span { if request_action_busy() { "Connecting…" } else { "Answer call" } }
                    }
                    button {
                        class: "ml-call-control ml-call-control--soft-danger",
                        disabled: request_action_busy(),
                        onclick: move |_| {
                            document::eval(AUDIO_CTX_UNLOCK_JS);
                            let c = client.read().as_ref().cloned();
                            let active_session = session();
                            let id = decline_id.clone();
                            request_action_busy.set(true);
                            error.set(String::new());
                            document::eval(&doctor_ringtone_eval(false));
                            spawn(async move {
                                if let (Some(c), Some(active_session)) = (c, active_session) {
                                    match c.update_doctor_request_status(&active_session, &id, "declined").await {
                                        Ok(updated_session) => {
                                            if let Ok((next_session, rows)) = c.list_doctor_requests(&updated_session).await {
                                                session.set(Some(next_session));
                                                requests.set(rows);
                                            }
                                        }
                                        Err(err) => error.set(err.to_string()),
                                    }
                                }
                                request_action_busy.set(false);
                            });
                        },
                        SvgIcon { icon: ClinicalIcon::PhoneOff, size: 16 }
                        span { "Decline" }
                    }
                }
            }
        }
    });

    let incoming_audio_call_banner = if incoming_offer_banner.is_none() {
        active_audio_call()
            .filter(|c| c.status == "ringing" && c.initiated_by.as_deref() != Some(current_profile.id.as_str()))
            .map(|call| {
                let answer_cid = call.consultation_id.clone();
                let caller_name = request_rows
                    .iter()
                    .find(|r| r.id == call.consultation_id)
                    .and_then(|r| r.patient_display_name.clone())
                    .unwrap_or_else(|| "Patient".to_string());
                let doctor_id_copy = current_profile.id.clone();
                let decline_call = call.clone();
                rsx! {
                    div { class: "ml-call-panel ml-call-panel--ringing", role: "alert",
                        div { class: "ml-call-top",
                            span { class: "ml-call-top-label", "Incoming audio call" }
                        }
                        div { class: "ml-call-hero-row",
                            div { class: "ml-call-icon-orb",
                                SvgIcon { icon: ClinicalIcon::PhoneCall, size: 24 }
                            }
                            div { style: "min-width:0;flex:1;",
                                h2 { class: "ml-section-title", "{caller_name}" }
                                p { class: "ml-small ml-muted", "Patient is calling you inside your active consultation." }
                            }
                        }
                        div { class: "ml-call-controls",
                            button {
                                class: "ml-call-control ml-call-control--accept",
                                disabled: audio_call_loading(),
                                onclick: move |_| {
                                    document::eval(AUDIO_CTX_UNLOCK_JS);
                                    let c = client.read().as_ref().cloned();
                                    let active_session = session();
                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                    let cid = answer_cid.clone();
                                    let doctor_id = doctor_id_copy.clone();
                                    active_consultation_id.set(Some(cid.clone()));
                                    selected.set(DoctorTab::Consultations);
                                    spawn(async move {
                                        if let (Some(c), Some(s)) = (c, active_session) {
                                            connect_doctor_audio_call(
                                                c,
                                                s,
                                                doctor_url,
                                                doctor_key,
                                                cid,
                                                doctor_id,
                                                session,
                                                active_audio_call,
                                                audio_call_loading,
                                                audio_call_status,
                                                audio_call_error,
                                                audio_call_muted,
                                                audio_call_diag,
                                            ).await;
                                        }
                                    });
                                },
                                SvgIcon { icon: ClinicalIcon::PhoneCall, size: 16 }
                                span { if audio_call_loading() { "Connecting…" } else { "Answer Call" } }
                            }
                            button {
                                class: "ml-call-control ml-call-control--soft-danger",
                                disabled: audio_call_loading(),
                                onclick: move |_| {
                                    let c = client.read().as_ref().cloned();
                                    let active_session = session();
                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                    let call_for_action = decline_call.clone();
                                    audio_call_loading.set(true);
                                    document::eval(&doctor_ringtone_eval(false));
                                    spawn(async move {
                                        let _ = medlive_location::stop_native_call_ringtone_async().await;
                                        if let (Some(c), Some(s)) = (c, active_session) {
                                            let end_sample = capture_silent_live_sample().await;
                                            let _ = c.end_audio_call_with_location(&s, &doctor_url, &doctor_key, &call_for_action, true, end_sample).await;
                                        }
                                        active_audio_call.set(None);
                                        audio_call_status.set("call declined".to_string());
                                        audio_call_loading.set(false);
                                    });
                                },
                                SvgIcon { icon: ClinicalIcon::PhoneOff, size: 16 }
                                span { "Decline" }
                            }
                        }
                    }
                }
            })
    } else {
        None
    };

    let active_cases_count = request_rows.iter().filter(|r| matches!(r.status.as_str(), "accepted" | "in_progress")).count();
    let clinic_locality = detected_locality()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            service_area_rows
                .first()
                .map(|a| format!("{}, {}", a.locality, a.city))
        })
        .unwrap_or_else(|| "Detect location".to_string());
    let filtered_requests: Vec<_> = {
        let q = request_query().trim().to_ascii_lowercase();
        if q.is_empty() {
            request_rows.clone()
        } else {
            request_rows
                .iter()
                .filter(|item| {
                    item.patient_display_name.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q)
                        || item.specialty.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q)
                        || item.symptoms_summary.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q)
                })
                .cloned()
                .collect()
        }
    };
    let doctor_live_slides = {
        let default_slides = vec![
            PeekBannerItem {
                title: if pending_count > 0 {
                    format!("{pending_count} Incoming\nPatient Offer(s)")
                } else if is_online {
                    "Listening for\nNearby Calls".to_string()
                } else {
                    "Go Online to\nReceive Offers".to_string()
                },
                cta_label: if !has_geolocated_service_areas { "Set clinic".to_string() } else { "Open Queue".to_string() },
                footer: if !has_geolocated_service_areas {
                    "Save clinic location in Profile".to_string()
                } else {
                    "Ready for nearby patient requests".to_string()
                },
                tone: PeekBannerTone::Blue,
                is_live: false,
                live_label: None,
                thumb_1: Some(asset!("/assets/doctor-live-desk.jpg")),
                thumb_2: Some(asset!("/assets/doctor-clinical-emr.jpg")),
                icon: ClinicalIcon::Queue,
            },
            PeekBannerItem {
                title: format!("{active_cases_count} Active\nConsultation(s)"),
                cta_label: "Clinical Desk".to_string(),
                footer: format!("{completed_count} completed · Audio & prescriptions"),
                tone: PeekBannerTone::Purple,
                is_live: false,
                live_label: None,
                thumb_1: Some(asset!("/assets/doctor-clinical-emr.jpg")),
                thumb_2: None,
                icon: ClinicalIcon::Stethoscope,
            },
            PeekBannerItem {
                title: format!("{wallet_available_display}\nAvailable Balance"),
                cta_label: "Earnings".to_string(),
                footer: "Credited directly from patient wallet".to_string(),
                tone: PeekBannerTone::Teal,
                is_live: false,
                live_label: None,
                thumb_1: None,
                thumb_2: None,
                icon: ClinicalIcon::Wallet,
            },
        ];
        if let Some(cfg) = remote_app_config() {
            if !cfg.live_banners.is_empty() {
                cfg.live_banners
                    .into_iter()
                    .enumerate()
                    .map(|(i, b)| {
                        let tone = match b.tone.to_ascii_lowercase().as_str() {
                            "purple" => PeekBannerTone::Purple,
                            "teal" => PeekBannerTone::Teal,
                            _ => PeekBannerTone::Blue,
                        };
                        let template = default_slides.get(i % default_slides.len());
                        PeekBannerItem {
                            title: b.title,
                            cta_label: if b.cta_label.trim().is_empty() { "Open".to_string() } else { b.cta_label },
                            footer: b.footer,
                            tone,
                            is_live: b.is_live,
                            live_label: b.live_label,
                            thumb_1: template.and_then(|t| t.thumb_1),
                            thumb_2: template.and_then(|t| t.thumb_2),
                            icon: template.map(|t| t.icon).unwrap_or(ClinicalIcon::Sparkles),
                        }
                    })
                    .collect()
            } else {
                default_slides
            }
        } else {
            default_slides
        }
    };

    let is_verified = current_profile.verification_status == "verified";
    let page = match selected() {
        DoctorTab::Overview => rsx! {
            section { class: "ml-care-main", key: "{210}",
                {
                    let trimmed_q = request_query().trim().to_string();
                    if !trimmed_q.is_empty() {
                        let q_lower = trimmed_q.to_ascii_lowercase();
                        let combined_matches: Vec<DoctorRequest> = if !doctor_search_results().is_empty() {
                            doctor_search_results()
                        } else {
                            filtered_requests.clone()
                        };
                        let matching_rx: Vec<_> = prescriptions()
                            .into_iter()
                            .filter(|p| {
                                p.diagnosis.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q_lower)
                                    || p.instructions.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q_lower)
                            })
                            .take(3)
                            .collect();
                        rsx! {
                            div { class: "ml-search-panel",
                                div { class: "ml-search-panel-head",
                                    span { "Search results for \"{trimmed_q}\"" }
                                    if doctor_search_busy() {
                                        span { "Searching…" }
                                    } else {
                                        button {
                                            class: "ml-section-link",
                                            onclick: move |_| {
                                                request_query.set(String::new());
                                                doctor_search_results.set(Vec::new());
                                            },
                                            "Clear"
                                        }
                                    }
                                }
                                if combined_matches.is_empty() && matching_rx.is_empty() {
                                    p { class: "ml-small ml-muted", "No matching patient requests or prescriptions found." }
                                }
                                for item in combined_matches.into_iter().take(6) {
                                    {
                                        let req_id = item.id.clone();
                                        let name = item.patient_display_name.clone().unwrap_or_else(|| "Patient".to_string());
                                        let spec = item.specialty.clone().unwrap_or_else(|| "Consultation".to_string());
                                        let status = item.status.clone();
                                        let initials: String = name.split_whitespace().take(2).filter_map(|w| w.chars().next()).collect();
                                        rsx! {
                                            button {
                                                key: "{req_id}",
                                                class: "ml-search-result",
                                                onclick: move |_| {
                                                    request_query.set(String::new());
                                                    doctor_search_results.set(Vec::new());
                                                    if matches!(status.as_str(), "accepted" | "in_progress") {
                                                        active_consultation_id.set(Some(req_id.clone()));
                                                        selected.set(DoctorTab::Consultations);
                                                    } else {
                                                        selected.set(DoctorTab::Requests);
                                                    }
                                                },
                                                div { style: "display:flex;align-items:center;gap:10px;min-width:0;flex:1;",
                                                    div { class: "ml-search-doc-avatar", "{initials}" }
                                                    div { style: "min-width:0;",
                                                        strong { class: "ml-small", "{name}" }
                                                        p { class: "ml-small ml-muted", "{spec} · {status}" }
                                                    }
                                                }
                                                SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                                            }
                                        }
                                    }
                                }
                                if "earnings wallet payout".contains(&q_lower) || q_lower.contains("earn") || q_lower.contains("pay") {
                                    button {
                                        class: "ml-search-result",
                                        onclick: move |_| {
                                            request_query.set(String::new());
                                            selected.set(DoctorTab::Earnings);
                                        },
                                        div {
                                            strong { class: "ml-small", "Wallet & Withdrawals" }
                                            p { class: "ml-small ml-muted", "Available balance: {wallet_available_display}" }
                                        }
                                        SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                                    }
                                }
                                if "clinic area location credentials signature".contains(&q_lower) || q_lower.contains("profile") || q_lower.contains("cred") {
                                    button {
                                        class: "ml-search-result",
                                        onclick: move |_| {
                                            request_query.set(String::new());
                                            selected.set(DoctorTab::Profile);
                                        },
                                        div {
                                            strong { class: "ml-small", "Profile, Clinic Area & Credentials" }
                                            p { class: "ml-small ml-muted", "Manage clinic location and verification files" }
                                        }
                                        SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                                    }
                                }
                            }
                        }
                    } else {
                        rsx! {}
                    }
                }
                div { class: "ml-bento-sheet",
                    div { class: "ml-bento-hero-grid",
                        BentoHeroTile {
                            title: "Patient Requests\n& Queue".to_string(),
                            subtitle: Some(if pending_count > 0 { format!("{pending_count} incoming") } else if is_online { "Ready for calls".to_string() } else if is_verified { "Go online in top right".to_string() } else { "Pending verification".to_string() }),
                            image: asset!("/assets/doctor-live-desk.jpg"),
                            is_online: is_online,
                            on_click: move |_| selected.set(DoctorTab::Requests),
                        }
                        BentoHeroTile {
                            title: "Clinical Desk\n& EMR".to_string(),
                            subtitle: Some(format!("{active_cases_count} active")),
                            image: asset!("/assets/doctor-clinical-emr.jpg"),
                            on_click: move |_| selected.set(DoctorTab::Consultations),
                        }
                    }
                    div { class: "ml-bento-sub-grid",
                        BentoSubTile {
                            icon: ClinicalIcon::Queue,
                            label: "Live\nQueue".to_string(),
                            tag: if pending_count > 0 { Some(format!("{pending_count} new")) } else { None },
                            on_click: move |_| selected.set(DoctorTab::Requests),
                        }
                        BentoSubTile {
                            icon: ClinicalIcon::PhoneCall,
                            label: "Active\nCalls".to_string(),
                            on_click: move |_| selected.set(DoctorTab::Consultations),
                        }
                        BentoSubTile {
                            icon: ClinicalIcon::Location,
                            label: "Clinic\nArea".to_string(),
                            on_click: move |_| selected.set(DoctorTab::Profile),
                        }
                        BentoSubTile {
                            icon: ClinicalIcon::Wallet,
                            label: "Wallet\nPayouts".to_string(),
                            highlight_navy: false,
                            tag: Some(wallet_available_display.clone()),
                            on_click: move |_| selected.set(DoctorTab::Earnings),
                        }
                    }
                }
                PeekLiveBannerRail {
                    slides: doctor_live_slides,
                    active_index: doctor_banner_idx(),
                    on_select: move |idx| doctor_banner_idx.set(idx),
                    on_cta: move |idx: usize| {
                        let remote_config: Option<medlive_supabase::AppRemoteConfig> = remote_app_config();
                        let action = remote_config
                            .as_ref()
                            .and_then(|cfg| cfg.live_banners.get(idx))
                            .map(|banner| banner.cta_action.trim().to_ascii_lowercase())
                            .filter(|action| !action.is_empty())
                            .unwrap_or_else(|| match idx {
                                0 => "open_queue".to_string(),
                                1 => "open_consultations".to_string(),
                                _ => "open_earnings".to_string(),
                            });
                        match action.as_str() {
                            "open_queue" => {
                                if !has_geolocated_service_areas {
                                    selected.set(DoctorTab::Profile);
                                } else {
                                    selected.set(DoctorTab::Requests);
                                }
                            }
                            "open_consultations" => selected.set(DoctorTab::Consultations),
                            "open_earnings" => selected.set(DoctorTab::Earnings),
                            _ => match idx {
                                0 => selected.set(if has_geolocated_service_areas { DoctorTab::Requests } else { DoctorTab::Profile }),
                                1 => selected.set(DoctorTab::Consultations),
                                _ => selected.set(DoctorTab::Earnings),
                            },
                        }
                    },
                }
                if !has_geolocated_service_areas {
                    div { class: "ml-alert ml-alert--warning",
                        p { class: "ml-small", strong { "Clinic location missing: " } "Save your clinic address and radius in Profile to receive nearby patient calls." }
                        button { class: "ml-section-link", onclick: move |_| selected.set(DoctorTab::Profile), "Set clinic location →" }
                    }
                }
                if current_profile.verification_status != "verified" {
                    div { class: "ml-note", "Verification status: {current_profile.verification_status}. An administrator must approve your registration before patient requests can be accepted." }
                }
                if !error().is_empty() { div { class: "ml-alert ml-alert--error", "{error}" } }
                if !notice().is_empty() { div { class: "ml-alert ml-alert--success", "{notice}" } }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", "Practice summary" }
                    }
                    div { class: "ml-stat-grid",
                        MetricCard { label: "Open requests".to_string(), value: pending_count.to_string(), helper: None }
                        MetricCard { label: "Completed".to_string(), value: completed_count.to_string(), helper: None }
                        MetricCard { label: "Available wallet".to_string(), value: wallet_available_display.clone(), helper: None }
                        MetricCard { label: "Withdrawal payouts".to_string(), value: withdrawal_rows.len().to_string(), helper: None }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", "Recent requests" }
                        button { class: "ml-section-link", onclick: move |_| selected.set(DoctorTab::Requests), "Explore all >" }
                    }
                    if filtered_requests.is_empty() {
                        button {
                            class: "ml-strip-cta",
                            onclick: move |_| selected.set(DoctorTab::Profile),
                            div { style: "display:flex;align-items:center;gap:10px;",
                                div { class: "ml-strip-icon-bubble",
                                    SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 18 }
                                }
                                div {
                                    strong { class: "ml-small", "Verify clinic area & credentials" }
                                    p { class: "ml-small ml-muted", "Keep your practice area updated for patient consultations" }
                                }
                            }
                            div { class: "ml-strip-arrow",
                                SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                            }
                        }
                    } else {
                        div { class: "ml-feed-rail",
                            {filtered_requests.iter().take(4).map(|item| {
                                let request_title = item.patient_display_name.clone().unwrap_or_else(|| "Patient".to_string());
                                let request_spec = item.specialty.clone().unwrap_or_else(|| "Consultation".to_string());
                                let request_locality = item.patient_locality.clone().unwrap_or_else(|| "Location not provided".to_string());
                                let req_status = item.status.replace('_', " ").to_uppercase();
                                let show_req_pill = item.status != "completed";
                                rsx! {
                                    button {
                                        key: "{item.id}",
                                        class: "ml-feed-card",
                                        onclick: move |_| selected.set(DoctorTab::Requests),
                                        div { class: "ml-request-head",
                                            strong { class: "ml-small", "{request_title}" }
                                            if show_req_pill {
                                                StatusPill { label: req_status, tone: Some("info".to_string()) }
                                            }
                                        }
                                        p { class: "ml-small ml-muted", "{request_spec} · {request_locality}" }
                                        div { class: "ml-divider" }
                                        span { class: "ml-small", style: "color:var(--color-accent);font-weight:700;", "Open in Queue →" }
                                    }
                                }
                            })}
                        }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", "Free Doctor Q&A Desk" }
                        button {
                            class: "ml-section-link",
                            onclick: move |_| qa_desk_open.set(!qa_desk_open()),
                            if qa_desk_open() { "Hide" } else { "Answer patient queries >" }
                        }
                    }
                    if qa_desk_open() {
                        if qa_questions().is_empty() {
                            div { class: "ml-card",
                                p { class: "ml-small ml-muted", "No community questions loaded yet. Open patient questions will appear here for verified doctors to answer." }
                            }
                        } else {
                            div { style: "display:flex;flex-direction:column;gap:10px;",
                                for q_item in qa_questions().into_iter().take(6) {
                                    {
                                        let qid = q_item.id.clone();
                                        let is_replying = qa_reply_target_id().as_deref() == Some(qid.as_str());
                                        let answered = !q_item.answers.is_empty() || q_item.status == "answered";
                                        rsx! {
                                            div { key: "{qid}", class: "ml-card ml-list",
                                                div { class: "ml-qa-card-top",
                                                    span { class: "ml-small ml-muted", "{q_item.author_label} · {q_item.specialty}" }
                                                    if !answered {
                                                        StatusPill {
                                                            label: "Open".to_string(),
                                                            tone: Some("warning".to_string()),
                                                        }
                                                    }
                                                }
                                                p { class: "ml-small", style: "font-weight:700;margin:0;", "{q_item.question}" }
                                                if let Some(first_ans) = q_item.answers.first() {
                                                    p { class: "ml-small ml-muted", style: "margin:0;", "Dr. {first_ans.doctor_name}: {first_ans.answer}" }
                                                }
                                                if is_verified {
                                                    if is_replying {
                                                        textarea {
                                                            value: "{qa_reply_text}",
                                                            placeholder: "Write a clear, helpful clinical answer (min 10 chars)…",
                                                            oninput: move |e| qa_reply_text.set(e.value()),
                                                        }
                                                        div { class: "ml-grid ml-grid--2",
                                                            button {
                                                                class: "ml-button ml-button--secondary",
                                                                disabled: qa_reply_busy(),
                                                                onclick: move |_| {
                                                                    qa_reply_target_id.set(None);
                                                                    qa_reply_text.set(String::new());
                                                                },
                                                                "Cancel"
                                                            }
                                                            button {
                                                                class: "ml-button ml-button--primary",
                                                                disabled: qa_reply_busy() || qa_reply_text().trim().len() < 10,
                                                                onclick: move |_| {
                                                                    let Some(c) = client.read().as_ref().cloned() else { return; };
                                                                    let Some(active_s) = session() else { return; };
                                                                    let target_q = qid.clone();
                                                                    let body = qa_reply_text();
                                                                    qa_reply_busy.set(true);
                                                                    error.set(String::new());
                                                                    notice.set(String::new());
                                                                    spawn(async move {
                                                                        match c.answer_community_question(&active_s, &target_q, &body).await {
                                                                            Ok((updated_s, _ans)) => {
                                                                                session.set(Some(updated_s));
                                                                                if let Ok(refreshed) = c.list_community_qa(20).await {
                                                                                    qa_questions.set(refreshed);
                                                                                }
                                                                                qa_reply_target_id.set(None);
                                                                                qa_reply_text.set(String::new());
                                                                                notice.set("Published your Q&A reply.".to_string());
                                                                            }
                                                                            Err(err) => error.set(err.to_string()),
                                                                        }
                                                                        qa_reply_busy.set(false);
                                                                    });
                                                                },
                                                                if qa_reply_busy() { "Publishing…" } else { "Publish answer" }
                                                            }
                                                        }
                                                    } else {
                                                        button {
                                                            class: "ml-section-link",
                                                            onclick: move |_| {
                                                                qa_reply_target_id.set(Some(qid.clone()));
                                                                qa_reply_text.set(String::new());
                                                            },
                                                            if answered { "Add another medical note" } else { "Answer question →" }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        button {
                            class: "ml-qa-strip",
                            onclick: move |_| qa_desk_open.set(true),
                            div { style: "display:flex;align-items:center;gap:10px;min-width:0;",
                                div { class: "ml-strip-icon-bubble",
                                    SvgIcon { icon: ClinicalIcon::Users, size: 18 }
                                }
                                div {
                                    div { style: "display:flex;align-items:center;gap:6px;",
                                        strong { class: "ml-small", "Patient Q&A Community" }
                                        StatusPill { label: format!("{} queries", qa_questions().len()), tone: Some("info".to_string()) }
                                    }
                                    p { class: "ml-small ml-muted", "Answer open patient health questions" }
                                }
                            }
                            div { class: "ml-qa-arrow-btn",
                                SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                            }
                        }
                    }
                }
                ClinicalWordmarkFooter {
                    wordmark: "MedLiveCare".to_string(),
                }
            }
        },
        DoctorTab::Requests => rsx! {
            section { class: "ml-care-main is-subtab", key: "{211}",
                SectionHeading { title: "Consultation requests".to_string(), subtitle: None }
                if !notice().is_empty() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{notice}" }
                }
                if !error().is_empty() {
                    div { class: "ml-alert ml-alert--error", role: "alert", "{error}" }
                }
                {
                    let mut sorted_reqs = filtered_requests.clone();
                    sorted_reqs.sort_by(|a, b| {
                        let rank = |s: &str| match s {
                            "offered" => 0,
                            "in_progress" => 1,
                            "accepted" => 2,
                            "pending" => 3,
                            "completed" => 4,
                            _ => 5,
                        };
                        rank(&a.status).cmp(&rank(&b.status)).then_with(|| b.created_at.cmp(&a.created_at))
                    });
                    let live_reqs: Vec<_> = sorted_reqs
                        .iter()
                        .filter(|r| matches!(r.status.as_str(), "offered" | "in_progress" | "accepted" | "pending"))
                        .cloned()
                        .collect();
                    let completed_reqs: Vec<_> = sorted_reqs
                        .iter()
                        .filter(|r| r.status == "completed")
                        .cloned()
                        .collect();
                    let closed_reqs: Vec<_> = sorted_reqs
                        .iter()
                        .filter(|r| matches!(r.status.as_str(), "declined" | "cancelled" | "expired"))
                        .cloned()
                        .collect();
                    let total_cnt = sorted_reqs.len();
                    let live_cnt = live_reqs.len();
                    let completed_cnt = completed_reqs.len();
                    let closed_cnt = closed_reqs.len();
                    let rf = requests_filter();
                    let show_live = rf == "all" || rf == "live";
                    let history_reqs: Vec<_> = match rf.as_str() {
                        "completed" => completed_reqs.clone(),
                        "closed" => closed_reqs.clone(),
                        "live" => Vec::new(),
                        _ => sorted_reqs
                            .iter()
                            .filter(|r| !matches!(r.status.as_str(), "offered" | "in_progress" | "accepted" | "pending"))
                            .cloned()
                            .collect(),
                    };
                    let visible_empty = (rf == "live" && live_reqs.is_empty())
                        || (rf == "completed" && completed_reqs.is_empty())
                        || (rf == "closed" && closed_reqs.is_empty())
                        || (rf == "all" && sorted_reqs.is_empty());
                    rsx! {
                        if !sorted_reqs.is_empty() {
                            div { class: "ml-hallmark-trays",
                                div { class: "ml-hallmark-tray is-tint-indigo",
                                    span { class: "ml-hallmark-tray-code", "01 · QUEUE" }
                                    span { class: "ml-hallmark-tray-val", "{live_cnt}" }
                                }
                                div { class: "ml-hallmark-tray is-tint-cyan",
                                    span { class: "ml-hallmark-tray-code", "02 · COMPLETED" }
                                    span { class: "ml-hallmark-tray-val", "{completed_cnt}" }
                                }
                                div { class: "ml-hallmark-tray",
                                    span { class: "ml-hallmark-tray-code", "03 · CLOSED" }
                                    span { class: "ml-hallmark-tray-val", "{closed_cnt}" }
                                }
                            }
                            div { class: "ml-filter-bar",
                                button {
                                    class: if rf == "all" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                    onclick: move |_| requests_filter.set("all".to_string()),
                                    "All ({total_cnt})"
                                }
                                button {
                                    class: if rf == "live" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                    onclick: move |_| requests_filter.set("live".to_string()),
                                    "Needs action ({live_cnt})"
                                }
                                button {
                                    class: if rf == "completed" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                    onclick: move |_| requests_filter.set("completed".to_string()),
                                    "Completed ({completed_cnt})"
                                }
                                if closed_cnt > 0 {
                                    button {
                                        class: if rf == "closed" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                        onclick: move |_| requests_filter.set("closed".to_string()),
                                        "Closed ({closed_cnt})"
                                    }
                                }
                            }
                        }
                        if show_live && !live_reqs.is_empty() {
                            div { class: "ml-care-group-head",
                                h3 { class: "ml-care-group-title", "Live consultation slips" }
                                span { class: "ml-care-group-count", "{live_cnt} pending" }
                            }
                            {live_reqs.into_iter().map(|item| {
                                let accept_request_id = item.id.clone();
                                let decline_request_id = item.id.clone();
                                let open_consultation_id = item.id.clone();
                                let accept_doctor_id = current_profile.id.clone();
                                let specialty_label = item.specialty.clone().unwrap_or_else(|| "General consultation".to_string());
                                let patient_name = item.patient_display_name.clone().unwrap_or_else(|| "Patient".to_string());
                                let patient_locality = item.patient_locality.clone().unwrap_or_else(|| "Nearby".to_string());
                                let is_offered = item.status == "offered";
                                let (status_label, _) = doctor_status_presentation(&item.status);
                                let fee_label = format_doctor_fee(item.doctor_entitlement_paise, false);
                                let time_label = format_request_timestamp(&item);
                                rsx! {
                                    div { key: "{item.id}", class: "ml-hallmark-slip",
                                        div { class: "ml-hallmark-slip-head",
                                            span { class: "ml-hallmark-slip-tag", "{status_label}" }
                                            if !fee_label.is_empty() {
                                                span { class: "ml-hallmark-stamp", "{fee_label}" }
                                            }
                                        }
                                        div { class: "ml-care-row-body",
                                            div { class: "ml-hallmark-row-name", style: "font-size:16px;", "{patient_name}" }
                                            div { class: "ml-hallmark-slip-meta",
                                                span { "{specialty_label}" }
                                                span { "{patient_locality}" }
                                                if !time_label.is_empty() {
                                                    span { "{time_label}" }
                                                }
                                            }
                                        }
                                        if let Some(summary) = item.symptoms_summary.clone().filter(|s| !s.trim().is_empty()) {
                                            div { class: "ml-care-symptoms-chip", "{summary}" }
                                        }
                                        if is_offered {
                                            if let Some(deadline) = item.offer_expires_at.as_deref() {
                                                p { class: "ml-small ml-muted", style: "margin:0;",
                                                    {format!("Respond before {} (Attempt {})", medlive_design_system::format_short_datetime(deadline), item.offer_attempt_count)}
                                                }
                                            }
                                            div { class: "ml-request-actions",
                                                button {
                                                    class: "ml-button ml-button--primary",
                                                    style: "flex:1;",
                                                    disabled: request_action_busy() || !is_online || current_profile.verification_status != "verified",
                                                    onclick: move |_| {
                                                        document::eval(AUDIO_CTX_UNLOCK_JS);
                                                        let c = client.read().as_ref().cloned();
                                                        let active_session = session();
                                                        let id = accept_request_id.clone();
                                                        let doctor_id = accept_doctor_id.clone();
                                                        spawn(async move {
                                                            accept_and_answer_offer(
                                                                c,
                                                                active_session,
                                                                id,
                                                                doctor_id,
                                                                session,
                                                                requests,
                                                                active_consultation_id,
                                                                selected,
                                                                request_action_busy,
                                                                error,
                                                                active_audio_call,
                                                                audio_call_loading,
                                                                audio_call_status,
                                                                audio_call_error,
                                                                audio_call_muted,
                                                                audio_call_diag,
                                                            ).await;
                                                        });
                                                    },
                                                    if request_action_busy() { "Connecting…" } else { "Accept & answer call" }
                                                }
                                                button {
                                                    class: "ml-button ml-button--secondary",
                                                    disabled: request_action_busy(),
                                                    onclick: move |_| {
                                                        let c = client.read().as_ref().cloned();
                                                        let active_session = session();
                                                        let id = decline_request_id.clone();
                                                        request_action_busy.set(true);
                                                        error.set(String::new());
                                                        document::eval(&doctor_ringtone_eval(false));
                                                        spawn(async move {
                                                            if let (Some(c), Some(active_session)) = (c, active_session) {
                                                                match c.update_doctor_request_status(&active_session, &id, "declined").await {
                                                                    Ok(updated_session) => {
                                                                        session.set(Some(updated_session.clone()));
                                                                        match c.list_doctor_requests(&updated_session).await {
                                                                            Ok((next_session, rows)) => {
                                                                                session.set(Some(next_session));
                                                                                requests.set(rows);
                                                                            }
                                                                            Err(err) => error.set(format!("Offer declined, but queue refresh failed: {err}")),
                                                                        }
                                                                    }
                                                                    Err(err) => error.set(err.to_string()),
                                                                }
                                                            } else {
                                                                error.set("Sign in again before declining this request.".to_string());
                                                            }
                                                            request_action_busy.set(false);
                                                        });
                                                    },
                                                    if request_action_busy() { "Declining…" } else { "Decline" }
                                                }
                                            }
                                        } else if matches!(item.status.as_str(), "accepted" | "in_progress") {
                                            button {
                                                class: "ml-button ml-button--primary ml-button--block",
                                                onclick: move |_| {
                                                    active_consultation_id.set(Some(open_consultation_id.clone()));
                                                    selected.set(DoctorTab::Consultations);
                                                    document::eval("window.scrollTo({top:0,behavior:'smooth'});");
                                                },
                                                "Open consultation workspace"
                                            }
                                        }
                                    }
                                }
                            })}
                        }
                        if !history_reqs.is_empty() {
                            div { class: "ml-care-group-head",
                                h3 { class: "ml-care-group-title",
                                    if rf == "completed" { "Consultation register" }
                                    else if rf == "closed" { "Closed requests" }
                                    else { "Consultation register" }
                                }
                                span { class: "ml-care-group-count", {format!("{} entries", history_reqs.len())} }
                            }
                            div { class: "ml-hallmark-register",
                                {history_reqs.into_iter().enumerate().map(|(row_idx, item)| {
                                    let open_id = item.id.clone();
                                    let is_completed = item.status == "completed";
                                    let row_num = format!("{:02}", row_idx + 1);
                                    let patient_name = item.patient_display_name.clone().unwrap_or_else(|| "Patient".to_string());
                                    let specialty_label = item.specialty.clone().unwrap_or_else(|| "General consultation".to_string());
                                    let locality_label = item.patient_locality.clone().unwrap_or_else(|| "Nearby".to_string());
                                    let (status_label, _) = doctor_status_presentation(&item.status);
                                    let fee_label = format_doctor_fee(item.doctor_entitlement_paise, false);
                                    let time_label = format_request_timestamp(&item);
                                    let fee_cls = if is_completed { "ml-hallmark-fee" } else { "ml-hallmark-fee is-muted" };
                                    if is_completed {
                                        rsx! {
                                            button {
                                                key: "{item.id}",
                                                r#type: "button",
                                                class: "ml-hallmark-row",
                                                onclick: move |_| {
                                                    active_consultation_id.set(Some(open_id.clone()));
                                                    selected.set(DoctorTab::Consultations);
                                                    document::eval("window.scrollTo({top:0,behavior:'smooth'});");
                                                },
                                                span { class: "ml-hallmark-idx", "{row_num}" }
                                                div { class: "ml-hallmark-row-body",
                                                    div { class: "ml-hallmark-row-top",
                                                        span { class: "ml-hallmark-row-name", "{patient_name}" }
                                                    }
                                                    div { class: "ml-hallmark-row-sub", "{specialty_label} · {locality_label}" }
                                                    if !time_label.is_empty() {
                                                        div { class: "ml-hallmark-row-meta", "{time_label}" }
                                                    }
                                                }
                                                div { class: "ml-hallmark-row-end",
                                                    if !fee_label.is_empty() {
                                                        span { class: "{fee_cls}", "{fee_label}" }
                                                    }
                                                    span { class: "ml-care-row-chev", SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 } }
                                                }
                                            }
                                        }
                                    } else {
                                        rsx! {
                                            div { key: "{item.id}", class: "ml-hallmark-row",
                                                span { class: "ml-hallmark-idx", "{row_num}" }
                                                div { class: "ml-hallmark-row-body",
                                                    div { class: "ml-hallmark-row-top",
                                                        span { class: "ml-hallmark-row-name", "{patient_name}" }
                                                    }
                                                    div { class: "ml-hallmark-row-sub", "{specialty_label} · {locality_label}" }
                                                    div { class: "ml-hallmark-row-meta",
                                                        if time_label.is_empty() { "{status_label}" } else { "{status_label} · {time_label}" }
                                                    }
                                                }
                                                if !fee_label.is_empty() {
                                                    div { class: "ml-hallmark-row-end",
                                                        span { class: "{fee_cls}", "{fee_label}" }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                })}
                            }
                        }
                        if visible_empty {
                            div { class: "ml-care-empty",
                                div { class: "ml-care-empty-icon", SvgIcon { icon: ClinicalIcon::PhoneCall, size: 22 } }
                                h3 { class: "ml-care-empty-title",
                                    if rf == "live" { "No pending consultation offers" }
                                    else if rf == "completed" { "No completed requests yet" }
                                    else if rf == "closed" { "No declined or expired requests" }
                                    else { "No assigned requests yet" }
                                }
                                p { class: "ml-care-empty-sub",
                                    if rf == "live" { "Stay online to receive live patient consultation requests right here." }
                                    else { "New patient consultation requests will appear here once assigned." }
                                }
                            }
                        }
                    }
                }
            }
        },
        DoctorTab::Consultations => rsx! {
            section { class: "ml-care-main is-subtab", key: "{212}",
                SectionHeading { title: "Clinical workspace".to_string(), subtitle: None }
                {active_request.clone().map(|request| {
                    let note_consultation_id = request.id.clone();
                    let completion_consultation_id = request.id.clone();
                    let completion_patient_name = active_patient_name.clone();
                    let completion_entitlement_paise = request.doctor_entitlement_paise;
                    let completion_payment_status = request.payment_status.clone();
                    let prescription_consultation_id = request.id.clone();
                    let chat_consultation_id = request.id.clone();
                    let chat_id_for_attachment = chat_consultation_id.clone();
                    let chat_id_for_text = chat_consultation_id.clone();
                    let start_call_consultation_id = request.id.clone();
                    let start_call_doctor_id = current_profile.id.clone();
                    let patient_initial = active_patient_name
                        .chars()
                        .next()
                        .map(|ch| ch.to_ascii_uppercase().to_string())
                        .unwrap_or_else(|| "P".to_string());
                    let req_specialty = request.specialty.clone().unwrap_or_else(|| "Consultation".to_string());
                    let is_completed_record = request.status == "completed";
                    let parsed_medicines: Vec<(usize, String, String, String, String)> =
                        parse_medicine_drafts(&prescription_medicines())
                            .into_iter()
                            .enumerate()
                            .map(|(idx, entry)| (
                                idx,
                                entry.name,
                                entry.dose,
                                entry.frequency,
                                entry.duration,
                            ))
                            .collect();
                    let active_emr_tab = emr_tab();
                    rsx! {
                    div { class: "ml-hallmark-emr-bar",
                        div { style: "min-width:0;flex:1;display:grid;gap:2px;",
                            span { class: "ml-hallmark-tray-code",
                                if is_completed_record { "CONSULTATION RECORD" } else { "ACTIVE CONSULTATION" }
                            }
                            h2 { class: "ml-section-title", style: "margin:0;", "{active_patient_name}" }
                            p { class: "ml-small ml-muted", style: "margin:0;", "{req_specialty}" }
                        }
                        button {
                            r#type: "button",
                            class: "ml-auth-back",
                            aria_label: "Back to consultations",
                            onclick: move |_| {
                                active_consultation_id.set(None);
                                detail_pdf_url.set(None);
                            },
                            SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                        }
                    }
                    if !is_completed_record {
                        div { class: "ml-segmented",
                            button {
                                class: if active_emr_tab == "call" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                onclick: move |_| emr_tab.set("call".to_string()),
                                "Call & Chat"
                            }
                            button {
                                class: if active_emr_tab == "history" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                onclick: move |_| emr_tab.set("history".to_string()),
                                "History & Vault"
                            }
                            button {
                                class: if active_emr_tab == "soap" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                onclick: move |_| emr_tab.set("soap".to_string()),
                                "Notes"
                            }
                            button {
                                class: if active_emr_tab == "rx" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                onclick: move |_| emr_tab.set("rx".to_string()),
                                "Prescription"
                            }
                        }
                    } else {
                        div { class: "ml-hallmark-slip",
                            div { class: "ml-hallmark-slip-head",
                                span { class: "ml-hallmark-slip-tag",
                                    {format_request_timestamp(&request)}
                                }
                                span { class: "ml-hallmark-stamp",
                                    {format_doctor_fee(request.doctor_entitlement_paise, false)}
                                }
                            }
                            if let Some(sym) = request.symptoms_summary.as_ref().filter(|s| !s.trim().is_empty()) {
                                div { class: "ml-care-symptoms-chip", "{sym}" }
                            }
                            div { class: "ml-hallmark-slip-meta",
                                span { "{req_specialty}" }
                                span { {format!("{} consultation", request.request_type)} }
                                if let Some(loc) = request.patient_locality.as_ref().filter(|s| !s.trim().is_empty()) {
                                    span { "{loc}" }
                                }
                            }
                        }
                    }
                    if is_completed_record || active_emr_tab == "call" {
                        if request.status == "in_progress" {
                            button {
                                class: "ml-button ml-button--primary ml-button--block",
                                disabled: audio_call_loading() || !matches!(audio_call_status().as_str(), "not connected" | "incoming call" | "ended" | "failed" | "call declined"),
                                onclick: move |_| {
                                    document::eval(AUDIO_CTX_UNLOCK_JS);
                                    let c = client.read().as_ref().cloned();
                                    let active_session = session();
                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                    let consultation_id = start_call_consultation_id.clone();
                                    let doctor_id = start_call_doctor_id.clone();
                                    spawn(async move {
                                        if let (Some(c), Some(active_session)) = (c, active_session) {
                                            connect_doctor_audio_call(
                                                c,
                                                active_session,
                                                doctor_url,
                                                doctor_key,
                                                consultation_id,
                                                doctor_id,
                                                session,
                                                active_audio_call,
                                                audio_call_loading,
                                                audio_call_status,
                                                audio_call_error,
                                                audio_call_muted,
                                                audio_call_diag,
                                            ).await;
                                        } else {
                                            audio_call_error.set("Sign in again to start an audio call.".to_string());
                                        }
                                    });
                                },
                                SvgIcon { icon: ClinicalIcon::PhoneCall, size: 17 }
                                span {
                                    if audio_call_loading() {
                                        "Connecting audio…"
                                    } else if audio_call_status() == "incoming call" || active_audio_call().as_ref().is_some_and(|call| call.status == "ringing" && call.initiated_by.as_deref() != Some(current_profile.id.as_str())) {
                                        "Answer incoming audio call"
                                    } else if active_audio_call().as_ref().is_some_and(|call| call.status == "connected") {
                                        "Join audio call"
                                    } else {
                                        "Start audio call"
                                    }
                                }
                            }
                        }
                        if let Some(call) = active_audio_call() {
                            {
                                let doc_call_status = human_doctor_call_status(&audio_call_status());
                                let is_ringing_in = call.status == "ringing"
                                    && call.initiated_by.as_deref() != Some(current_profile.id.as_str())
                                    && matches!(audio_call_status().as_str(), "not connected" | "incoming call");
                                let is_live_audio = matches!(audio_call_status().as_str(), "connected" | "connection connected" | "remote audio connected");
                                let is_controls_ready = !is_ringing_in && !matches!(audio_call_status().as_str(), "not connected" | "incoming call" | "ended" | "failed" | "call declined");
                                rsx! {
                                    div { class: "ml-call-stage",
                                        div { class: "ml-call-stage-top",
                                            span { "Encrypted Voice" }
                                            span { "{doc_call_status}" }
                                        }
                                        div { class: "ml-call-avatar-halo", "{patient_initial}" }
                                        div { style: "display:grid;gap:4px;justify-items:center;",
                                            h3 { class: "ml-call-stage-title", "{active_patient_name}" }
                                            if is_live_audio {
                                                div { class: "ml-call-wave",
                                                    span {} span {} span {} span {} span {}
                                                }
                                            } else {
                                                p { class: "ml-call-stage-sub", "{doc_call_status}" }
                                            }
                                        }
                                        if is_ringing_in {
                                            div { class: "ml-request-actions", style: "width:100%;",
                                                button {
                                                    class: "ml-call-control ml-call-control--soft-danger",
                                                    style: "width:100%;",
                                                    onclick: move |_| {
                                                        let c = client.read().as_ref().cloned();
                                                        let call_for_action = call.clone();
                                                        let active_session = session();
                                                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                                        audio_call_loading.set(true);
                                                        spawn(async move {
                                                            if let (Some(c), Some(s)) = (c, active_session) {
                                                                let end_sample = capture_silent_live_sample().await;
                                                                match c.end_audio_call_with_location(&s, &doctor_url, &doctor_key, &call_for_action, true, end_sample).await {
                                                                    Ok((updated_session, _ended)) => {
                                                                        session.set(Some(updated_session));
                                                                        active_audio_call.set(None);
                                                                        audio_call_status.set("call declined".to_string());
                                                                    }
                                                                    Err(err) => audio_call_error.set(err.to_string()),
                                                                }
                                                            }
                                                            audio_call_loading.set(false);
                                                        });
                                                    },
                                                    SvgIcon { icon: ClinicalIcon::PhoneOff, size: 16 }
                                                    span { "Decline call" }
                                                }
                                            }
                                        } else if is_controls_ready {
                                            div { class: "ml-call-deck",
                                                button {
                                                    class: if audio_call_muted() { "ml-call-deck-btn is-active" } else { "ml-call-deck-btn" },
                                                    onclick: move |_| {
                                                        let next = !audio_call_muted();
                                                        document::eval(&format!("window.medliveAudio?.mute({});", if next { "true" } else { "false" }));
                                                        audio_call_muted.set(next);
                                                    },
                                                    div { class: "ml-call-deck-orb",
                                                        SvgIcon { icon: if audio_call_muted() { ClinicalIcon::MicOff } else { ClinicalIcon::Mic }, size: 20 }
                                                    }
                                                    span { if audio_call_muted() { "Unmute" } else { "Mute" } }
                                                }
                                                button {
                                                    class: if audio_call_speaker() { "ml-call-deck-btn is-active" } else { "ml-call-deck-btn" },
                                                    onclick: move |_| {
                                                        let next = !audio_call_speaker();
                                                        document::eval(&format!("window.medliveAudio?.speaker({});", if next { "true" } else { "false" }));
                                                        audio_call_speaker.set(next);
                                                        spawn(async move {
                                                            let _ = medlive_location::set_audio_communication_mode_async(true, next).await;
                                                        });
                                                    },
                                                    div { class: "ml-call-deck-orb",
                                                        SvgIcon { icon: ClinicalIcon::PhoneCall, size: 20 }
                                                    }
                                                    span { if audio_call_speaker() { "Speaker" } else { "Earpiece" } }
                                                }
                                                button {
                                                    class: "ml-call-deck-btn is-hangup",
                                                    onclick: move |_| {
                                                        document::eval("window.medliveAudio?.hangup();");
                                                        active_audio_call.set(None);
                                                        audio_call_status.set("ended".to_string());
                                                        audio_call_muted.set(false);
                                                        audio_call_speaker.set(true);
                                                    },
                                                    div { class: "ml-call-deck-orb",
                                                        SvgIcon { icon: ClinicalIcon::PhoneOff, size: 20 }
                                                    }
                                                    span { "End call" }
                                                }
                                            }
                                        }
                                        if !audio_call_error().is_empty() {
                                            div { class: "ml-alert ml-alert--warning", style: "width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:left;",
                                                span { "{audio_call_error()}" }
                                                button {
                                                    r#type: "button",
                                                    class: "ml-icon-chip",
                                                    aria_label: "Dismiss call alert",
                                                    onclick: move |_| audio_call_error.set(String::new()),
                                                    "×"
                                                }
                                            }
                                        }
                                        if !is_completed_record {
                                            button {
                                                r#type: "button",
                                                class: "ml-button ml-button--secondary",
                                                style: "width:100%;margin-top:4px;min-height:38px;font-size:12.5px;",
                                                onclick: move |_| emr_tab.set("history".to_string()),
                                                SvgIcon { icon: ClinicalIcon::Records, size: 15 }
                                                span { "Patient History & Live-Call Health Vault" }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        {
                            let tx_cid = request.id.clone();
                            let tx_is_live = active_audio_call()
                                .as_ref()
                                .is_some_and(|c| c.consultation_id == tx_cid);
                            let tx_turns = to_transcript_turns(&transcript_segments());
                            let tx_summary = to_transcript_summary_view(transcript_summary().as_ref());
                            let can_summarize = !tx_turns.is_empty();
                            rsx! {
                                LiveAudioTranscriberCard {
                                    turns: tx_turns,
                                    summary: tx_summary,
                                    language_mode: transcript_language(),
                                    is_live: tx_is_live,
                                    is_paused: transcript_paused(),
                                    summarizing: transcript_summarizing(),
                                    show_language_controls: tx_is_live,
                                    can_summarize: can_summarize,
                                    status_note: if tx_is_live { audio_call_diag() } else { String::new() },
                                    on_select_language: move |code: String| {
                                        document::eval(&format!("window.medliveAudio?.setTranscriptLanguage('{code}');"));
                                        transcript_language.set(code);
                                    },
                                    on_toggle_pause: move |_| {
                                        let next_paused = !transcript_paused();
                                        document::eval(&format!(
                                            "window.medliveAudio?.setTranscriptEnabled({});",
                                            if next_paused { "false" } else { "true" }
                                        ));
                                        transcript_paused.set(next_paused);
                                    },
                                    on_summarize: move |_| {
                                        let cid_for_sum = tx_cid.clone();
                                        let c_opt = client.read().as_ref().cloned();
                                        let s_opt = session();
                                        let (doctor_url, doctor_key) = doctor_endpoint_config();
                                        transcript_summarizing.set(true);
                                        spawn(async move {
                                            if let (Some(c), Some(s)) = (c_opt, s_opt) {
                                                if let Ok((updated_session, sum)) = c
                                                    .summarize_consultation_transcript(&s, &doctor_url, &doctor_key, &cid_for_sum)
                                                    .await
                                                {
                                                    session.set(Some(updated_session));
                                                    transcript_summary.set(sum);
                                                }
                                            }
                                            transcript_summarizing.set(false);
                                        });
                                    },
                                }
                            }
                        }
                        if is_completed_record {
                            div { class: "ml-card ml-list",
                                h3 { class: "ml-section-title", "Clinical Notes (SOAP)" }
                                if let Some(note) = clinical_note() {
                                    div { class: "ml-soap-summary-grid",
                                        if let Some(v) = note.subjective.filter(|s| !s.trim().is_empty()) {
                                            div { class: "ml-soap-summary-item",
                                                strong { class: "ml-small", "Subjective" }
                                                p { class: "ml-small ml-muted", "{v}" }
                                            }
                                        }
                                        if let Some(v) = note.objective.filter(|s| !s.trim().is_empty()) {
                                            div { class: "ml-soap-summary-item",
                                                strong { class: "ml-small", "Objective" }
                                                p { class: "ml-small ml-muted", "{v}" }
                                            }
                                        }
                                        if let Some(v) = note.assessment.filter(|s| !s.trim().is_empty()) {
                                            div { class: "ml-soap-summary-item",
                                                strong { class: "ml-small", "Assessment" }
                                                p { class: "ml-small", "{v}" }
                                            }
                                        }
                                        if let Some(v) = note.plan.filter(|s| !s.trim().is_empty()) {
                                            div { class: "ml-soap-summary-item",
                                                strong { class: "ml-small", "Plan" }
                                                p { class: "ml-small ml-muted", "{v}" }
                                            }
                                        }
                                    }
                                } else {
                                    p { class: "ml-small ml-muted", "No clinical findings note saved for this consultation." }
                                }
                            }
                            div { class: "ml-card ml-list",
                                h3 { class: "ml-section-title", "Prescriptions & Medicines" }
                                if prescription_rows.is_empty() {
                                    p { class: "ml-small ml-muted", "No digital prescription was issued for this consultation." }
                                } else {
                                    for rx in prescription_rows.iter() {
                                        {
                                            let rx_id = rx.id.clone();
                                            let rx_status = rx.status.clone();
                                            let meds = rx.medicines.as_array().cloned().unwrap_or_default();
                                            rsx! {
                                                div { key: "{rx.id}", class: "ml-list", style: "padding:10px 12px;border:1px solid var(--color-border);border-radius:14px;",
                                                    div { class: "ml-request-head",
                                                        strong { class: "ml-small", {rx.diagnosis.clone().unwrap_or_else(|| "Prescription".to_string())} }
                                                        StatusPill { label: rx_status.to_uppercase(), tone: Some(if rx_status == "signed" { "neutral" } else { "warning" }.to_string()) }
                                                    }
                                                    if !meds.is_empty() {
                                                        for (m_idx, med) in meds.iter().enumerate() {
                                                            {
                                                                let m_name = med.get("name").and_then(|v| v.as_str()).unwrap_or("Medicine");
                                                                let m_dose = med.get("dose").and_then(|v| v.as_str()).unwrap_or("");
                                                                let m_freq = med.get("frequency").and_then(|v| v.as_str()).unwrap_or("");
                                                                let m_dur = med.get("duration").and_then(|v| v.as_str()).unwrap_or("");
                                                                rsx! {
                                                                    div { key: "{rx.id}-m-{m_idx}", class: "ml-wallet-bar",
                                                                        div { style: "display:grid;gap:2px;",
                                                                            strong { class: "ml-small", "{m_name}" }
                                                                            span { class: "ml-small ml-muted", "{m_dose} · {m_freq} · {m_dur}" }
                                                                        }
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                    if let Some(instr) = rx.instructions.as_ref().filter(|s| !s.trim().is_empty()) {
                                                        p { class: "ml-small", "Advice: {instr}" }
                                                    }
                                                    if let Some(fu) = rx.follow_up_on.as_ref().filter(|s| !s.trim().is_empty()) {
                                                        p { class: "ml-small ml-muted", "Follow-up: {fu}" }
                                                    }
                                                    if rx.status == "signed" {
                                                        button {
                                                            class: "ml-button ml-button--primary ml-button--block",
                                                            onclick: move |_| {
                                                                let c = client.read().as_ref().cloned();
                                                                let s = session();
                                                                let (doctor_url, doctor_key) = doctor_endpoint_config();
                                                                let pid = rx_id.clone();
                                                                error.set(String::new());
                                                                spawn(async move {
                                                                    if let (Some(c), Some(s)) = (c, s) {
                                                                        match c.signed_prescription_url(&s, &doctor_url, &doctor_key, &pid).await {
                                                                            Ok((updated_session, url)) => {
                                                                                session.set(Some(updated_session));
                                                                                detail_pdf_url.set(Some(url));
                                                                            }
                                                                            Err(err) => error.set(err.to_string()),
                                                                        }
                                                                    }
                                                                });
                                                            },
                                                            "Open Prescription PDF"
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    if let Some(pdf_url) = detail_pdf_url() {
                                        div { class: "ml-wallet-bar",
                                            span { class: "ml-small ml-muted", "Signed prescription link ready (5 min)" }
                                            a {
                                                class: "ml-button ml-button--secondary",
                                                style: "width:auto;padding:0 14px;",
                                                href: "{pdf_url}",
                                                target: "_blank",
                                                rel: "noopener",
                                                "Download / Open PDF"
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        if request.status == "in_progress" || request.status == "completed" {
                            div { class: "ml-card ml-list",
                                h3 { class: "ml-section-title", "Patient chat" }
                                if chat_messages().is_empty() {
                                    p { class: "ml-small ml-muted", "No messages yet." }
                                } else {
                                    {chat_message_rows.iter().map(|message| {
                                        let message_id = message.id.clone();
                                        let message_body = message.body.clone().unwrap_or_default();
                                        let message_type = message.message_type.clone();
                                        let body_display = if message_type == "text" { message_body.clone() } else { format!("Attachment: {message_body}") };
                                        let attachment_url = message.attachment_url.clone();
                                        rsx! {
                                        ChatBubble { key: "{message_id}", body: body_display, own: message.sender_id == current_profile.id, attachment_url }
                                        }
                                    })}
                                }
                                if request.status == "in_progress" {
                                if medlive_location::is_native_file_picker_available() {
                                    button {
                                        class: "ml-file-trigger",
                                        disabled: chat_attachment_sending(),
                                        onclick: move |_| {
                                            let c = client.read().as_ref().cloned();
                                            let s = session();
                                            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                            let consultation_id = chat_id_for_attachment.clone();
                                            chat_attachment_sending.set(true); error.set(String::new());
                                            spawn(async move {
                                                match medlive_location::pick_file_async(&["application/pdf", "image/jpeg", "image/png"], 15 * 1024 * 1024).await {
                                                    Ok(Some(picked)) => {
                                                        if let (Some(c), Some(s)) = (c, s) {
                                                            match c.send_consultation_attachment(&s, &doctor_url, &doctor_key, &consultation_id, &picked.name, &picked.mime_type, picked.bytes).await {
                                                                Ok((updated_session, message)) => {
                                                                    session.set(Some(updated_session));
                                                                    let mut rows = chat_messages(); rows.push(message); chat_messages.set(rows);
                                                                }
                                                                Err(err) => error.set(err.to_string()),
                                                            }
                                                        } else {
                                                            error.set("Sign in again to send an attachment.".to_string());
                                                        }
                                                    }
                                                    Ok(None) => {}
                                                    Err(err) => error.set(err.to_string()),
                                                }
                                                chat_attachment_sending.set(false);
                                            });
                                        },
                                        SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                        span { if chat_attachment_sending() { "Uploading attachment…" } else { "Attach PDF or image" } }
                                    }
                                } else {
                                    label { class: "ml-file-trigger",
                                        SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                        span { if chat_attachment_sending() { "Uploading attachment…" } else { "Attach PDF or image" } }
                                        input {
                                            class: "ml-file-input-hidden",
                                            r#type: "file",
                                            accept: ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png",
                                            aria_label: "Attach a patient report or image",
                                            disabled: chat_attachment_sending(),
                                            onchange: move |event| {
                                                let Some(file) = event.files().into_iter().next() else { return; };
                                                let c = client.read().as_ref().cloned(); let s = session();
                                                let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                                let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                                let consultation_id = chat_id_for_attachment.clone();
                                                chat_attachment_sending.set(true); error.set(String::new());
                                                spawn(async move {
                                                    if file.size() == 0 || file.size() > 15 * 1024 * 1024 {
                                                        error.set("Attachments must be smaller than 15 MB.".to_string());
                                                    } else if let (Some(c), Some(s)) = (c, s) {
                                                        let file_name = file.name();
                                                        let mime_type = file.content_type().unwrap_or_else(|| match file_name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
                                                            "pdf" => "application/pdf".to_string(),
                                                            "jpg" | "jpeg" => "image/jpeg".to_string(),
                                                            "png" => "image/png".to_string(),
                                                            _ => "application/octet-stream".to_string(),
                                                        });
                                                        match file.read_bytes().await {
                                                            Ok(bytes) => match c.send_consultation_attachment(&s, &doctor_url, &doctor_key, &consultation_id, &file_name, &mime_type, bytes.to_vec()).await {
                                                                Ok((updated_session, message)) => {
                                                                    session.set(Some(updated_session));
                                                                    let mut rows = chat_messages(); rows.push(message); chat_messages.set(rows);
                                                                }
                                                                Err(err) => error.set(err.to_string()),
                                                            },
                                                            Err(_) => error.set("The selected attachment could not be read.".to_string()),
                                                        }
                                                    } else {
                                                        error.set("Sign in again to send an attachment.".to_string());
                                                    }
                                                    chat_attachment_sending.set(false);
                                                });
                                            }
                                        }
                                    }
                                }
                                {
                                    let send_chat_text = move || {
                                        if *chat_sending.peek() || chat_input.peek().trim().is_empty() {
                                            return;
                                        }
                                        let c = client.read().as_ref().cloned();
                                        let s = (*session.peek()).clone();
                                        let (doctor_url, doctor_key) = doctor_endpoint_config();
                                        let consultation_id = chat_id_for_text.clone();
                                        let body = chat_input.peek().trim().to_string();
                                        chat_sending.set(true);
                                        error.set(String::new());
                                        spawn(async move {
                                            if let (Some(c), Some(s)) = (c, s) {
                                                match c.send_consultation_message(&s, &doctor_url, &doctor_key, &consultation_id, &body).await {
                                                    Ok((updated_session, message)) => {
                                                        if updated_session.access_token != s.access_token {
                                                            session.set(Some(updated_session));
                                                        }
                                                        let mut rows = chat_messages();
                                                        rows.push(message);
                                                        chat_messages.set(rows);
                                                        chat_input.set(String::new());
                                                    }
                                                    Err(err) => error.set(err.to_string()),
                                                }
                                            }
                                            chat_sending.set(false);
                                        });
                                    };
                                    let mut send_on_enter = send_chat_text.clone();
                                    let mut send_on_click = send_chat_text;
                                    rsx! {
                                        div { class: "ml-chat-composer",
                                            input {
                                                value: "{chat_input}",
                                                placeholder: "Write a message to the patient",
                                                aria_label: "Consultation message",
                                                oninput: move |e| chat_input.set(e.value()),
                                                onkeydown: move |e| {
                                                    if e.key() == Key::Enter {
                                                        send_on_enter();
                                                    }
                                                },
                                            }
                                            button {
                                                class: "ml-button ml-button--primary",
                                                disabled: chat_sending() || chat_input().trim().is_empty(),
                                                onclick: move |_| send_on_click(),
                                                SvgIcon { icon: ClinicalIcon::Send, size: 15 }
                                                span { if chat_sending() { "Sending…" } else { "Send" } }
                                            }
                                        }
                                    }
                                }
                                } else {
                                    p { class: "ml-small ml-muted", "Consultation completed — chat history is read-only." }
                                }
                            }
                            if request.status == "in_progress" {
                            div { class: "ml-card ml-list",
                                button {
                                    class: "ml-button ml-button--emerald ml-button--block",
                                    disabled: request_action_busy() || active_audio_call().is_some(),
                                    onclick: move |_| {
                                        let c = client.read().as_ref().cloned();
                                        let active_session = session();
                                        let consultation_id = completion_consultation_id.clone();
                                        let pop_name = completion_patient_name.clone();
                                        let pop_paise = completion_entitlement_paise;
                                        let pop_pay = completion_payment_status.clone();
                                        request_action_busy.set(true);
                                        error.set(String::new());
                                        notice.set(String::new());
                                        spawn(async move {
                                            if let (Some(c), Some(active_session)) = (c, active_session) {
                                                match c.update_doctor_request_status(&active_session, &consultation_id, "completed").await {
                                                    Ok(updated_session) => {
                                                        session.set(Some(updated_session.clone()));
                                                        let mut refreshed_session = updated_session;
                                                        if let Ok((next_session, entries)) = c.list_doctor_ledger(&refreshed_session).await {
                                                            refreshed_session = next_session;
                                                            ledger.set(entries);
                                                        }
                                                        if let Ok((next_session, summary)) = c.get_doctor_wallet_summary(&refreshed_session).await {
                                                            refreshed_session = next_session;
                                                            wallet.set(Some(summary));
                                                        }
                                                        if let Ok((next_session, rows)) = c.list_doctor_requests(&refreshed_session).await {
                                                            session.set(Some(next_session));
                                                            requests.set(rows);
                                                        }
                                                        active_consultation_id.set(None);
                                                        completed_celebration.set(Some((pop_name, i64::from(pop_paise), pop_pay)));
                                                        selected.set(DoctorTab::Requests);
                                                    }
                                                    Err(err) => error.set(err.to_string()),
                                                }
                                            } else {
                                                error.set("Sign in again before completing the consultation.".to_string());
                                            }
                                            request_action_busy.set(false);
                                        });
                                    },
                                    if request_action_busy() { "Completing consultation…" } else { "Complete consultation" }
                                }
                                if active_audio_call().is_some() {
                                    p { class: "ml-small ml-muted", "End the active audio call before completing." }
                                }
                            }
                            } else {
                                div { class: "ml-note", "Consultation completed — full transcript, clinical notes, and prescription remain available above." }
                            }
                        } else {
                            div { class: "ml-note", "Tap Mark care started above to begin audio call & chat." }
                        }
                    } else if active_emr_tab == "history" && !is_completed_record {
                        {
                            let ctx_cid = request.id.clone();
                            rsx! {
                                div { class: "ml-list",
                                    div { class: "ml-card ml-list",
                                        div { class: "ml-request-head",
                                            div { style: "display:flex;align-items:center;gap:8px;",
                                                SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 17 }
                                                h3 { class: "ml-section-title", "Patient Health Vault" }
                                            }
                                            button {
                                                r#type: "button",
                                                class: "ml-button ml-button--secondary",
                                                style: "width:auto;min-height:32px;padding:0 12px;font-size:12px;",
                                                disabled: patient_context_loading(),
                                                onclick: move |_| {
                                                    let c = client.read().as_ref().cloned();
                                                    let s = session();
                                                    let cid = ctx_cid.clone();
                                                    patient_context_loading.set(true);
                                                    patient_context_error.set(None);
                                                    spawn(async move {
                                                        if let (Some(c), Some(s)) = (c, s) {
                                                            match c.get_doctor_patient_context(&s, &cid).await {
                                                                Ok((updated, res)) => {
                                                                    session.set(Some(updated));
                                                                    patient_context.set(Some(res));
                                                                }
                                                                Err(err) => patient_context_error.set(Some(err.to_string())),
                                                            }
                                                        }
                                                        patient_context_loading.set(false);
                                                    });
                                                },
                                                if patient_context_loading() { "Refreshing…" } else { "Refresh" }
                                            }
                                        }
                                        p { class: "ml-small ml-muted", "Live-call security window: Patient-uploaded Health Vault records and complete prior consultations are unlocked only while this consultation call is active." }
                                        if let Some(err_msg) = patient_context_error() {
                                            div { class: "ml-alert ml-alert--warning", "{err_msg}" }
                                        }
                                        if patient_context_loading() && patient_context().is_none() {
                                            p { class: "ml-small ml-muted", "Loading Health Vault and consultation history…" }
                                        } else if let Some(ctx_data) = patient_context() {
                                            if !ctx_data.vault_unlocked {
                                                div { class: "ml-alert ml-alert--warning",
                                                    {ctx_data.locked_reason.unwrap_or_else(|| "Health Vault access is locked once a consultation completes.".to_string())}
                                                }
                                            } else {
                                                if ctx_data.health_vault.is_empty() {
                                                    p { class: "ml-small ml-muted", "This patient has not uploaded any files to Health Vault." }
                                                } else {
                                                    for vdoc in ctx_data.health_vault.iter() {
                                                        {
                                                            let dl_url = vdoc.download_url.clone();
                                                            let title_copy = vdoc.title.clone();
                                                            let rec_id = vdoc.id.clone();
                                                            let rec_path = vdoc.storage_path.clone();
                                                            let cid_for_vault = request.id.clone();
                                                            rsx! {
                                                                div { key: "dv-{vdoc.id}", class: "ml-wallet-bar",
                                                                    div { style: "display:grid;gap:2px;min-width:0;flex:1;",
                                                                        strong { class: "ml-small", "{vdoc.title}" }
                                                                        span { class: "ml-small ml-muted",
                                                                            {format!("{} · {}", vdoc.record_type.replace('_', " "), vdoc.recorded_on.as_deref().or(vdoc.created_at.as_deref()).unwrap_or("").get(..10).unwrap_or(""))}
                                                                        }
                                                                    }
                                                                    if let Some(url) = dl_url {
                                                                        a {
                                                                            class: "ml-button ml-button--secondary",
                                                                            style: "width:auto;min-height:34px;padding:0 12px;font-size:12px;",
                                                                            href: "{url}",
                                                                            target: "_blank",
                                                                            rel: "noopener",
                                                                            "Open File"
                                                                        }
                                                                    } else {
                                                                        button {
                                                                            r#type: "button",
                                                                            class: "ml-button ml-button--secondary",
                                                                            style: "width:auto;min-height:34px;padding:0 12px;font-size:12px;",
                                                                            onclick: move |_| {
                                                                                let c = client.read().as_ref().cloned();
                                                                                let s = session();
                                                                                let cid = cid_for_vault.clone();
                                                                                let rid = rec_id.clone();
                                                                                let rpath = rec_path.clone();
                                                                                let t = title_copy.clone();
                                                                                spawn(async move {
                                                                                    if let (Some(c), Some(s)) = (c, s) {
                                                                                        if let Ok((updated, signed_url)) = c.get_doctor_context_file_url(&s, &cid, "patient_vault", &rid, Some(&rpath)).await {
                                                                                            session.set(Some(updated));
                                                                                            patient_vault_file_url.set(Some((t, signed_url)));
                                                                                        }
                                                                                    }
                                                                                });
                                                                            },
                                                                            "Open File"
                                                                        }
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                                if let Some((file_label, signed_url)) = patient_vault_file_url() {
                                                    div { class: "ml-wallet-bar",
                                                        span { class: "ml-small", "{file_label} (5 min link)" }
                                                        a {
                                                            class: "ml-button ml-button--primary",
                                                            style: "width:auto;min-height:34px;padding:0 12px;font-size:12px;",
                                                            href: "{signed_url}",
                                                            target: "_blank",
                                                            rel: "noopener",
                                                            "Open Document"
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    div { class: "ml-card ml-list",
                                        div { class: "ml-request-head",
                                            h3 { class: "ml-section-title", "Previous Consultations & Clinical Records" }
                                            span { class: "ml-small ml-muted",
                                                {format!("{} visits", patient_context().map(|c| c.previous_consultations.len()).unwrap_or(0))}
                                            }
                                        }
                                        if let Some(ctx_data) = patient_context() {
                                            if !ctx_data.vault_unlocked {
                                                p { class: "ml-small ml-muted", "Prior cross-consultation history is locked." }
                                            } else if ctx_data.previous_consultations.is_empty() {
                                                p { class: "ml-small ml-muted", "No previous consultations found for this patient." }
                                            } else {
                                                for visit in ctx_data.previous_consultations.iter() {
                                                    {
                                                        let vid = visit.consultation.id.clone();
                                                        let vid_toggle = vid.clone();
                                                        let is_open = expanded_prior_visit_id().as_deref() == Some(vid.as_str());
                                                        let vdate = visit.consultation.completed_at.as_deref().or(visit.consultation.created_at.as_deref()).unwrap_or("").get(..16).unwrap_or("").replace('T', " ");
                                                        let vdoc_name = visit.doctor.as_ref().map(|d| d.full_name.clone()).unwrap_or_else(|| "Verified Clinician".to_string());
                                                        let vsummary_spec = visit.consultation.specialty.clone().unwrap_or_else(|| "General consultation".to_string());
                                                        rsx! {
                                                            div { key: "pvisit-{vid}", class: "ml-list", style: "padding:12px;border:1px solid var(--color-border);border-radius:16px;background:var(--color-background-subtle);",
                                                                button {
                                                                    r#type: "button",
                                                                    style: "width:100%;border:none;background:transparent;padding:0;text-align:left;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;",
                                                                    onclick: move |_| {
                                                                        if expanded_prior_visit_id().as_deref() == Some(vid_toggle.as_str()) {
                                                                            expanded_prior_visit_id.set(None);
                                                                        } else {
                                                                            expanded_prior_visit_id.set(Some(vid_toggle.clone()));
                                                                        }
                                                                    },
                                                                    div { style: "display:grid;gap:2px;min-width:0;flex:1;",
                                                                        strong { class: "ml-small", "{vsummary_spec} · {vdoc_name}" }
                                                                        span { class: "ml-small ml-muted", "{vdate} · {visit.consultation.request_type}" }
                                                                    }
                                                                    div { style: "display:flex;align-items:center;gap:6px;flex-shrink:0;",
                                                                        if visit.consultation.status != "completed" {
                                                                            StatusPill {
                                                                                label: visit.consultation.status.to_uppercase(),
                                                                                tone: Some("info".to_string()),
                                                                            }
                                                                        }
                                                                        span { class: "ml-small ml-muted", if is_open { "▲" } else { "▼" } }
                                                                    }
                                                                }
                                                                if is_open {
                                                                    div { class: "ml-list", style: "margin-top:8px;padding-top:8px;border-top:1px solid var(--color-border);gap:10px;",
                                                                        if let Some(sym) = visit.consultation.symptoms_summary.as_ref().filter(|s| !s.trim().is_empty()) {
                                                                            div { class: "ml-soap-summary-item",
                                                                                strong { class: "ml-small", "Reported Symptoms" }
                                                                                p { class: "ml-small", "{sym}" }
                                                                            }
                                                                        }
                                                                        if let Some(note) = visit.clinical_note.as_ref() {
                                                                            div { class: "ml-list", style: "gap:6px;",
                                                                                strong { class: "ml-small", "Clinical Notes (SOAP)" }
                                                                                if let Some(s) = note.subjective.as_ref().filter(|x| !x.trim().is_empty()) {
                                                                                    div { class: "ml-soap-summary-item", strong { class: "ml-small", "Subjective" } p { class: "ml-small", "{s}" } }
                                                                                }
                                                                                if let Some(o) = note.objective.as_ref().filter(|x| !x.trim().is_empty()) {
                                                                                    div { class: "ml-soap-summary-item", strong { class: "ml-small", "Objective" } p { class: "ml-small", "{o}" } }
                                                                                }
                                                                                if let Some(a) = note.assessment.as_ref().filter(|x| !x.trim().is_empty()) {
                                                                                    div { class: "ml-soap-summary-item", strong { class: "ml-small", "Assessment" } p { class: "ml-small", "{a}" } }
                                                                                }
                                                                                if let Some(p) = note.plan.as_ref().filter(|x| !x.trim().is_empty()) {
                                                                                    div { class: "ml-soap-summary-item", strong { class: "ml-small", "Plan" } p { class: "ml-small", "{p}" } }
                                                                                }
                                                                            }
                                                                        }
                                                                        if let Some(tsum) = visit.transcript_summary.as_ref() {
                                                                            div { class: "ml-soap-summary-item",
                                                                                strong { class: "ml-small", "AI Consultation Transcript Summary" }
                                                                                if let Some(cc) = tsum.chief_complaint.as_ref().filter(|s| !s.trim().is_empty()) {
                                                                                    p { class: "ml-small", "Chief complaint: {cc}" }
                                                                                }
                                                                                p { class: "ml-small", "{tsum.summary_text}" }
                                                                            }
                                                                        }
                                                                        if !visit.transcript_segments.is_empty() {
                                                                            div { class: "ml-list", style: "gap:4px;",
                                                                                strong { class: "ml-small", {format!("Spoken Transcript ({} lines)", visit.transcript_segments.len())} }
                                                                                for seg in visit.transcript_segments.iter().take(12) {
                                                                                    div { key: "pseg-{seg.id}", class: "ml-small", style: "padding:4px 8px;border-radius:8px;background:var(--color-background-surface);",
                                                                                        strong { "{seg.speaker_name}: " }
                                                                                        span { {seg.english_translation.as_deref().filter(|t| !t.trim().is_empty()).unwrap_or(&seg.transcript_text)} }
                                                                                    }
                                                                                }
                                                                            }
                                                                        }
                                                                        if !visit.prescriptions.is_empty() {
                                                                            div { class: "ml-list", style: "gap:6px;",
                                                                                strong { class: "ml-small", "Prescriptions Issued" }
                                                                                for prx in visit.prescriptions.iter() {
                                                                                    {
                                                                                        let prx_id = prx.id.clone();
                                                                                        let diag = prx.diagnosis.clone().unwrap_or_else(|| "Prescription".to_string());
                                                                                        let meds = prx.medicines.as_array().cloned().unwrap_or_default();
                                                                                        let cid_curr = request.id.clone();
                                                                                        rsx! {
                                                                                            div { key: "prx-{prx.id}", class: "ml-list", style: "padding:8px 10px;border-radius:12px;background:var(--color-background-surface);border:1px solid var(--color-border);",
                                                                                                strong { class: "ml-small", "{diag}" }
                                                                                                for (m_i, med) in meds.iter().enumerate() {
                                                                                                    span { key: "pm-{prx.id}-{m_i}", class: "ml-small ml-muted",
                                                                                                        {format!("• {} {} {} {}", med.get("name").and_then(|v| v.as_str()).unwrap_or(""), med.get("dose").and_then(|v| v.as_str()).unwrap_or(""), med.get("frequency").and_then(|v| v.as_str()).unwrap_or(""), med.get("duration").and_then(|v| v.as_str()).unwrap_or(""))}
                                                                                                    }
                                                                                                }
                                                                                                if let Some(instr) = prx.instructions.as_ref().filter(|s| !s.trim().is_empty()) {
                                                                                                    span { class: "ml-small", "Advice: {instr}" }
                                                                                                }
                                                                                                if prx.status == "signed" {
                                                                                                    button {
                                                                                                        r#type: "button",
                                                                                                        class: "ml-button ml-button--secondary",
                                                                                                        style: "width:auto;min-height:32px;padding:0 10px;font-size:12px;",
                                                                                                        onclick: move |_| {
                                                                                                            let c = client.read().as_ref().cloned();
                                                                                                            let s = session();
                                                                                                            let cid = cid_curr.clone();
                                                                                                            let pid = prx_id.clone();
                                                                                                            let d_lbl = diag.clone();
                                                                                                            spawn(async move {
                                                                                                                if let (Some(c), Some(s)) = (c, s) {
                                                                                                                    if let Ok((updated, url)) = c.get_doctor_context_file_url(&s, &cid, "prior_prescription", &pid, None).await {
                                                                                                                        session.set(Some(updated));
                                                                                                                        patient_vault_file_url.set(Some((d_lbl, url)));
                                                                                                                    }
                                                                                                                }
                                                                                                            });
                                                                                                        },
                                                                                                        "Open Prescription PDF"
                                                                                                    }
                                                                                                }
                                                                                            }
                                                                                        }
                                                                                    }
                                                                                }
                                                                            }
                                                                        }
                                                                        if !visit.messages.is_empty() {
                                                                            div { class: "ml-list", style: "gap:4px;",
                                                                                strong { class: "ml-small", {format!("Consultation Chat & Attachments ({})", visit.messages.len())} }
                                                                                for msg in visit.messages.iter().take(20) {
                                                                                    {
                                                                                        let mid = msg.id.clone();
                                                                                        let has_file = msg.storage_path.is_some();
                                                                                        let label = msg.body.clone().unwrap_or_else(|| "Attachment".to_string());
                                                                                        let msg_text = label.clone();
                                                                                        let cid_curr = request.id.clone();
                                                                                        rsx! {
                                                                                            div { key: "pmsg-{msg.id}", class: "ml-small", style: "display:flex;justify-content:space-between;gap:8px;align-items:center;",
                                                                                                span { "{msg_text}" }
                                                                                                if has_file {
                                                                                                    button {
                                                                                                        r#type: "button",
                                                                                                        class: "ml-inline-button",
                                                                                                        onclick: move |_| {
                                                                                                            let c = client.read().as_ref().cloned();
                                                                                                            let s = session();
                                                                                                            let cid = cid_curr.clone();
                                                                                                            let m = mid.clone();
                                                                                                            let lbl = label.clone();
                                                                                                            spawn(async move {
                                                                                                                if let (Some(c), Some(s)) = (c, s) {
                                                                                                                    if let Ok((updated, url)) = c.get_doctor_context_file_url(&s, &cid, "prior_attachment", &m, None).await {
                                                                                                                        session.set(Some(updated));
                                                                                                                        patient_vault_file_url.set(Some((lbl, url)));
                                                                                                                    }
                                                                                                                }
                                                                                                            });
                                                                                                        },
                                                                                                        "Open File"
                                                                                                    }
                                                                                                }
                                                                                            }
                                                                                        }
                                                                                    }
                                                                                }
                                                                            }
                                                                        }
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else if active_emr_tab == "soap" {
                        div { class: "ml-soap-card",
                            div { class: "ml-soap-row",
                                div { class: "ml-soap-label-row",
                                    span { class: "ml-soap-badge", "S" }
                                    label { style: "margin:0;font-weight:700;", "Subjective" }
                                }
                                textarea { value: "{note_subjective}", rows: 2, placeholder: "Patient symptoms and history", oninput: move |e| note_subjective.set(e.value()) }
                            }
                            div { class: "ml-soap-row",
                                div { class: "ml-soap-label-row",
                                    span { class: "ml-soap-badge", "O" }
                                    label { style: "margin:0;font-weight:700;", "Objective" }
                                }
                                textarea { value: "{note_objective}", rows: 2, placeholder: "Observed vitals & clinical findings", oninput: move |e| note_objective.set(e.value()) }
                            }
                            div { class: "ml-soap-row",
                                div { class: "ml-soap-label-row",
                                    span { class: "ml-soap-badge", "A" }
                                    label { style: "margin:0;font-weight:700;", "Assessment" }
                                }
                                textarea { value: "{note_assessment}", rows: 2, placeholder: "Provisional diagnosis & impression", oninput: move |e| note_assessment.set(e.value()) }
                            }
                            div { class: "ml-soap-row",
                                div { class: "ml-soap-label-row",
                                    span { class: "ml-soap-badge", "P" }
                                    label { style: "margin:0;font-weight:700;", "Plan" }
                                }
                                textarea { value: "{note_plan}", rows: 2, placeholder: "Care plan & patient instructions", oninput: move |e| note_plan.set(e.value()) }
                            }
                            button {
                                class: "ml-button ml-button--primary ml-button--block",
                                disabled: note_saving(),
                                onclick: move |_| {
                                    let c = client.read().as_ref().cloned(); let s = session();
                                    let input = ClinicalNoteInput {
                                        consultation_id: note_consultation_id.clone(),
                                        subjective: { let v = note_subjective().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                        objective: { let v = note_objective().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                        assessment: { let v = note_assessment().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                        plan: { let v = note_plan().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                    };
                                    note_saving.set(true); error.set(String::new());
                                    spawn(async move {
                                        if let (Some(c), Some(s)) = (c, s) {
                                            match c.save_clinical_note(&s, &input).await {
                                                Ok((updated_session, saved)) => {
                                                    session.set(Some(updated_session));
                                                    clinical_note.set(Some(saved));
                                                    notice.set("Clinical note saved.".to_string());
                                                }
                                                Err(err) => error.set(err.to_string()),
                                            }
                                        }
                                        note_saving.set(false);
                                    });
                                },
                                if note_saving() { "Saving note…" } else { "Save clinical note" }
                            }
                        }
                    } else {
                        div { class: "ml-soap-card",
                            h2 { class: "ml-section-title", "Digital Prescription" }
                            label { "Diagnosis" }
                            input { value: "{prescription_diagnosis}", placeholder: "Primary diagnosis", oninput: move |e| prescription_diagnosis.set(e.value()) }
                            div { class: "ml-divider" }
                            label { "Add Medicine" }
                            input { value: "{rx_med_name}", placeholder: "Medicine name (e.g. Paracetamol)", oninput: move |e| rx_med_name.set(e.value()) }
                            div { class: "ml-grid ml-grid--2",
                                input { value: "{rx_med_dose}", placeholder: "Dose (e.g. 500 mg)", oninput: move |e| rx_med_dose.set(e.value()) }
                                input { value: "{rx_med_duration}", placeholder: "Duration (e.g. 3 days)", oninput: move |e| rx_med_duration.set(e.value()) }
                            }
                            div { class: "ml-rx-chip-bar",
                                for freq_opt in ["Once daily", "Twice daily", "Thrice daily", "SOS"] {
                                    {
                                        let active = rx_med_freq() == freq_opt;
                                        let opt = freq_opt.to_string();
                                        rsx! {
                                            button {
                                                key: "{freq_opt}",
                                                class: if active { "ml-rx-chip is-active" } else { "ml-rx-chip" },
                                                onclick: move |_| rx_med_freq.set(opt.clone()),
                                                "{freq_opt}"
                                            }
                                        }
                                    }
                                }
                            }
                            button {
                                class: "ml-button ml-button--secondary ml-button--block",
                                disabled: rx_med_name().trim().is_empty(),
                                onclick: move |_| {
                                    let name = rx_med_name().trim().to_string();
                                    if name.is_empty() {
                                        return;
                                    }
                                    let dose = rx_med_dose().trim().to_string();
                                    let freq = rx_med_freq().trim().to_string();
                                    let dur = rx_med_duration().trim().to_string();
                                    let mut entries = parse_medicine_drafts(&prescription_medicines());
entries.push(MedicineDraft {
    name,
    dose,
    frequency: freq,
    duration: dur,
});
prescription_medicines.set(encode_medicine_drafts(&entries));
rx_med_name.set(String::new());
                                    rx_med_dose.set(String::new());
                                },
                                "+ Add medicine"
                            }
                            if !parsed_medicines.is_empty() {
                                div { style: "display:flex;flex-direction:column;gap:8px;",
                                    for (idx, med_name, med_dose, med_freq, med_dur) in parsed_medicines {
                                        div { class: "ml-rx-med-card",
                                            key: "{idx}-{med_name}",
                                            div { style: "min-width:0;flex:1;",
                                                strong { class: "ml-small", "{med_name}" }
                                                p { class: "ml-small ml-muted", "{med_dose} · {med_freq} · {med_dur}" }
                                            }
                                            button {
                                                class: "ml-rx-remove",
                                                aria_label: "Remove medicine",
                                                onclick: move |_| {
                                                    let mut updated = parse_medicine_drafts(&prescription_medicines());
if idx < updated.len() {
    updated.remove(idx);
}
prescription_medicines.set(encode_medicine_drafts(&updated));},
                                                "×"
                                            }
                                        }
                                    }
                                }
                            }
                            label { "Instructions & advice" }
                            textarea { value: "{prescription_instructions}", rows: 2, placeholder: "Take after food, hydration, precautions…", oninput: move |e| prescription_instructions.set(e.value()) }
                            label { "Follow-up date" }
                            input { r#type: "date", value: "{prescription_follow_up}", oninput: move |e| prescription_follow_up.set(e.value()) }
                            button {
                                class: "ml-button ml-button--primary ml-button--block",
                                disabled: prescription_saving(),
                                onclick: move |_| {
                                    let c = client.read().as_ref().cloned(); let s = session();
                                    let mut medicine_entries = parse_medicine_drafts(&prescription_medicines());
let pending_name = rx_med_name().trim().to_string();
if !pending_name.is_empty() {
    medicine_entries.push(MedicineDraft {
        name: pending_name,
        dose: rx_med_dose().trim().to_string(),
        frequency: rx_med_freq().trim().to_string(),
        duration: rx_med_duration().trim().to_string(),
    });
    rx_med_name.set(String::new());
    rx_med_dose.set(String::new());
}
let medicines_text = encode_medicine_drafts(&medicine_entries);
prescription_medicines.set(medicines_text.clone());
let input = PrescriptionInput {
                                        consultation_id: prescription_consultation_id.clone(),
                                        patient_id: active_patient_id.clone(),
                                        diagnosis: { let v = prescription_diagnosis().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                        medicines: medicine_payload(&medicines_text),
                                        instructions: { let v = prescription_instructions().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                        follow_up_on: { let v = prescription_follow_up().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                    };
                                    prescription_saving.set(true); error.set(String::new());
                                    spawn(async move {
                                        if let (Some(c), Some(s)) = (c, s) {
                                            match c.create_prescription_draft(&s, &input).await {
                                                Ok((updated_session, prescription)) => {
                                                    session.set(Some(updated_session));
                                                    let mut current = prescriptions();
                                                    current.insert(0, prescription);
                                                    prescriptions.set(current);
                                                    notice.set("Prescription draft saved. Ready to issue PDF.".to_string());
                                                }
                                                Err(err) => error.set(err.to_string()),
                                            }
                                        }
                                        prescription_saving.set(false);
                                    });
                                },
                                if prescription_saving() { "Saving draft…" } else { "Save prescription draft" }
                            }
                            {prescription_rows.iter().map(|prescription| {
                                let prescription_id = prescription.id.clone();
                                let prescription_status = prescription.status.clone();
                                rsx! {
                                div { class: "ml-request-card",
                                    div { class: "ml-request-head",
                                        strong { "Prescription Summary" }
                                        StatusPill { label: prescription_status.to_uppercase(), tone: Some(if prescription_status == "signed" { "neutral" } else { "warning" }.to_string()) }
                                    }
                                    if let Some(diagnosis) = prescription.diagnosis.clone() { p { class: "ml-small", "Diagnosis: {diagnosis}" } }
                                    if prescription.status == "draft" {
                                        button {
                                            class: "ml-button ml-button--indigo ml-button--block",
                                            disabled: prescription_issuing(),
                                            onclick: move |_| {
                                                let c = client.read().as_ref().cloned(); let s = session(); let id = prescription_id.clone();
                                                prescription_issuing.set(true);
                                                error.set(String::new());
                                                notice.set(String::new());
                                                spawn(async move {
                                                    if let (Some(c), Some(s)) = (c, s) {
                                                        match c.acknowledge_prescription(&s, &id).await {
                                                            Ok((updated_session, issued_prescription)) => {
                                                                session.set(Some(updated_session.clone()));
                                                                let mut next_rows = prescriptions();
                                                                if let Some(slot) = next_rows.iter_mut().find(|item| item.id == issued_prescription.id) {
                                                                    *slot = issued_prescription.clone();
                                                                }
                                                                prescriptions.set(next_rows);
                                                                notice.set("Prescription PDF issued successfully.".to_string());
                                                                if let Some(consultation_id) = active_consultation_id() {
                                                                    if let Ok((updated_session, rows)) = c.list_consultation_prescriptions(&updated_session, &consultation_id).await {
                                                                        session.set(Some(updated_session)); prescriptions.set(rows);
                                                                    }
                                                                }
                                                            }
                                                            Err(err) => error.set(err.to_string()),
                                                        }
                                                    } else {
                                                        error.set("Sign in again before issuing a prescription.".to_string());
                                                    }
                                                    prescription_issuing.set(false);
                                                });
                                            },
                                            if prescription_issuing() { "Generating PDF…" } else { "Issue Digital Prescription" }
                                        }
                                    } else {
                                        p { class: "ml-small ml-muted", "Issued at {prescription.signed_at.clone().unwrap_or_default()}" }
                                    }
                                }
                                }
                            })}
                        }
                    }
                    if !error().is_empty() { div { class: "ml-alert ml-alert--error", "{error}" } }
                    if !notice().is_empty() { div { class: "ml-alert ml-alert--success", "{notice}" } }
                    }
                })}
                {
                    let mut active_items: Vec<_> = request_rows
                        .iter()
                        .filter(|r| r.status == "accepted" || r.status == "in_progress")
                        .cloned()
                        .collect();
                    active_items.sort_by(|a, b| {
                        let a_live = a.status == "in_progress";
                        let b_live = b.status == "in_progress";
                        b_live.cmp(&a_live).then_with(|| b.created_at.cmp(&a.created_at))
                    });
                    let completed_items: Vec<_> = request_rows.iter().filter(|r| r.status == "completed").cloned().collect();
                    let active_cnt = active_items.len();
                    let completed_cnt = completed_items.len();
                    let total_cnt = active_cnt + completed_cnt;
                    let wf = workspace_filter();
                    let show_active = wf == "all" || wf == "active";
                    let show_completed = wf == "all" || wf == "completed";
                    rsx! {
                        div { class: "ml-hallmark-trays",
                            div { class: "ml-hallmark-tray is-tint-indigo",
                                span { class: "ml-hallmark-tray-code", "01 · ACTIVE" }
                                span { class: "ml-hallmark-tray-val", "{active_cnt}" }
                            }
                            div { class: "ml-hallmark-tray is-tint-cyan",
                                span { class: "ml-hallmark-tray-code", "02 · CHARTS" }
                                span { class: "ml-hallmark-tray-val", "{completed_cnt}" }
                            }
                            div { class: "ml-hallmark-tray",
                                span { class: "ml-hallmark-tray-code", "03 · TOTAL" }
                                span { class: "ml-hallmark-tray-val", "{total_cnt}" }
                            }
                        }
                        div { class: "ml-filter-bar",
                            button {
                                class: if wf == "all" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                onclick: move |_| workspace_filter.set("all".to_string()),
                                "All ({total_cnt})"
                            }
                            button {
                                class: if wf == "active" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                onclick: move |_| workspace_filter.set("active".to_string()),
                                "Active ({active_cnt})"
                            }
                            button {
                                class: if wf == "completed" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                onclick: move |_| workspace_filter.set("completed".to_string()),
                                "Completed ({completed_cnt})"
                            }
                        }
                        if show_active && !active_items.is_empty() {
                            div { class: "ml-care-group-head",
                                h3 { class: "ml-care-group-title", "Active consultation slips" }
                                span { class: "ml-care-group-count", "{active_cnt} live" }
                            }
                            {active_items.into_iter().map(|item| {
                                let request_id = item.id.clone();
                                let patient_name = item.patient_display_name.clone().unwrap_or_else(|| "Patient".to_string());
                                let specialty = item.specialty.clone().unwrap_or_else(|| "Consultation".to_string());
                                let locality = item.patient_locality.clone().unwrap_or_else(|| "Nearby".to_string());
                                let (status_label, _) = doctor_status_presentation(&item.status);
                                let fee_label = format_doctor_fee(item.doctor_entitlement_paise, false);
                                let time_label = format_request_timestamp(&item);
                                let start_id = item.id.clone();
                                rsx! {
                                    div { key: "{request_id}", class: "ml-hallmark-slip",
                                        div { class: "ml-hallmark-slip-head",
                                            span { class: "ml-hallmark-slip-tag", "{status_label}" }
                                            if !fee_label.is_empty() {
                                                span { class: "ml-hallmark-stamp", "{fee_label}" }
                                            }
                                        }
                                        div { class: "ml-care-row-body",
                                            div { class: "ml-hallmark-row-name", style: "font-size:16px;", "{patient_name}" }
                                            div { class: "ml-hallmark-slip-meta",
                                                span { "{specialty}" }
                                                span { "{locality}" }
                                                if !time_label.is_empty() {
                                                    span { "{time_label}" }
                                                }
                                            }
                                        }
                                        if let Some(summary) = item.symptoms_summary.clone().filter(|s| !s.trim().is_empty()) {
                                            div { class: "ml-care-symptoms-chip", "{summary}" }
                                        }
                                        div { class: "ml-request-actions",
                                            button {
                                                class: "ml-button ml-button--primary",
                                                style: "flex:1;",
                                                onclick: move |_| {
                                                    active_consultation_id.set(Some(request_id.clone()));
                                                    document::eval("window.scrollTo({top:0,behavior:'smooth'});");
                                                },
                                                "Open clinical record"
                                            }
                                            if item.status == "accepted" {
                                                button {
                                                    class: "ml-button ml-button--secondary",
                                                    disabled: request_action_busy(),
                                                    onclick: move |_| {
                                                        let c = client.read().as_ref().cloned();
                                                        let active_session = session();
                                                        let id = start_id.clone();
                                                        request_action_busy.set(true);
                                                        error.set(String::new());
                                                        spawn(async move {
                                                            if let (Some(c), Some(active_session)) = (c, active_session) {
                                                                match c.update_doctor_request_status(&active_session, &id, "in_progress").await {
                                                                    Ok(updated_session) => {
                                                                        session.set(Some(updated_session.clone()));
                                                                        match c.list_doctor_requests(&updated_session).await {
                                                                            Ok((refreshed, rows)) => {
                                                                                session.set(Some(refreshed));
                                                                                requests.set(rows);
                                                                                notice.set("Consultation marked as started.".to_string());
                                                                            }
                                                                            Err(err) => error.set(format!("Care started, but request queue refresh failed: {err}")),
                                                                        }
                                                                    }
                                                                    Err(err) => error.set(err.to_string()),
                                                                }
                                                            } else {
                                                                error.set("Sign in again before starting care.".to_string());
                                                            }
                                                            request_action_busy.set(false);
                                                        });
                                                    },
                                                    if request_action_busy() { "Starting care…" } else { "Mark care started" }
                                                }
                                            }
                                        }
                                    }
                                }
                            })}
                        } else if wf == "active" && active_cnt == 0 && active_request.is_none() {
                            div { class: "ml-care-empty",
                                div { class: "ml-care-empty-icon", SvgIcon { icon: ClinicalIcon::Stethoscope, size: 22 } }
                                h3 { class: "ml-care-empty-title", "No active consultations right now" }
                                p { class: "ml-care-empty-sub", "Accept a patient request to start charting, or browse completed clinical records." }
                                if completed_cnt > 0 {
                                    button {
                                        class: "ml-button ml-button--secondary",
                                        style: "margin-top:4px;",
                                        onclick: move |_| workspace_filter.set("completed".to_string()),
                                        "View completed ({completed_cnt})"
                                    }
                                }
                            }
                        }
                        if show_completed && !completed_items.is_empty() {
                            div { class: "ml-care-group-head",
                                h3 { class: "ml-care-group-title", "Clinical records register" }
                                span { class: "ml-care-group-count", "{completed_cnt} charts" }
                            }
                            div { class: "ml-hallmark-register",
                                {completed_items.into_iter().enumerate().map(|(row_idx, item)| {
                                    let request_id = item.id.clone();
                                    let row_num = format!("{:02}", row_idx + 1);
                                    let patient_name = item.patient_display_name.clone().unwrap_or_else(|| "Patient".to_string());
                                    let specialty = item.specialty.clone().unwrap_or_else(|| "General consultation".to_string());
                                    let locality = item.patient_locality.clone().unwrap_or_else(|| "Nearby".to_string());
                                    let when_label = format_request_timestamp(&item);
                                    let fee_label = format_doctor_fee(item.doctor_entitlement_paise, false);
                                    rsx! {
                                        button {
                                            key: "{request_id}",
                                            r#type: "button",
                                            class: "ml-hallmark-row",
                                            onclick: move |_| {
                                                active_consultation_id.set(Some(request_id.clone()));
                                                document::eval("window.scrollTo({top:0,behavior:'smooth'});");
                                            },
                                            span { class: "ml-hallmark-idx", "{row_num}" }
                                            div { class: "ml-hallmark-row-body",
                                                div { class: "ml-hallmark-row-top",
                                                    span { class: "ml-hallmark-row-name", "{patient_name}" }
                                                }
                                                div { class: "ml-hallmark-row-sub", "{specialty} · {locality}" }
                                                if !when_label.is_empty() {
                                                    div { class: "ml-hallmark-row-meta", "{when_label} · Transcript & Rx" }
                                                } else {
                                                    div { class: "ml-hallmark-row-meta", "Transcript & Rx" }
                                                }
                                            }
                                            div { class: "ml-hallmark-row-end",
                                                if !fee_label.is_empty() {
                                                    span { class: "ml-hallmark-fee", "{fee_label}" }
                                                }
                                                span { class: "ml-care-row-chev", SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 } }
                                            }
                                        }
                                    }
                                })}
                            }
                        } else if show_completed && completed_cnt == 0 && active_cnt == 0 && wf != "active" && active_request.is_none() {
                            div { class: "ml-care-empty",
                                div { class: "ml-care-empty-icon", SvgIcon { icon: ClinicalIcon::Stethoscope, size: 22 } }
                                h3 { class: "ml-care-empty-title", "No clinical records yet" }
                                p { class: "ml-care-empty-sub", "Completed consultations, transcripts, SOAP notes, and issued prescriptions will appear here." }
                            }
                        }
                    }
                }
            }
        },
        DoctorTab::Earnings => {
            let available_paise = wallet().as_ref().map(|v| v.available_paise).unwrap_or(0);
            let max_rupees = if available_paise >= 10_000 {
                format!("{:.2}", available_paise as f64 / 100.0)
            } else {
                String::new()
            };
            let current_amt = withdrawal_amount().trim().to_string();
            rsx! {
            section { class: "ml-care-main is-subtab", key: "{213}",
                SectionHeading { title: "Earnings".to_string() }
                div { class: "ml-hallmark-slip",
                    div { class: "ml-hallmark-slip-head",
                        span { class: "ml-hallmark-slip-tag", "PAYOUT REGISTER" }
                        span { class: "ml-hallmark-stamp", "MIN ₹100" }
                    }
                    div {
                        div { class: "ml-eyebrow", "AVAILABLE BALANCE" }
                        h2 {
                            class: "ml-heading",
                            style: "margin:4px 0 0;font-size:28px;font-variant-numeric:tabular-nums;",
                            "{wallet_available_display}"
                        }
                    }
                    div { class: "ml-hallmark-slip-meta",
                        span { "Instant VPA or NEFT/IMPS bank settlement" }
                    }
                }
                div { class: "ml-hallmark-trays",
                    div { class: "ml-hallmark-tray is-tint-indigo",
                        span { class: "ml-hallmark-tray-code", "01 · EARNED" }
                        span { class: "ml-hallmark-tray-val", "{wallet_earned_display}" }
                    }
                    div { class: "ml-hallmark-tray is-tint-cyan",
                        span { class: "ml-hallmark-tray-code", "02 · PENDING" }
                        span { class: "ml-hallmark-tray-val", "{wallet_pending_display}" }
                    }
                    div { class: "ml-hallmark-tray",
                        span { class: "ml-hallmark-tray-code", "03 · PAID OUT" }
                        span { class: "ml-hallmark-tray-val", "{wallet_paid_display}" }
                    }
                }
                div { class: "ml-hallmark-slip ml-list",
                    div { class: "ml-hallmark-slip-head",
                        span { class: "ml-hallmark-slip-tag", "REQUEST WITHDRAWAL" }
                        span { class: "ml-hallmark-stamp",
                            if withdrawal_method() == "online_upi" { "VPA" } else { "NEFT / IMPS" }
                        }
                    }
                    div { class: "ml-filter-bar",
                        for (chip_label, chip_val) in [("₹100", "100.00"), ("₹500", "500.00"), ("₹1,000", "1000.00")] {
                            button {
                                r#type: "button",
                                class: if current_amt == chip_val || current_amt == chip_val.trim_end_matches(".00") {
                                    "ml-filter-chip is-active"
                                } else {
                                    "ml-filter-chip"
                                },
                                onclick: move |_| withdrawal_amount.set(chip_val.to_string()),
                                "{chip_label}"
                            }
                        }
                        if !max_rupees.is_empty() {
                            button {
                                r#type: "button",
                                class: if current_amt == max_rupees { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                onclick: {
                                    let max_rupees_copy = max_rupees.clone();
                                    move |_| withdrawal_amount.set(max_rupees_copy.clone())
                                },
                                "Max ({wallet_available_display})"
                            }
                        }
                    }
                    label { "Amount in rupees" }
                    input {
                        r#type: "number",
                        min: "100",
                        step: "0.01",
                        inputmode: "decimal",
                        value: "{withdrawal_amount}",
                        placeholder: "100.00",
                        oninput: move |e| withdrawal_amount.set(e.value()),
                    }
                    label { "Withdrawal method" }
                    div { class: "ml-segmented", role: "tablist", aria_label: "Withdrawal method",
                        button {
                            r#type: "button",
                            class: if withdrawal_method() == "online_upi" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                            onclick: move |_| withdrawal_method.set("online_upi".to_string()),
                            "Instant VPA"
                        }
                        button {
                            r#type: "button",
                            class: if withdrawal_method() == "offline_manual" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                            onclick: move |_| withdrawal_method.set("offline_manual".to_string()),
                            "Bank transfer"
                        }
                    }
                    if withdrawal_method() == "online_upi" {
                        label { "Payout VPA ID" }
                        input { value: "{withdrawal_upi}", placeholder: "name@bank", oninput: move |e| withdrawal_upi.set(e.value()) }
                    } else {
                        label { "Account holder name" }
                        input { value: "{withdrawal_bank_beneficiary}", placeholder: "Name as registered with bank", oninput: move |e| withdrawal_bank_beneficiary.set(e.value()) }
                        label { "Bank name" }
                        input { value: "{withdrawal_bank_name}", placeholder: "e.g. State Bank of India", oninput: move |e| withdrawal_bank_name.set(e.value()) }
                        label { "Account number" }
                        input { r#type: "password", value: "{withdrawal_bank_account}", placeholder: "9 to 18 digit account number", oninput: move |e| withdrawal_bank_account.set(e.value()) }
                        label { "IFSC code" }
                        input { value: "{withdrawal_bank_ifsc}", placeholder: "e.g. SBIN0001234", oninput: move |e| withdrawal_bank_ifsc.set(e.value().to_ascii_uppercase()) }
                        p { class: "ml-small ml-muted", "Bank details are stored with this private withdrawal request. Medlive staff use them only to process the requested transfer." }
                    }
                    if !withdrawal_error().is_empty() { div { class: "ml-alert ml-alert--error", role: "alert", "{withdrawal_error}" } }
                    if !withdrawal_notice().is_empty() { div { class: "ml-alert ml-alert--success", role: "status", "{withdrawal_notice}" } }
                    button { class: "ml-button ml-button--primary ml-button--block", disabled: withdrawal_busy(),
                        onclick: move |_| {
                            document::eval(AUDIO_CTX_UNLOCK_JS);
                            let c = client.read().as_ref().cloned();
                            let active_session = session();
                            let amount = withdrawal_amount().trim().parse::<f64>().ok()
                                .filter(|v| v.is_finite() && *v >= 100.0 && *v <= 2_000_000.0)
                                .map(|v| (v * 100.0).round() as i32);
                            let method = withdrawal_method();
                            let upi = withdrawal_upi().trim().to_string();
                            let bank_beneficiary = withdrawal_bank_beneficiary().trim().to_string();
                            let bank_name = withdrawal_bank_name().trim().to_string();
                            let bank_account = withdrawal_bank_account().trim().to_string();
                            let bank_ifsc = withdrawal_bank_ifsc().trim().to_ascii_uppercase();
                            withdrawal_busy.set(true); withdrawal_error.set(String::new()); withdrawal_notice.set(String::new());
                            spawn(async move {
                                if let (Some(c), Some(active_session), Some(amount_paise)) = (c, active_session, amount) {
                                    let upi_value = if method == "online_upi" { Some(upi.as_str()) } else { None };
                                    let bank_details = if method == "offline_manual" {
                                        Some(DoctorBankPayoutDetails {
                                            beneficiary_name: bank_beneficiary,
                                            bank_name,
                                            account_number: bank_account,
                                            ifsc_code: bank_ifsc,
                                        })
                                    } else { None };
                                    match c.request_doctor_withdrawal(&active_session, amount_paise, &method, upi_value, bank_details.as_ref()).await {
                                        Ok((updated_session, request)) => {
                                            session.set(Some(updated_session.clone()));
                                            match c.get_doctor_wallet_summary(&updated_session).await {
                                                Ok((next_session, summary)) => { session.set(Some(next_session)); wallet.set(Some(summary)); }
                                                Err(err) => withdrawal_error.set(format!("Request submitted, but wallet refresh failed: {err}")),
                                            }
                                            let status = request.status.replace('_', " ");
                                            withdrawal_notice.set(format!("Withdrawal request submitted. Status: {status}."));
                                            withdrawal_amount.set(String::new());
                                            if method == "online_upi" { withdrawal_upi.set(String::new()); }
                                            else {
                                                withdrawal_bank_beneficiary.set(String::new());
                                                withdrawal_bank_name.set(String::new());
                                                withdrawal_bank_account.set(String::new());
                                                withdrawal_bank_ifsc.set(String::new());
                                            }
                                            match c.list_doctor_withdrawals(&active_session).await {
                                                Ok((next_session, rows)) => { session.set(Some(next_session)); withdrawals.set(rows); }
                                                Err(err) => withdrawal_error.set(format!("Request submitted, but history refresh failed: {err}")),
                                            }
                                        }
                                        Err(err) => withdrawal_error.set(err.to_string()),
                                    }
                                } else {
                                    withdrawal_error.set("Enter an amount of at least ₹100 and sign in again if your session expired.".to_string());
                                }
                                withdrawal_busy.set(false);
                            });
                        },
                        if withdrawal_busy() { "Submitting…" } else { "Submit withdrawal request" }
                    }
                }
                div { class: "ml-hallmark-emr-bar",
                    div {
                        span { class: "ml-hallmark-tray-code", "PAYOUT REQUESTS" }
                        h2 { class: "ml-section-title", style: "margin:2px 0 0;", "Withdrawal history" }
                    }
                    span { class: "ml-hallmark-tray-code", "{withdrawal_rows.len()} ENTRIES" }
                }
                if withdrawal_rows.is_empty() {
                    div { class: "ml-card", p { class: "ml-muted", "No withdrawal requests yet." } }
                } else {
                    div { class: "ml-hallmark-register",
                        for (idx, item) in withdrawal_rows.iter().enumerate() {
                            {
                                let row_num = format!("{:02}", idx + 1);
                                let withdrawal_amount_display = format!("₹{:.2}", item.amount_paise as f64 / 100.0);
                                let withdrawal_status_display = item.status.replace('_', " ").to_uppercase();
                                let withdrawal_method_display = if item.method == "online_upi" {
                                    "Instant VPA".to_string()
                                } else if item.method == "offline_manual" {
                                    "Bank transfer".to_string()
                                } else {
                                    item.method.replace('_', " ")
                                };
                                let withdrawal_requested_at = medlive_design_system::format_short_datetime(
                                    item.requested_at.as_deref().unwrap_or(""),
                                );
                                let note_text = item.admin_note.as_ref().map(|n| format!("Note: {n}"));
                                let ref_text = item.transfer_reference.as_ref().map(|r| format!("Ref: {r}"));
                                rsx! {
                                    div { key: "{item.id}", class: "ml-hallmark-row",
                                        span { class: "ml-hallmark-idx", "{row_num}" }
                                        div { class: "ml-hallmark-row-body",
                                            div { class: "ml-hallmark-row-top",
                                                span { class: "ml-hallmark-row-name", "{withdrawal_method_display}" }
                                            }
                                            div { class: "ml-hallmark-row-sub", "{withdrawal_requested_at}" }
                                            if let Some(ref_val) = ref_text {
                                                div { class: "ml-hallmark-row-meta", "{ref_val}" }
                                            }
                                            if let Some(note_val) = note_text {
                                                div { class: "ml-hallmark-row-meta", "{note_val}" }
                                            }
                                        }
                                        div { class: "ml-hallmark-row-end",
                                            span { class: "ml-hallmark-fee", "{withdrawal_amount_display}" }
                                            span { class: "ml-hallmark-row-meta", "{withdrawal_status_display}" }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                div { class: "ml-hallmark-emr-bar",
                    div {
                        span { class: "ml-hallmark-tray-code", "SETTLEMENT LEDGER" }
                        h2 { class: "ml-section-title", style: "margin:2px 0 0;", "Transactions" }
                    }
                }
                {
                    let visible_ledger: Vec<_> = ledger_rows
                        .iter()
                        .filter(|entry| entry.entry_type != "consultation_pending_payment")
                        .collect();
                    if visible_ledger.is_empty() {
                        rsx! { div { class: "ml-card", p { class: "ml-muted", "No ledger entries yet." } } }
                    } else {
                        rsx! {
                            div { class: "ml-txn-list",
                                for entry in visible_ledger {
                                    {
                                        let is_credit = entry.amount_paise >= 0;
                                        let entry_label = if entry.entry_type == "consultation_credit" {
                                            "Received for consultation".to_string()
                                        } else if entry.entry_type == "withdrawal" || entry.entry_type == "withdrawal_debit" {
                                            "Wallet payout".to_string()
                                        } else {
                                            let raw = entry.entry_type.replace('_', " ");
                                            let mut chars = raw.chars();
                                            match chars.next() {
                                                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                                                None => "Ledger entry".to_string(),
                                            }
                                        };
                                        let entry_amount = if is_credit {
                                            format!("+₹{:.2}", entry.amount_paise as f64 / 100.0)
                                        } else {
                                            format!("-₹{:.2}", entry.amount_paise.abs() as f64 / 100.0)
                                        };
                                        let entry_description = entry.description.clone().unwrap_or_default();
                                        let hide_description = entry.entry_type == "consultation_credit"
                                            || entry_description.eq_ignore_ascii_case("direct credit from patient medlive wallet")
                                            || entry_description.trim().is_empty();
                                        let entry_created_at = medlive_design_system::format_short_datetime(
                                            entry.created_at.as_deref().unwrap_or(""),
                                        );
                                        rsx! {
                                            div { key: "{entry.id}", class: "ml-txn-row",
                                                div { class: if is_credit { "ml-txn-icon is-credit" } else { "ml-txn-icon is-debit" },
                                                    if is_credit {
                                                        svg { width: "20", height: "20", view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "2.3", stroke_linecap: "round", stroke_linejoin: "round",
                                                            path { d: "M17 7L7 17" }
                                                            path { d: "M17 17H7V7" }
                                                        }
                                                    } else {
                                                        svg { width: "20", height: "20", view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "2.3", stroke_linecap: "round", stroke_linejoin: "round",
                                                            path { d: "M7 17L17 7" }
                                                            path { d: "M7 7h10v10" }
                                                        }
                                                    }
                                                }
                                                div { class: "ml-txn-body",
                                                    span { class: "ml-txn-title", "{entry_label}" }
                                                    if !hide_description {
                                                        span { class: "ml-txn-sub", "{entry_description}" }
                                                    }
                                                    span { class: "ml-txn-sub", "{entry_created_at}" }
                                                }
                                                div { class: "ml-txn-right",
                                                    span { class: if is_credit { "ml-txn-amt is-credit" } else { "ml-txn-amt is-debit" }, "{entry_amount}" }
                                                    span { class: if is_credit { "ml-txn-status is-credit" } else { "ml-txn-status" },
                                                        if is_credit {
                                                            svg { width: "12", height: "12", view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "2.6", stroke_linecap: "round", stroke_linejoin: "round",
                                                                path { d: "M20 6L9 17l-5-5" }
                                                            }
                                                            span { "Credited" }
                                                        } else {
                                                            span { "Debited" }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            }
        },
        DoctorTab::Profile => {
            let doctor_name = current_profile.full_name.clone();
            let doctor_initial = doctor_name
                .chars()
                .next()
                .map(|ch| ch.to_ascii_uppercase().to_string())
                .unwrap_or_else(|| "D".to_string());
            let doctor_exp_label = format!("{} yrs", current_profile.years_experience);
            let active_section = profile_section();
            let edit_open = active_section.as_deref() == Some("edit");
            let gps_open = active_section.as_deref() == Some("gps");
            let sig_open = active_section.as_deref() == Some("signature");
            let creds_open = active_section.as_deref() == Some("credentials");
            let has_signature = current_profile.signature_storage_path.is_some();
            let gps_subtitle = if !has_geolocated_service_areas {
                "Tap to set clinic coordinates for nearby patient matching".to_string()
            } else {
                clinic_locality.clone()
            };
            rsx! {
                section { class: "ml-care-main is-subtab", key: "{214}",
                    div { class: "ml-page-top",
                        h1 { class: "ml-page-heading", "Account" }
                    }
                    div { class: "ml-acct-hero",
                        div { class: "ml-acct-hero-top",
                            div { class: "ml-acct-avatar", "{doctor_initial}" }
                            div { class: "ml-acct-identity",
                                h2 { class: "ml-acct-name", "Dr. {doctor_name}" }
                                p { class: "ml-acct-sub", "{doctor_registration} · {doctor_council}" }
                            }
                            button {
                                class: "ml-acct-edit-btn",
                                onclick: move |_| {
                                    if profile_section().as_deref() == Some("edit") {
                                        profile_section.set(None);
                                    } else {
                                        profile_section.set(Some("edit".to_string()));
                                    }
                                },
                                if edit_open { "Close" } else { "Edit" }
                            }
                        }
                        div { class: "ml-acct-meta-strip",
                            div { class: "ml-acct-meta-cell",
                                span { class: "ml-acct-meta-label", "Mobile" }
                                span { class: "ml-acct-meta-val", "{doctor_phone}" }
                            }
                            div { class: "ml-acct-meta-cell",
                                span { class: "ml-acct-meta-label", "Experience" }
                                span { class: "ml-acct-meta-val", "{doctor_exp_label}" }
                            }
                            div { class: "ml-acct-meta-cell",
                                span { class: "ml-acct-meta-label", "Clinic" }
                                span { class: "ml-acct-meta-val", "{clinic_locality}" }
                            }
                        }
                        if edit_open {
                            div { class: "ml-acct-drawer", style: "margin-top:4px;border-radius:14px;border:1px solid var(--color-border);",
                                label { "Full name" }
                                input { value: "{full_name}", oninput: move |e| full_name.set(e.value()) }
                                label { "Phone number" }
                                input { value: "{phone}", oninput: move |e| phone.set(e.value()) }
                                label { "Professional biography" }
                                textarea { rows: 3, value: "{bio}", oninput: move |e| bio.set(e.value()) }
                                label { "Years of experience" }
                                input { r#type: "number", value: "{years_experience}", oninput: move |e| years_experience.set(e.value()) }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: profile_saving(),
                                    onclick: move |_| {
                                        let c = client.read().as_ref().cloned(); let s = session();
                                        let input = DoctorProfileInput {
                                            full_name: full_name().trim().to_string(),
                                            phone: { let v = phone().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                            bio: { let v = bio().trim().to_string(); if v.is_empty() { None } else { Some(v) } },
                                            years_experience: years_experience().parse::<i16>().unwrap_or(0).clamp(0, 70),
                                            registration_number: profile_registration_for_update.clone(),
                                            registration_council: profile_council_for_update.clone(),
                                        };
                                        profile_saving.set(true); error.set(String::new());
                                        spawn(async move {
                                            if input.full_name.trim().len() < 2 {
                                                error.set("Enter a valid full name.".to_string());
                                            } else if let (Some(c), Some(s)) = (c, s) {
                                                match c.update_doctor_profile(&s, &input).await {
                                                    Ok((updated_session, updated_profile)) => {
                                                        session.set(Some(updated_session)); profile.set(Some(updated_profile));
                                                        profile_section.set(None);
                                                        notice.set("Profile details saved.".to_string());
                                                    }
                                                    Err(err) => error.set(err.to_string()),
                                                }
                                            }
                                            profile_saving.set(false);
                                        });
                                    },
                                    if profile_saving() { "Saving profile…" } else { "Save profile" }
                                }
                            }
                        }
                    }
                    if !notice().is_empty() { div { class: "ml-alert ml-alert--success", "{notice}" } }
                    if !error().is_empty() { div { class: "ml-alert ml-alert--error", "{error}" } }
                    p { class: "ml-acct-group-title", "Practice & Earnings" }
                    div { class: "ml-acct-menu",
                        AccountMenuRow {
                            icon: ClinicalIcon::PhoneCall,
                            title: "Calls".to_string(),
                            subtitle: Some("Active & assigned patient consultations".to_string()),
                            trailing_badge: Some(format!("{active_cases_count} active")),
                            on_click: move |_| selected.set(DoctorTab::Consultations),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Location,
                            title: "Clinic GPS".to_string(),
                            subtitle: Some(gps_subtitle),
                            trailing_badge: if !has_geolocated_service_areas { Some("Setup".to_string()) } else { Some(format!("{} km", service_area_rows.first().map(|a| a.radius_km.round() as i32).unwrap_or(15))) },
                            expanded: gps_open,
                            on_click: move |_| {
                                if profile_section().as_deref() == Some("gps") {
                                    profile_section.set(None);
                                } else {
                                    profile_section.set(Some("gps".to_string()));
                                }
                            },
                        }
                        if gps_open {
                            div { class: "ml-acct-drawer",
                                p { class: "ml-small ml-muted", "Set the clinic centre and maximum patient radius used for live GPS matching." }
                                label { "Locality" }
                                input { value: "{service_locality_input}", placeholder: "Locality / neighbourhood", oninput: move |e| service_locality_input.set(e.value()) }
                                label { "City" }
                                input { value: "{service_city_input}", placeholder: "City", oninput: move |e| service_city_input.set(e.value()) }
                                label { "State" }
                                input { value: "{service_state_input}", placeholder: "State", oninput: move |e| service_state_input.set(e.value()) }
                                button {
                                    class: "ml-button ml-button--secondary ml-button--block",
                                    disabled: location_loading(),
                                    onclick: move |_| {
                                        location_status.set(String::new());
                                        location_loading.set(true);
                                        spawn(async move {
                                            let result = Geolocation::get_current_position_with_permission_request_async(PositionOptions {
                                                enable_high_accuracy: true,
                                                timeout: 12_000,
                                                maximum_age: 30_000,
                                            }).await;
                                            match result {
                                                Ok(position) => {
                                                    service_area_latitude.set(position.coords.latitude.to_string());
                                                    service_area_longitude.set(position.coords.longitude.to_string());
                                                    location_status.set(format!("Clinic coordinates captured. Accuracy about {:.0} metres.", position.coords.accuracy));
                                                }
                                                Err(err) => location_status.set(format!("Could not read location: {err}. Grant permission or enter coordinates manually.")),
                                            }
                                            location_loading.set(false);
                                        });
                                    },
                                    if location_loading() { "Getting location…" } else { "Use this device's location" }
                                }
                                label { "Latitude" }
                                input { r#type: "number", value: "{service_area_latitude}", placeholder: "e.g. 22.5726", oninput: move |e| service_area_latitude.set(e.value()) }
                                label { "Longitude" }
                                input { r#type: "number", value: "{service_area_longitude}", placeholder: "e.g. 88.3639", oninput: move |e| service_area_longitude.set(e.value()) }
                                label { "Service radius in kilometres" }
                                input { r#type: "number", min: "1", max: "100", value: "{service_area_radius}", oninput: move |e| service_area_radius.set(e.value()) }
                                if !location_status().is_empty() { p { class: "ml-small ml-muted", "{location_status}" } }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: service_area_saving(),
                                    onclick: move |_| {
                                        let c = client.read().as_ref().cloned(); let s = session();
                                        let input = DoctorServiceAreaInput {
                                            locality: service_locality_input().trim().to_string(),
                                            city: service_city_input().trim().to_string(),
                                            state: service_state_input().trim().to_string(),
                                            latitude: service_area_latitude().parse::<f64>().unwrap_or(f64::NAN),
                                            longitude: service_area_longitude().parse::<f64>().unwrap_or(f64::NAN),
                                            radius_km: service_area_radius().parse::<f64>().unwrap_or(f64::NAN),
                                        };
                                        service_area_saving.set(true); error.set(String::new());
                                        spawn(async move {
                                            if let (Some(c), Some(s)) = (c, s) {
                                                match c.upsert_doctor_service_area(&s, &input).await {
                                                    Ok((updated_session, area)) => {
                                                        session.set(Some(updated_session));
                                                        let mut rows = service_areas();
                                                        rows.retain(|item| item.id != area.id);
                                                        rows.insert(0, area);
                                                        service_areas.set(rows);
                                                        notice.set("Clinic service area saved. Nearby matching can now include this location.".to_string());
                                                    }
                                                    Err(err) => error.set(err.to_string()),
                                                }
                                            }
                                            service_area_saving.set(false);
                                        });
                                    },
                                    if service_area_saving() { "Saving service area…" } else { "Save clinic service area" }
                                }
                                if !has_geolocated_service_areas {
                                    p { class: "ml-small ml-muted", "No geolocated clinic areas saved yet." }
                                } else {
                                    for area in service_area_rows.iter() {
                                        div { class: "ml-request-card",
                                            strong { "{area.locality}, {area.city}, {area.state}" }
                                            p { class: "ml-small ml-muted", "Radius: {area.radius_km:.0} km · {area.latitude.unwrap_or_default():.5}, {area.longitude.unwrap_or_default():.5}" }
                                        }
                                    }
                                }
                            }
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Wallet,
                            title: "Wallet".to_string(),
                            subtitle: Some("Earnings, ledger & withdrawal requests".to_string()),
                            trailing_badge: Some(wallet_available_display.clone()),
                            on_click: move |_| selected.set(DoctorTab::Earnings),
                        }
                    }
                    p { class: "ml-acct-group-title", "Verification & Credentials" }
                    div { class: "ml-acct-menu",
                        AccountMenuRow {
                            icon: ClinicalIcon::Prescription,
                            title: "Prescription Signature".to_string(),
                            subtitle: Some(if has_signature { "Signature image saved for issued prescriptions".to_string() } else { "Upload PNG or JPG signature image".to_string() }),
                            trailing_badge: Some(if has_signature { "Saved".to_string() } else { "Setup".to_string() }),
                            expanded: sig_open,
                            on_click: move |_| {
                                if profile_section().as_deref() == Some("signature") {
                                    profile_section.set(None);
                                } else {
                                    profile_section.set(Some("signature".to_string()));
                                }
                            },
                        }
                        if sig_open {
                            div { class: "ml-acct-drawer",
                                if has_signature {
                                    p { class: "ml-small ml-muted", "A signature image is saved and will appear on newly issued prescriptions." }
                                } else {
                                    p { class: "ml-small ml-muted", "No prescription signature has been uploaded yet." }
                                }
                                if medlive_location::is_native_file_picker_available() {
                                    button {
                                        class: "ml-file-trigger",
                                        disabled: signature_upload_busy(),
                                        onclick: move |_| {
                                            let c = client.read().as_ref().cloned();
                                            let active_session = session();
                                            signature_upload_error.set(String::new());
                                            signature_upload_notice.set(String::new());
                                            signature_upload_busy.set(true);
                                            spawn(async move {
                                                match medlive_location::pick_file_async(&["image/png", "image/jpeg"], 2 * 1024 * 1024).await {
                                                    Ok(Some(picked)) => {
                                                        if let (Some(c), Some(active_session)) = (c, active_session) {
                                                            let upload = DoctorSignatureUpload { file_name: picked.name, mime_type: picked.mime_type, bytes: picked.bytes };
                                                            match c.upload_doctor_signature(&active_session, &upload).await {
                                                                Ok((updated_session, updated_profile)) => {
                                                                    session.set(Some(updated_session));
                                                                    profile.set(Some(updated_profile));
                                                                    signature_upload_notice.set("Prescription signature saved.".to_string());
                                                                }
                                                                Err(err) => signature_upload_error.set(err.to_string()),
                                                            }
                                                        } else {
                                                            signature_upload_error.set("Sign in again before uploading your signature.".to_string());
                                                        }
                                                    }
                                                    Ok(None) => {}
                                                    Err(err) => signature_upload_error.set(err.to_string()),
                                                }
                                                signature_upload_busy.set(false);
                                            });
                                        },
                                        SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                        span { if signature_upload_busy() { "Saving signature…" } else { "Choose PNG or JPG signature" } }
                                    }
                                } else {
                                    label { class: "ml-file-trigger",
                                        SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                        span { if signature_upload_busy() { "Saving signature…" } else { "Choose PNG or JPG signature" } }
                                        input {
                                            class: "ml-file-input-hidden",
                                            r#type: "file",
                                            accept: ".png,.jpg,.jpeg,image/png,image/jpeg",
                                            disabled: signature_upload_busy(),
                                            onchange: move |event| {
                                                let files = event.files();
                                                let c = client.read().as_ref().cloned();
                                                let active_session = session();
                                                signature_upload_error.set(String::new());
                                                signature_upload_notice.set(String::new());
                                                for file in files {
                                                    if file.size() == 0 || file.size() > 2 * 1024 * 1024 {
                                                        signature_upload_error.set("Choose a PNG or JPG signature image smaller than 2 MB.".to_string());
                                                        break;
                                                    }
                                                    let file_name = file.name();
                                                    let mime_type = file.content_type().unwrap_or_else(|| match file_name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
                                                        "png" => "image/png".to_string(),
                                                        "jpg" | "jpeg" => "image/jpeg".to_string(),
                                                        _ => "application/octet-stream".to_string(),
                                                    });
                                                    if !matches!(mime_type.as_str(), "image/png" | "image/jpeg") {
                                                        signature_upload_error.set("Only PNG and JPG signature images are accepted.".to_string());
                                                        break;
                                                    }
                                                    signature_upload_busy.set(true);
                                                    spawn(async move {
                                                        match file.read_bytes().await {
                                                            Ok(bytes) => {
                                                                if let (Some(c), Some(active_session)) = (c, active_session) {
                                                                    let upload = DoctorSignatureUpload { file_name, mime_type, bytes: bytes.to_vec() };
                                                                    match c.upload_doctor_signature(&active_session, &upload).await {
                                                                        Ok((updated_session, updated_profile)) => {
                                                                            session.set(Some(updated_session));
                                                                            profile.set(Some(updated_profile));
                                                                            signature_upload_notice.set("Prescription signature saved.".to_string());
                                                                        }
                                                                        Err(err) => signature_upload_error.set(err.to_string()),
                                                                    }
                                                                } else {
                                                                    signature_upload_error.set("Sign in again before uploading your signature.".to_string());
                                                                }
                                                            }
                                                            Err(_) => signature_upload_error.set("The selected signature image could not be read.".to_string()),
                                                        }
                                                        signature_upload_busy.set(false);
                                                    });
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                }
                                if signature_upload_busy() { p { class: "ml-small ml-muted", "Saving signature…" } }
                                if !signature_upload_error().is_empty() { div { class: "ml-alert ml-alert--error", role: "alert", "{signature_upload_error}" } }
                                if !signature_upload_notice().is_empty() { div { class: "ml-alert ml-alert--success", role: "status", "{signature_upload_notice}" } }
                            }
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::ShieldCheck,
                            title: "Professional Credentials".to_string(),
                            subtitle: Some("Registration proof, degrees & certificates".to_string()),
                            trailing_badge: Some(format!("{} files", credential_rows.len())),
                            expanded: creds_open,
                            on_click: move |_| {
                                if profile_section().as_deref() == Some("credentials") {
                                    profile_section.set(None);
                                } else {
                                    profile_section.set(Some("credentials".to_string()));
                                }
                            },
                        }
                        if creds_open {
                            div { class: "ml-acct-drawer",
                                p { class: "ml-small ml-muted", "Private credential locker (PDF, JPEG, PNG under 20 MB)." }
                                label { "Document title" }
                                input { value: "{credential_title}", placeholder: "e.g. Medical registration certificate", oninput: move |e| credential_title.set(e.value()) }
                                label { "Credential type" }
                                select {
                                    value: "{credential_type}",
                                    oninput: move |e| credential_type.set(e.value()),
                                    option { value: "medical_registration", "Medical registration" }
                                    option { value: "degree", "Medical degree" }
                                    option { value: "identity", "Identity document" }
                                    option { value: "specialty_certificate", "Speciality certificate" }
                                    option { value: "other", "Other" }
                                }
                                if medlive_location::is_native_file_picker_available() {
                                    button {
                                        class: "ml-file-trigger",
                                        disabled: credential_uploading(),
                                        onclick: move |_| {
                                            let active_session = session();
                                            let c = client.read().as_ref().cloned();
                                            let title = credential_title().trim().to_string();
                                            let credential_type = credential_type();
                                            credential_error.set(None);
                                            credential_notice.set(None);
                                            if title.is_empty() {
                                                credential_error.set(Some("Enter a document title before choosing a file.".to_string()));
                                                return;
                                            }
                                            credential_uploading.set(true);
                                            spawn(async move {
                                                match medlive_location::pick_file_async(&["application/pdf", "image/jpeg", "image/png"], 20 * 1024 * 1024).await {
                                                    Ok(Some(picked)) => {
                                                        if let (Some(c), Some(active_session)) = (c, active_session) {
                                                            let input = DoctorCredentialUpload {
                                                                credential_type: credential_type.clone(),
                                                                title: title.clone(),
                                                                file_name: picked.name,
                                                                mime_type: picked.mime_type,
                                                                bytes: picked.bytes,
                                                            };
                                                            match c.upload_doctor_credential(&active_session, &input).await {
                                                                Ok((updated_session, credential)) => {
                                                                    session.set(Some(updated_session));
                                                                    let mut rows = credentials();
                                                                    rows.insert(0, credential);
                                                                    credentials.set(rows);
                                                                    credential_title.set(String::new());
                                                                    credential_notice.set(Some("Credential document uploaded and submitted for review.".to_string()));
                                                                }
                                                                Err(err) => credential_error.set(Some(err.to_string())),
                                                            }
                                                        } else {
                                                            credential_error.set(Some("Sign in again to upload credentials.".to_string()));
                                                        }
                                                    }
                                                    Ok(None) => {}
                                                    Err(err) => credential_error.set(Some(err.to_string())),
                                                }
                                                credential_uploading.set(false);
                                            });
                                        },
                                        SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                        span { if credential_uploading() { "Uploading credential…" } else { "Choose PDF or image" } }
                                    }
                                } else {
                                    label { class: "ml-file-trigger",
                                        SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                        span { if credential_uploading() { "Uploading credential…" } else { "Choose PDF or image" } }
                                        input {
                                            class: "ml-file-input-hidden",
                                            r#type: "file",
                                            accept: ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png",
                                            disabled: credential_uploading(),
                                            onchange: move |event| {
                                                let files = event.files();
                                                let active_session = session();
                                                let c = client.read().as_ref().cloned();
                                                let title = credential_title().trim().to_string();
                                                let credential_type = credential_type();
                                                credential_error.set(None);
                                                credential_notice.set(None);
                                                if title.is_empty() {
                                                    credential_error.set(Some("Enter a document title before choosing a file.".to_string()));
                                                    return;
                                                }
                                                credential_uploading.set(true);
                                                spawn(async move {
                                                    if let (Some(c), Some(active_session)) = (c, active_session) {
                                                        for file in files {
                                                            if file.size() == 0 || file.size() > 20 * 1024 * 1024 {
                                                                credential_error.set(Some("Files must be smaller than 20 MB.".to_string()));
                                                                continue;
                                                            }
                                                            let file_name = file.name();
                                                            let mime_type = file.content_type().unwrap_or_else(|| match file_name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
                                                                "pdf" => "application/pdf".to_string(),
                                                                "jpg" | "jpeg" => "image/jpeg".to_string(),
                                                                "png" => "image/png".to_string(),
                                                                _ => "application/octet-stream".to_string(),
                                                            });
                                                            let bytes = match file.read_bytes().await {
                                                                Ok(bytes) => bytes,
                                                                Err(_) => {
                                                                    credential_error.set(Some("The selected file could not be read.".to_string()));
                                                                    continue;
                                                                }
                                                            };
                                                            let input = DoctorCredentialUpload {
                                                                credential_type: credential_type.clone(),
                                                                title: title.clone(),
                                                                file_name,
                                                                mime_type,
                                                                bytes: bytes.to_vec(),
                                                            };
                                                            match c.upload_doctor_credential(&active_session, &input).await {
                                                                Ok((updated_session, credential)) => {
                                                                    session.set(Some(updated_session));
                                                                    let mut rows = credentials();
                                                                    rows.insert(0, credential);
                                                                    credentials.set(rows);
                                                                    credential_title.set(String::new());
                                                                    credential_notice.set(Some("Credential document uploaded and submitted for review.".to_string()));
                                                                }
                                                                Err(err) => credential_error.set(Some(err.to_string())),
                                                            }
                                                        }
                                                    } else {
                                                        credential_error.set(Some("Sign in again to upload credentials.".to_string()));
                                                    }
                                                    credential_uploading.set(false);
                                                });
                                            }
                                        }
                                    }
                                }
                                if credential_uploading() { p { class: "ml-small ml-muted", "Uploading your credential…" } }
                                if let Some(message) = credential_notice() { div { class: "ml-alert ml-alert--success", "{message}" } }
                                if let Some(message) = credential_error() { div { class: "ml-alert ml-alert--error", "{message}" } }
                                if credentials().is_empty() {
                                    p { class: "ml-small ml-muted", "No credential documents submitted yet." }
                                } else {
                                    {credential_rows.iter().map(|credential| {
                                        let credential_id = credential.id.clone();
                                        let credential_title_value = credential.title.clone();
                                        let credential_status = credential.review_status.clone();
                                        let credential_type_label = credential.credential_type.replace('_', " ");
                                        rsx! {
                                        div { class: "ml-profile-row",
                                            div { style: "flex:1",
                                                strong { "{credential_title_value}" }
                                                p { class: "ml-small ml-muted", "{credential_type_label}" }
                                            }
                                            if credential_status != "approved" {
                                                StatusPill { label: credential_status.to_uppercase(), tone: Some(if credential_status == "rejected" { "danger" } else { "warning" }.to_string()) }
                                            }
                                            button {
                                                class: "ml-button ml-button--secondary",
                                                onclick: move |_| {
                                                    let c = client.read().as_ref().cloned(); let s = session(); let id = credential_id.clone();
                                                    spawn(async move {
                                                        if let (Some(c), Some(s)) = (c, s) {
                                                            match c.signed_doctor_credential_url(&s, &id).await {
                                                                Ok((updated_session, url)) => {
                                                                    session.set(Some(updated_session));
                                                                    credential_signed_url.set(Some(url));
                                                                }
                                                                Err(err) => credential_error.set(Some(err.to_string())),
                                                            }
                                                        }
                                                    });
                                                },
                                                "View"
                                            }
                                        }
                                        }
                                    })}
                                }
                                if let Some(url) = credential_signed_url() {
                                    a { class: "ml-button ml-button--secondary ml-button--block", href: "{url}", target: "_blank", rel: "noopener", "Open selected credential" }
                                    p { class: "ml-small ml-muted", "This private link expires after five minutes." }
                                }
                            }
                        }
                    }
                    p { class: "ml-acct-group-title", "Help & Legal" }
                    div { class: "ml-acct-menu",
                        AccountMenuRow {
                            icon: ClinicalIcon::HelpCircle,
                            title: "Help & Support".to_string(),
                            subtitle: Some("Raise a practitioner support request".to_string()),
                            on_click: move |_| { support_error.set(None); support_notice.set(None); info_page.set(Some("contact".to_string())); },
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Info,
                            title: "About Medlive Care".to_string(),
                            subtitle: Some("Practitioner platform & clinical model".to_string()),
                            on_click: move |_| info_page.set(Some("about".to_string())),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Lock,
                            title: "Privacy policy".to_string(),
                            subtitle: Some("Data security & confidentiality".to_string()),
                            on_click: move |_| info_page.set(Some("privacy".to_string())),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Records,
                            title: "Terms and conditions".to_string(),
                            subtitle: Some("Practitioner & consultation terms".to_string()),
                            on_click: move |_| info_page.set(Some("terms".to_string())),
                        }
                    }
                    button {
                        class: "ml-acct-logout",
                        disabled: loading(),
                        onclick: move |_| {
                            document::eval(AUDIO_CTX_UNLOCK_JS);
                            let c = client.read().as_ref().cloned(); let active_session = session();
                            let fcm_token = registered_fcm_token.peek().clone();
                            loading.set(true);
                            error.set(String::new());
                            spawn(async move {
                                if let (Some(c), Some(active_session)) = (c, active_session) {
                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                    let _ = c
                                        .unregister_push_token(
                                            &active_session,
                                            &doctor_url,
                                            &doctor_key,
                                            fcm_token.as_deref(),
                                        )
                                        .await;
                                    if let Err(err) = c.set_doctor_online(&active_session, false).await {
                                        error.set(format!("Could not confirm offline status before sign-out: {err}"));
                                    }
                                    if let Err(err) = c.sign_out(&active_session).await {
                                        error.set(format!("Sign-out request failed: {err}"));
                                    }
                                }
                                registered_push_user.set(None);
                                registered_fcm_token.set(None);
                                session.set(None);
                                profile.set(None);
                                requests.set(Vec::new());
                                ledger.set(Vec::new());
                                wallet.set(None);
                                withdrawals.set(Vec::new());
                                credentials.set(Vec::new());
                                credential_signed_url.set(None);
                                service_areas.set(Vec::new());
                                detected_locality.set(None);
                                service_area_latitude.set(String::new());
                                service_area_longitude.set(String::new());
                                active_consultation_id.set(None);
                                active_audio_call.set(None);
                                audio_call_status.set("not connected".to_string());
                                audio_call_error.set(String::new());
                                chat_messages.set(Vec::new());
                                chat_input.set(String::new());
                                clinical_note.set(None);
                                prescriptions.set(Vec::new());
                                prescription_signature_file.set(None);
                                signature_upload_busy.set(false);
                                signature_upload_error.set(String::new());
                                signature_upload_notice.set(String::new());
                                note_subjective.set(String::new());
                                note_objective.set(String::new());
                                note_assessment.set(String::new());
                                note_plan.set(String::new());
                                prescription_diagnosis.set(String::new());
                                prescription_medicines.set(String::new());
                                prescription_instructions.set(String::new());
                                prescription_follow_up.set(String::new());
                                audio_call_muted.set(false);
                                loading.set(false);
                            });
                        },
                        span { "Sign out" }
                    }
                    button {
                        class: "ml-acct-delete",
                        disabled: loading() || delete_busy(),
                        onclick: move |_| {
                            error.set(String::new());
                            delete_confirmed.set(false);
                            delete_modal_open.set(true);
                        },
                        span { "Delete account" }
                    }
                    p { class: "ml-acct-version", "•MedLive Care• · Version 0.1.0" }
                }
            }
        },
    };

    rsx! {
        style { "{styles()}" }
        div { class: "ml-care-app",
            if selected() == DoctorTab::Overview && info_page().is_none() {
                header { class: "ml-care-topbar",
                    div { class: "ml-loc-row",
                        button {
                            class: "ml-loc-pill",
                            disabled: detecting_location(),
                            onclick: move |_| {
                                detecting_location.set(true);
                                error.set(String::new());
                                spawn(async move {
                                    match medlive_location::detect_current_locality_async(PositionOptions {
                                        enable_high_accuracy: true,
                                        timeout: 10_000,
                                        maximum_age: 60_000,
                                    }).await {
                                        Ok(loc) => {
                                            detected_locality.set(Some(loc.label));
                                            service_area_latitude.set(loc.latitude.to_string());
                                            service_area_longitude.set(loc.longitude.to_string());
                                        }
                                        Err(err) => {
                                            error.set(format!("Could not detect current location: {err}"));
                                        }
                                    }
                                    detecting_location.set(false);
                                });
                            },
                            SvgIcon { icon: ClinicalIcon::Location, size: 17 }
                            span { if detecting_location() { "Locating…" } else { "{clinic_locality}" } }
                            span { style: "font-size:12px; color:var(--color-text-tertiary);", "▾" }
                        }
                        div { style: "display:flex;align-items:center;gap:8px;",
                            if current_profile.verification_status != "verified" {
                                StatusPill {
                                    label: "PENDING".to_string(),
                                    tone: Some("warning".to_string()),
                                }
                            }
                            OnlineStatusMorphSwitch {
                                online: is_online,
                                disabled: current_profile.verification_status != "verified" || loading(),
                                on_toggle: move |_| {
                                    let c = client.read().as_ref().cloned(); let s = session(); let next = !is_online;
                                    loading.set(true); error.set(String::new());
                                    spawn(async move {
                                        if let (Some(c), Some(s)) = (c, s) {
                                            match c.set_doctor_online(&s, next).await {
                                                Ok(updated_s) => {
                                                    session.set(Some(updated_s.clone()));
                                                    if let Some(mut p) = profile() { p.is_accepting_requests = next; profile.set(Some(p)); }
                                                    if next {
                                                        if !medlive_location::check_microphone_permission_async().await {
                                                            let _ = medlive_location::request_microphone_permission_async().await;
                                                        }
                                                        if let Ok((next_s, rows)) = c.list_doctor_requests(&updated_s).await {
                                                            session.set(Some(next_s));
                                                            requests.set(rows);
                                                        }
                                                    }
                                                }
                                                Err(err) => error.set(err.to_string()),
                                            }
                                        }
                                        loading.set(false);
                                    });
                                },
                            }
                        }
                    }
                    div { class: "ml-search-action-row",
                        div { class: "ml-search-bar",
                            SvgIcon { icon: ClinicalIcon::Search, size: 17 }
                            input {
                                class: "ml-search-input",
                                r#type: "text",
                                value: "{request_query}",
                                placeholder: "Search patients, calls or wallet",
                                aria_label: "Search patient requests and consultations",
                                oninput: move |event| {
                                    let next_q = event.value();
                                    request_query.set(next_q.clone());
                                    let trimmed = next_q.trim().to_string();
                                    if trimmed.is_empty() {
                                        doctor_search_results.set(Vec::new());
                                        doctor_search_busy.set(false);
                                    } else if let (Some(c), Some(s)) = (client.read().as_ref().cloned(), session()) {
                                        doctor_search_busy.set(true);
                                        spawn(async move {
                                            if let Ok((next_s, rows)) = c.search_doctor_cases(&s, &trimmed, 15).await {
                                                session.set(Some(next_s));
                                                if request_query.peek().trim() == trimmed {
                                                    doctor_search_results.set(rows);
                                                }
                                            }
                                            doctor_search_busy.set(false);
                                        });
                                    }
                                },
                            }
                            if !request_query().trim().is_empty() {
                                button {
                                    class: "ml-search-clear",
                                    onclick: move |_| {
                                        request_query.set(String::new());
                                        doctor_search_results.set(Vec::new());
                                    },
                                    "×"
                                }
                            }
                        }
                    }
                }
            }
            main {
                if let Some(page_name) = info_page() {
                    if page_name == "contact" {
                        ContactPage {
                            app_role: "doctor".to_string(),
                            on_back: move |_| { info_page.set(None); },
                            on_submit: move |data: ContactRequestData| {
                                let c = client.read().as_ref().cloned();
                                let active_session = session();
                                support_busy.set(true);
                                support_error.set(None);
                                support_notice.set(None);
                                spawn(async move {
                                    if let (Some(c), Some(active_session)) = (c, active_session) {
                                        match c.submit_support_request(&active_session, &data.category, &data.subject, &data.message).await {
                                            Ok((updated_session, _request)) => {
                                                session.set(Some(updated_session));
                                                support_notice.set(Some("Your support request was submitted. Keep this account signed in to view future updates.".to_string()));
                                            }
                                            Err(err) => support_error.set(Some(err.to_string())),
                                        }
                                    } else {
                                        support_error.set(Some("Sign in again before sending a support request.".to_string()));
                                    }
                                    support_busy.set(false);
                                });
                            },
                            busy: support_busy(),
                            error: support_error(),
                            notice: support_notice(),
                        }
                    } else {
                        InformationPage {
                            page: page_name,
                            on_back: move |_| { info_page.set(None); },
                        }
                    }
                } else {
                    if let Some(banner) = incoming_offer_banner {
                        {banner}
                    }
                    if let Some(call_banner) = incoming_audio_call_banner {
                        {call_banner}
                    }
                    if !audio_call_error().is_empty() {
                        div { class: "ml-alert ml-alert--warning", role: "alert", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                            span { "{audio_call_error()}" }
                            button {
                                r#type: "button",
                                class: "ml-icon-chip",
                                aria_label: "Dismiss call alert",
                                onclick: move |_| audio_call_error.set(String::new()),
                                "×"
                            }
                        }
                    }
                    if let Some(admin_notif) = active_admin_banner() {
                        {
                            let link = admin_notif.deep_link.clone().unwrap_or_else(|| "home".to_string());
                            let is_urgent = admin_notif.priority == "urgent" || admin_notif.notification_type == "emergency_broadcast";
                            rsx! {
                                div {
                                    class: if is_urgent { "ml-alert ml-alert--error" } else { "ml-card" },
                                    style: "margin-bottom:12px;padding:12px 14px;display:flex;align-items:flex-start;justify-content:space-between;gap:10px;border-radius:16px;",
                                    div { style: "display:grid;gap:4px;min-width:0;flex:1;",
                                        strong { style: "font-size:13.5px;line-height:1.25;", "{admin_notif.title}" }
                                        p { class: "ml-small", style: "margin:0;opacity:0.9;line-height:1.35;", "{admin_notif.body}" }
                                    }
                                    div { style: "display:flex;gap:6px;align-items:center;flex-shrink:0;",
                                        if link != "home" && !link.is_empty() {
                                            button {
                                                r#type: "button",
                                                class: "ml-button ml-button--primary",
                                                style: "width:auto;min-height:32px;padding:0 10px;font-size:12px;",
                                                onclick: move |_| {
                                                    match link.as_str() {
                                                        "doctor_requests" => selected.set(DoctorTab::Requests),
                                                        "doctor_consultations" => selected.set(DoctorTab::Consultations),
                                                        "doctor_earnings" => selected.set(DoctorTab::Earnings),
                                                        "doctor_profile" => selected.set(DoctorTab::Profile),
                                                        "qa" => qa_desk_open.set(true),
                                                        _ => selected.set(DoctorTab::Overview),
                                                    }
                                                    active_admin_banner.set(None);
                                                },
                                                "Open"
                                            }
                                        }
                                        button {
                                            r#type: "button",
                                            class: "ml-button ml-button--secondary",
                                            style: "width:auto;min-height:32px;padding:0 10px;font-size:12px;",
                                            onclick: move |_| active_admin_banner.set(None),
                                            "Dismiss"
                                        }
                                    }
                                }
                            }
                        }
                    }
                    {page}
                }
            }
            nav { class: "ml-care-nav", aria_label: "Doctor navigation",
                BottomTabButton {
                    icon: ClinicalIcon::Home,
                    label: "Home".to_string(),
                    active: selected() == DoctorTab::Overview,
                    base_class: "ml-care-nav-item".to_string(),
                    icon_wrap_class: "ml-care-nav-icon".to_string(),
                    on_click: move |_| selected.set(DoctorTab::Overview),
                }
                BottomTabButton {
                    icon: ClinicalIcon::Queue,
                    label: "Requests".to_string(),
                    active: selected() == DoctorTab::Requests,
                    base_class: "ml-care-nav-item".to_string(),
                    icon_wrap_class: "ml-care-nav-icon".to_string(),
                    badge_count: if pending_count > 0 { Some(pending_count) } else { None },
                    on_click: move |_| selected.set(DoctorTab::Requests),
                }
                BottomTabButton {
                    icon: ClinicalIcon::PhoneCall,
                    label: "Calls".to_string(),
                    active: selected() == DoctorTab::Consultations,
                    base_class: "ml-care-nav-item".to_string(),
                    icon_wrap_class: "ml-care-nav-icon".to_string(),
                    badge_count: if active_cases_count > 0 { Some(active_cases_count) } else { None },
                    on_click: move |_| selected.set(DoctorTab::Consultations),
                }
                BottomTabButton {
                    icon: ClinicalIcon::Wallet,
                    label: "Earnings".to_string(),
                    active: selected() == DoctorTab::Earnings,
                    base_class: "ml-care-nav-item".to_string(),
                    icon_wrap_class: "ml-care-nav-icon".to_string(),
                    on_click: move |_| selected.set(DoctorTab::Earnings),
                }
                BottomTabButton {
                    icon: ClinicalIcon::User,
                    label: "Profile".to_string(),
                    active: selected() == DoctorTab::Profile,
                    base_class: "ml-care-nav-item".to_string(),
                    icon_wrap_class: "ml-care-nav-icon".to_string(),
                    on_click: move |_| selected.set(DoctorTab::Profile),
                }
            }
            if let Some((pop_patient, pop_paise, pop_pay)) = completed_celebration() {
                div { class: "ml-celebrate-overlay", role: "dialog", "aria-modal": "true",
                    div { class: "ml-celebrate-card",
                        div { class: "ml-celebrate-head",
                            div { class: "ml-celebrate-badge",
                                svg { width: "24", height: "24", view_box: "0 0 24 24", fill: "none",
                                    path {
                                        class: "ml-celebrate-check",
                                        d: "M5 12.5L9.5 17L19 7.5",
                                        stroke: "currentColor",
                                        stroke_width: "2.6",
                                        stroke_linecap: "round",
                                        stroke_linejoin: "round",
                                    }
                                }
                            }
                            div { style: "min-width:0;flex:1;",
                                h2 { class: "ml-celebrate-title", "Consultation completed" }
                                p { class: "ml-celebrate-sub", "Care finalized for {pop_patient}" }
                            }
                        }
                        div { class: "ml-celebrate-receipt",
                            if pop_pay == "deferred" || pop_pay == "pending_verification" {
                                div { class: "ml-celebrate-row",
                                    span { class: "ml-celebrate-label", "Pending payment" }
                                    span { class: "ml-celebrate-amount", {format!("₹{:.2} pending", pop_paise as f64 / 100.0)} }
                                }
                                p { class: "ml-small ml-muted", "This amount is not withdrawable yet. It will move to your available earnings after patient payment is verified." }
                            } else {
                                div { class: "ml-celebrate-row",
                                    span { class: "ml-celebrate-label", "Session earning" }
                                    span { class: "ml-celebrate-amount", {format!("+₹{:.2}", pop_paise as f64 / 100.0)} }
                                }
                            }
                            div { class: "ml-celebrate-divider" }
                            div { class: "ml-celebrate-row",
                                span { class: "ml-celebrate-label", "Available wallet balance" }
                                span { class: "ml-celebrate-balance", "{wallet_available_display}" }
                            }
                        }
                        div { class: "ml-celebrate-actions",
                            button {
                                class: "ml-button ml-button--secondary",
                                onclick: move |_| {
                                    completed_celebration.set(None);
                                    selected.set(DoctorTab::Earnings);
                                },
                                "View Wallet"
                            }
                            button {
                                class: "ml-button ml-button--primary",
                                onclick: move |_| completed_celebration.set(None),
                                "Done"
                            }
                        }
                    }
                }
            }
            if delete_modal_open() {
                div {
                    class: "ml-modal-backdrop",
                    role: "dialog",
                    "aria-modal": "true",
                    onclick: move |_| {
                        if !delete_busy() {
                            delete_modal_open.set(false);
                            delete_confirmed.set(false);
                        }
                    },
                    div {
                        class: "ml-modal-sheet",
                        onclick: move |evt| evt.stop_propagation(),
                        h2 { class: "ml-modal-title", "Delete your MedLive Care account?" }
                        p { class: "ml-modal-copy",
                            "Your practitioner profile, credentials, uploaded signature, clinic area, ledger history and sign-in credentials will be permanently deleted. This action cannot be undone."
                        }
                        if !error().is_empty() {
                            div { class: "ml-alert ml-alert--error", role: "alert", "{error}" }
                        }
                        label { class: "ml-consent-row",
                            input {
                                r#type: "checkbox",
                                checked: delete_confirmed(),
                                onchange: move |evt| delete_confirmed.set(evt.checked()),
                            }
                            span { "I understand this permanently deletes my doctor account." }
                        }
                        div { class: "ml-modal-actions",
                            button {
                                class: "ml-button ml-button--secondary",
                                disabled: delete_busy(),
                                onclick: move |_| {
                                    delete_modal_open.set(false);
                                    delete_confirmed.set(false);
                                },
                                "Cancel"
                            }
                            button {
                                class: "ml-button ml-button--danger",
                                disabled: !delete_confirmed() || delete_busy(),
                                onclick: move |_| {
                                    let Some(c) = client.read().as_ref().cloned() else { return; };
                                    let Some(active_session) = session() else { return; };
                                    delete_busy.set(true);
                                    error.set(String::new());
                                    spawn(async move {
                                        match c.delete_doctor_account(&active_session).await {
                                            Ok(()) => {
                                                document::eval("window.medliveAudio?.hangup();");
                                                document::eval(&doctor_ringtone_eval(false));
                                                session.set(None);
                                                profile.set(None);
                                                requests.set(Vec::new());
                                                ledger.set(Vec::new());
                                                wallet.set(None);
                                                withdrawals.set(Vec::new());
                                                credentials.set(Vec::new());
                                                credential_signed_url.set(None);
                                                service_areas.set(Vec::new());
                                                detected_locality.set(None);
                                                service_area_latitude.set(String::new());
                                                service_area_longitude.set(String::new());
                                                active_consultation_id.set(None);
                                                active_audio_call.set(None);
                                                audio_call_status.set("not connected".to_string());
                                                audio_call_error.set(String::new());
                                                chat_messages.set(Vec::new());
                                                chat_input.set(String::new());
                                                clinical_note.set(None);
                                                prescriptions.set(Vec::new());
                                                prescription_signature_file.set(None);
                                                signature_upload_busy.set(false);
                                                signature_upload_error.set(String::new());
                                                signature_upload_notice.set(String::new());
                                                note_subjective.set(String::new());
                                                note_objective.set(String::new());
                                                note_assessment.set(String::new());
                                                note_plan.set(String::new());
                                                prescription_diagnosis.set(String::new());
                                                prescription_medicines.set(String::new());
                                                prescription_instructions.set(String::new());
                                                prescription_follow_up.set(String::new());
                                                audio_call_muted.set(false);
                                                delete_modal_open.set(false);
                                                delete_confirmed.set(false);
                                                selected.set(DoctorTab::Overview);
                                                error.set(String::new());
                                                notice.set("Your account has been permanently deleted.".to_string());
                                            }
                                            Err(err) => {
                                                error.set(format!("Could not delete account: {err}"));
                                            }
                                        }
                                        delete_busy.set(false);
                                    });
                                },
                                if delete_busy() { "Deleting…" } else { "Permanently delete account" }
                            }
                        }
                    }
                }
            }
        }
    }
}
