use dioxus::prelude::*;

mod validation;
mod i18n;
use medlive_design_system::{
    clinical_stylesheet, filter_concerns, infer_specialty_for_query, BentoHeroTile, BentoSubTile,
    BottomTabButton, ChatBubble, ClinicalIcon, ClinicalWordmarkFooter, ConcernArtwork, ContactPage,
    ContactRequestData, Emergency112Banner, EmptyState, InformationPage, InlineAlert,
    LiveAudioTranscriberCard, OnboardingCarousel, OnboardingSlide, PeekBannerItem, PeekBannerTone,
    PeekLiveBannerRail, AccountMenuRow, SectionHeading, StatusPill, SvgIcon,
    TranscriptSummaryView, TranscriptTurnView, CLINICAL_CONCERNS,
};
use medlive_location::{Geolocation, PositionOptions, SecureSessionStore};
use medlive_supabase::{
    AudioCallSession, AuthSession, CareCoreAiLog, CommunityQaQuestion, ConsultationMessage,
    ConsultationRequestInput, LiveCoordinateSample, MatchedDoctorSummary, PatientConsultation,
    PatientHealthRecord, PatientHealthRecordUpload, PatientProfile, PatientProfileInput,
    SignUpOutcome, SupabaseClient, SupabaseError, TranscriptSegment, TranscriptSummary,
    VerifiedDoctor,
};
use crate::validation::{
    normalize_email, normalize_phone, validate_full_name, validate_locality, validate_password,
};

const TERMS_VERSION: &str = "medlive-terms-draft-v1";
const PRIVACY_VERSION: &str = "medlive-privacy-draft-v1";
const AUDIO_CTX_UNLOCK_JS: &str = r#"(() => { try { const C = window.AudioContext || window.webkitAudioContext; if (!C) return; if (!window.__medliveAudioUnlockCtx || window.__medliveAudioUnlockCtx.state === 'closed') { window.__medliveAudioUnlockCtx = new C(); } if (window.__medliveAudioUnlockCtx.state === 'suspended') { window.__medliveAudioUnlockCtx.resume().catch(() => {}); } } catch (_) {} })();"#;
static PATIENT_BANNER_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn human_patient_call_status(lang: &str, status: &str) -> &'static str {
    let key = match status {
        "connected" | "connection connected" | "remote audio connected" => "On call",
        "network connected" | "network completed" => "Audio connected",
        "network checking" | "connection connecting" => "Connecting…",
        "requesting microphone" => "Accessing microphone…",
        "offer sent" | "waiting for offer" => "Connecting audio room…",
        "audio engine ready" => "Ready",
        "ringing" => "Ringing…",
        "connecting" => "Connecting audio…",
        "reconnecting" => "Reconnecting…",
        "failed" | "call failed" => "Audio connection failed",
        "ended" | "call declined" => "Call ended",
        "not connected" => "Preparing audio room",
        _ => "Audio consultation",
    };
    crate::i18n::tr(lang, key)
}

fn decode_stored_patient_bundle(raw: &str) -> Option<(AuthSession, Option<PatientProfile>)> {
    let val: serde_json::Value = serde_json::from_str(raw).ok()?;
    if let Some(session_val) = val.get("session") {
        let session = serde_json::from_value::<AuthSession>(session_val.clone()).ok()?;
        let profile = val
            .get("profile")
            .filter(|v| !v.is_null())
            .and_then(|v| serde_json::from_value::<PatientProfile>(v.clone()).ok());
        Some((session, profile))
    } else {
        let session = serde_json::from_value::<AuthSession>(val).ok()?;
        Some((session, None))
    }
}

fn encode_stored_patient_bundle(
    session: &AuthSession,
    profile: Option<&PatientProfile>,
) -> Option<String> {
    serde_json::to_string(&serde_json::json!({
        "session": session,
        "profile": profile,
    }))
    .ok()
}

fn patient_session_expiring_soon(session: &AuthSession) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(i64::MAX);
    session.expires_at.is_none_or(|exp| exp <= now + 90)
}

fn is_patient_auth_invalid(err: &SupabaseError) -> bool {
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

fn default_curated_qa_items() -> Vec<CommunityQaQuestion> {
    vec![
        CommunityQaQuestion {
            id: "curated-1".to_string(),
            patient_id: None,
            author_label: "Community Question".to_string(),
            specialty: "General Medicine".to_string(),
            question: "I have had mild evening fever and body ache for 2 days with dry cough. Should I start antibiotics or get checked first?".to_string(),
            status: "answered".to_string(),
            views_count: 142,
            helpful_count: 18,
            created_at: Some("5h ago".to_string()),
            answers: vec![medlive_supabase::CommunityQaAnswer {
                id: "curated-a-1".to_string(),
                question_id: "curated-1".to_string(),
                doctor_id: None,
                doctor_name: "Verified Physician".to_string(),
                doctor_specialty: "General Medicine".to_string(),
                answer: "Most 2-day mild viral fevers do not need antibiotics. Track temperature, stay well hydrated, rest, and speak with a physician on audio to check if viral care or testing is needed.".to_string(),
                created_at: None,
            }],
        },
        CommunityQaQuestion {
            id: "curated-2".to_string(),
            patient_id: None,
            author_label: "Community Question".to_string(),
            specialty: "Dermatology".to_string(),
            question: "Itchy red circular patches appeared on my forearm after humid weather. Can I apply an over-the-counter steroid cream?".to_string(),
            status: "answered".to_string(),
            views_count: 96,
            helpful_count: 11,
            created_at: Some("8h ago".to_string()),
            answers: vec![medlive_supabase::CommunityQaAnswer {
                id: "curated-a-2".to_string(),
                question_id: "curated-2".to_string(),
                doctor_id: None,
                doctor_name: "Dermatology Desk".to_string(),
                doctor_specialty: "Dermatology".to_string(),
                answer: "Avoid steroid creams before a doctor inspects the rash — steroid creams can worsen fungal infections. Keep the skin clean and dry and share a photo in consultation chat.".to_string(),
                created_at: None,
            }],
        },
    ]
}

fn doctor_endpoint_config() -> (String, String) {
    (
        option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string(),
        option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string(),
    )
}

fn today_ist_epoch_days() -> i64 {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(1_764_633_600);
    // Offset +05:30 IST so daily step resets happen at local midnight in India.
    (secs + 19_800).div_euclid(86_400)
}

fn civil_from_epoch_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

fn ist_date_iso_days_ago(days_ago: i64) -> String {
    let (y, m, d) = civil_from_epoch_days(today_ist_epoch_days() - days_ago);
    format!("{y:04}-{m:02}-{d:02}")
}

fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn process_patient_remote_notifications(
    cfg: &medlive_supabase::AppRemoteConfig,
    user_id: &str,
    mut active_admin_banner: Signal<Option<medlive_supabase::RecentAdminNotification>>,
) {
    let now_ms = now_unix_ms();
    for item in cfg.recent_notifications.iter().take(12) {
        let audience = item.audience.as_str();
        let targeted_match = match audience {
            "all_patients" | "both_apps" | "emergency_broadcast" => true,
            "single_patient" => item.target_user_id.as_deref() == Some(user_id),
            _ => false,
        };
        if !targeted_match || item.id.trim().is_empty() || item.title.trim().is_empty() {
            continue;
        }
        // Only deliver notifications created in the last 12 hours; older ones are marked seen quietly.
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

async fn auto_sync_walk_steps_if_needed(
    client: &SupabaseClient,
    session_signal: &mut Signal<Option<AuthSession>>,
    walk_summary: &mut Signal<Option<medlive_supabase::WalkSummary>>,
    walk_auto_syncing: &mut Signal<bool>,
    walk_last_synced_steps: &mut Signal<(String, i64)>,
    walk_sync_generation: &mut Signal<u64>,
    walk_notice: &mut Signal<Option<String>>,
    force_any_increase: bool,
    step_count: i64,
) {
    if step_count <= 0 || *walk_auto_syncing.peek() {
        return;
    }
    let Some(mut active_session) = (*session_signal.peek()).clone() else {
        return;
    };
    let active_user_id = active_session.user.id.clone();
    let request_generation = *walk_sync_generation.peek();
    let today_iso = ist_date_iso_days_ago(0);
    if walk_summary.peek().is_none() {
        if let Ok((updated_session, summary)) = client.get_walk_summary(&active_session).await {
            let still_same_account = session_signal.peek().as_ref()
                .is_some_and(|current| current.user.id == active_user_id);
            if *walk_sync_generation.peek() != request_generation || !still_same_account {
                return;
            }
            if updated_session.access_token != active_session.access_token {
                session_signal.set(Some(updated_session.clone()));
            }
            active_session = updated_session;
            walk_summary.set(Some(summary));
        }
    }
    let server_today_steps = walk_summary
        .peek()
        .as_ref()
        .and_then(|s| s.daily_logs.iter().find(|l| l.activity_date == today_iso))
        .map(|l| l.steps)
        .unwrap_or(0);
    let (last_sync_day, last_sync_steps) = (*walk_last_synced_steps.peek()).clone();
    let last_synced_today = if last_sync_day == today_iso {
        last_sync_steps
    } else {
        walk_last_synced_steps.set((today_iso.clone(), 0));
        0
    };
    let already_synced = server_today_steps.max(last_synced_today);
    let sync_steps = step_count.clamp(0, 50_000);
    let delta = sync_steps - already_synced;
    if delta <= 0 || (!force_any_increase && delta < 10) {
        return;
    }
    if *walk_sync_generation.peek() != request_generation
        || !session_signal.peek().as_ref().is_some_and(|current| current.user.id == active_user_id)
    {
        return;
    }
    walk_auto_syncing.set(true);
    if let Ok((updated_session, updated)) = client
        .sync_walk_steps(&active_session, &today_iso, sync_steps, "device_sensor", None)
        .await
    {
        let still_same_account = session_signal.peek().as_ref()
            .is_some_and(|current| current.user.id == active_user_id);
        if *walk_sync_generation.peek() == request_generation && still_same_account {
            session_signal.set(Some(updated_session));
            walk_summary.set(Some(updated));
            walk_last_synced_steps.set((today_iso, sync_steps));
            walk_notice.set(Some(format!("Today's steps synced: {sync_steps}.")));
        }
    }
    if *walk_sync_generation.peek() == request_generation {
        walk_auto_syncing.set(false);
    }
}

fn short_date_label(iso: &str) -> String {
    let parts: Vec<&str> = iso.split('-').collect();
    if parts.len() == 3 {
        let month = match parts[1] {
            "01" => "Jan",
            "02" => "Feb",
            "03" => "Mar",
            "04" => "Apr",
            "05" => "May",
            "06" => "Jun",
            "07" => "Jul",
            "08" => "Aug",
            "09" => "Sep",
            "10" => "Oct",
            "11" => "Nov",
            "12" => "Dec",
            _ => "",
        };
        let day = parts[2].trim_start_matches('0');
        format!("{day} {month}")
    } else {
        iso.to_string()
    }
}

#[allow(clippy::too_many_arguments)]
fn open_patient_consultation_detail(
    client_opt: Option<SupabaseClient>,
    session_opt: Option<AuthSession>,
    consultation_id: String,
    mut selected: Signal<UserTab>,
    mut selected_chat_id: Signal<Option<String>>,
    mut selected_detail_id: Signal<Option<String>>,
    mut consultation_detail: Signal<Option<medlive_supabase::PatientConsultationDetail>>,
    mut detail_loading: Signal<bool>,
    mut detail_error: Signal<Option<String>>,
    mut detail_pdf_url: Signal<Option<String>>,
    mut session: Signal<Option<AuthSession>>,
) {
    selected_chat_id.set(None);
    selected_detail_id.set(Some(consultation_id.clone()));
    consultation_detail.set(None);
    detail_pdf_url.set(None);
    detail_error.set(None);
    detail_loading.set(true);
    selected.set(UserTab::Activity);
    spawn(async move {
        if let (Some(client), Some(active_session)) = (client_opt, session_opt) {
            let (doctor_url, doctor_key) = doctor_endpoint_config();
            match client
                .get_patient_consultation_detail(&active_session, &doctor_url, &doctor_key, &consultation_id)
                .await
            {
                Ok((updated_session, detail)) => {
                    if selected_detail_id.peek().as_deref() != Some(consultation_id.as_str()) {
                        return;
                    }
                    session.set(Some(updated_session));
                    consultation_detail.set(Some(detail));
                }
                Err(err) => {
                    if selected_detail_id.peek().as_deref() != Some(consultation_id.as_str()) {
                        return;
                    }
                    detail_error.set(Some(err.to_string()));
                }
            }
        } else {
            detail_error.set(Some("Sign in again to view full consultation records.".to_string()));
        }
        detail_loading.set(false);
    });
}

fn open_patient_document_url(url: &str) {
    if medlive_location::open_document(url) {
        return;
    }
    if url.starts_with("data:") {
        // Android WebView cannot display decrypted data URIs reliably. Do not
        // fall back to WebView navigation there. Browser builds can open the
        // already-decrypted data URI in a new tab.
        #[cfg(target_os = "android")]
        {
            document::eval("window.alert('Unable to open this encrypted attachment. Install a supported PDF or image viewer and try again.');");
            return;
        }
        #[cfg(not(target_os = "android"))]
        {
            if let Ok(url_literal) = serde_json::to_string(url) {
                document::eval(&format!("window.open({url_literal}, '_blank', 'noopener,noreferrer');"));
            }
            return;
        }
    }
    if let Ok(url_literal) = serde_json::to_string(url) {
        document::eval(&format!("window.location.assign({url_literal});"));
    }
}

fn format_doctor_ringing_label(doctor: Option<&MatchedDoctorSummary>) -> String {
    match doctor {
        Some(doc) => match doc.distance_km {
            Some(km) => format!(
                "Calling {} ({:.1} km away)… Waiting for doctor to answer.",
                doc.full_name, km
            ),
            None => format!(
                "Calling {}… Waiting for doctor to answer.",
                doc.full_name
            ),
        },
        None => "Matching with a nearby doctor…".to_string(),
    }
}

fn format_transcript_time_label(created_at: &str) -> String {
    created_at
        .get(11..16)
        .filter(|s| s.contains(':'))
        .unwrap_or("")
        .to_string()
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

async fn capture_silent_live_sample() -> Option<LiveCoordinateSample> {
    medlive_location::Geolocation::get_current_position_silent_async(PositionOptions {
        enable_high_accuracy: false,
        timeout: 4000,
        maximum_age: 15000,
    })
    .await
    .ok()
    .map(|pos| LiveCoordinateSample {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy_meters: if pos.coords.accuracy.is_finite() && pos.coords.accuracy >= 0.0 {
            Some(pos.coords.accuracy)
        } else {
            None
        },
    })
}

#[allow(clippy::too_many_arguments)]
async fn connect_consultation_audio_call(
    client: SupabaseClient,
    active_session: AuthSession,
    doctor_url: String,
    doctor_key: String,
    consultation_id: String,
    patient_id: String,
    mut session: Signal<Option<AuthSession>>,
    mut active_audio_call: Signal<Option<AudioCallSession>>,
    mut audio_call_loading: Signal<bool>,
    mut audio_call_status: Signal<String>,
    mut audio_call_error: Signal<String>,
    audio_call_muted: Signal<bool>,
    audio_call_diag: Signal<String>,
    mut live_call_stage: Signal<Option<String>>,
) {
    audio_call_loading.set(true);
    audio_call_error.set(String::new());
    document::eval("try{const A=window.AudioContext||window.webkitAudioContext;if(A&&(!window.__medliveAudioUnlockCtx||window.__medliveAudioUnlockCtx.state==='closed')){window.__medliveAudioUnlockCtx=new A();}if(window.__medliveAudioUnlockCtx&&window.__medliveAudioUnlockCtx.state==='suspended'){window.__medliveAudioUnlockCtx.resume().catch(()=>{});}}catch(_){}");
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
            live_call_stage.set(None);
            return;
        }
    }
    let live_sample = capture_silent_live_sample().await;
    let (mut current_session, call_result) =
        match client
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
            let role = if call.initiated_by.as_deref() == Some(patient_id.as_str()) {
                "initiator"
            } else if call.status == "ringing" {
                match client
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
                        live_call_stage.set(None);
                        return;
                    }
                }
            } else {
                "answerer"
            };
            let ice_result = match call.ice_servers.take() {
                Some(pre_ice) => Ok((current_session.clone(), pre_ice)),
                None => client.get_audio_ice_servers(&current_session, &doctor_url, &doctor_key, &call).await,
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
                    live_call_stage.set(None);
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
                    let _ = client
                        .end_audio_call_with_location(&current_session, &doctor_url, &doctor_key, &call, true, end_sample)
                        .await;
                    live_call_stage.set(None);
                }
            }
        }
        Err(err) => {
            audio_call_error.set(err.to_string());
            live_call_stage.set(None);
        }
    }
    audio_call_loading.set(false);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Screen {
    SignIn,
    SignUp,
    EmailConfirmation,
    ForgotPassword,
    CompleteProfile,
    Main,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum UserTab {
    Home,
    Call,
    Activity,
    Health,
    Profile,
}

fn main() {
    dioxus::launch(App);
}

fn App() -> Element {
    let api = use_signal(|| {
        match (
            option_env!("MEDLIVE_SUPABASE_URL"),
            option_env!("MEDLIVE_SUPABASE_PUBLISHABLE_KEY"),
        ) {
            (Some(url), Some(key)) => SupabaseClient::new_with_key_broker(
                url, key, option_env!("MEDLIVE_KEY_BROKER_URL").unwrap_or(""),
            ),
            _ => Err(SupabaseError::ConfigurationMissing),
        }
    });
    let doctor_directory_client = use_signal(|| {
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        SupabaseClient::new_with_key_broker(
            &doctor_url, &doctor_key, option_env!("MEDLIVE_KEY_BROKER_URL").unwrap_or(""),
        )
    });
    let mut screen = use_signal(|| Screen::SignIn);
    let mut onboarding_open = use_signal(|| false);
    let mut selected = use_signal(|| UserTab::Home);
    let mut language = use_signal(|| "en".to_string());
    let mut info_page = use_signal(|| None::<String>);
    let mut carecore_open = use_signal(|| false);
    let mut carecore_input = use_signal(String::new);
    let mut carecore_busy = use_signal(|| false);
    let mut carecore_logs = use_signal(Vec::<CareCoreAiLog>::new);
    let mut qa_open = use_signal(|| false);
    let mut qa_questions = use_signal(Vec::<CommunityQaQuestion>::new);
    let mut qa_filter = use_signal(|| "all".to_string());
    let mut qa_ask_specialty = use_signal(|| "General Medicine".to_string());
    let mut qa_ask_text = use_signal(String::new);
    let mut qa_ask_anonymous = use_signal(|| true);
    let mut qa_busy = use_signal(|| false);
    let mut qa_error = use_signal(|| None::<String>);
    let mut qa_notice = use_signal(|| None::<String>);
    let mut verified_doctors = use_signal(Vec::<VerifiedDoctor>::new);
    let mut doctor_search_results = use_signal(Vec::<VerifiedDoctor>::new);
    let mut doctor_search_busy = use_signal(|| false);
    let mut doctor_search_generation = use_signal(|| 0u64);
    let mut detected_locality = use_signal(|| None::<String>);
    let mut detecting_location = use_signal(|| false);
    let mut support_busy = use_signal(|| false);
    let mut support_error = use_signal(|| None::<String>);
    let mut support_notice = use_signal(|| None::<String>);
    let mut session = use_signal(|| None::<AuthSession>);
    let mut auth_restoring = use_signal(|| true);
    let mut session_restore_complete = use_signal(|| false);
    let mut profile = use_signal(|| None::<PatientProfile>);
    let mut health_records = use_signal(Vec::<PatientHealthRecord>::new);
    let mut patient_prescriptions = use_signal(Vec::<medlive_supabase::PatientPrescription>::new);
    let mut patient_wallet = use_signal(|| None::<medlive_supabase::PatientWalletSummary>);
    let mut wallet_open = use_signal(|| false);
    let mut wallet_amount_input = use_signal(|| "500".to_string());
    let mut wallet_busy = use_signal(|| false);
    let mut wallet_error = use_signal(|| None::<String>);
    let mut wallet_notice = use_signal(|| None::<String>);
    let mut walk_open = use_signal(|| false);
    let mut walk_summary = use_signal(|| None::<medlive_supabase::WalkSummary>);
    let mut walk_device = use_signal(medlive_location::DeviceStepSnapshot::default);
    let mut walk_busy = use_signal(|| false);
    let mut walk_auto_syncing = use_signal(|| false);
    let mut walk_last_synced_steps = use_signal(|| (String::new(), 0i64));
    let mut walk_session_user_id = use_signal(|| None::<String>);
    let mut walk_sync_generation = use_signal(|| 0u64);
    let mut walk_error = use_signal(|| None::<String>);
    let mut walk_notice = use_signal(|| None::<String>);
    let mut walk_chart_days = use_signal(|| 7usize);
    let mut walk_selected_date = use_signal(|| None::<String>);
    let mut walk_history_tab = use_signal(|| "calendar".to_string());
    let mut walk_withdraw_tab = use_signal(|| "wallet".to_string());
    let mut walk_coins_input = use_signal(|| "100".to_string());
    let mut walk_withdraw_dest = use_signal(String::new);
    let mut matching_resume_busy = use_signal(|| false);
    let mut consultation_request_busy = use_signal(|| false);
    let mut symptom_query = use_signal(String::new);
    let mut selected_concern = use_signal(|| None::<String>);
    let mut selected_specialty = use_signal(|| None::<String>);
    let mut concern_group = use_signal(|| "general".to_string());
    let mut health_section = use_signal(|| "records".to_string());
    let mut home_banner_idx = use_signal(|| 0usize);
    let mut patient_remote_poll_user_id = use_signal(|| None::<String>);
    let mut patient_remote_poll_generation = use_signal(|| 0u64);
    let mut patient_activity_poll_user_id = use_signal(|| None::<String>);
    let mut patient_activity_poll_generation = use_signal(|| 0u64);
    let mut patient_walk_poll_generation = use_signal(|| 0u64);
    let mut patient_transcript_poll_call_id = use_signal(|| None::<String>);
    let mut live_call_request_id = use_signal(|| None::<String>);
    let mut live_call_cancelling = use_signal(|| false);
    let mut live_call_stage = use_signal(|| None::<String>);
    let mut matched_doctor_preview = use_signal(|| None::<MatchedDoctorSummary>);
    let mut health_record_title = use_signal(String::new);
    let mut health_record_type = use_signal(|| "lab_report".to_string());
    let mut health_uploading = use_signal(|| false);
    let mut health_error = use_signal(|| None::<String>);
    let mut health_notice = use_signal(|| None::<String>);
    let mut health_document_url = use_signal(|| None::<String>);
    let mut consultations = use_signal(Vec::<PatientConsultation>::new);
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
    let mut selected_chat_id = use_signal(|| None::<String>);
    let mut loaded_chat_id = use_signal(|| None::<String>);
    let mut selected_detail_id = use_signal(|| None::<String>);
    let mut activity_filter = use_signal(|| "all".to_string());
    let mut remote_app_config = use_signal(|| None::<medlive_supabase::AppRemoteConfig>);
    let mut active_admin_banner = use_signal(|| None::<medlive_supabase::RecentAdminNotification>);
    let mut consultation_detail = use_signal(|| None::<medlive_supabase::PatientConsultationDetail>);
    let mut consultation_detail_loading = use_signal(|| false);
    let mut consultation_detail_error = use_signal(|| None::<String>);
    let mut detail_pdf_url = use_signal(|| None::<String>);
    let mut consultation_detail_prescription_opening_ids = use_signal(Vec::<String>::new);
    let mut health_vault_prescription_opening_ids = use_signal(Vec::<String>::new);
    let mut patient_completed_celebration = use_signal(|| None::<String>);
    let mut chat_messages = use_signal(Vec::<ConsultationMessage>::new);
    let mut chat_input = use_signal(String::new);
    let mut chat_loading = use_signal(|| false);
    let mut chat_sending = use_signal(|| false);
    let mut chat_attachment_sending = use_signal(|| false);
    let mut consultation_loading = use_signal(|| false);
    let mut consultation_error = use_signal(|| None::<String>);
    let mut request_notice = use_signal(|| None::<String>);
    let mut is_new_profile = use_signal(|| true);
    let mut is_loading = use_signal(|| false);
    let mut registered_push_user = use_signal(|| None::<String>);
    let mut registered_fcm_token = use_signal(|| None::<String>);
    let mut delete_modal_open = use_signal(|| false);
    let mut delete_confirmed = use_signal(|| false);
    let mut delete_busy = use_signal(|| false);
    let mut error = use_signal(|| None::<String>);
    let mut notice = use_signal(|| None::<String>);

    let mut full_name = use_signal(String::new);
    let mut phone = use_signal(String::new);
    let mut email = use_signal(String::new);
    let mut password = use_signal(String::new);
    let mut confirm_password = use_signal(String::new);
    let mut show_password = use_signal(|| false);
    let mut show_confirm_password = use_signal(|| false);
    let mut date_of_birth = use_signal(String::new);
    let mut locality = use_signal(String::new);
    let mut terms_accepted = use_signal(|| false);

    use_effect(move || {
        let _ = (
            screen(),
            onboarding_open(),
            selected(),
            info_page(),
            carecore_open(),
            qa_open(),
            wallet_open(),
            walk_open(),
            selected_detail_id(),
            selected_chat_id(),
            health_section(),
        );
        document::eval(
            "try{var f=function(){window.scrollTo(0,0);if(document.documentElement)document.documentElement.scrollTop=0;if(document.body)document.body.scrollTop=0;document.querySelectorAll('.ml-app-shell,.ml-main,.ml-auth-main').forEach(function(e){e.scrollTop=0;});};f();requestAnimationFrame(f);}catch(_){}",
        );
    });

    use_effect(move || {
        let client = api.read().as_ref().ok().cloned();
        spawn(async move {
            let stored = SecureSessionStore::load_async().await.ok().flatten();
            if stored.is_none() {
                if !medlive_location::has_completed_onboarding_async().await {
                    onboarding_open.set(true);
                }
            } else if !medlive_location::mark_completed_onboarding_async().await {
                onboarding_open.set(true);
            }
            if let (Some(client), Some(serialized)) = (client, stored) {
                if let Some((saved_session, cached_profile)) = decode_stored_patient_bundle(&serialized) {
                    let cached_profile = cached_profile.filter(|p| p.id == saved_session.user.id);
                    let has_cached_profile = cached_profile.is_some();
                    let needs_refresh = patient_session_expiring_soon(&saved_session);
                    if let Some(ref saved_profile) = cached_profile {
                        language.set(crate::i18n::Language::from_code(&saved_profile.preferred_language).code().to_string());
                        profile.set(Some(saved_profile.clone()));
                        is_new_profile.set(false);
                        selected.set(UserTab::Home);
                        screen.set(Screen::Main);
                        if !needs_refresh {
                            session.set(Some(saved_session.clone()));
                            session_restore_complete.set(true);
                        }
                        auth_restoring.set(false);
                    }

                    match client.get_patient_profile(&saved_session).await {
                        Ok((updated_session, Some(saved_profile))) => {
                            language.set(crate::i18n::Language::from_code(&saved_profile.preferred_language).code().to_string());
                            profile.set(Some(saved_profile));
                            is_new_profile.set(false);
                            session.set(Some(updated_session));
                            selected.set(UserTab::Home);
                            screen.set(Screen::Main);
                        }
                        Ok((updated_session, None)) => {
                            full_name.set(updated_session.user.user_metadata.get("full_name").and_then(serde_json::Value::as_str).unwrap_or("").to_string());
                            phone.set(updated_session.user.phone.clone().unwrap_or_default());
                            profile.set(None);
                            session.set(Some(updated_session));
                            is_new_profile.set(true);
                            screen.set(Screen::CompleteProfile);
                        }
                        Err(err) => {
                            if is_patient_auth_invalid(&err) {
                                profile.set(None);
                                session.set(None);
                                screen.set(Screen::SignIn);
                                let _ = medlive_location::clear_document_cache();
                                let _ = SecureSessionStore::clear_async().await;
                            } else {
                                // Network, DNS, and transient server failures are not
                                // evidence that the refresh token is invalid. Preserve the
                                // persisted session and any cached profile for a retry.
                                session.set(Some(saved_session.clone()));
                                if has_cached_profile {
                                    screen.set(Screen::Main);
                                    selected.set(UserTab::Home);
                                } else {
                                    screen.set(Screen::CompleteProfile);
                                }
                                error.set(Some(format!("Could not refresh your saved session. Check your connection and retry. {err}")));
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
        let current_user_id = current.as_ref().map(|active| active.user.id.clone());
        if walk_session_user_id.peek().as_ref() != current_user_id.as_ref() {
            walk_session_user_id.set(current_user_id);
            let next_walk_sync_generation = walk_sync_generation.peek().wrapping_add(1);
            walk_sync_generation.set(next_walk_sync_generation);
            walk_summary.set(None);
            walk_last_synced_steps.set((String::new(), 0));
            walk_auto_syncing.set(false);
            walk_notice.set(None);
        }
        let current_profile = profile();
        spawn(async move {
            match current {
                Some(active) => {
                    if let Some(serialized) = encode_stored_patient_bundle(&active, current_profile.as_ref()) {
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
        if let Some(active_session) = session() {
            let patient_client = api.read().as_ref().ok().cloned();
            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
            if let Some(client) = patient_client {
                consultation_loading.set(true);
                let base_token = active_session.access_token.clone();
                {
                    let client = client.clone();
                    let active_session = active_session.clone();
                    let base_token = base_token.clone();
                    let doctor_url = doctor_url.clone();
                    let doctor_key = doctor_key.clone();
                    spawn(async move {
                        match client.list_patient_consultations(&active_session, &doctor_url, &doctor_key).await {
                            Ok((updated_session, rows)) => {
                                if updated_session.access_token != base_token {
                                    session.set(Some(updated_session));
                                }
                                consultations.set(rows);
                                consultation_error.set(None);
                            }
                            Err(err) => consultation_error.set(Some(err.to_string())),
                        }
                        consultation_loading.set(false);
                    });
                }
                {
                    spawn(async move {
                        if let Ok((updated_session, summary)) = client.get_patient_wallet_summary(&active_session, &doctor_url, &doctor_key).await {
                            if updated_session.access_token != base_token {
                                session.set(Some(updated_session));
                            }
                            patient_wallet.set(Some(summary));
                        }
                    });
                }
            } else {
                consultation_loading.set(false);
                consultation_error.set(Some("Consultation client is not configured.".to_string()));
            }
        } else {
            consultations.set(Vec::new());
            patient_wallet.set(None);
            consultation_loading.set(false);
            consultation_error.set(None);
        }
    });

    use_effect(move || {
        if let Some(active_session) = session() {
            let patient_client = api.read().as_ref().ok().cloned();
            let (doctor_url, doctor_key) = doctor_endpoint_config();
            if let Some(client) = patient_client {
                spawn(async move {
                    match client.list_patient_health_records(&active_session).await {
                        Ok((updated_session, rows)) => {
                            if updated_session.access_token != active_session.access_token {
                                session.set(Some(updated_session.clone()));
                            }
                            client
                                .sync_patient_vault_index(&updated_session, &doctor_url, &doctor_key, &rows)
                                .await;
                            health_records.set(rows);
                            health_error.set(None);
                        }
                        Err(err) => health_error.set(Some(err.to_string())),
                    }
                });
            }
        } else {
            health_records.set(Vec::new());
            health_document_url.set(None);
        }
    });

    use_effect(move || {
        let dir_client = doctor_directory_client.read().as_ref().ok().cloned();
        if let Some(dir_client) = dir_client {
            {
                let dir_client = dir_client.clone();
                spawn(async move {
                    if let Ok(docs) = dir_client.search_verified_doctors("", 25).await {
                        verified_doctors.set(docs);
                    }
                });
            }
            {
                spawn(async move {
                    if let Ok(qas) = dir_client.list_community_qa(25).await {
                        qa_questions.set(qas);
                    }
                });
            }
        }
    });

    use_effect(move || {
        if let Some(active_session) = session() {
            let patient_client = api.read().as_ref().ok().cloned();
            let (doctor_url, doctor_key) = doctor_endpoint_config();
            if let Some(client) = patient_client {
                spawn(async move {
                    if let Ok((updated_session, logs)) = client.list_carecore_ai_logs(&active_session).await {
                        if updated_session.access_token != active_session.access_token {
                            session.set(Some(updated_session));
                        }
                        carecore_logs.set(logs);
                    }
                    if let Some(cfg) = client.get_app_remote_config(&doctor_url, &doctor_key, "medlive_patient").await {
                        remote_app_config.set(Some(cfg.clone()));
                        process_patient_remote_notifications(&cfg, &active_session.user.id, active_admin_banner).await;
                    }
                });
            }
        } else {
            carecore_logs.set(Vec::new());
            remote_app_config.set(None);
            active_admin_banner.set(None);
        }
    });

    // Periodic remote config + custom admin notification polling every 20s while patient workspace is active.
    use_effect(move || {
        if screen() != Screen::Main {
            let generation = (*patient_remote_poll_generation.peek()).wrapping_add(1);
            patient_remote_poll_generation.set(generation);
            patient_remote_poll_user_id.set(None);
            return;
        }
        let Some(active_session) = session() else {
            let generation = (*patient_remote_poll_generation.peek()).wrapping_add(1);
            patient_remote_poll_generation.set(generation);
            patient_remote_poll_user_id.set(None);
            return;
        };
        let user_id = active_session.user.id.clone();
        // A token refresh for the same user must not invalidate the running
        // poll loop. Only user or workspace changes create a new generation.
        if patient_remote_poll_user_id.peek().as_deref() == Some(user_id.as_str()) {
            return;
        }
        let generation = (*patient_remote_poll_generation.peek()).wrapping_add(1);
        patient_remote_poll_generation.set(generation);
        patient_remote_poll_user_id.set(Some(user_id.clone()));
        let Some(client) = api.read().as_ref().ok().cloned() else {
            patient_remote_poll_user_id.set(None);
            return;
        };
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        spawn(async move {
            loop {
                futures_timer::Delay::new(std::time::Duration::from_secs(20)).await;
                if *patient_remote_poll_generation.peek() != generation
                    || screen() != Screen::Main
                    || session.peek().as_ref().map(|current| current.user.id.as_str()) != Some(user_id.as_str())
                {
                    break;
                }
                if let Some(cfg) = client.get_app_remote_config(&doctor_url, &doctor_key, "medlive_patient").await {
                    remote_app_config.set(Some(cfg.clone()));
                    process_patient_remote_notifications(&cfg, &user_id, active_admin_banner).await;
                }
            }
        });
    });

    use_effect(move || {
        let _tab = selected();
        error.set(None);
        request_notice.set(None);
        if active_audio_call.peek().is_none() {
            audio_call_error.set(String::new());
        }
    });

    use_effect(move || {
        let selected_id = selected_chat_id();
        let active_session = session.peek().clone();
        let consultation_openable = selected_id.as_ref().is_some_and(|id| {
            consultations.peek().iter().any(|item| {
                &item.id == id && matches!(item.status.as_str(), "in_progress" | "accepted" | "completed")
            })
        });
        if let (Some(consultation_id), Some(active_session)) = (selected_id, active_session) {
            if !consultation_openable {
                loaded_chat_id.set(None);
                chat_messages.set(Vec::new());
                consultation_error.set(None);
                return;
            }
            if loaded_chat_id.peek().as_deref() == Some(consultation_id.as_str()) {
                return;
            }
            loaded_chat_id.set(Some(consultation_id.clone()));
            consultation_error.set(None);
            if let Some(det) = consultation_detail.peek().as_ref().filter(|d| d.consultation.id == consultation_id) {
                chat_messages.set(det.messages.clone());
            }
            let client = api.read().as_ref().ok().cloned();
            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
            if let Some(client) = client {
                chat_loading.set(true);
                spawn(async move {
                    match client.list_consultation_messages(&active_session, &doctor_url, &doctor_key, &consultation_id).await {
                        Ok((updated_session, rows)) => {
                            if updated_session.access_token != active_session.access_token {
                                session.set(Some(updated_session));
                            }
                            if selected_chat_id.peek().as_deref() == Some(consultation_id.as_str()) {
                                chat_messages.set(rows);
                            }
                            consultation_error.set(None);
                        }
                        Err(err) => {
                            let err_text = err.to_string();
                            let err_lower = err_text.to_ascii_lowercase();
                            let is_locked_chat = err_lower.contains("while the consultation is in progress")
                                || err_lower.contains("chat history is available only")
                                || err_lower.contains("consultation chat is available only");
                            if !is_locked_chat {
                                consultation_error.set(Some(err_text));
                            }
                        }
                    }
                    chat_loading.set(false);
                });
            }
        } else {
            loaded_chat_id.set(None);
            chat_messages.set(Vec::new());
        }
    });

    use_effect(move || {
        if let Some(active_session) = session() {
            let patient_client = api.read().as_ref().ok().cloned();
            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
            if let Some(client) = patient_client {
                spawn(async move {
                    match client.list_patient_prescriptions(&active_session, &doctor_url, &doctor_key).await {
                        Ok((updated_session, rows)) => {
                            if updated_session.access_token != active_session.access_token {
                                session.set(Some(updated_session));
                            }
                            patient_prescriptions.set(rows);
                        }
                        Err(err) => consultation_error.set(Some(err.to_string())),
                    }
                });
            }
        } else {
            patient_prescriptions.set(Vec::new());
        }
    });

    // Continuous hardware step reading & silent automatic Walk&Earn sync while workspace is open.
    use_effect(move || {
        let generation = (*patient_walk_poll_generation.peek()).wrapping_add(1);
        patient_walk_poll_generation.set(generation);
        if screen() != Screen::Main {
            return;
        }
        let Some(client) = api.read().as_ref().ok().cloned() else {
            return;
        };
        let mut sess_sig = session;
        let mut w_sum_sig = walk_summary;
        let mut w_sync_sig = walk_auto_syncing;
        let mut w_last_sig = walk_last_synced_steps;
        let mut w_generation_sig = walk_sync_generation;
        let mut w_notice_sig = walk_notice;
        spawn(async move {
            // Immediate initial warmup + sync on workspace open.
            if let Ok(snap) = medlive_location::check_activity_permission_async().await {
                let granted = snap.permission == medlive_location::PermissionState::Granted;
                walk_device.set(snap);
                if granted {
                    if let Ok(read) = medlive_location::read_device_today_steps_async().await {
                        let steps = read.today_steps;
                        walk_device.set(read);
                        auto_sync_walk_steps_if_needed(
                            &client,
                            &mut sess_sig,
                            &mut w_sum_sig,
                            &mut w_sync_sig,
                            &mut w_last_sig,
                            &mut w_generation_sig,
                            &mut w_notice_sig,
                            true,
                            steps,
                        )
                        .await;
                    }
                }
            }

            let mut tick = 0u32;
            loop {
                futures_timer::Delay::new(std::time::Duration::from_millis(2500)).await;
                if *patient_walk_poll_generation.peek() != generation || *screen.peek() != Screen::Main {
                    break;
                }
                tick = tick.wrapping_add(1);
                let is_walk_screen = *walk_open.peek();
                // Poll hardware steps every 2.5s on Walk&Earn screen, or every ~15s elsewhere on Main.
                if !is_walk_screen && tick % 6 != 0 {
                    continue;
                }
                if let Ok(snap) = medlive_location::check_activity_permission_async().await {
                    if snap.permission == medlive_location::PermissionState::Granted {
                        if let Ok(read) = medlive_location::read_device_today_steps_async().await {
                            let steps = read.today_steps;
                            walk_device.set(read);
                            auto_sync_walk_steps_if_needed(
                                &client,
                                &mut sess_sig,
                                &mut w_sum_sig,
                                &mut w_sync_sig,
                                &mut w_last_sig,
                                &mut w_generation_sig,
                                &mut w_notice_sig,
                                is_walk_screen,
                                steps,
                            )
                            .await;
                        }
                    } else {
                        walk_device.set(snap);
                    }
                }
            }
        });
    });

    // Trigger immediate hardware read & auto-sync whenever the Walk&Earn screen opens.
    use_effect(move || {
        if !walk_open() || screen() != Screen::Main {
            return;
        }
        let Some(client) = api.read().as_ref().ok().cloned() else {
            return;
        };
        let mut sess_sig = session;
        let mut w_sum_sig = walk_summary;
        let mut w_sync_sig = walk_auto_syncing;
        let mut w_last_sig = walk_last_synced_steps;
        let mut w_generation_sig = walk_sync_generation;
        let mut w_notice_sig = walk_notice;
        spawn(async move {
            if let Ok(snap) = medlive_location::check_activity_permission_async().await {
                if snap.permission == medlive_location::PermissionState::Granted {
                    if let Ok(read) = medlive_location::read_device_today_steps_async().await {
                        let steps = read.today_steps;
                        walk_device.set(read);
                        auto_sync_walk_steps_if_needed(
                            &client,
                            &mut sess_sig,
                            &mut w_sum_sig,
                            &mut w_sync_sig,
                            &mut w_last_sig,
                            &mut w_generation_sig,
                            &mut w_notice_sig,
                            true,
                            steps,
                        )
                        .await;
                    }
                } else {
                    walk_device.set(snap);
                }
            }
        });
    });

    use_effect(move || {
        if selected() != UserTab::Activity {
            let generation = (*patient_activity_poll_generation.peek()).wrapping_add(1);
            patient_activity_poll_generation.set(generation);
            patient_activity_poll_user_id.set(None);
            return;
        }
        let Some(current_session) = session() else {
            let generation = (*patient_activity_poll_generation.peek()).wrapping_add(1);
            patient_activity_poll_generation.set(generation);
            patient_activity_poll_user_id.set(None);
            return;
        };
        let user_id = current_session.user.id.clone();
        // Keep the existing activity loop alive when only auth tokens rotate.
        if patient_activity_poll_user_id.peek().as_deref() == Some(user_id.as_str()) {
            return;
        }
        let generation = (*patient_activity_poll_generation.peek()).wrapping_add(1);
        patient_activity_poll_generation.set(generation);
        patient_activity_poll_user_id.set(Some(user_id.clone()));
        let patient_client = api.read().as_ref().ok().cloned();
        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
        if let (Some(client), Some(mut active_session)) = (patient_client, Some(current_session)) {
            spawn(async move {
                loop {
                    futures_timer::Delay::new(std::time::Duration::from_secs(3)).await;
                    if *patient_activity_poll_generation.peek() != generation
                        || selected() != UserTab::Activity
                        || session.peek().as_ref().map(|current| current.user.id.as_str()) != Some(user_id.as_str())
                    {
                        break;
                    }
                    match client.list_patient_consultations(&active_session,&doctor_url,&doctor_key).await {
                        Ok((updated_session,rows)) => {
                            if updated_session.access_token != active_session.access_token {
                                session.set(Some(updated_session.clone()));
                            }
                            active_session=updated_session;
                            consultations.set(rows);
                            consultation_error.set(None);
                        }
                        Err(err) => consultation_error.set(Some(err.to_string())),
                    }
                }
            });
        }
    });

    use_effect(move || {
        let Some(call) = active_audio_call() else {
            patient_transcript_poll_call_id.set(None);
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
        if patient_transcript_poll_call_id.peek().as_deref() == Some(call_id.as_str()) {
            return;
        }
        patient_transcript_poll_call_id.set(Some(call_id.clone()));
        let patient_client = api.read().as_ref().ok().cloned();
        let current_session = session();
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        if let (Some(client), Some(mut active_session)) = (patient_client, current_session) {
            spawn(async move {
                let mut loc_tick: u32 = 0;
                let mut after_seq = transcript_segments.peek().iter().map(|segment| segment.seq).max();
                loop {
                    if loc_tick % 15 == 0 {
                        if let Some(sample) = capture_silent_live_sample().await {
                            if let Ok(next_s) = client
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
                    if let Ok((updated_session, segs, summ)) = client
                        .list_consultation_transcript(&active_session, &doctor_url, &doctor_key, &cid, after_seq)
                        .await
                    {
                        if updated_session.access_token != active_session.access_token {
                            session.set(Some(updated_session.clone()));
                        }
                        active_session = updated_session;
                        if !segs.is_empty() {
                            if let Some(next_seq) = segs.iter().map(|segment| segment.seq).max() {
                                after_seq = Some(after_seq.map_or(next_seq, |cursor| cursor.max(next_seq)));
                            }
                            let mut merged = transcript_segments.peek().clone();
                            for segment in segs {
                                if !merged.iter().any(|existing| existing.id == segment.id) {
                                    merged.push(segment);
                                }
                            }
                            merged.sort_by_key(|segment| segment.seq);
                            transcript_segments.set(merged);
                        }
                        if let Some(summary) = summ {
                            transcript_summary.set(Some(summary));
                        }
                    }
                    // New transcript segments are fetched incrementally. A five-second
                    // interval avoids restarting key unwrap work from sequence zero.
                    futures_timer::Delay::new(std::time::Duration::from_millis(5000)).await;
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

    use_effect(move || {
        medlive_location::install_back_handler();
        spawn(async move {
            let mut eval = document::eval(medlive_design_system::MOBILE_NAVIGATION_AND_PTR_JS);
            while let Ok(event) = eval.recv::<String>().await {
                match event.as_str() {
                    "back" => {
                        if *delete_modal_open.peek() && !*delete_busy.peek() {
                            delete_modal_open.set(false);
                            delete_confirmed.set(false);
                        } else if *wallet_open.peek() {
                            wallet_open.set(false);
                        } else if *walk_open.peek() {
                            walk_open.set(false);
                        } else if *carecore_open.peek() {
                            carecore_open.set(false);
                        } else if *qa_open.peek() {
                            qa_open.set(false);
                        } else if info_page.peek().is_some() {
                            info_page.set(None);
                        } else if selected_chat_id.peek().is_some() {
                            selected_chat_id.set(None);
                            chat_input.set(String::new());
                        } else if selected_detail_id.peek().is_some() {
                            selected_detail_id.set(None);
                            consultation_detail.set(None);
                            detail_pdf_url.set(None);
                        } else if *screen.peek() == Screen::SignUp {
                            error.set(None);
                            screen.set(Screen::SignIn);
                        } else if matches!(*screen.peek(), Screen::ForgotPassword | Screen::EmailConfirmation) {
                            error.set(None);
                            screen.set(Screen::SignIn);
                        } else if *screen.peek() == Screen::CompleteProfile {
                            error.set(None);
                            if is_new_profile() {
                                screen.set(Screen::SignIn);
                            } else {
                                screen.set(Screen::Main);
                            }
                        } else if *screen.peek() == Screen::Main && *selected.peek() != UserTab::Home {
                            selected.set(UserTab::Home);
                        } else {
                            medlive_location::move_task_to_back();
                        }
                    }
                    "refresh" => {
                        let client = api.read().as_ref().ok().cloned();
                        let Some(mut active_session) = (*session.peek()).clone() else {
                            continue;
                        };
                        let Some(client) = client else {
                            continue;
                        };
                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                        let chat_id = (*selected_chat_id.peek()).clone();
                        let initial_token = active_session.access_token.clone();
                        spawn(async move {
                            if let Ok((updated_session, rows)) = client.list_patient_consultations(&active_session, &doctor_url, &doctor_key).await {
                                active_session = updated_session;
                                consultations.set(rows);
                                consultation_error.set(None);
                            }
                            if let Some(consultation_id) = chat_id {
                                if let Ok((updated_session, messages)) = client.list_consultation_messages(&active_session, &doctor_url, &doctor_key, &consultation_id).await {
                                    active_session = updated_session;
                                    chat_messages.set(messages);
                                }
                            }
                            if let Ok((updated_session, docs)) = client.list_patient_health_records(&active_session).await {
                                active_session = updated_session;
                                client
                                    .sync_patient_vault_index(&active_session, &doctor_url, &doctor_key, &docs)
                                    .await;
                                health_records.set(docs);
                                health_error.set(None);
                            }
                            if let Ok((updated_session, rx)) = client.list_patient_prescriptions(&active_session, &doctor_url, &doctor_key).await {
                                active_session = updated_session;
                                patient_prescriptions.set(rx);
                            }
                            if let Ok((updated_session, summary)) = client.get_patient_wallet_summary(&active_session, &doctor_url, &doctor_key).await {
                                active_session = updated_session;
                                patient_wallet.set(Some(summary));
                            }
                            if let Some(cfg) = client.get_app_remote_config(&doctor_url, &doctor_key, "medlive_patient").await {
                                remote_app_config.set(Some(cfg.clone()));
                                process_patient_remote_notifications(&cfg, &active_session.user.id, active_admin_banner).await;
                            }
                            if active_session.access_token != initial_token {
                                session.set(Some(active_session));
                            }
                        });
                    }
                    other if other.starts_with("push:") => {
                        let raw_json = other.strip_prefix("push:").unwrap_or("").to_string();
                        let Some(push) = medlive_location::parse_push_event(&raw_json) else {
                            continue;
                        };
                        let Some(client) = api.read().as_ref().ok().cloned() else {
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
                                if let Ok(updated) = client
                                    .register_push_token(
                                        &active_session,
                                        &doctor_url,
                                        &doctor_key,
                                        &token,
                                        Some("medlive-android"),
                                    )
                                    .await
                                {
                                    registered_push_user.set(Some(active_session.user.id.clone()));
                                    session.set(Some(updated));
                                }
                                return;
                            }

                            if matches!(
                                push.notification_type.as_str(),
                                "incoming_call" | "consultation_accepted" | "chat_message" | "chat_attachment" | "prescription_issued" | "consultation_completed" | "consultation_expired"
                            ) {
                                if let Ok((updated, rows)) = client
                                    .list_patient_consultations(&active_session, &doctor_url, &doctor_key)
                                    .await
                                {
                                    active_session = updated;
                                    consultations.set(rows);
                                    consultation_error.set(None);
                                }
                            }

                            let cid = push.consultation_id.trim().to_string();
                            if push.notification_type == "consultation_completed" && !cid.is_empty() {
                                patient_completed_celebration.set(Some(cid.clone()));
                            }
                            let active_chat = selected_chat_id.peek().clone();
                            let should_navigate = push.tapped || push.notification_type == "incoming_call";
                            if !cid.is_empty() {
                                if should_navigate
                                    && matches!(
                                        push.notification_type.as_str(),
                                        "incoming_call" | "consultation_accepted" | "chat_message" | "chat_attachment"
                                    )
                                {
                                    selected.set(UserTab::Activity);
                                    selected_chat_id.set(Some(cid.clone()));
                                }
                                if active_chat.as_deref() == Some(cid.as_str())
                                    || (push.tapped && matches!(push.notification_type.as_str(), "chat_message" | "chat_attachment"))
                                {
                                    if let Ok((updated, messages)) = client
                                        .list_consultation_messages(&active_session, &doctor_url, &doctor_key, &cid)
                                        .await
                                    {
                                        active_session = updated;
                                        chat_messages.set(messages);
                                    }
                                }
                                if push.notification_type == "incoming_call" {
                                    if let Ok((updated, call)) = client
                                        .get_active_audio_call(&active_session, &doctor_url, &doctor_key, &cid)
                                        .await
                                    {
                                        active_session = updated;
                                        active_audio_call.set(call);
                                    }
                                } else if push.notification_type == "prescription_issued" {
                                    if push.tapped {
                                        selected.set(UserTab::Activity);
                                    }
                                    if let Ok((updated, rx)) = client
                                        .list_patient_prescriptions(&active_session, &doctor_url, &doctor_key)
                                        .await
                                    {
                                        active_session = updated;
                                        patient_prescriptions.set(rx);
                                    }
                                }
                            }

                            if matches!(push.notification_type.as_str(), "withdrawal_update" | "wallet_credit" | "walk_reward") {
                                if let Ok((updated, summary)) = client
                                    .get_patient_wallet_summary(&active_session, &doctor_url, &doctor_key)
                                    .await
                                {
                                    active_session = updated;
                                    patient_wallet.set(Some(summary));
                                }
                            }

                            if matches!(push.notification_type.as_str(), "walk_reward" | "walk_reminder") {
                                if let Ok((updated, w_sum)) = client.get_walk_summary(&active_session).await {
                                    active_session = updated;
                                    walk_summary.set(Some(w_sum));
                                }
                            }

                            if push.notification_type == "community_qa_reply" {
                                if let Some(dir_client) = doctor_directory_client.read().as_ref().ok().cloned() {
                                    if let Ok(qas) = dir_client.list_community_qa(20).await {
                                        qa_questions.set(qas);
                                    }
                                }
                            }

                            if matches!(
                                push.notification_type.as_str(),
                                "promotional" | "reminder" | "walk_earn" | "announcement" | "alert" | "emergency_broadcast" | "custom" | "general"
                            ) || push.notification_type.starts_with("custom_")
                            {
                                active_admin_banner.set(Some(medlive_supabase::RecentAdminNotification {
                                    id: format!("push-{}", now_unix_ms()),
                                    title: push.title.clone(),
                                    body: push.body.clone(),
                                    notification_type: push.notification_type.clone(),
                                    audience: "all_patients".to_string(),
                                    target_user_id: None,
                                    deep_link: if push.deep_link.is_empty() { None } else { Some(push.deep_link.clone()) },
                                    priority: if push.notification_type == "emergency_broadcast" { "urgent".to_string() } else { "standard".to_string() },
                                    created_at: String::new(),
                                    created_at_ms: now_unix_ms(),
                                }));
                            }

                            if push.tapped {
                                match push.deep_link.as_str() {
                                    "walk_earn" => {
                                        selected.set(UserTab::Home);
                                        walk_open.set(true);
                                    }
                                    "wallet" => {
                                        selected.set(UserTab::Home);
                                        wallet_open.set(true);
                                    }
                                    "health_records" => {
                                        selected.set(UserTab::Health);
                                    }
                                    "carecore_ai" => {
                                        selected.set(UserTab::Home);
                                        carecore_open.set(true);
                                    }
                                    "qa" => {
                                        selected.set(UserTab::Home);
                                        qa_open.set(true);
                                    }
                                    "activity" => {
                                        selected.set(UserTab::Activity);
                                    }
                                    "call" => {
                                        selected.set(UserTab::Call);
                                    }
                                    "profile" | "support" => {
                                        selected.set(UserTab::Profile);
                                    }
                                    "home" => {
                                        selected.set(UserTab::Home);
                                    }
                                    _ => match push.notification_type.as_str() {
                                        "walk_reminder" | "walk_reward" => {
                                            selected.set(UserTab::Home);
                                            walk_open.set(true);
                                        }
                                        "wallet_credit" | "withdrawal_update" => {
                                            selected.set(UserTab::Home);
                                            wallet_open.set(true);
                                        }
                                        "community_qa_reply" => {
                                            selected.set(UserTab::Home);
                                            qa_open.set(true);
                                        }
                                        "support_update" => {
                                            selected.set(UserTab::Profile);
                                        }
                                        _ => {}
                                    },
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
        if screen() != Screen::Main {
            return;
        }
        let Some(active_session) = session() else {
            return;
        };
        let user_id = active_session.user.id.clone();
        if registered_push_user.peek().as_deref() == Some(user_id.as_str()) {
            return;
        }
        let Some(client) = api.read().as_ref().ok().cloned() else {
            return;
        };
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        let project_id = option_env!("MEDLIVE_FIREBASE_PROJECT_ID").unwrap_or("");
        let api_key = option_env!("MEDLIVE_FIREBASE_API_KEY").unwrap_or("");
        let app_id = option_env!("MEDLIVE_PATIENT_FIREBASE_APP_ID").unwrap_or("");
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
                if let Ok(updated) = client
                    .register_push_token(
                        &active_session,
                        &doctor_url,
                        &doctor_key,
                        &fcm_token,
                        Some("medlive-android"),
                    )
                    .await
                {
                    registered_push_user.set(Some(user_id.clone()));
                    session.set(Some(updated));
                }
            }
            let current_reminder = medlive_location::get_walk_reminder_settings_async().await;
            if current_reminder.enabled {
                let goal = walk_summary
                    .peek()
                    .as_ref()
                    .map(|s| s.daily_step_goal)
                    .filter(|g| *g >= 1000)
                    .unwrap_or(6000) as i32;
                let _ = medlive_location::schedule_walk_reminder_async(
                    true,
                    current_reminder.hour,
                    current_reminder.minute,
                    goal,
                )
                .await;
            }

            if let Some(pending_raw) = medlive_location::consume_pending_push_intent() {
                if let Some(push) = medlive_location::parse_push_event(&pending_raw) {
                    if !push.consultation_id.trim().is_empty() {
                        selected.set(UserTab::Activity);
                        selected_chat_id.set(Some(push.consultation_id));
                    } else {
                        match push.deep_link.as_str() {
                            "walk_earn" => {
                                selected.set(UserTab::Home);
                                walk_open.set(true);
                            }
                            "wallet" => {
                                selected.set(UserTab::Home);
                                wallet_open.set(true);
                            }
                            "health_records" => selected.set(UserTab::Health),
                            "carecore_ai" => {
                                selected.set(UserTab::Home);
                                carecore_open.set(true);
                            }
                            "qa" => {
                                selected.set(UserTab::Home);
                                qa_open.set(true);
                            }
                            "activity" => selected.set(UserTab::Activity),
                            "call" => selected.set(UserTab::Call),
                            "profile" | "support" => selected.set(UserTab::Profile),
                            _ => match push.notification_type.as_str() {
                                "walk_reminder" | "walk_reward" => {
                                    selected.set(UserTab::Home);
                                    walk_open.set(true);
                                }
                                "wallet_credit" | "withdrawal_update" => {
                                    selected.set(UserTab::Home);
                                    wallet_open.set(true);
                                }
                                "community_qa_reply" => {
                                    selected.set(UserTab::Home);
                                    qa_open.set(true);
                                }
                                "support_update" => selected.set(UserTab::Profile),
                                _ => {}
                            },
                        }
                    }
                }
            }
        });
    });

    use_effect(move || {
        let Some(tracked_id) = live_call_request_id() else {
            return;
        };
        spawn(async move {
            let mut consecutive_errors = 0u8;
            loop {
                futures_timer::Delay::new(std::time::Duration::from_millis(350)).await;
                if live_call_request_id.peek().as_deref() != Some(tracked_id.as_str()) {
                    break;
                }
                let Some(client) = api.peek().as_ref().ok().cloned() else {
                    break;
                };
                let Some(active_session) = session.peek().clone() else {
                    break;
                };
                let (doctor_url, doctor_key) = doctor_endpoint_config();
                match client.get_consultation_call_status(&active_session, &doctor_url, &doctor_key, &tracked_id).await {
                    Ok((updated_session, status)) => {
                        consecutive_errors = 0;
                        if updated_session.access_token != active_session.access_token {
                            session.set(Some(updated_session.clone()));
                        }
                        matched_doctor_preview.set(status.matched_doctor.clone());

                        let mut updated_rows = consultations.peek().clone();
                        if let Some(slot) = updated_rows.iter_mut().find(|item| item.id == status.request.id) {
                            *slot = status.request.clone();
                        } else {
                            updated_rows.insert(0, status.request.clone());
                        }
                        consultations.set(updated_rows);

                        match status.request.status.as_str() {
                            "in_progress" => {
                                live_call_stage.set(Some("Doctor connected! Starting audio call…".to_string()));
                                live_call_request_id.set(None);
                                selected.set(UserTab::Activity);
                                let patient_id = updated_session.user.id.clone();
                                connect_consultation_audio_call(
                                    client,
                                    updated_session,
                                    doctor_url,
                                    doctor_key,
                                    status.request.id,
                                    patient_id,
                                    session,
                                    active_audio_call,
                                    audio_call_loading,
                                    audio_call_status,
                                    audio_call_error,
                                    audio_call_muted,
                                    audio_call_diag,
                                    live_call_stage,
                                ).await;
                                break;
                            }
                            "accepted" => {
                                live_call_stage.set(Some("Doctor accepted your call. Opening audio room…".to_string()));
                            }
                            "offered" => {
                                live_call_stage.set(Some(format_doctor_ringing_label(status.matched_doctor.as_ref())));
                            }
                            "pending" | "declined" => {
                                live_call_stage.set(Some("Finding the next nearest available doctor…".to_string()));
                            }
                            "expired" => {
                                live_call_request_id.set(None);
                                live_call_stage.set(None);
                                matched_doctor_preview.set(None);
                                if let Ok((next_s, summary)) = client.get_patient_wallet_summary(&updated_session, &doctor_url, &doctor_key).await {
                                    session.set(Some(next_s));
                                    patient_wallet.set(Some(summary));
                                }
                                error.set(Some("No nearby online doctor answered in time. The consultation fee was refunded to your MedLive Wallet.".to_string()));
                                break;
                            }
                            "cancelled" | "completed" => {
                                live_call_request_id.set(None);
                                live_call_stage.set(None);
                                matched_doctor_preview.set(None);
                                if let Ok((next_s, summary)) = client.get_patient_wallet_summary(&updated_session, &doctor_url, &doctor_key).await {
                                    session.set(Some(next_s));
                                    patient_wallet.set(Some(summary));
                                }
                                break;
                            }
                            _ => {}
                        }
                    }
                    Err(err) => {
                        consecutive_errors += 1;
                        if consecutive_errors >= 10 {
                            live_call_request_id.set(None);
                            live_call_stage.set(None);
                            consultation_error.set(Some(format!("Live call status interrupted: {err}")));
                            break;
                        }
                    }
                }
            }
        });
    });

    use_effect(move || {
        let current_status = audio_call_status();
        if matches!(current_status.as_str(), "connection connected" | "remote audio connected") {
            if !audio_call_error.peek().is_empty() {
                audio_call_error.set(String::new());
            }
            let spk = *audio_call_speaker.peek();
            spawn(async move {
                let _ = medlive_location::set_audio_communication_mode_async(true, spk).await;
            });
        } else if matches!(current_status.as_str(), "ended" | "failed" | "call declined" | "call failed") {
            if active_audio_call.peek().is_some() {
                active_audio_call.set(None);
            }
            audio_call_error.set(String::new());
            spawn(async move {
                let _ = medlive_location::stop_native_call_ringtone_async().await;
                let _ = medlive_location::set_audio_communication_mode_async(false, false).await;
            });
        }
    });

    use_effect(move || {
        let current_uid = session().map(|s| s.user.id);
        let ringing_call = active_audio_call().filter(|c| {
            c.status == "ringing" && c.initiated_by.as_deref() != current_uid.as_deref()
        });
        spawn(async move {
            if let Some(call) = ringing_call {
                let key = format!("call:{}", call.id);
                let _ = medlive_location::start_native_call_ringtone_async(
                    &key,
                    "incoming_call",
                    "Incoming Call from Doctor",
                    "Your Medlive doctor is calling you for your consultation. Tap to answer.",
                    &call.consultation_id,
                )
                .await;
            } else {
                let _ = medlive_location::stop_native_call_ringtone_async().await;
            }
        });
    });

    let styles = use_memo(clinical_stylesheet);
    let signed_in_email = session().and_then(|active| active.user.email).unwrap_or_default();
    let current_patient_id = session().map(|active| active.user.id).unwrap_or_default();
    let profile_name = profile().as_ref().map(|saved| saved.full_name.clone()).unwrap_or_default();
    let profile_phone = profile()
        .as_ref()
        .and_then(|saved| saved.phone.clone())
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| crate::i18n::tr(&language(), "Not added").into());
    let profile_dob = profile()
        .as_ref()
        .and_then(|saved| saved.date_of_birth.clone())
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| crate::i18n::tr(&language(), "Not added").into());
    let profile_locality_raw = profile()
        .as_ref()
        .and_then(|saved| saved.locality.clone())
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_default();
    let profile_locality = if profile_locality_raw.is_empty() {
        crate::i18n::tr(&language(), "Not added").to_string()
    } else {
        profile_locality_raw.clone()
    };
    let profile_initial = profile_name.chars().next().unwrap_or('M').to_uppercase().to_string();
    let profile_avatar = if profile_name.is_empty() { "ML".to_string() } else { profile_initial.clone() };
    let confirmation_email = email();
    let config_error = api.read().as_ref().err().map(ToString::to_string);
    let pw_len = password().chars().count();
    let patient_profile_screen_key = if is_new_profile() { "patient-profile-create" } else { "patient-profile-edit" };
    let auth_page = match screen() {
        Screen::SignUp => rsx! {
            div { class: "ml-auth-shell",
                section { class: "ml-auth-main", key: "{102}",
                    AuthBackButton { language: language(), on_click: move |_| { error.set(None); screen.set(Screen::SignIn); } }
                    div { class: "ml-auth-hero",
                        div { class: "ml-auth-brand is-centered",
                            img { class: "ml-auth-brand-image", src: asset!("/assets/medlive-patient-icon.png"), alt: "MedLive", decoding: "async" }
                        }
                        h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Create your MedLive account")} }
                        p { class: "ml-auth-subtitle", {crate::i18n::tr(&language(), "Complete details below to join MedLive in seconds.")} }
                    }
                    AuthMessages { error: error(), notice: notice() }

                    div { class: "ml-auth-card",
                        div { class: "ml-auth-seg",
                            button {
                                r#type: "button",
                                class: "ml-auth-seg-btn",
                                onclick: move |_| { error.set(None); screen.set(Screen::SignIn); },
                                {crate::i18n::tr(&language(), "Sign in")}
                            }
                            button {
                                r#type: "button",
                                class: "ml-auth-seg-btn is-active",
                                onclick: move |_| {},
                                {crate::i18n::tr(&language(), "Create account")}
                            }
                        }
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Full name")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::User, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: "text",
                                    value: full_name(),
                                    placeholder: {crate::i18n::tr(&language(), "Your name")},
                                    autocomplete: "name",
                                    aria_label: {crate::i18n::tr(&language(), "Full name")},
                                    oninput: move |event| full_name.set(event.value()),
                                }
                            }
                        }
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Mobile number")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::PhoneCall, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: "tel",
                                    value: phone(),
                                    placeholder: "+91 98765 43210",
                                    autocomplete: "tel",
                                    aria_label: {crate::i18n::tr(&language(), "Mobile number")},
                                    oninput: move |event| phone.set(event.value()),
                                }
                            }
                            p { class: "ml-field-help", {crate::i18n::tr(&language(), "We use this for account contact. It is not phone-verified in this release.")} }
                        }
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Email address")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::Chat, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: "email",
                                    value: email(),
                                    placeholder: "you@example.com",
                                    autocomplete: "email",
                                    aria_label: {crate::i18n::tr(&language(), "Email address")},
                                    oninput: move |event| email.set(event.value()),
                                }
                            }
                        }
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Password")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: if show_password() { "text" } else { "password" },
                                    value: password(),
                                    placeholder: {crate::i18n::tr(&language(), "At least 8 characters")},
                                    autocomplete: "new-password",
                                    aria_label: {crate::i18n::tr(&language(), "Password")},
                                    oninput: move |event| password.set(event.value()),
                                }
                                button {
                                    r#type: "button",
                                    class: "ml-auth-eye-btn",
                                    onclick: move |_| show_password.set(!show_password()),
                                    if show_password() { {crate::i18n::tr(&language(), "Hide")} } else { {crate::i18n::tr(&language(), "Show")} }
                                }
                            }
                            div { class: "ml-auth-strength-bar",
                                span { class: if pw_len >= 12 { "ml-auth-strength-seg is-strong" } else if pw_len >= 8 { "ml-auth-strength-seg is-mid" } else if pw_len > 0 { "ml-auth-strength-seg is-weak" } else { "ml-auth-strength-seg" } }
                                span { class: if pw_len >= 12 { "ml-auth-strength-seg is-strong" } else if pw_len >= 8 { "ml-auth-strength-seg is-mid" } else { "ml-auth-strength-seg" } }
                                span { class: if pw_len >= 12 { "ml-auth-strength-seg is-strong" } else { "ml-auth-strength-seg" } }
                            }
                            p { class: "ml-field-help", {crate::i18n::tr(&language(), "Use a strong 8+ character password")} }
                        }
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Confirm password")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: if show_confirm_password() { "text" } else { "password" },
                                    value: confirm_password(),
                                    placeholder: {crate::i18n::tr(&language(), "Enter your password again")},
                                    autocomplete: "new-password",
                                    aria_label: {crate::i18n::tr(&language(), "Confirm password")},
                                    oninput: move |event| confirm_password.set(event.value()),
                                }
                                button {
                                    r#type: "button",
                                    class: "ml-auth-eye-btn",
                                    onclick: move |_| show_confirm_password.set(!show_confirm_password()),
                                    if show_confirm_password() { {crate::i18n::tr(&language(), "Hide")} } else { {crate::i18n::tr(&language(), "Show")} }
                                }
                            }
                        }
                        label { class: "ml-consent-row",
                            input {
                                r#type: "checkbox",
                                checked: terms_accepted(),
                                onchange: move |event| terms_accepted.set(event.checked()),
                                aria_label: {crate::i18n::tr(&language(), "Agree to the Terms of Service and Privacy Policy")},
                            }
                            span {
                                {crate::i18n::tr(&language(), "I agree to the MedLive ")}
                                button {
                                    r#type: "button",
                                    class: "ml-inline-link-btn",
                                    onclick: move |evt| {
                                        evt.stop_propagation();
                                        evt.prevent_default();
                                        info_page.set(Some("terms".to_string()));
                                    },
                                    {crate::i18n::tr(&language(), "Terms of Service")}
                                }
                                {crate::i18n::tr(&language(), " and ")}
                                button {
                                    r#type: "button",
                                    class: "ml-inline-link-btn",
                                    onclick: move |evt| {
                                        evt.stop_propagation();
                                        evt.prevent_default();
                                        info_page.set(Some("privacy".to_string()));
                                    },
                                    {crate::i18n::tr(&language(), "Privacy Policy")}
                                }
                                "."
                            }
                        }
                        button {
                            class: "ml-button ml-button--primary ml-button--block",
                            disabled: is_loading(),
                            onclick: move |_| {
                                error.set(None);
                                notice.set(None);

                                let name = match validate_full_name(&full_name()) {
                                    Ok(value) => value,
                                    Err(message) => { error.set(Some(message.to_string())); return; }
                                };
                                let normalized_email = match normalize_email(&email()) {
                                    Some(value) => value,
                                    None => { error.set(Some("Enter a valid email address.".into())); return; }
                                };
                                let normalized_phone = match normalize_phone(&phone()) {
                                    Some(value) => value,
                                    None => { error.set(Some("Enter a valid mobile number with country code, or a 10-digit Indian number.".into())); return; }
                                };
                                if let Err(message) = validate_password(&password()) {
                                    error.set(Some(message.to_string()));
                                    return;
                                }
                                if password() != confirm_password() {
                                    error.set(Some("Your passwords do not match.".into()));
                                    return;
                                }
                                if !terms_accepted() {
                                    error.set(Some("Please accept the Terms of Service and Privacy Policy to continue.".into()));
                                    return;
                                }
                                let api_client = match api.read().clone() {
                                    Ok(client) => client,
                                    Err(configuration_error) => {
                                        error.set(Some(configuration_error.to_string()));
                                        return;
                                    }
                                };

                                email.set(normalized_email.clone());
                                full_name.set(name.clone());
                                phone.set(normalized_phone);
                                let password_value = password();
                                is_loading.set(true);

                                spawn(async move {
                                    let signup_result = api_client.sign_up(&normalized_email, &password_value, &name).await;
                                    password.set(String::new());
                                    confirm_password.set(String::new());
                                    match signup_result {
                                        Ok(SignUpOutcome::Session(new_session)) => {
                                            session.set(Some(new_session));
                                            is_new_profile.set(true);
                                            notice.set(Some("Account created. Complete your patient profile to continue.".into()));
                                            screen.set(Screen::CompleteProfile);
                                        }
                                        Ok(SignUpOutcome::EmailConfirmationRequired) => {
                                            notice.set(Some("Check your inbox and confirm your email address. After confirmation, return here and sign in.".into()));
                                            screen.set(Screen::EmailConfirmation);
                                        }
                                        Err(api_error) => error.set(Some(api_error.to_string())),
                                    }
                                    is_loading.set(false);
                                });
                            },
                            if is_loading() {
                                {crate::i18n::tr(&language(), "Creating account…")}
                            } else {
                                {crate::i18n::tr(&language(), "Create account")}
                            }
                        }
                    }
                    p { class: "ml-auth-switch",
                        {crate::i18n::tr(&language(), "Already registered? ")}
                        button { class: "ml-inline-button", onclick: move |_| { error.set(None); screen.set(Screen::SignIn); }, {crate::i18n::tr(&language(), "Sign in")} }
                    }
                }
            }
        },
        Screen::SignIn => rsx! {
            div { class: "ml-auth-shell",
                section { class: "ml-auth-main", key: "{103}",
                    div { class: "ml-auth-hero",
                        div { class: "ml-auth-brand is-centered",
                            img { class: "ml-auth-brand-image", src: asset!("/assets/medlive-patient-icon.png"), alt: "MedLive", decoding: "async" }
                        }
                        h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Sign in to MedLive")} }
                        p { class: "ml-auth-subtitle", {crate::i18n::tr(&language(), "Enter your registered email and password.")} }
                    }
                    if let Some(message) = config_error {
                        div { class: "ml-alert ml-alert--warning", role: "status",
                            strong { {crate::i18n::tr(&language(), "Backend configuration required")} }
                            p { "{message}" }
                        }
                    }
                    AuthMessages { error: error(), notice: notice() }
                    div { class: "ml-auth-card",
                        div { class: "ml-auth-seg",
                            button {
                                r#type: "button",
                                class: "ml-auth-seg-btn is-active",
                                onclick: move |_| {},
                                {crate::i18n::tr(&language(), "Sign in")}
                            }
                            button {
                                r#type: "button",
                                class: "ml-auth-seg-btn",
                                onclick: move |_| { error.set(None); screen.set(Screen::SignUp); },
                                {crate::i18n::tr(&language(), "Create account")}
                            }
                        }
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Email address")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::Chat, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: "email",
                                    value: email(),
                                    placeholder: "you@example.com",
                                    autocomplete: "email",
                                    aria_label: {crate::i18n::tr(&language(), "Email address")},
                                    oninput: move |event| email.set(event.value()),
                                }
                            }
                        }
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Password")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: if show_password() { "text" } else { "password" },
                                    value: password(),
                                    placeholder: {crate::i18n::tr(&language(), "Your password")},
                                    autocomplete: "current-password",
                                    aria_label: {crate::i18n::tr(&language(), "Password")},
                                    oninput: move |event| password.set(event.value()),
                                }
                                button {
                                    r#type: "button",
                                    class: "ml-auth-eye-btn",
                                    onclick: move |_| show_password.set(!show_password()),
                                    if show_password() { {crate::i18n::tr(&language(), "Hide")} } else { {crate::i18n::tr(&language(), "Show")} }
                                }
                            }
                        }
                        button { class: "ml-inline-button ml-forgot-link", onclick: move |_| { error.set(None); screen.set(Screen::ForgotPassword); }, {crate::i18n::tr(&language(), "Forgot password?")} }
                        button {
                            class: "ml-button ml-button--primary ml-button--block",
                            disabled: is_loading(),
                            onclick: move |_| {
                                error.set(None);
                                notice.set(None);
                                let normalized_email = match normalize_email(&email()) {
                                    Some(value) => value,
                                    None => { error.set(Some("Enter the email address you registered with.".into())); return; }
                                };
                                if password().is_empty() {
                                    error.set(Some("Enter your password.".into()));
                                    return;
                                }
                                let api_client = match api.read().clone() {
                                    Ok(client) => client,
                                    Err(configuration_error) => { error.set(Some(configuration_error.to_string())); return; }
                                };
                                let password_value = password();
                                is_loading.set(true);
                                spawn(async move {
                                    let signin_result = api_client.sign_in(&normalized_email, &password_value).await;
                                    password.set(String::new());
                                    match signin_result {
                                        Ok(new_session) => {
                                            match api_client.get_patient_profile(&new_session).await {
                                                Ok((refreshed_session, Some(saved_profile))) => {
                                                    language.set(crate::i18n::Language::from_code(&saved_profile.preferred_language).code().to_string());
                                                    session.set(Some(refreshed_session));
                                                    profile.set(Some(saved_profile));
                                                    is_new_profile.set(false);
                                                    selected.set(UserTab::Home);
                                                    screen.set(Screen::Main);
                                                }
                                                Ok((refreshed_session, None)) => {
                                                    let metadata_name = refreshed_session.user.user_metadata
                                                        .get("full_name")
                                                        .and_then(serde_json::Value::as_str)
                                                        .unwrap_or("")
                                                        .to_string();
                                                    session.set(Some(refreshed_session));
                                                    profile.set(None);
                                                    is_new_profile.set(true);
                                                    terms_accepted.set(false);
                                                    if !metadata_name.is_empty() { full_name.set(metadata_name); }
                                                    screen.set(Screen::CompleteProfile);
                                                }
                                                Err(api_error) => {
                                                    session.set(Some(new_session));
                                                    error.set(Some(api_error.to_string()));
                                                }
                                            }
                                        }
                                        Err(api_error) => error.set(Some(api_error.to_string())),
                                    }
                                    is_loading.set(false);
                                });
                            },
                            if is_loading() {
                                {crate::i18n::tr(&language(), "Signing in…")}
                            } else {
                                {crate::i18n::tr(&language(), "Sign in")}
                            }
                        }
                    }
                    p { class: "ml-auth-switch",
                        {crate::i18n::tr(&language(), "New to Medlive? ")}
                        button { class: "ml-inline-button", onclick: move |_| { error.set(None); screen.set(Screen::SignUp); }, {crate::i18n::tr(&language(), "Create account")} }
                    }
                    a {
                        class: "ml-auth-emergency",
                        href: "tel:112",
                        onclick: move |evt| {
                            if medlive_location::open_dialer("112") {
                                evt.prevent_default();
                            }
                        },
                        SvgIcon { icon: ClinicalIcon::Emergency, size: 15 }
                        span { {crate::i18n::tr(&language(), "Call emergency services · 112")} }
                    }
                }
            }
        },
        Screen::EmailConfirmation => rsx! {
            div { class: "ml-auth-shell",
                section { class: "ml-auth-main ml-auth-centred", key: "{104}",
                    div { class: "ml-auth-card ml-auth-centred",
                        div { class: "ml-auth-success-icon", "✉" }
                        div { class: "ml-eyebrow", {crate::i18n::tr(&language(), "ONE MORE STEP")} }
                        h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Check your email")} }
                        p { class: "ml-page-description",
                            {crate::i18n::tr(&language(), "We have requested an account confirmation link for ")}
                            strong { "{confirmation_email}" }
                            {crate::i18n::tr(&language(), ". Open the message and confirm your address before signing in.")}
                        }
                        AuthMessages { error: error(), notice: notice() }
                        button { class: "ml-button ml-button--primary ml-button--block", onclick: move |_| { error.set(None); screen.set(Screen::SignIn); }, {crate::i18n::tr(&language(), "I have confirmed my email")} }
                        button { class: "ml-button ml-button--secondary ml-button--block", onclick: move |_| { error.set(None); screen.set(Screen::SignUp); }, {crate::i18n::tr(&language(), "Back to registration")} }
                    }
                }
            }
        },
        Screen::ForgotPassword => rsx! {
            div { class: "ml-auth-shell",
                section { class: "ml-auth-main", key: "{105}",
                    AuthBackButton { language: language(), on_click: move |_| { error.set(None); screen.set(Screen::SignIn); } }
                    div { class: "ml-auth-hero",
                        div { class: "ml-auth-brand is-centered",
                            img { class: "ml-auth-brand-image", src: asset!("/assets/medlive-patient-icon.png"), alt: "MedLive", decoding: "async" }
                        }
                        h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Reset your password")} }
                    }
                    AuthMessages { error: error(), notice: notice() }
                    div { class: "ml-auth-card",
                        div { class: "ml-form-field",
                            label { class: "ml-field-label", {crate::i18n::tr(&language(), "Email address")} }
                            div { class: "ml-auth-input-wrap",
                                span { class: "ml-auth-input-icon", SvgIcon { icon: ClinicalIcon::Chat, size: 17 } }
                                input {
                                    class: "ml-auth-input-ctrl",
                                    r#type: "email",
                                    value: email(),
                                    placeholder: "you@example.com",
                                    autocomplete: "email",
                                    aria_label: {crate::i18n::tr(&language(), "Recovery email address")},
                                    oninput: move |event| email.set(event.value()),
                                }
                            }
                        }
                        button {
                            class: "ml-button ml-button--primary ml-button--block",
                            disabled: is_loading(),
                            onclick: move |_| {
                                error.set(None);
                                notice.set(None);
                                let normalized_email = match normalize_email(&email()) {
                                    Some(value) => value,
                                    None => { error.set(Some("Enter a valid email address.".into())); return; }
                                };
                                let api_client = match api.read().clone() {
                                    Ok(client) => client,
                                    Err(configuration_error) => { error.set(Some(configuration_error.to_string())); return; }
                                };
                                is_loading.set(true);
                                spawn(async move {
                                    match api_client.request_password_reset(&normalized_email).await {
                                        Ok(()) => notice.set(Some("If an account exists for this address, a recovery email has been sent. Follow its instructions to continue.".into())),
                                        Err(api_error) => error.set(Some(api_error.to_string())),
                                    }
                                    is_loading.set(false);
                                });
                            },
                            if is_loading() {
                                {crate::i18n::tr(&language(), "Sending…")}
                            } else {
                                {crate::i18n::tr(&language(), "Send recovery email")}
                            }
                        }
                    }
                }
            }
        },
        Screen::CompleteProfile => rsx! {
            section { class: "ml-auth-main", key: "{patient_profile_screen_key}",
                AuthBackButton { language: language(), on_click: move |_| {
                    if is_new_profile() { error.set(None); screen.set(Screen::SignIn); }
                    else { error.set(None); screen.set(Screen::Main); }
                } }
                div { class: "ml-auth-heading",
                    if is_new_profile() {
                        div { class: "ml-eyebrow", {crate::i18n::tr(&language(), "PROFILE SETUP")} }
                    }
                    h1 { class: "ml-page-heading", {if is_new_profile() { crate::i18n::tr(&language(), "A little about you") } else { crate::i18n::tr(&language(), "Edit your profile") }} }
                }
                AuthMessages { error: error(), notice: notice() }
                div { class: "ml-form-card",
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Full name")} }
                        input {
                            class: "ml-input",
                            r#type: "text",
                            value: full_name(),
                            placeholder: {crate::i18n::tr(&language(), "Your name")},
                            autocomplete: "name",
                            aria_label: {crate::i18n::tr(&language(), "Full name")},
                            oninput: move |event| full_name.set(event.value()),
                        }
                    }
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Mobile number")} }
                        input {
                            class: "ml-input",
                            r#type: "tel",
                            value: phone(),
                            placeholder: "+91 98765 43210",
                            autocomplete: "tel",
                            aria_label: {crate::i18n::tr(&language(), "Mobile number")},
                            oninput: move |event| phone.set(event.value()),
                        }
                    }
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Date of birth (optional)")} }
                        input {
                            class: "ml-input",
                            r#type: "date",
                            value: date_of_birth(),
                            aria_label: {crate::i18n::tr(&language(), "Date of birth")},
                            oninput: move |event| date_of_birth.set(event.value()),
                        }
                    }
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Locality (optional)")} }
                        input {
                            class: "ml-input",
                            r#type: "text",
                            value: locality(),
                            placeholder: {crate::i18n::tr(&language(), "Area or locality")},
                            autocomplete: "address-level3",
                            aria_label: {crate::i18n::tr(&language(), "Locality")},
                            oninput: move |event| locality.set(event.value()),
                        }
                    }
                    if is_new_profile() {
                        label { class: "ml-consent-row",
                            input {
                                r#type: "checkbox",
                                checked: terms_accepted(),
                                onchange: move |event| terms_accepted.set(event.checked()),
                                aria_label: {crate::i18n::tr(&language(), "Agree to the Terms of Service and Privacy Policy")},
                            }
                            span {
                                {crate::i18n::tr(&language(), "I accept the MedLive ")}
                                button {
                                    r#type: "button",
                                    class: "ml-inline-link-btn",
                                    onclick: move |evt| {
                                        evt.stop_propagation();
                                        evt.prevent_default();
                                        info_page.set(Some("terms".to_string()));
                                    },
                                    {crate::i18n::tr(&language(), "Terms of Service")}
                                }
                                {crate::i18n::tr(&language(), " and ")}
                                button {
                                    r#type: "button",
                                    class: "ml-inline-link-btn",
                                    onclick: move |evt| {
                                        evt.stop_propagation();
                                        evt.prevent_default();
                                        info_page.set(Some("privacy".to_string()));
                                    },
                                    {crate::i18n::tr(&language(), "Privacy Policy")}
                                }
                                "."
                            }
                        }
                    }
                    button {
                        class: "ml-button ml-button--primary ml-button--block",
                        disabled: is_loading(),
                        onclick: move |_| {
                            error.set(None);
                            notice.set(None);
                            let name = match validate_full_name(&full_name()) {
                                Ok(value) => value,
                                Err(message) => { error.set(Some(message.into())); return; }
                            };
                            let normalized_phone = match normalize_phone(&phone()) {
                                Some(value) => value,
                                None => { error.set(Some("Enter a valid mobile number. Use a country code or a 10-digit Indian number.".into())); return; }
                            };
                            let normalized_locality = match validate_locality(&locality()) {
                                Ok(value) => value,
                                Err(message) => { error.set(Some(message.into())); return; }
                            };
                            let dob = date_of_birth().trim().to_string();
                            if !dob.is_empty() && (dob.len() != 10 || dob.as_bytes().get(4) != Some(&b'-') || dob.as_bytes().get(7) != Some(&b'-')) {
                                error.set(Some("Choose a valid date of birth.".into()));
                                return;
                            }
                            if is_new_profile() && !terms_accepted() {
                                error.set(Some("Please accept the Terms of Service and Privacy Policy to continue.".into()));
                                return;
                            }
                            let Some(active_session) = session() else {
                                error.set(Some("Your sign-in session has ended. Please sign in again.".into()));
                                screen.set(Screen::SignIn);
                                return;
                            };
                            let api_client = match api.read().clone() {
                                Ok(client) => client,
                                Err(configuration_error) => { error.set(Some(configuration_error.to_string())); return; }
                            };
                            let input = PatientProfileInput {
                                full_name: name,
                                phone: Some(normalized_phone),
                                date_of_birth: if dob.is_empty() { None } else { Some(dob) },
                                locality: normalized_locality,
                                preferred_language: language(),
                            };
                            let first_profile = is_new_profile();
                            is_loading.set(true);
                            spawn(async move {
                                let result = async {
                                    let (refreshed_session, saved_profile) =
                                        api_client.upsert_patient_profile(&active_session, &input).await?;
                                    let final_session = if first_profile {
                                        api_client.record_initial_consents(
                                            &refreshed_session,
                                            TERMS_VERSION,
                                            PRIVACY_VERSION,
                                        ).await?
                                    } else {
                                        refreshed_session
                                    };
                                    Ok::<_, medlive_supabase::SupabaseError>((final_session, saved_profile))
                                }.await;

                                match result {
                                    Ok((updated_session, saved_profile)) => {
                                        language.set(crate::i18n::Language::from_code(&saved_profile.preferred_language).code().to_string());
                                        session.set(Some(updated_session));
                                        profile.set(Some(saved_profile));
                                        is_new_profile.set(false);
                                        selected.set(UserTab::Home);
                                        notice.set(None);
                                        screen.set(Screen::Main);
                                    }
                                    Err(api_error) => error.set(Some(api_error.to_string())),
                                }
                                is_loading.set(false);
                            });
                        },
                        if is_loading() {
                            {crate::i18n::tr(&language(), "Saving profile…")}
                        } else {
                            {crate::i18n::tr(&language(), "Save and continue")}
                        }
                    }
                    if !is_new_profile() {
                        button {
                            class: "ml-button ml-button--secondary ml-button--block",
                            disabled: is_loading(),
                            onclick: move |_| { error.set(None); screen.set(Screen::Main); },
                            {crate::i18n::tr(&language(), "Cancel")}
                        }
                    }
                }
            }
        },
        _ => rsx! {},
    };

    let render_live_call_banner = || -> Element {
        let stage = live_call_stage();
        let req_id = live_call_request_id();
        let matched = matched_doctor_preview();
        if stage.is_none() && req_id.is_none() {
            return rsx! {};
        }
        rsx! {
            div { class: "ml-call-panel ml-call-panel--ringing", role: "status",
                div { class: "ml-call-top",
                    span { class: "ml-call-top-label", {crate::i18n::tr(&language(), "Connecting doctor…")} }
                }
                div { class: "ml-call-hero-row",
                    div { class: "ml-call-icon-orb",
                        SvgIcon { icon: ClinicalIcon::Stethoscope, size: 24 }
                    }
                    div { style: "min-width:0;flex:1;",
                        h2 { class: "ml-section-title",
                            {matched.as_ref().map(|d| d.full_name.clone()).unwrap_or_else(|| crate::i18n::tr(&language(), "Finding an available doctor").to_string())}
                        }
                        if let Some(status_text) = stage {
                            p { class: "ml-small ml-muted", "{status_text}" }
                        } else {
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Finding the nearest available doctor...")} }
                        }
                    }
                }
                if let Some(doc) = matched {
                    div { class: "ml-call-split-strip",
                        div { class: "ml-call-split-cell",
                            SvgIcon { icon: ClinicalIcon::Location, size: 15 }
                            span {
                                if let Some(km) = doc.distance_km {
                                    {format!("{km:.1} {}", crate::i18n::tr(&language(), "km away"))}
                                } else {
                                    {crate::i18n::tr(&language(), "Nearby verified doctor")}
                                }
                            }
                        }
                        div { class: "ml-call-split-cell is-wallet",
                            SvgIcon { icon: ClinicalIcon::Wallet, size: 15 }
                            span { {crate::i18n::tr(&language(), "Paid via MedLive Wallet")} }
                        }
                    }
                }
                if let Some(active_req_id) = req_id {
                    button {
                        class: "ml-call-control ml-call-control--soft-danger",
                        style: "width:100%;",
                        disabled: live_call_cancelling(),
                        onclick: move |_| {
                            let client = api.peek().as_ref().ok().cloned();
                            let active_session = session.peek().clone();
                            let consultation_id = active_req_id.clone();
                            let (doctor_url, doctor_key) = doctor_endpoint_config();
                            live_call_cancelling.set(true);
                            error.set(None);
                            spawn(async move {
                                let Some(client) = client else {
                                    error.set(Some("The consultation service is not configured.".to_string()));
                                    live_call_cancelling.set(false);
                                    return;
                                };
                                let Some(active_session) = active_session else {
                                    error.set(Some("Sign in again before cancelling this consultation.".to_string()));
                                    live_call_cancelling.set(false);
                                    return;
                                };

                                match client.cancel_consultation_request(
                                    &active_session,
                                    &doctor_url,
                                    &doctor_key,
                                    &consultation_id,
                                ).await {
                                    Ok((updated_session, wallet_balance_paise)) => {
                                        let mut cur_session = updated_session;
                                        live_call_request_id.set(None);
                                        live_call_stage.set(None);
                                        matched_doctor_preview.set(None);
                                        if let Some(refresh_client) = api.peek().as_ref().ok().cloned() {
                                            let (refresh_doctor_url, refresh_doctor_key) = doctor_endpoint_config();
                                            if let Ok((next_session, rows)) = refresh_client.list_patient_consultations(&cur_session, &refresh_doctor_url, &refresh_doctor_key).await {
                                                cur_session = next_session;
                                                consultations.set(rows);
                                            }
                                            if let Ok((next_session, summary)) = refresh_client.get_patient_wallet_summary(&cur_session, &refresh_doctor_url, &refresh_doctor_key).await {
                                                cur_session = next_session;
                                                patient_wallet.set(Some(summary));
                                            }
                                        }
                                        session.set(Some(cur_session));
                                        request_notice.set(Some(
                                            if wallet_balance_paise.is_some() {
                                                crate::i18n::tr(&language(), "Consultation cancelled. Wallet balance refreshed.").to_string()
                                            } else {
                                                crate::i18n::tr(&language(), "Consultation cancelled.").to_string()
                                            }
                                        ));
                                    }
                                    Err(err) => {
                                        // Do not clear the active request until the server confirms
                                        // cancellation. A 409 can mean a doctor already accepted it.
                                        error.set(Some(err.to_string()));
                                    }
                                }
                                live_call_cancelling.set(false);
                            });
                        },
                        SvgIcon { icon: ClinicalIcon::PhoneOff, size: 15 }
                        span { {crate::i18n::tr(&language(), "Cancel request")} }
                    }
                }
            }
        }
    };

    use_effect(move || {
        let is_home = screen() == Screen::Main
            && selected() == UserTab::Home
            && info_page().is_none()
            && !carecore_open()
            && !qa_open()
            && !wallet_open()
            && !walk_open();
        let my_epoch = PATIENT_BANNER_EPOCH.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        if !is_home {
            return;
        }
        document::eval(&medlive_design_system::scroll_carousel_to_js(*home_banner_idx.peek(), true));
        spawn(async move {
            loop {
                futures_timer::Delay::new(std::time::Duration::from_millis(3800)).await;
                if PATIENT_BANNER_EPOCH.load(std::sync::atomic::Ordering::Relaxed) != my_epoch {
                    break;
                }
                if *screen.peek() != Screen::Main
                    || *selected.peek() != UserTab::Home
                    || info_page.peek().is_some()
                    || *carecore_open.peek()
                    || *qa_open.peek()
                    || *wallet_open.peek()
                    || *walk_open.peek()
                {
                    break;
                }
                let slide_count = remote_app_config
                    .peek()
                    .as_ref()
                    .filter(|_| active_audio_call.peek().is_none() && live_call_request_id.peek().is_none())
                    .map(|c| c.live_banners.len())
                    .filter(|&n| n > 0)
                    .unwrap_or(3)
                    .max(1);
                let next = (*home_banner_idx.peek() + 1) % slide_count;
                home_banner_idx.set(next);
                document::eval(&medlive_design_system::scroll_carousel_to_js(next, false));
            }
        });
    });

    let concern_thumbnail = |id: &str| -> Option<Asset> {
        match id {
            "fever" => Some(asset!("/assets/concern-fever.jpg")),
            "cough" => Some(asset!("/assets/concern-cough.jpg")),
            "skin" => Some(asset!("/assets/concern-skin.jpg")),
            "stomach" => Some(asset!("/assets/concern-stomach.jpg")),
            "child" => Some(asset!("/assets/concern-child.jpg")),
            "heart" => Some(asset!("/assets/concern-heart.jpg")),
            "mental" => Some(asset!("/assets/concern-mental.jpg")),
            "pain" => Some(asset!("/assets/concern-pain.jpg")),
            _ => None,
        }
    };

    let matched_concerns = {
        let query = symptom_query();
        if !query.trim().is_empty() {
            filter_concerns(&query)
        } else if concern_group() == "specialist" {
            CLINICAL_CONCERNS
                .iter()
                .filter(|c| matches!(c.id, "skin" | "heart" | "mental" | "pain"))
                .collect()
        } else {
            CLINICAL_CONCERNS
                .iter()
                .filter(|c| matches!(c.id, "fever" | "cough" | "stomach" | "child"))
                .collect()
        }
    };
    let wallet_balance_paise = patient_wallet().as_ref().map(|w| w.balance_paise).unwrap_or(0);
    let consultation_fee_paise = patient_wallet().as_ref()
        .map(|w| w.effective_consultation_fee_paise())
        .unwrap_or(20_000);
    let consultation_fee_display = format!("₹{:.2}", consultation_fee_paise as f64 / 100.0);
    let wallet_below_consultation_fee = wallet_balance_paise < consultation_fee_paise;
    let wallet_balance_display = format!("₹{:.2}", wallet_balance_paise as f64 / 100.0);
    let active_consultation_badge = consultations()
        .iter()
        .filter(|c| matches!(c.status.as_str(), "pending" | "offered" | "accepted" | "in_progress"))
        .count();

    let patient_live_slides = {
        let active_call = active_audio_call();
        let active_req = live_call_request_id();
        let live_stage = live_call_stage();
        let lang_now = language();
        let first_slide = if active_call.is_some() {
            PeekBannerItem {
                title: format!(
                    "{}\n{}",
                    crate::i18n::tr(&lang_now, "Audio consultation"),
                    human_patient_call_status(&lang_now, &audio_call_status())
                ),
                cta_label: crate::i18n::tr(&lang_now, "Open Room").to_string(),
                footer: crate::i18n::tr(&lang_now, "Encrypted live audio & chat in progress").to_string(),
                tone: PeekBannerTone::Teal,
                is_live: false,
                live_label: None,
                thumb_1: Some(asset!("/assets/hero-instant-consult.jpg")),
                thumb_2: None,
                icon: ClinicalIcon::PhoneCall,
            }
        } else if active_req.is_some() {
            PeekBannerItem {
                title: matched_doctor_preview()
                    .map(|d| format!("{}\n{}", crate::i18n::tr(&lang_now, "Ringing"), d.full_name))
                    .unwrap_or_else(|| crate::i18n::tr(&lang_now, "Contacting Nearest\nOnline Doctor").to_string()),
                cta_label: crate::i18n::tr(&lang_now, "Track Live").to_string(),
                footer: live_stage.unwrap_or_else(|| crate::i18n::tr(&lang_now, "Contacting nearby available doctor").to_string()),
                tone: PeekBannerTone::Blue,
                is_live: false,
                live_label: None,
                thumb_1: Some(asset!("/assets/concern-fever.jpg")),
                thumb_2: Some(asset!("/assets/concern-cough.jpg")),
                icon: ClinicalIcon::PhoneCall,
            }
        } else {
            PeekBannerItem {
                title: crate::i18n::tr(&lang_now, "Instant Care by\nVerified Doctors").to_string(),
                cta_label: if consultation_request_busy() {
                    crate::i18n::tr(&lang_now, "Contacting…").to_string()
                } else {
                    crate::i18n::tr(&lang_now, "Call Doctor").to_string()
                },
                footer: format!(
                    "{}: {wallet_balance_display}",
                    crate::i18n::tr(&lang_now, "MedLive Wallet")
                ),
                tone: PeekBannerTone::Blue,
                is_live: false,
                live_label: None,
                thumb_1: Some(asset!("/assets/concern-fever.jpg")),
                thumb_2: Some(asset!("/assets/concern-skin.jpg")),
                icon: ClinicalIcon::PhoneCall,
            }
        };
        let default_slides = vec![
            first_slide.clone(),
            PeekBannerItem {
                title: crate::i18n::tr(&lang_now, "Prescriptions &\nHealth Locker").to_string(),
                cta_label: crate::i18n::tr(&lang_now, "Open Vault").to_string(),
                footer: format!(
                    "{} {} · {} {}",
                    patient_prescriptions().len(),
                    crate::i18n::tr(&lang_now, "Prescriptions"),
                    health_records().len(),
                    crate::i18n::tr(&lang_now, "files")
                ),
                tone: PeekBannerTone::Purple,
                is_live: false,
                live_label: None,
                thumb_1: Some(asset!("/assets/hero-health-vault.jpg")),
                thumb_2: None,
                icon: ClinicalIcon::Prescription,
            },
            PeekBannerItem {
                title: crate::i18n::tr(&lang_now, "24/7 Urgent\nHelpline 112").to_string(),
                cta_label: crate::i18n::tr(&lang_now, "Call 112").to_string(),
                footer: crate::i18n::tr(&lang_now, "Direct ambulance & emergency response").to_string(),
                tone: PeekBannerTone::Teal,
                is_live: false,
                live_label: None,
                thumb_1: None,
                thumb_2: None,
                icon: ClinicalIcon::Emergency,
            },
        ];
        if let Some(cfg) = remote_app_config() {
            if !cfg.live_banners.is_empty() && active_call.is_none() && active_req.is_none() {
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
                            // The config schema contains copy, not a validated action.
                            // Show an informational CTA and never map its index to a privileged action.
                            cta_label: "Information".to_string(),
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

    let main_page = match selected() {
        UserTab::Home => rsx! {
            section { class: "ml-main", key: "{110}",
                {
                    let trimmed_q = symptom_query().trim().to_string();
                    if !trimmed_q.is_empty() {
                        let q_lower = trimmed_q.to_ascii_lowercase();
                        let matched_docs: Vec<VerifiedDoctor> = if !doctor_search_results().is_empty() {
                            doctor_search_results()
                        } else {
                            verified_doctors()
                                .into_iter()
                                .filter(|d| {
                                    d.full_name.to_ascii_lowercase().contains(&q_lower)
                                        || d.specialty.to_ascii_lowercase().contains(&q_lower)
                                        || d.locality.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q_lower)
                                        || d.city.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q_lower)
                                })
                                .take(5)
                                .collect()
                        };
                        let matching_records: Vec<PatientHealthRecord> = health_records()
                            .into_iter()
                            .filter(|r| r.title.to_ascii_lowercase().contains(&q_lower) || r.record_type.to_ascii_lowercase().contains(&q_lower))
                            .take(3)
                            .collect();
                        let matching_rx: Vec<medlive_supabase::PatientPrescription> = patient_prescriptions()
                            .into_iter()
                            .filter(|p| {
                                p.diagnosis.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q_lower)
                                    || p.instructions.as_deref().unwrap_or("").to_ascii_lowercase().contains(&q_lower)
                            })
                            .take(3)
                            .collect();
                        let trimmed_q_ai = trimmed_q.clone();
                        rsx! {
                            div { class: "ml-search-panel",
                                div { class: "ml-search-panel-head",
                                    span { {format!("{}: \"{trimmed_q}\"", crate::i18n::tr(&language(), "Search results for"))} }
                                    if doctor_search_busy() {
                                        span { {crate::i18n::tr(&language(), "Searching…")} }
                                    } else {
                                        button {
                                            class: "ml-section-link",
                                            onclick: move |_| {
                                                symptom_query.set(String::new());
                                                doctor_search_results.set(Vec::new());
                                            },
                                            {crate::i18n::tr(&language(), "Clear")}
                                        }
                                    }
                                }
                                button {
                                    class: "ml-search-result",
                                    onclick: move |_| {
                                        let q_ask = trimmed_q_ai.clone();
                                        symptom_query.set(String::new());
                                        doctor_search_results.set(Vec::new());
                                        carecore_input.set(q_ask.clone());
                                        carecore_open.set(true);
                                        if let (Some(c), Some(s)) = (api.read().as_ref().ok().cloned(), session()) {
                                            let (doctor_url, doctor_key) = doctor_endpoint_config();
                                            let lang_now = language();
                                            let hist_now = carecore_logs();
                                            carecore_busy.set(true);
                                            error.set(None);
                                            spawn(async move {
                                                match c.ask_carecore_ai(&s, &doctor_url, &doctor_key, &q_ask, &lang_now, &hist_now).await {
                                                    Ok((next_s, log, _)) => {
                                                        session.set(Some(next_s));
                                                        let mut rows = carecore_logs();
                                                        rows.insert(0, log);
                                                        carecore_logs.set(rows);
                                                        carecore_input.set(String::new());
                                                    }
                                                    Err(err) => error.set(Some(err.to_string())),
                                                }
                                                carecore_busy.set(false);
                                            });
                                        }
                                    },
                                    div { style: "display:flex;align-items:center;gap:10px;",
                                        div { class: "ml-ai-orb", style: "width:36px;height:36px;border-radius:11px;",
                                            SvgIcon { icon: ClinicalIcon::Sparkles, size: 17 }
                                        }
                                        div {
                                            strong { class: "ml-small", {format!("{}: \"{trimmed_q}\"", crate::i18n::tr(&language(), "Ask CareCore AI about"))} }
                                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Instant symptom triage & doctor recommendation")} }
                                        }
                                    }
                                    SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                                }
                                if !matched_docs.is_empty() {
                                    for doc in matched_docs {
                                        {
                                            let doc_spec = doc.specialty.clone();
                                            let doc_name = doc.full_name.clone();
                                            let doc_sym_q = trimmed_q.clone();
                                            let doc_initials: String = doc_name.split_whitespace().take(2).filter_map(|w| w.chars().next()).collect();
                                            let doc_loc = doc.locality.clone().or(doc.city.clone()).unwrap_or_else(|| crate::i18n::tr(&language(), "Verified Clinician").to_string());
                                            let online_now = doc.is_online.unwrap_or(true);
                                            rsx! {
                                                button {
                                                    key: "{doc.id}",
                                                    class: "ml-search-result",
                                                    onclick: move |_| {
                                                        let spec = Some(doc_spec.clone());
                                                        let sym = Some(doc_sym_q.clone());
                                                        symptom_query.set(String::new());
                                                        doctor_search_results.set(Vec::new());
                                                        request_direct_doctor_call(
                                                            api.read().as_ref().ok().cloned(), session(), language(),
                                                            spec, sym,
                                                            session, selected, consultations, consultation_request_busy,
                                                            live_call_request_id, live_call_stage, matched_doctor_preview,
                                                            request_notice, error, consultation_error,
                                                            patient_wallet, wallet_open, wallet_error, wallet_notice,
                                                            active_audio_call, audio_call_loading, audio_call_status,
                                                            audio_call_error, audio_call_muted, audio_call_diag,
                                                        );
                                                    },
                                                    div { style: "display:flex;align-items:center;gap:10px;min-width:0;flex:1;",
                                                        div { class: "ml-search-doc-avatar", "{doc_initials}" }
                                                        div { style: "min-width:0;",
                                                            strong { class: "ml-small", "{doc_name}" }
                                                            p { class: "ml-small ml-muted", {format!("{} · {} {} · {doc_loc}", crate::i18n::tr(&language(), doc_spec.as_str()), doc.years_experience, crate::i18n::tr(&language(), "yrs"))} }
                                                        }
                                                    }
                                                    if online_now {
                                                        StatusPill { label: crate::i18n::tr(&language(), "Consult").to_string(), tone: Some("success".to_string()) }
                                                    } else {
                                                        StatusPill { label: crate::i18n::tr(&language(), "Verified").to_string(), tone: Some("info".to_string()) }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                for rec in matching_records {
                                    button {
                                        key: "{rec.id}",
                                        class: "ml-search-result",
                                        onclick: move |_| {
                                            symptom_query.set(String::new());
                                            doctor_search_results.set(Vec::new());
                                            health_section.set("records".to_string());
                                            selected.set(UserTab::Health);
                                        },
                                        div {
                                            strong { class: "ml-small", "{rec.title}" }
                                            p { class: "ml-small ml-muted", {format!("{} · {}", crate::i18n::tr(&language(), "Health Vault"), crate::i18n::tr(&language(), rec.record_type.replace('_', " ").as_str()))} }
                                        }
                                        SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                                    }
                                }
                                for rx in matching_rx {
                                    {
                                        let diag = rx.diagnosis.clone().unwrap_or_else(|| crate::i18n::tr(&language(), "Issued prescription").to_string());
                                        rsx! {
                                            button {
                                                key: "{rx.id}",
                                                class: "ml-search-result",
                                                onclick: move |_| {
                                                    symptom_query.set(String::new());
                                                    doctor_search_results.set(Vec::new());
                                                    health_section.set("prescriptions".to_string());
                                                    selected.set(UserTab::Health);
                                                },
                                                div {
                                                    strong { class: "ml-small", "{diag}" }
                                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Prescription PDF")} }
                                                }
                                                SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                                            }
                                        }
                                    }
                                }
                                if !matched_concerns.is_empty() {
                                    for c_item in matched_concerns.iter().take(4) {
                                        {
                                            let spec = c_item.specialty.to_string();
                                            let title = c_item.label.to_string();
                                            let cid = c_item.id.to_string();
                                            rsx! {
                                                button {
                                                    key: "{cid}",
                                                    class: "ml-search-result",
                                                    onclick: move |_| {
                                                        selected_concern.set(Some(cid.clone()));
                                                        selected_specialty.set(Some(spec.clone()));
                                                        symptom_query.set(String::new());
                                                        doctor_search_results.set(Vec::new());
                                                        selected.set(UserTab::Call);
                                                    },
                                                    div {
                                                        strong { class: "ml-small", {crate::i18n::tr(&language(), title.as_str())} }
                                                        p { class: "ml-small ml-muted", {format!("{} · {}", crate::i18n::tr(&language(), spec.as_str()), crate::i18n::tr(&language(), "consultation"))} }
                                                    }
                                                    SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        rsx! {}
                    }
                }
                {render_live_call_banner()}
                if active_audio_call().is_some() {
                    div { class: "ml-audio-dock",
                        div { class: "ml-call-top",
                            span { class: "ml-small", style: "font-weight:700;color:var(--color-text-secondary);", {crate::i18n::tr(&language(), "Audio call")} }
                            button {
                                class: "ml-button ml-button--primary",
                                style: "width:auto; min-height:34px; padding:0 14px; font-size:12.5px;",
                                onclick: move |_| selected.set(UserTab::Activity),
                                {crate::i18n::tr(&language(), "Open room")}
                            }
                        }
                        div { class: "ml-call-hero-row",
                            div { class: "ml-call-icon-orb",
                                SvgIcon { icon: ClinicalIcon::Mic, size: 20 }
                            }
                            div { style: "min-width:0;flex:1;",
                                h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Audio consultation")} }
                                p { class: "ml-small ml-muted", {human_patient_call_status(&language(), &audio_call_status())} }
                            }
                        }
                    }
                }
                div { class: "ml-bento-sheet",
                    div { class: "ml-bento-hero-grid",
                        BentoHeroTile {
                            title: crate::i18n::tr(&language(), "Instant Audio\nConsultation").to_string(),
                            subtitle: if consultation_request_busy() { Some(crate::i18n::tr(&language(), "Connecting…").to_string()) } else { None },
                            image: asset!("/assets/hero-instant-consult.jpg"),
                            on_click: move |_| {
                                let inferred = selected_specialty()
                                    .or_else(|| infer_specialty_for_query(&symptom_query()).map(ToString::to_string));
                                let note = {
                                    let trimmed = symptom_query().trim().to_string();
                                    if trimmed.is_empty() { None } else { Some(trimmed) }
                                };
                                request_direct_doctor_call(
                                    api.read().as_ref().ok().cloned(), session(), language(),
                                    inferred, note,
                                    session, selected, consultations, consultation_request_busy,
                                    live_call_request_id, live_call_stage, matched_doctor_preview,
                                    request_notice, error, consultation_error,
                                    patient_wallet, wallet_open, wallet_error, wallet_notice,
                                    active_audio_call, audio_call_loading, audio_call_status,
                                    audio_call_error, audio_call_muted, audio_call_diag,
                                );
                            },
                        }
                        BentoHeroTile {
                            title: crate::i18n::tr(&language(), "Health Vault &\nPrescriptions").to_string(),
                            subtitle: Some(format!("{} {}", health_records().len() + patient_prescriptions().len(), crate::i18n::tr(&language(), "files"))),
                            image: asset!("/assets/hero-health-vault.jpg"),
                            on_click: move |_| {
                                health_section.set("records".to_string());
                                selected.set(UserTab::Health);
                            },
                        }
                    }
                    div { class: "ml-bento-sub-grid",
                        BentoSubTile {
                            icon: ClinicalIcon::PhoneCall,
                            label: crate::i18n::tr(&language(), "Consult\nDesk").to_string(),
                            on_click: move |_| selected.set(UserTab::Call),
                        }
                        BentoSubTile {
                            icon: ClinicalIcon::Activity,
                            label: crate::i18n::tr(&language(), "My\nVisits").to_string(),
                            on_click: move |_| selected.set(UserTab::Activity),
                        }
                        BentoSubTile {
                            icon: ClinicalIcon::Prescription,
                            label: crate::i18n::tr(&language(), "Digital\nPrescriptions").to_string(),
                            on_click: move |_| {
                                health_section.set("prescriptions".to_string());
                                selected.set(UserTab::Health);
                            },
                        }
                        BentoSubTile {
                            icon: ClinicalIcon::Emergency,
                            label: crate::i18n::tr(&language(), "Urgent\nHelp").to_string(),
                            highlight_navy: false,
                            tag: Some(crate::i18n::tr(&language(), "112 SOS").to_string()),
                            tag_sos: true,
                            on_click: move |_| {
                                medlive_location::open_dialer("112");
                            },
                        }
                    }
                }
                PeekLiveBannerRail {
                    slides: patient_live_slides,
                    active_index: home_banner_idx(),
                    on_select: move |idx| home_banner_idx.set(idx),
                    on_cta: move |idx: usize| {
                        let remote_config: Option<medlive_supabase::AppRemoteConfig> = remote_app_config();
                        if let Some(cfg) = remote_config.filter(|cfg| !cfg.live_banners.is_empty()) {
                            let action = cfg.live_banners.get(idx)
                                .map(|banner| banner.cta_action.trim().to_ascii_lowercase())
                                .filter(|action| !action.is_empty())
                                .unwrap_or_else(|| match idx {
                                    0 => "call_doctor".to_string(),
                                    1 => "open_prescriptions".to_string(),
                                    _ => "call_112".to_string(),
                                });
                            match action.as_str() {
                                "call_doctor" => {
                                    if active_audio_call().is_some() || live_call_request_id().is_some() {
                                        selected.set(UserTab::Activity);
                                    } else {
                                        let inferred = selected_specialty()
                                            .or_else(|| infer_specialty_for_query(&symptom_query()).map(ToString::to_string));
                                        let note = {
                                            let trimmed = symptom_query().trim().to_string();
                                            if trimmed.is_empty() { None } else { Some(trimmed) }
                                        };
                                        request_direct_doctor_call(
                                            api.read().as_ref().ok().cloned(), session(), language(),
                                            inferred, note,
                                            session, selected, consultations, consultation_request_busy,
                                            live_call_request_id, live_call_stage, matched_doctor_preview,
                                            request_notice, error, consultation_error,
                                            patient_wallet, wallet_open, wallet_error, wallet_notice,
                                            active_audio_call, audio_call_loading, audio_call_status,
                                            audio_call_error, audio_call_muted, audio_call_diag,
                                        );
                                    }
                                }
                                "open_carecore_ai" => {
                                    selected.set(UserTab::Home);
                                    carecore_open.set(true);
                                }
                                "open_health_vault" => {
                                    health_section.set("records".to_string());
                                    selected.set(UserTab::Health);
                                }
                                "open_prescriptions" => {
                                    health_section.set("prescriptions".to_string());
                                    selected.set(UserTab::Health);
                                }
                                "open_activity" => selected.set(UserTab::Activity),
                                "open_wallet" => {
                                    wallet_error.set(None);
                                    wallet_notice.set(None);
                                    wallet_open.set(true);
                                }
                                "call_112" => {
                                    medlive_location::open_dialer("112");
                                }
                                _ => error.set(Some("This banner action is not supported in this app version.".to_string())),
                            }
                            return;
                        }
                        match idx {
                            0 => {
                                if active_audio_call().is_some() || live_call_request_id().is_some() {
                                    selected.set(UserTab::Activity);
                                } else {
                                    let inferred = selected_specialty()
                                        .or_else(|| infer_specialty_for_query(&symptom_query()).map(ToString::to_string));
                                    let note = {
                                        let trimmed = symptom_query().trim().to_string();
                                        if trimmed.is_empty() { None } else { Some(trimmed) }
                                    };
                                    request_direct_doctor_call(
                                        api.read().as_ref().ok().cloned(), session(), language(),
                                        inferred, note,
                                        session, selected, consultations, consultation_request_busy,
                                        live_call_request_id, live_call_stage, matched_doctor_preview,
                                        request_notice, error, consultation_error,
                                        patient_wallet, wallet_open, wallet_error, wallet_notice,
                                        active_audio_call, audio_call_loading, audio_call_status,
                                        audio_call_error, audio_call_muted, audio_call_diag,
                                    );
                                }
                            }
                            1 => {
                                health_section.set("prescriptions".to_string());
                                selected.set(UserTab::Health);
                            }
                            _ => { medlive_location::open_dialer("112"); },
                        }
                    },
                }
                if let Some(specialty_label) = selected_specialty() {
                    div { class: "ml-strip-cta",
                        div { style: "display:flex;align-items:center;gap:10px;",
                            div { class: "ml-strip-icon-bubble",
                                SvgIcon { icon: ClinicalIcon::PhoneCall, size: 18 }
                            }
                            div {
                                strong { class: "ml-small", {format!("{}: {}", crate::i18n::tr(&language(), "Selected"), crate::i18n::tr(&language(), specialty_label.as_str()))} }
                                p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Tap to call the nearest online doctor now")} }
                            }
                        }
                        div { style: "display:flex;align-items:center;gap:8px;",
                            button {
                                class: "ml-section-link",
                                onclick: move |_| {
                                    selected_concern.set(None);
                                    selected_specialty.set(None);
                                },
                                {crate::i18n::tr(&language(), "Clear")}
                            }
                            button {
                                class: "ml-strip-arrow",
                                onclick: move |_| {
                                    let inferred = selected_specialty()
                                        .or_else(|| infer_specialty_for_query(&symptom_query()).map(ToString::to_string));
                                    let note = {
                                        let trimmed = symptom_query().trim().to_string();
                                        if trimmed.is_empty() { None } else { Some(trimmed) }
                                    };
                                    request_direct_doctor_call(
                                        api.read().as_ref().ok().cloned(), session(), language(),
                                        inferred, note,
                                        session, selected, consultations, consultation_request_busy,
                                        live_call_request_id, live_call_stage, matched_doctor_preview,
                                        request_notice, error, consultation_error,
                                        patient_wallet, wallet_open, wallet_error, wallet_notice,
                                        active_audio_call, audio_call_loading, audio_call_status,
                                        audio_call_error, audio_call_muted, audio_call_diag,
                                    );
                                },
                                SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                            }
                        }
                    }
                }
                if let Some(message) = request_notice() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{message}" }
                }
                if let Some(message) = error() {
                    div { class: "ml-alert ml-alert--error", role: "alert", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                        span { "{message}" }
                        button { class: "ml-section-link", onclick: move |_| error.set(None), "×" }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Consult by health concern")} }
                        button { class: "ml-section-link", onclick: move |_| selected.set(UserTab::Call), {crate::i18n::tr(&language(), "Consult desk >")} }
                    }
                    div { class: "ml-specialty-sheet",
                        div { class: "ml-segmented",
                            button {
                                class: if concern_group() != "specialist" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                onclick: move |_| concern_group.set("general".to_string()),
                                {crate::i18n::tr(&language(), "General Care")}
                            }
                            button {
                                class: if concern_group() == "specialist" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                onclick: move |_| concern_group.set("specialist".to_string()),
                                {crate::i18n::tr(&language(), "Specialist Care")}
                            }
                        }
                        div { class: "ml-concern-rail",
                            {matched_concerns.into_iter().map(|concern| {
                                let concern_id = concern.id.to_string();
                                let concern_specialty = concern.specialty.to_string();
                                let concern_label = crate::i18n::tr(&language(), concern.label).to_string();
                                let is_selected = selected_concern().as_deref() == Some(concern.id);
                                let thumb = concern_thumbnail(concern.id);
                                let fallback_style = format!("background:{}; color:{};", concern.tint_bg, concern.tint_fg);
                                rsx! {
                                    button {
                                        key: "{concern.id}",
                                        class: if is_selected { "ml-concern-tile is-selected" } else { "ml-concern-tile" },
                                        onclick: move |_| {
                                            if selected_concern().as_deref() == Some(concern_id.as_str()) {
                                                selected_concern.set(None);
                                                selected_specialty.set(None);
                                            } else {
                                                selected_concern.set(Some(concern_id.clone()));
                                                selected_specialty.set(Some(concern_specialty.clone()));
                                            }
                                        },
                                        div { class: "ml-concern-img-wrap", style: "{fallback_style}",
                                            if let Some(src) = thumb {
                                                img { class: "ml-concern-img", src: src, alt: "{concern_label}", decoding: "async", loading: "lazy" }
                                            } else {
                                                ConcernArtwork { icon: concern.icon }
                                            }
                                        }
                                        span { class: "ml-concern-label", "{concern_label}" }
                                    }
                                }
                            })}
                        }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Recent care")} }
                        button { class: "ml-section-link", onclick: move |_| selected.set(UserTab::Activity), {crate::i18n::tr(&language(), "Explore all >")} }
                    }
                    if consultations().is_empty() {
                        button {
                            class: "ml-strip-cta",
                            onclick: move |_| selected.set(UserTab::Call),
                            div { style: "display:flex;align-items:center;gap:10px;",
                                div { class: "ml-strip-icon-bubble",
                                    SvgIcon { icon: ClinicalIcon::Chat, size: 18 }
                                }
                                div {
                                    div { style: "display:flex;align-items:center;gap:6px;",
                                        strong { class: "ml-small", {crate::i18n::tr(&language(), "Need medical advice?")} }
                                        StatusPill { label: crate::i18n::tr(&language(), "Online").to_string(), tone: Some("success".to_string()) }
                                    }
                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Speak directly with an available verified doctor")} }
                                }
                            }
                            div { class: "ml-strip-arrow",
                                SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                            }
                        }
                    } else {
                        div { class: "ml-feed-rail",
                            {consultations().into_iter().take(4).map(|item| {
                                let title_raw = item.specialty.clone().unwrap_or_else(|| "Medical consultation".to_string());
                                let title = crate::i18n::tr(&language(), title_raw.as_str()).to_string();
                                let status_key = item.status.replace('_', " ");
                                let status_label = crate::i18n::tr(&language(), status_key.as_str()).to_uppercase();
                                let tone = match item.status.as_str() {
                                    "in_progress" | "accepted" | "completed" => "success",
                                    "declined" | "expired" | "cancelled" => "danger",
                                    _ => "info",
                                };
                                let subtitle = item.symptoms_summary.clone().unwrap_or_else(|| crate::i18n::tr(&language(), "Verified consultation record").to_string());
                                let item_id_home = item.id.clone();
                                rsx! {
                                    button {
                                        key: "{item.id}",
                                        class: "ml-feed-card",
                                        onclick: move |_| {
                                            open_patient_consultation_detail(
                                                api.read().as_ref().ok().cloned(),
                                                session(),
                                                item_id_home.clone(),
                                                selected,
                                                selected_chat_id,
                                                selected_detail_id,
                                                consultation_detail,
                                                consultation_detail_loading,
                                                consultation_detail_error,
                                                detail_pdf_url,
                                                session,
                                            );
                                        },
                                        div { class: "ml-request-head",
                                            strong { class: "ml-small", "{title}" }
                                            StatusPill { label: status_label, tone: Some(tone.to_string()) }
                                        }
                                        p { class: "ml-small ml-muted", "{subtitle}" }
                                        div { class: "ml-divider" }
                                        span { class: "ml-small", style: "color:var(--color-accent);font-weight:700;", {crate::i18n::tr(&language(), "Open Summary & Records →")} }
                                    }
                                }
                            })}
                        }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Free Doctor Q&A")} }
                        button { class: "ml-section-link", onclick: move |_| qa_open.set(true), {crate::i18n::tr(&language(), "Explore all >")} }
                    }
                    {
                        let feed_items = if qa_questions().is_empty() { default_curated_qa_items() } else { qa_questions() };
                        rsx! {
                            div { class: "ml-qa-rail",
                                {feed_items.into_iter().take(5).map(|q| {
                                    let q_id = q.id.clone();
                                    let is_answered = q.status == "answered" || !q.answers.is_empty();
                                    let q_time = q.created_at.as_deref().map(|s| if s.len() > 10 { crate::i18n::tr(&language(), "Recent") } else { s }).unwrap_or_else(|| crate::i18n::tr(&language(), "Recent"));
                                    let top_answer = q.answers.first().cloned();
                                    let is_real_id = !q_id.starts_with("curated-");
                                    rsx! {
                                        button {
                                            key: "{q_id}",
                                            class: "ml-qa-card",
                                            onclick: move |_| {
                                                if is_real_id {
                                                    if let (Some(dir_client), Some(active_session)) = (
                                                        doctor_directory_client.read().as_ref().ok().cloned(),
                                                        session.peek().clone(),
                                                    ) {
                                                        let id_copy = q_id.clone();
                                                        spawn(async move {
                                                            if let Ok(updated_session) = dir_client
                                                                .increment_community_qa_view(&active_session, &id_copy)
                                                                .await
                                                            {
                                                                session.set(Some(updated_session));
                                                            }
                                                        });
                                                    }
                                                }
                                                qa_open.set(true);
                                            },
                                            div { class: "ml-qa-card-top",
                                                div { style: "display:flex;align-items:center;gap:6px;",
                                                    span { style: "color:var(--color-accent);display:grid;place-items:center;",
                                                        SvgIcon { icon: ClinicalIcon::Users, size: 15 }
                                                    }
                                                    span { class: "ml-small", style: "font-weight:700;", {crate::i18n::tr(&language(), "Community Question")} }
                                                    span { class: "ml-small ml-muted", "· {q_time}" }
                                                }
                                                StatusPill {
                                                    label: crate::i18n::tr(&language(), if is_answered { "Answered" } else { "Open" }).to_string(),
                                                    tone: Some(if is_answered { "success" } else { "warning" }.to_string()),
                                                }
                                            }
                                            p { class: "ml-qa-qtext", "{q.question}" }
                                            if let Some(ans) = top_answer {
                                                {
                                                    let initials: String = ans.doctor_name.split_whitespace().take(2).filter_map(|w| w.chars().next()).collect();
                                                    rsx! {
                                                        div { class: "ml-qa-doc-row",
                                                            div { class: "ml-qa-doc-avatar", "{initials}" }
                                                            span { class: "ml-small", style: "font-weight:700;", {format!("Dr. {} · {} →", ans.doctor_name, crate::i18n::tr(&language(), ans.doctor_specialty.as_str()))} }
                                                        }
                                                    }
                                                }
                                            } else {
                                                span { class: "ml-small ml-muted", {format!("{}: {} · {}", crate::i18n::tr(&language(), "Category"), crate::i18n::tr(&language(), q.specialty.as_str()), crate::i18n::tr(&language(), "Awaiting doctor reply"))} }
                                            }
                                            div { class: "ml-qa-foot",
                                                span { style: "display:inline-flex;align-items:center;gap:5px;",
                                                    SvgIcon { icon: ClinicalIcon::Eye, size: 14 }
                                                    span { {format!("{} {}", q.views_count, crate::i18n::tr(&language(), "views"))} }
                                                }
                                                span { style: "color:var(--color-accent);font-weight:700;", {crate::i18n::tr(&language(), "Read answer")} }
                                            }
                                        }
                                    }
                                })}
                            }
                        }
                    }
                    button {
                        class: "ml-qa-strip",
                        onclick: move |_| qa_open.set(true),
                        div { style: "display:flex;align-items:center;gap:10px;min-width:0;",
                            div { class: "ml-strip-icon-bubble",
                                SvgIcon { icon: ClinicalIcon::Chat, size: 18 }
                            }
                            div { style: "min-width:0;",
                                div { style: "display:flex;align-items:center;gap:6px;",
                                    strong { class: "ml-small", {crate::i18n::tr(&language(), "Got a health question?")} }
                                    span { class: "ml-qa-free-badge", {crate::i18n::tr(&language(), "Free")} }
                                }
                                p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Ask verified doctors and browse expert answers")} }
                            }
                        }
                        div { class: "ml-qa-arrow-btn",
                            SvgIcon { icon: ClinicalIcon::ChevronRight, size: 16 }
                        }
                    }
                }
                ClinicalWordmarkFooter {
                    wordmark: "MedLive".to_string(),
                    language: language(),
                }
            }
        },
        UserTab::Call => rsx! {
            section { class: "ml-main is-subtab", key: "{111}",
                div { class: "ml-page-top",
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Call a doctor")} }
                }
                {render_live_call_banner()}
                div { class: "ml-step-strip",
                    div { class: "ml-step-pill",
                        strong { {crate::i18n::tr(&language(), "1. Select Concern")} }
                        span { {crate::i18n::tr(&language(), "Pick area or type")} }
                    }
                    div { class: "ml-step-pill",
                        strong { {crate::i18n::tr(&language(), "2. Audio Connect")} }
                        span { {crate::i18n::tr(&language(), "Verified MD online")} }
                    }
                    div { class: "ml-step-pill",
                        strong { {crate::i18n::tr(&language(), "3. Signed Prescription")} }
                        span { {crate::i18n::tr(&language(), "Saved to Health")} }
                    }
                }
                div { class: "ml-card ml-list",
                    div { class: "ml-request-head",
                        strong { class: "ml-small", {crate::i18n::tr(&language(), "What brings you in today?")} }
                        if let Some(sel) = selected_specialty() {
                            button {
                                class: "ml-section-link",
                                onclick: move |_| {
                                    selected_concern.set(None);
                                    selected_specialty.set(None);
                                },
                                {format!("{} ×", crate::i18n::tr(&language(), sel.as_str()))}
                            }
                        }
                    }
                    div { class: "ml-call-concern-grid",
                        {CLINICAL_CONCERNS.iter().map(|concern| {
                            let concern_id = concern.id.to_string();
                            let concern_specialty = concern.specialty.to_string();
                            let concern_label = crate::i18n::tr(&language(), concern.label).to_string();
                            let is_selected = selected_concern().as_deref() == Some(concern.id);
                            let thumb = concern_thumbnail(concern.id);
                            let fallback_style = format!("background:{}; color:{};", concern.tint_bg, concern.tint_fg);
                            rsx! {
                                button {
                                    key: "{concern.id}",
                                    class: if is_selected { "ml-concern-tile is-selected" } else { "ml-concern-tile" },
                                    onclick: move |_| {
                                        if selected_concern().as_deref() == Some(concern_id.as_str()) {
                                            selected_concern.set(None);
                                            selected_specialty.set(None);
                                        } else {
                                            selected_concern.set(Some(concern_id.clone()));
                                            selected_specialty.set(Some(concern_specialty.clone()));
                                        }
                                    },
                                    div { class: "ml-concern-img-wrap", style: "{fallback_style}",
                                        if let Some(src) = thumb {
                                            img { class: "ml-concern-img", src: src, alt: "{concern_label}", decoding: "async", loading: "lazy" }
                                        } else {
                                            ConcernArtwork { icon: concern.icon }
                                        }
                                    }
                                    span { class: "ml-concern-label", "{concern_label}" }
                                }
                            }
                        })}
                    }
                    label { class: "ml-field-label", {crate::i18n::tr(&language(), "Describe your symptoms (optional)")} }
                    div { class: "ml-symptom-quick-row",
                        for chip in ["Fever & chills", "Cough / throat", "Headache", "Stomach pain", "Skin rash"] {
                            {
                                let chip_s = chip.to_string();
                                let chip_label = crate::i18n::tr(&language(), chip);
                                rsx! {
                                    button {
                                        key: "{chip_s}",
                                        r#type: "button",
                                        class: "ml-symptom-quick-chip",
                                        onclick: move |_| {
                                            let current = symptom_query();
                                            let trimmed = current.trim();
                                            if trimmed.is_empty() {
                                                symptom_query.set(chip_s.clone());
                                            } else if !trimmed.to_ascii_lowercase().contains(&chip_s.to_ascii_lowercase()) {
                                                symptom_query.set(format!("{trimmed}, {chip_s}"));
                                            }
                                        },
                                        "+ {chip_label}"
                                    }
                                }
                            }
                        }
                    }
                    textarea {
                        class: "ml-textarea",
                        rows: 3,
                        value: "{symptom_query}",
                        placeholder: {crate::i18n::tr(&language(), "Briefly describe how you are feeling (duration, fever, pain, allergies)…")},
                        oninput: move |e| symptom_query.set(e.value()),
                    }
                    div { class: if wallet_below_consultation_fee { "ml-wallet-bar is-low" } else { "ml-wallet-bar" },
                        div { style: "display:flex;align-items:center;gap:10px;min-width:0;",
                            div { class: "ml-acct-row-icon", SvgIcon { icon: ClinicalIcon::Wallet, size: 18 } }
                            div { style: "min-width:0;",
                                strong { class: "ml-small", {format!("{}: {wallet_balance_display}", crate::i18n::tr(&language(), "MedLive Wallet"))} }
                                p { class: "ml-small ml-muted",
                                    if consultation_fee_paise <= 0 {
                                        "Refresh your wallet to load the consultation fee."
                                    } else if wallet_balance_paise < consultation_fee_paise {
                                        {format!("Add at least {consultation_fee_display} to place a paid doctor call")}
                                    } else {
                                        {format!("Consultation fee {consultation_fee_display} · Auto-refunded if unanswered")}
                                    }
                                }
                            }
                        }
                        button {
                            class: "ml-section-link",
                            onclick: move |_| {
                                wallet_error.set(None);
                                wallet_notice.set(None);
                                wallet_open.set(true);
                            },
                            if wallet_below_consultation_fee {
                                {crate::i18n::tr(&language(), "Add money >")}
                            } else {
                                {crate::i18n::tr(&language(), "Wallet >")}
                            }
                        }
                    }
                    button {
                        class: "ml-button ml-button--primary ml-button--block",
                        disabled: consultation_request_busy() || audio_call_loading() || active_audio_call().is_some(),
                        onclick: move |_| {
                            let inferred = selected_specialty()
                                .or_else(|| infer_specialty_for_query(&symptom_query()).map(ToString::to_string));
                            let note = {
                                let trimmed = symptom_query().trim().to_string();
                                if trimmed.is_empty() { None } else { Some(trimmed) }
                            };
                            request_direct_doctor_call(
                                api.read().as_ref().ok().cloned(), session(), language(),
                                inferred, note,
                                session, selected, consultations, consultation_request_busy,
                                live_call_request_id, live_call_stage, matched_doctor_preview,
                                request_notice, error, consultation_error,
                                patient_wallet, wallet_open, wallet_error, wallet_notice,
                                active_audio_call, audio_call_loading, audio_call_status,
                                audio_call_error, audio_call_muted, audio_call_diag,
                            );
                        },
                        if consultation_fee_paise <= 0 {
                            SvgIcon { icon: ClinicalIcon::Wallet, size: 18 }
                            span { "Refresh wallet to load the consultation fee" }
                        } else if wallet_below_consultation_fee && patient_wallet().is_some() {
                            SvgIcon { icon: ClinicalIcon::Wallet, size: 18 }
                            span { {format!("Add money to Wallet to Call ({consultation_fee_display})")} }
                        } else {
                            SvgIcon { icon: ClinicalIcon::PhoneCall, size: 18 }
                            span { {if consultation_request_busy() { crate::i18n::tr(&language(), "Contacting available doctors…") } else { crate::i18n::tr(&language(), "Start Audio Consultation") }} }
                        }
                    }
                }
                if let Some(message) = request_notice() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{message}" }
                }
                if let Some(message) = error() {
                    div { class: "ml-alert ml-alert--error", role: "alert", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                        span { "{message}" }
                        button { class: "ml-section-link", onclick: move |_| error.set(None), "×" }
                    }
                }
                section { class: "ml-section",
                    Emergency112Banner {
                        title: crate::i18n::tr(&language(), "Life-threatening emergency?").to_string(),
                        copy: crate::i18n::tr(&language(), "Call India's emergency service directly. Do not wait for an app response.").to_string(),
                        cta_label: crate::i18n::tr(&language(), "Call 112").to_string(),
                    }
                }
            }
        },
        UserTab::Activity => rsx! {
            section { class: "ml-main is-subtab", key: "{112}",
                div { class: "ml-page-top",
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Consultant Activity")} }
                }
                {render_live_call_banner()}
                if let Some(message) = request_notice() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{message}" }
                }
                if let Some(message) = error() {
                    div { class: "ml-alert ml-alert--error", role: "alert", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                        span { "{message}" }
                        button { class: "ml-section-link", onclick: move |_| error.set(None), "×" }
                    }
                }
                if selected_detail_id().is_none() && selected_chat_id().is_none() {
                    if let Some(message) = consultation_error() {
                        div { class: "ml-alert ml-alert--error", role: "alert", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                            span { "{message}" }
                            button { class: "ml-section-link", onclick: move |_| consultation_error.set(None), "×" }
                        }
                    }
                }
                if let (Some(detail_cid), None) = (selected_detail_id(), selected_chat_id()) {
                    div { style: "display:flex;align-items:center;justify-content:space-between;gap:10px;",
                        button {
                            r#type: "button",
                            class: "ml-auth-back",
                            aria_label: crate::i18n::tr(&language(), "Back to Activity"),
                            onclick: move |_| {
                                selected_detail_id.set(None);
                                consultation_detail.set(None);
                                detail_pdf_url.set(None);
                                consultation_detail_error.set(None);
                            },
                            SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                        }
                        if let Some(d) = consultation_detail() {
                            StatusPill {
                                label: crate::i18n::tr(&language(), d.consultation.status.replace('_', " ").as_str()).to_uppercase(),
                                tone: Some(match d.consultation.status.as_str() {
                                    "completed" | "in_progress" | "accepted" => "success".to_string(),
                                    "declined" | "expired" | "cancelled" => "danger".to_string(),
                                    _ => "info".to_string(),
                                }),
                            }
                        }
                    }
                    if consultation_detail_loading() {
                        div { class: "ml-card",
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Loading full consultation summary, doctor notes & prescriptions…")} }
                        }
                    } else if let Some(d_err) = consultation_detail_error() {
                        div { class: "ml-alert ml-alert--error", role: "alert", "{d_err}" }
                    } else if let Some(detail) = consultation_detail() {
                        {
                            let req = detail.consultation.clone();
                            let spec_raw = req.specialty.clone().unwrap_or_else(|| "Medical consultation".to_string());
                            let spec_title = crate::i18n::tr(&language(), spec_raw.as_str()).to_string();
                            let when_str = req.completed_at.clone()
                                .or_else(|| req.accepted_at.clone())
                                .or_else(|| req.created_at.clone())
                                .unwrap_or_default();
                            let consultation_price_display = format!("₹{:.2}", req.patient_price_paise.max(0) as f64 / 100.0);
                            let paid_note = if req.payment_status == "refunded" {
                                format!("{consultation_price_display} refunded to your MedLive Wallet")
                            } else if req.payment_status == "paid" {
                                format!("Paid via MedLive Wallet ({consultation_price_display})")
                            } else {
                                crate::i18n::tr(&language(), "MedLive Wallet consultation").to_string()
                            };
                            let chat_cid = detail_cid.clone();
                            let call_again_spec = req.specialty.clone();
                            rsx! {
                                // 1. Overview & Doctor Info
                                div { class: "ml-card ml-list",
                                    div { class: "ml-request-head",
                                        h2 { class: "ml-section-title", "{spec_title}" }
                                        span { class: "ml-small ml-muted", "{when_str.get(..16).unwrap_or(&when_str).replace('T', \" · \")}" }
                                    }
                                    p { class: "ml-small", {format!("{paid_note} · {}: {}", crate::i18n::tr(&language(), "Request type"), crate::i18n::tr(&language(), req.request_type.as_str()))} }
                                    if let Some(doc) = detail.doctor.clone() {
                                        div { class: "ml-wallet-bar",
                                            div { style: "display:grid;gap:2px;",
                                                strong { class: "ml-small", "{doc.full_name}" }
                                                span { class: "ml-small ml-muted",
                                                    {format!(
                                                        "{}{}",
                                                        doc.years_experience
                                                            .map(|y| format!("{y} {}", crate::i18n::tr(&language(), "yrs experience")))
                                                            .unwrap_or_else(|| crate::i18n::tr(&language(), "Verified Doctor").to_string()),
                                                        doc.registration_number.as_ref().map(|r| format!(" · Reg: {r}")).unwrap_or_default()
                                                    )}
                                                }
                                            }
                                            SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 18 }
                                        }
                                    }
                                    if let Some(sym) = req.symptoms_summary.as_ref().filter(|s| !s.trim().is_empty()) {
                                        div { style: "display:grid;gap:3px;padding-top:4px;",
                                            strong { class: "ml-small", {crate::i18n::tr(&language(), "Symptoms / Concern Shared")} }
                                            p { class: "ml-small ml-muted", "{sym}" }
                                        }
                                    }
                                }

                                // 2. Live Conversation Transcript & AI Clinical Summary
                                {
                                    let detail_cid = req.id.clone();
                                    let detail_turns = to_transcript_turns(&detail.transcript_segments);
                                    let detail_summary = to_transcript_summary_view(detail.transcript_summary.as_ref());
                                    rsx! {
                                        LiveAudioTranscriberCard {
                                            turns: detail_turns,
                                            summary: detail_summary,
                                            language_mode: transcript_language(),
                                            is_live: false,
                                            is_paused: false,
                                            summarizing: transcript_summarizing(),
                                            show_language_controls: false,
                                            can_summarize: !detail.transcript_segments.is_empty(),
                                            language: language(),
                                            on_summarize: move |_| {
                                                let cid_for_sum = detail_cid.clone();
                                                let client_opt = api.read().as_ref().ok().cloned();
                                                let sess_opt = session();
                                                let (doctor_url, doctor_key) = doctor_endpoint_config();
                                                transcript_summarizing.set(true);
                                                spawn(async move {
                                                    if let (Some(c), Some(s)) = (client_opt, sess_opt) {
                                                        if let Ok((updated_session, sum)) = c
                                                            .summarize_consultation_transcript(&s, &doctor_url, &doctor_key, &cid_for_sum)
                                                            .await
                                                        {
                                                            session.set(Some(updated_session));
                                                            transcript_summary.set(sum.clone());
                                                            consultation_detail.with_mut(|det_opt| {
                                                                if let Some(det) = det_opt {
                                                                    det.transcript_summary = sum.clone();
                                                                }
                                                            });
                                                        }
                                                    }
                                                    transcript_summarizing.set(false);
                                                });
                                            },
                                        }
                                    }
                                }

                                // 3. Clinical Notes & Doctor Assessment
                                div { class: "ml-card ml-list",
                                    h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Clinical Findings & Plan")} }
                                    if let Some(note) = detail.clinical_note.clone() {
                                        div { class: "ml-soap-summary-grid",
                                            if let Some(subj) = note.subjective.as_ref().filter(|s| !s.trim().is_empty()) {
                                                div { class: "ml-soap-summary-item",
                                                    strong { class: "ml-small", {crate::i18n::tr(&language(), "Subjective")} }
                                                    p { class: "ml-small ml-muted", "{subj}" }
                                                }
                                            }
                                            if let Some(obj) = note.objective.as_ref().filter(|s| !s.trim().is_empty()) {
                                                div { class: "ml-soap-summary-item",
                                                    strong { class: "ml-small", {crate::i18n::tr(&language(), "Objective")} }
                                                    p { class: "ml-small ml-muted", "{obj}" }
                                                }
                                            }
                                            if let Some(assess) = note.assessment.as_ref().filter(|s| !s.trim().is_empty()) {
                                                div { class: "ml-soap-summary-item",
                                                    strong { class: "ml-small", {crate::i18n::tr(&language(), "Assessment / Diagnosis")} }
                                                    p { class: "ml-small", "{assess}" }
                                                }
                                            }
                                            if let Some(plan) = note.plan.as_ref().filter(|s| !s.trim().is_empty()) {
                                                div { class: "ml-soap-summary-item",
                                                    strong { class: "ml-small", {crate::i18n::tr(&language(), "Care Plan")} }
                                                    p { class: "ml-small ml-muted", "{plan}" }
                                                }
                                            }
                                        }
                                    } else {
                                        p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "No clinical findings note was saved for this consultation.")} }
                                    }
                                }

                                // 3. Digital Prescriptions & PDF Viewer
                                {
                                    let detail_rxs: Vec<medlive_supabase::PatientPrescription> = if detail.prescriptions.is_empty() {
                                        patient_prescriptions()
                                            .into_iter()
                                            .filter(|p| p.consultation_id == req.id)
                                            .collect()
                                    } else {
                                        detail.prescriptions.clone()
                                    };
                                    rsx! {
                                div { class: "ml-card ml-list",
                                    h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Prescriptions & Medicines")} }
                                    if detail_rxs.is_empty() {
                                        p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "No digital prescription was issued during this visit.")} }
                                    } else {
                                        for rx in detail_rxs.iter() {
                                            {
                                                let rx_id = rx.id.clone();
                                                let meds = rx.medicines.as_array().cloned().unwrap_or_default();
                                                let rx_can_open_pdf = rx.has_pdf || rx.status == "signed";
                                                rsx! {
                                                    div { key: "{rx.id}", class: "ml-list", style: "padding:12px;border:1px solid var(--color-border);border-radius:14px;background:var(--color-background-surface);",
                                                        div { class: "ml-request-head",
                                                            strong { class: "ml-small", {rx.diagnosis.clone().unwrap_or_else(|| crate::i18n::tr(&language(), "Issued Prescription").to_string())} }
                                                            StatusPill { label: crate::i18n::tr(&language(), "Issued").to_string(), tone: Some("success".to_string()) }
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
                                                            p { class: "ml-small", {format!("{}: {instr}", crate::i18n::tr(&language(), "Instructions"))} }
                                                        }
                                                        if let Some(fu) = rx.follow_up_on.as_ref().filter(|s| !s.trim().is_empty()) {
                                                            p { class: "ml-small ml-muted", {format!("{}: {fu}", crate::i18n::tr(&language(), "Follow-up"))} }
                                                        }
                                                        if rx_can_open_pdf {
                                                            button {
                                                                class: "ml-button ml-button--primary ml-button--block",
                                                                disabled: consultation_detail_prescription_opening_ids().contains(&rx_id),
                                                                onclick: move |_| {
                                                                    let client = api.read().as_ref().ok().cloned();
                                                                    let active_session = session();
                                                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                                                    let pid = rx_id.clone();
                                                                    consultation_detail_error.set(None);
                                                                    let mut opening_ids = consultation_detail_prescription_opening_ids();
                                                                    if !opening_ids.contains(&pid) {
                                                                        opening_ids.push(pid.clone());
                                                                    }
                                                                    consultation_detail_prescription_opening_ids.set(opening_ids);
                                                                    spawn(async move {
                                                                        if let (Some(client), Some(active_session)) = (client, active_session) {
                                                                            match client.signed_prescription_url(&active_session, &doctor_url, &doctor_key, &pid).await {
                                                                                Ok((updated_session, url)) => {
                                                                                    session.set(Some(updated_session));
                                                                                    detail_pdf_url.set(Some(url.clone()));
                                                                                    open_patient_document_url(&url);
                                                                                }
                                                                                Err(err) => consultation_detail_error.set(Some(err.to_string())),
                                                                            }
                                                                        }
                                                                        let mut opening_ids = consultation_detail_prescription_opening_ids();
                                                                        opening_ids.retain(|opening_id| opening_id != &pid);
                                                                        consultation_detail_prescription_opening_ids.set(opening_ids);
                                                                    });
                                                                },
                                                                SvgIcon { icon: ClinicalIcon::Prescription, size: 16 }
                                                                span {
                                                                    if consultation_detail_prescription_opening_ids().contains(&rx_id) {
                                                                        {crate::i18n::tr(&language(), "Opening prescription…")}
                                                                    } else {
                                                                        {crate::i18n::tr(&language(), "View & Download Prescription PDF")}
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        if let Some(pdf_url) = detail_pdf_url() {
                                            div { class: "ml-wallet-bar",
                                                span { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Signed prescription PDF ready. Open securely on this device.")} }
                                                button {
                                                    r#type: "button",
                                                    class: "ml-button ml-button--secondary",
                                                    style: "width:auto;padding:0 14px;",
                                                    onclick: move |_| open_patient_document_url(&pdf_url),
                                                    {crate::i18n::tr(&language(), "Open PDF")}
                                                }
                                            }
                                        }
                                    }
                                }
                                    }
                                }

                                // 4. Consultation Chat & Shared Reports + Book Again
                                div { class: "ml-card ml-list",
                                    div { class: "ml-request-head",
                                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Chat & Shared Files")} }
                                        span { class: "ml-small ml-muted", {format!("{} {}", detail.messages.len(), crate::i18n::tr(&language(), "messages"))} }
                                    }
                                    for msg in detail.messages.iter().rev().take(4).rev() {
                                        div { key: "dm-{msg.id}", class: "ml-wallet-bar",
                                            div { style: "display:grid;gap:2px;",
                                                strong { class: "ml-small",
                                                    if msg.sender_id == current_patient_id {
                                                        {crate::i18n::tr(&language(), "You")}
                                                    } else {
                                                        {crate::i18n::tr(&language(), "Doctor")}
                                                    }
                                                }
                                                span { class: "ml-small ml-muted",
                                                    {msg.body.clone().or_else(|| msg.storage_path.clone()).unwrap_or_else(|| crate::i18n::tr(&language(), "Shared attachment").to_string())}
                                                }
                                            }
                                        }
                                    }
                                    button {
                                        class: "ml-button ml-button--secondary ml-button--block",
                                        onclick: move |_| {
                                            consultation_error.set(None);
                                            selected_chat_id.set(Some(chat_cid.clone()));
                                        },
                                        {crate::i18n::tr(&language(), "Open Full Chat & Attachments")}
                                    }
                                    button {
                                        class: "ml-button ml-button--primary ml-button--block",
                                        onclick: move |_| {
                                            selected_specialty.set(call_again_spec.clone());
                                            selected.set(UserTab::Call);
                                        },
                                        {format!("{} {spec_title} {}", crate::i18n::tr(&language(), "Consult"), crate::i18n::tr(&language(), "Again"))}
                                    }
                                }
                            }
                        }
                    }
                } else if consultation_loading() {
                    div { class: "ml-card", p { class: "ml-muted", {crate::i18n::tr(&language(), "Loading consultation history…")} } }
                } else if consultations().is_empty() {
                    div { class: "ml-card ml-empty",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "No consultations yet")} }
                        p { class: "ml-subtitle", {crate::i18n::tr(&language(), "Your consultation requests and their status will appear here.")} }
                        button { class: "ml-button ml-button--primary", onclick: move |_| selected.set(UserTab::Call), {crate::i18n::tr(&language(), "Call a doctor")} }
                    }
                } else if selected_chat_id().is_none() {
                    {
                        let all_rows = consultations();
                        let total_count = all_rows.len();
                        let active_filter_val = activity_filter();
                        let active_count = all_rows.iter().filter(|r| matches!(r.status.as_str(), "in_progress" | "accepted" | "offered" | "pending")).count();
                        let completed_count = all_rows.iter().filter(|r| r.status == "completed").count();
                        let refunded_count = all_rows.iter().filter(|r| r.payment_status == "refunded").count();
                        let mut sorted_consultations: Vec<_> = all_rows
                            .into_iter()
                            .filter(|r| match active_filter_val.as_str() {
                                "active" => matches!(r.status.as_str(), "in_progress" | "accepted" | "offered" | "pending"),
                                "completed" => r.status == "completed",
                                "refunded" => r.payment_status == "refunded",
                                _ => true,
                            })
                            .collect();
                        sorted_consultations.sort_by(|a, b| {
                            let rank = |s: &str| match s {
                                "in_progress" => 0,
                                "accepted" => 1,
                                "offered" | "pending" => 2,
                                _ => 3,
                            };
                            rank(&a.status).cmp(&rank(&b.status)).then_with(|| b.created_at.cmp(&a.created_at))
                        });
                        rsx! {
                            div { class: "ml-filter-bar",
                                button {
                                    class: if active_filter_val == "all" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                    onclick: move |_| activity_filter.set("all".to_string()),
                                    {format!("{} ({total_count})", crate::i18n::tr(&language(), "All"))}
                                }
                                button {
                                    class: if active_filter_val == "active" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                    onclick: move |_| activity_filter.set("active".to_string()),
                                    {format!("{} ({active_count})", crate::i18n::tr(&language(), "Active"))}
                                }
                                button {
                                    class: if active_filter_val == "completed" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                    onclick: move |_| activity_filter.set("completed".to_string()),
                                    {format!("{} ({completed_count})", crate::i18n::tr(&language(), "Completed"))}
                                }
                                button {
                                    class: if active_filter_val == "refunded" { "ml-filter-chip is-active" } else { "ml-filter-chip" },
                                    onclick: move |_| activity_filter.set("refunded".to_string()),
                                    {format!("{} ({refunded_count})", crate::i18n::tr(&language(), "Refunded"))}
                                }
                            }
                            if sorted_consultations.is_empty() {
                                div { class: "ml-card ml-empty",
                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "No consultations match this filter yet.")} }
                                }
                            }
                            {sorted_consultations.into_iter().map(|item| {
                                let consultation_spec_raw = item.specialty.clone().unwrap_or_else(|| "Medical consultation".to_string());
                                let consultation_specialty = crate::i18n::tr(&language(), consultation_spec_raw.as_str()).to_string();
                                let consultation_date = item.created_at.clone().unwrap_or_default();
                                let date_short = consultation_date.get(..10).unwrap_or("").to_string();
                                let spec_initial = consultation_specialty.chars().next().unwrap_or('M').to_ascii_uppercase().to_string();
                                let consultation_id_for_chat = item.id.clone();
                                let consultation_id_for_detail = item.id.clone();
                                let consultation_is_active = item.status == "in_progress";
                                let consultation_is_completed = item.status == "completed";
                                let is_live_card = matches!(item.status.as_str(), "in_progress" | "accepted");
                                let status_key = item.status.replace('_', " ");
                                let status_tag = crate::i18n::tr(&language(), status_key.as_str()).to_string();
                                let resume_request_id = item.id.clone();
                                let audio_consultation_id = item.id.clone();
                                let patient_id_for_call = current_patient_id.clone();
                                rsx! {
                                    div {
                                        key: "{item.id}",
                                        class: if is_live_card { "ml-visit-card is-live" } else { "ml-visit-card" },
                                        div { class: "ml-visit-head",
                                            div { class: "ml-visit-avatar", "{spec_initial}" }
                                            div { class: "ml-visit-meta",
                                                h3 { class: "ml-visit-title", "{consultation_specialty}" }
                                                p { class: "ml-visit-sub", {format!("{} · {date_short}", crate::i18n::tr(&language(), item.request_type.as_str()))} }
                                            }
                                            span { class: "ml-visit-tag", "{status_tag}" }
                                        }
                                        p { class: "ml-small", style: "margin:0;",
                                            {
                                                let consultation_price_display = format!("₹{:.2}", item.patient_price_paise.max(0) as f64 / 100.0);
                                                if item.payment_status == "refunded" {
                                                    format!("{consultation_price_display} refunded to your MedLive Wallet")
                                                } else if item.payment_status == "paid" && item.status == "completed" {
                                                    format!("Paid via MedLive Wallet ({consultation_price_display})")
                                                } else if item.payment_status == "paid" && matches!(item.status.as_str(), "accepted" | "in_progress") {
                                                    crate::i18n::tr(&language(), "Doctor connected · Audio & chat ready").to_string()
                                                } else if item.payment_status == "paid" {
                                                    crate::i18n::tr(&language(), "Paid via MedLive Wallet · Finding a doctor").to_string()
                                                } else {
                                                    crate::i18n::tr(&language(), "MedLive Wallet consultation").to_string()
                                                }
                                            }
                                        }
                                        if item.payment_status == "paid" && matches!(item.status.as_str(), "pending" | "declined" | "offered") {
                                            button {
                                                class: "ml-button ml-button--secondary ml-button--block",
                                                disabled: matching_resume_busy(),
                                                onclick: move |_| {
                                                    let client = api.read().as_ref().ok().cloned();
                                                    let active_session = session();
                                                    let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                                    let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                                    let request_id = resume_request_id.clone();
                                                    let live_stage_msg = crate::i18n::tr(&language(), "Finding an available doctor…").to_string();
                                                    matching_resume_busy.set(true);
                                                    consultation_error.set(None);
                                                    spawn(async move {
                                                        if let (Some(client), Some(active_session)) = (client, active_session) {
                                                            match client.resume_consultation_matching(&active_session, &doctor_url, &doctor_key, &request_id).await {
                                                                Ok(updated_session) => {
                                                                    session.set(Some(updated_session.clone()));
                                                                    live_call_request_id.set(Some(request_id.clone()));
                                                                    live_call_stage.set(Some(live_stage_msg));
                                                                    request_notice.set(Some("Doctor matching restarted.".to_string()));
                                                                    match client.list_patient_consultations(&updated_session, &doctor_url, &doctor_key).await {
                                                                        Ok((next_session, rows)) => {
                                                                            session.set(Some(next_session));
                                                                            consultations.set(rows);
                                                                        }
                                                                        Err(err) => consultation_error.set(Some(format!("Matching resumed, but Activity refresh failed: {err}"))),
                                                                    }
                                                                }
                                                                Err(err) => consultation_error.set(Some(err.to_string())),
                                                            }
                                                        } else {
                                                            consultation_error.set(Some(crate::i18n::tr(&language(), "Sign in again before restarting doctor matching.").to_string()));
                                                        }
                                                        matching_resume_busy.set(false);
                                                    });
                                                },
                                                {if matching_resume_busy() { crate::i18n::tr(&language(), "Searching for a doctor…") } else { crate::i18n::tr(&language(), "Search for an available doctor again") }}
                                            }
                                        }
                                        if consultation_is_active {
                                            button {
                                                class: "ml-button ml-button--primary ml-button--block",
                                                disabled: audio_call_loading() || !matches!(audio_call_status().as_str(), "not connected" | "ended" | "failed" | "call declined"),
                                                onclick: move |_| {
                                                    document::eval(AUDIO_CTX_UNLOCK_JS);
                                                    let client = api.read().as_ref().ok().cloned();
                                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                                    let active_session = session();
                                                    let consultation_id = audio_consultation_id.clone();
                                                    let patient_id = patient_id_for_call.clone();
                                                    spawn(async move {
                                                        if let (Some(client), Some(active_session)) = (client, active_session) {
                                                            connect_consultation_audio_call(
                                                                client,
                                                                active_session,
                                                                doctor_url,
                                                                doctor_key,
                                                                consultation_id,
                                                                patient_id,
                                                                session,
                                                                active_audio_call,
                                                                audio_call_loading,
                                                                audio_call_status,
                                                                audio_call_error,
                                                                audio_call_muted,
                                                                audio_call_diag,
                                                                live_call_stage,
                                                            ).await;
                                                        } else {
                                                            audio_call_error.set("Sign in again to start an audio call.".to_string());
                                                        }
                                                    });
                                                },
                                                if audio_call_loading() {
                                                    {crate::i18n::tr(&language(), "Connecting…")}
                                                } else {
                                                    {crate::i18n::tr(&language(), "Join audio consultation")}
                                                }
                                            }
                                        }
                                        div { class: "ml-request-actions",
                                            if consultation_is_active || consultation_is_completed {
                                                button {
                                                    class: "ml-button ml-button--secondary",
                                                    style: "flex:1;",
                                                    onclick: move |_| {
                                                        consultation_error.set(None);
                                                        selected_chat_id.set(Some(consultation_id_for_chat.clone()));
                                                    },
                                                    if consultation_is_completed {
                                                        {crate::i18n::tr(&language(), "Chat & files")}
                                                    } else {
                                                        {crate::i18n::tr(&language(), "Open chat")}
                                                    }
                                                }
                                            }
                                            button {
                                                class: if consultation_is_completed { "ml-button ml-button--primary" } else { "ml-button ml-button--secondary" },
                                                style: "flex:1;",
                                                onclick: move |_| {
                                                    open_patient_consultation_detail(
                                                        api.read().as_ref().ok().cloned(),
                                                        session(),
                                                        consultation_id_for_detail.clone(),
                                                        selected,
                                                        selected_chat_id,
                                                        selected_detail_id,
                                                        consultation_detail,
                                                        consultation_detail_loading,
                                                        consultation_detail_error,
                                                        detail_pdf_url,
                                                        session,
                                                    );
                                                },
                                                {crate::i18n::tr(&language(), "Visit details")}
                                            }
                                        }
                                    }
                                }
                            })}
                        }
                    }
                }
                if let Some(_call) = active_audio_call() {
                    {
                        let call_status_text = human_patient_call_status(&language(), &audio_call_status());
                        let is_live_audio = matches!(audio_call_status().as_str(), "connected" | "connection connected" | "remote audio connected");
                        rsx! {
                            div { class: "ml-list",
                                div { class: "ml-call-stage",
                                    div { class: "ml-call-stage-top",
                                        span { {crate::i18n::tr(&language(), "Encrypted Voice")} }
                                        span { "{call_status_text}" }
                                    }
                                    div { class: "ml-call-avatar-halo",
                                        SvgIcon { icon: ClinicalIcon::Stethoscope, size: 28 }
                                    }
                                    div { style: "display:grid;gap:4px;justify-items:center;",
                                        h2 { class: "ml-call-stage-title", {crate::i18n::tr(&language(), "Audio consultation")} }
                                        if is_live_audio {
                                            div { class: "ml-call-wave",
                                                span {} span {} span {} span {} span {}
                                            }
                                        } else {
                                            p { class: "ml-call-stage-sub", "{call_status_text}" }
                                        }
                                    }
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
                                            span { if audio_call_muted() { {crate::i18n::tr(&language(), "Unmute")} } else { {crate::i18n::tr(&language(), "Mute")} } }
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
                                            span {
                                                if audio_call_speaker() {
                                                    {crate::i18n::tr(&language(), "Speaker")}
                                                } else {
                                                    {crate::i18n::tr(&language(), "Earpiece")}
                                                }
                                            }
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
                                            span { {crate::i18n::tr(&language(), "End call")} }
                                        }
                                    }
                                    if !audio_call_error().is_empty() {
                                        div { class: "ml-alert ml-alert--warning", style: "width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:left;",
                                            span { "{audio_call_error()}" }
                                            button { class: "ml-section-link", onclick: move |_| audio_call_error.set(String::new()), "×" }
                                        }
                                    }
                                }
                                {
                                    let live_cid = _call.consultation_id.clone();
                                    rsx! {
                                        LiveAudioTranscriberCard {
                                            turns: to_transcript_turns(&transcript_segments()),
                                            summary: to_transcript_summary_view(transcript_summary().as_ref()),
                                            language_mode: transcript_language(),
                                            is_live: true,
                                            is_paused: transcript_paused(),
                                            summarizing: transcript_summarizing(),
                                            show_language_controls: true,
                                            can_summarize: !transcript_segments().is_empty(),
                                            status_note: audio_call_diag(),
                                            language: language(),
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
                                                let cid_for_sum = live_cid.clone();
                                                let client_opt = api.read().as_ref().ok().cloned();
                                                let sess_opt = session();
                                                let (doctor_url, doctor_key) = doctor_endpoint_config();
                                                transcript_summarizing.set(true);
                                                spawn(async move {
                                                    if let (Some(c), Some(s)) = (client_opt, sess_opt) {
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
                            }
                        }
                    }
                }
                {selected_chat_id().map(|active_chat_id| {
                    let chat_id_for_attachment = active_chat_id.clone();
                    let chat_id_for_text = active_chat_id.clone();
                    let chat_status = consultations()
                        .iter()
                        .find(|c| c.id == active_chat_id)
                        .map(|c| c.status.clone())
                        .or_else(|| {
                            consultation_detail()
                                .filter(|d| d.consultation.id == active_chat_id)
                                .map(|d| d.consultation.status)
                        })
                        .unwrap_or_default();
                    let chat_writable = chat_status == "in_progress";
                    rsx! {
                    div { class: "ml-card ml-list",
                        div { class: "ml-request-head",
                            div { style: "display:flex;align-items:center;gap:10px;",
                                button {
                                    r#type: "button",
                                    class: "ml-auth-back",
                                    aria_label: crate::i18n::tr(&language(), "Back"),
                                    onclick: move |_| {
                                        selected_chat_id.set(None);
                                        chat_input.set(String::new());
                                        consultation_error.set(None);
                                    },
                                    SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                                }
                                h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Consultation chat")} }
                            }
                        }
                        p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Secure text messages and private PDF/JPEG/PNG attachments with your assigned doctor. Chat remains separate from the audio call, so messages stay available if a call reconnects.")} }
                        if chat_loading() {
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Loading messages…")} }
                        } else if chat_messages().is_empty() {
                            p { class: "ml-small ml-muted",
                                if chat_writable {
                                    {crate::i18n::tr(&language(), "No messages yet. Start the conversation with your doctor.")}
                                } else {
                                    {crate::i18n::tr(&language(), "No messages were exchanged during this visit.")}
                                }
                            }
                        } else {
                            {chat_messages().into_iter().map(|message| {
                                let msg_key = message.id.clone();
                                let body = message.body.clone().unwrap_or_default();
                                let attachment_url = message.attachment_url.clone();
                                let message_type = message.message_type.clone();
                                let body_display = if message_type == "text" { body.clone() } else { format!("Attachment: {body}") };
                                let own_message = message.sender_id == current_patient_id;
                                let consultation_for_attachment_open = chat_id_for_attachment.clone();
                                rsx! {
                                ChatBubble {
                                    key: "{msg_key}",
                                    body: body_display,
                                    own: own_message,
                                    attachment_url,
                                    on_attachment_open: move |url: String| {
                                        if let Some(message_id) = url.strip_prefix("medlive-attachment://") {
                                            let client = api.read().as_ref().ok().cloned();
                                            let active_session = session();
                                            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                            let consultation_id = consultation_for_attachment_open.clone();
                                            let message_id = message_id.to_string();
                                            spawn(async move {
                                                if let (Some(client), Some(active_session)) = (client, active_session) {
                                                    match client.get_consultation_message_attachment_url(
                                                        &active_session, &doctor_url, &doctor_key, &consultation_id, &message_id,
                                                    ).await {
                                                        Ok((updated_session, document_url)) => {
                                                            session.set(Some(updated_session));
                                                            open_patient_document_url(&document_url);
                                                        }
                                                        Err(err) => consultation_error.set(Some(err.to_string())),
                                                    }
                                                } else {
                                                    consultation_error.set(Some("Sign in again to open this attachment.".to_string()));
                                                }
                                            });
                                        } else {
                                            open_patient_document_url(&url);
                                        }
                                    },
                                    language: language()
                                }
                                }
                            })}
                        }
                        if chat_writable {
                        if medlive_location::is_native_file_picker_available() {
                            button {
                                class: "ml-file-trigger",
                                disabled: chat_attachment_sending(),
                                onclick: move |_| {
                                    let patient_client = api.read().as_ref().ok().cloned();
                                    let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                    let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                    let active_session = session();
                                    let consultation_id = chat_id_for_attachment.clone();
                                    chat_attachment_sending.set(true);
                                    consultation_error.set(None);
                                    spawn(async move {
                                        match medlive_location::pick_file_async(
                                            &["application/pdf", "image/jpeg", "image/png"],
                                            15 * 1024 * 1024,
                                        ).await {
                                            Ok(Some(picked)) => {
                                                if let (Some(client), Some(active_session)) = (patient_client, active_session) {
                                                    match client.send_consultation_attachment(&active_session, &doctor_url, &doctor_key, &consultation_id, &picked.name, &picked.mime_type, picked.bytes).await {
                                                        Ok((updated_session, message)) => {
                                                            session.set(Some(updated_session));
                                                            let mut rows = chat_messages(); rows.push(message); chat_messages.set(rows);
                                                        }
                                                        Err(err) => consultation_error.set(Some(err.to_string())),
                                                    }
                                                } else {
                                                    consultation_error.set(Some("Sign in again to send an attachment.".to_string()));
                                                }
                                            }
                                            Ok(None) => {}
                                            Err(err) => consultation_error.set(Some(err.to_string())),
                                        }
                                        chat_attachment_sending.set(false);
                                    });
                                },
                                SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                span {
                                    if chat_attachment_sending() {
                                        {crate::i18n::tr(&language(), "Uploading attachment…")}
                                    } else {
                                        {crate::i18n::tr(&language(), "Attach PDF or image")}
                                    }
                                }
                            }
                        } else {
                            label { class: "ml-file-trigger",
                                SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                                span {
                                    if chat_attachment_sending() {
                                        {crate::i18n::tr(&language(), "Uploading attachment…")}
                                    } else {
                                        {crate::i18n::tr(&language(), "Attach PDF or image")}
                                    }
                                }
                                input {
                                    class: "ml-file-input-hidden",
                                    r#type: "file",
                                    accept: ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png",
                                    aria_label: {crate::i18n::tr(&language(), "Attach a report or image")},
                                    disabled: chat_attachment_sending(),
                                    onchange: move |event| {
                                        let Some(file) = event.files().into_iter().next() else { return; };
                                        let patient_client = api.read().as_ref().ok().cloned();
                                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                        let active_session = session();
                                        let consultation_id = chat_id_for_attachment.clone();
                                        chat_attachment_sending.set(true); consultation_error.set(None);
                                        spawn(async move {
                                            if file.size() == 0 || file.size() > 15 * 1024 * 1024 {
                                                consultation_error.set(Some("Attachments must be smaller than 15 MB.".to_string()));
                                            } else if let (Some(client), Some(active_session)) = (patient_client, active_session) {
                                                let file_name = file.name();
                                                let mime_type = file.content_type().unwrap_or_else(|| match file_name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
                                                    "pdf" => "application/pdf".to_string(),
                                                    "jpg" | "jpeg" => "image/jpeg".to_string(),
                                                    "png" => "image/png".to_string(),
                                                    _ => "application/octet-stream".to_string(),
                                                });
                                                match file.read_bytes().await {
                                                    Ok(bytes) => match client.send_consultation_attachment(&active_session, &doctor_url, &doctor_key, &consultation_id, &file_name, &mime_type, bytes.to_vec()).await {
                                                        Ok((updated_session, message)) => {
                                                            session.set(Some(updated_session));
                                                            let mut rows = chat_messages(); rows.push(message); chat_messages.set(rows);
                                                        }
                                                        Err(err) => consultation_error.set(Some(err.to_string())),
                                                    },
                                                    Err(_) => consultation_error.set(Some("The selected attachment could not be read.".to_string())),
                                                }
                                            } else {
                                                consultation_error.set(Some("Sign in again to send an attachment.".to_string()));
                                            }
                                            chat_attachment_sending.set(false);
                                        });
                                    }
                                }
                            }
                        }
                        if chat_attachment_sending() { p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Uploading attachment…")} } }
                        div { class: "ml-chat-composer",
                            input { value: "{chat_input}", placeholder: {crate::i18n::tr(&language(), "Write a message…")}, aria_label: {crate::i18n::tr(&language(), "Consultation chat message")}, oninput: move |e| chat_input.set(e.value()) }
                            button {
                                class: "ml-button ml-button--primary",
                                disabled: chat_sending() || chat_input().trim().is_empty(),
                                onclick: move |_| {
                                    let patient_client = api.read().as_ref().ok().cloned();
                                    let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                    let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                    let active_session = session();
                                    let consultation_id = chat_id_for_text.clone();
                                    let body = chat_input().trim().to_string();
                                    chat_sending.set(true); consultation_error.set(None);
                                    spawn(async move {
                                        if let (Some(client), Some(active_session)) = (patient_client, active_session) {
                                            match client.send_consultation_message(&active_session, &doctor_url, &doctor_key, &consultation_id, &body).await {
                                                Ok((updated_session, message)) => {
                                                    session.set(Some(updated_session));
                                                    let mut rows = chat_messages(); rows.push(message); chat_messages.set(rows);
                                                    chat_input.set(String::new());
                                                }
                                                Err(err) => consultation_error.set(Some(err.to_string())),
                                            }
                                        }
                                        chat_sending.set(false);
                                    });
                                },
                                SvgIcon { icon: ClinicalIcon::Send, size: 15 }
                                span { if chat_sending() { "Sending…" } else { {crate::i18n::tr(&language(), "Send")} } }
                            }
                        }
                        } else {
                            div { class: "ml-note",
                                {crate::i18n::tr(&language(), "Sending new messages and files is available only while a consultation is in progress.")}
                            }
                        }
                        if let Some(message) = consultation_error() {
                            div { class: "ml-alert ml-alert--error", role: "alert", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                                span { "{message}" }
                                button { class: "ml-section-link", onclick: move |_| consultation_error.set(None), "×" }
                            }
                        }
                    }
                    }
                })}
            }
        },
        UserTab::Health => rsx! {
            section { class: "ml-main is-subtab", key: "{113}",
                div { class: "ml-page-top",
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Your health records")} }
                }
                div { class: "ml-grid ml-grid--2",
                    button {
                        class: if health_section() == "records" { "ml-button ml-button--primary" } else { "ml-button ml-button--secondary" },
                        onclick: move |_| health_section.set("records".to_string()),
                        {format!("{} ({})", crate::i18n::tr(&language(), "Health Vault"), health_records().len())}
                    }
                    button {
                        class: if health_section() == "prescriptions" { "ml-button ml-button--primary" } else { "ml-button ml-button--secondary" },
                        onclick: move |_| health_section.set("prescriptions".to_string()),
                        {format!("{} ({})", crate::i18n::tr(&language(), "Prescriptions"), patient_prescriptions().len())}
                    }
                }
                if health_section() == "records" {
                div { class: "ml-card ml-list",
                    h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Upload a medical document")} }
                    label { {crate::i18n::tr(&language(), "Document title")} }
                    input { value: "{health_record_title}", placeholder: {crate::i18n::tr(&language(), "e.g. Blood test report, March 2026")}, oninput: move |e| health_record_title.set(e.value()) }
                    label { {crate::i18n::tr(&language(), "Document type")} }
                    select {
                        value: "{health_record_type}",
                        oninput: move |e| health_record_type.set(e.value()),
                        option { value: "lab_report", {crate::i18n::tr(&language(), "Lab report")} }
                        option { value: "prescription", {crate::i18n::tr(&language(), "Prescription")} }
                        option { value: "imaging", {crate::i18n::tr(&language(), "Imaging")} }
                        option { value: "discharge_summary", {crate::i18n::tr(&language(), "Discharge summary")} }
                        option { value: "other", {crate::i18n::tr(&language(), "Other")} }
                    }
                    if medlive_location::is_native_file_picker_available() {
                        button {
                            class: "ml-file-trigger",
                            disabled: health_uploading(),
                            onclick: move |_| {
                                let active_session = session();
                                let client = api.read().as_ref().ok().cloned();
                                let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                let title = health_record_title().trim().to_string();
                                let record_type = health_record_type();
                                health_error.set(None);
                                health_notice.set(None);
                                if title.is_empty() {
                                    health_error.set(Some("Enter a document title before choosing a file.".to_string()));
                                    return;
                                }
                                health_uploading.set(true);
                                spawn(async move {
                                    match medlive_location::pick_file_async(
                                        &["application/pdf", "image/jpeg", "image/png"],
                                        20 * 1024 * 1024,
                                    ).await {
                                        Ok(Some(picked)) => {
                                            if let (Some(client), Some(active_session)) = (client, active_session) {
                                                let input = PatientHealthRecordUpload {
                                                    title: title.clone(),
                                                    record_type: record_type.clone(),
                                                    file_name: picked.name,
                                                    mime_type: picked.mime_type,
                                                    bytes: picked.bytes,
                                                    recorded_on: None,
                                                };
                                                match client.upload_patient_health_record(&active_session, &doctor_url, &doctor_key, &input).await {
                                                    Ok((updated_session, saved)) => {
                                                        session.set(Some(updated_session));
                                                        let mut records = health_records();
                                                        records.insert(0, saved);
                                                        health_records.set(records);
                                                        health_record_title.set(String::new());
                                                        health_notice.set(Some("Your medical document was uploaded privately.".to_string()));
                                                    }
                                                    Err(err) => health_error.set(Some(err.to_string())),
                                                }
                                            } else {
                                                health_error.set(Some("Sign in again to upload medical documents.".to_string()));
                                            }
                                        }
                                        Ok(None) => {}
                                        Err(err) => health_error.set(Some(err.to_string())),
                                    }
                                    health_uploading.set(false);
                                });
                            },
                            SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                            span {
                                if health_uploading() {
                                    {crate::i18n::tr(&language(), "Uploading document…")}
                                } else {
                                    {crate::i18n::tr(&language(), "Choose PDF or image")}
                                }
                            }
                        }
                    } else {
                        label { class: "ml-file-trigger",
                            SvgIcon { icon: ClinicalIcon::Paperclip, size: 17 }
                            span {
                                if health_uploading() {
                                    {crate::i18n::tr(&language(), "Uploading document…")}
                                } else {
                                    {crate::i18n::tr(&language(), "Choose PDF or image")}
                                }
                            }
                            input {
                                class: "ml-file-input-hidden",
                                r#type: "file",
                                accept: ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png",
                                disabled: health_uploading(),
                                onchange: move |event| {
                                    let files = event.files();
                                    let active_session = session();
                                    let client = api.read().as_ref().ok().cloned();
                                    let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                    let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                    let title = health_record_title().trim().to_string();
                                    let record_type = health_record_type();
                                    health_error.set(None);
                                    health_notice.set(None);
                                    if title.is_empty() {
                                        health_error.set(Some("Enter a document title before choosing a file.".to_string()));
                                        return;
                                    }
                                    health_uploading.set(true);
                                    spawn(async move {
                                        if let (Some(client), Some(active_session)) = (client, active_session) {
                                            let mut latest_session = active_session;
                                            for file in files {
                                                if file.size() == 0 || file.size() > 20 * 1024 * 1024 {
                                                    health_error.set(Some("Files must be smaller than 20 MB.".to_string()));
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
                                                        health_error.set(Some("The selected file could not be read.".to_string()));
                                                        continue;
                                                    }
                                                };
                                                let input = PatientHealthRecordUpload {
                                                    title: title.clone(),
                                                    record_type: record_type.clone(),
                                                    file_name,
                                                    mime_type,
                                                    bytes: bytes.to_vec(),
                                                    recorded_on: None,
                                                };
                                                match client.upload_patient_health_record(&latest_session, &doctor_url, &doctor_key, &input).await {
                                                    Ok((updated_session, saved)) => {
                                                        latest_session = updated_session;
                                                        session.set(Some(latest_session.clone()));
                                                        let mut records = health_records();
                                                        records.insert(0, saved);
                                                        health_records.set(records);
                                                        health_record_title.set(String::new());
                                                        health_notice.set(Some("Your medical document was uploaded privately.".to_string()));
                                                    }
                                                    Err(err) => health_error.set(Some(err.to_string())),
                                                }
                                            }
                                        } else {
                                            health_error.set(Some("Sign in again to upload medical documents.".to_string()));
                                        }
                                        health_uploading.set(false);
                                    });
                                }
                            }
                        }
                    }
                    if health_uploading() { p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Uploading and saving your document…")} } }
                    if let Some(message) = health_notice() { InlineAlert { message, tone: Some("success".to_string()) } }
                    if let Some(message) = health_error() { InlineAlert { message, tone: Some("error".to_string()) } }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Your health locker")} }
                        span { class: "ml-muted ml-small", {format!("{} {}", health_records().len(), crate::i18n::tr(&language(), "documents"))} }
                    }
                    if health_records().is_empty() {
                        EmptyState {
                            title: crate::i18n::tr(&language(), "No medical documents yet").to_string(),
                            description: crate::i18n::tr(&language(), "Upload a report or prescription. Only your account can read these files.").to_string()
                        }
                    } else {
                        {health_records().into_iter().map(|record| {
                            let record_id_for_open = record.id.clone();
                            let record_id_for_delete = record.id.clone();
                            let record_title = record.title.clone();
                            let record_type_raw = record.record_type.replace('_', " ");
                            let record_type = crate::i18n::tr(&language(), record_type_raw.as_str()).to_string();
                            let record_date = record.created_at.clone().unwrap_or_default();
                            rsx! {
                            div { class: "ml-request-card",
                                div { class: "ml-request-head",
                                    div {
                                        strong { "{record_title}" }
                                        p { class: "ml-small ml-muted", "{record_type} · {record_date}" }
                                    }
                                    span { class: "ml-pill", {crate::i18n::tr(&language(), "PRIVATE")} }
                                }
                                div { class: "ml-request-actions",
                                    button {
                                        class: "ml-button ml-button--primary",
                                        onclick: move |_| {
                                            let client = api.read().as_ref().ok().cloned();
                                            let active_session = session();
                                            let id = record_id_for_open.clone();
                                            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                            health_error.set(None);
                                            spawn(async move {
                                                if let (Some(client), Some(active_session)) = (client, active_session) {
                                                    match client.signed_patient_health_record_url(&active_session, &doctor_url, &doctor_key, &id).await {
                                                        Ok((updated_session, url)) => {
                                                            session.set(Some(updated_session));
                                                            health_document_url.set(Some(url));
                                                        }
                                                        Err(err) => health_error.set(Some(err.to_string())),
                                                    }
                                                }
                                            });
                                        }, {crate::i18n::tr(&language(), "Open securely")}
                                    }
                                    button {
                                        class: "ml-button ml-button--secondary",
                                        onclick: move |_| {
                                            let client = api.read().as_ref().ok().cloned();
                                            let active_session = session();
                                            let id = record_id_for_delete.clone();
                                            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                            spawn(async move {
                                                if let (Some(client), Some(active_session)) = (client, active_session) {
                                                    match client.delete_patient_health_record(&active_session, &doctor_url, &doctor_key, &id).await {
                                                        Ok(updated_session) => {
                                                            session.set(Some(updated_session));
                                                            health_records.set(health_records().into_iter().filter(|item| item.id != id).collect());
                                                            health_notice.set(Some("Document deleted.".to_string()));
                                                            health_document_url.set(None);
                                                        }
                                                        Err(err) => health_error.set(Some(err.to_string())),
                                                    }
                                                }
                                            });
                                        }, {crate::i18n::tr(&language(), "Delete")}
                                    }
                                }
                            }
                            }
                        })}
                    }
                }
                } else {
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Prescriptions from your doctors")} }
                    }
                    if patient_prescriptions().is_empty() {
                        div { class: "ml-card",
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "No issued prescriptions are available yet.")} }
                        }
                    } else {
                        {patient_prescriptions().into_iter().map(|prescription| {
                            let prescription_id = prescription.id.clone();
                            let diagnosis = prescription.diagnosis.clone().unwrap_or_else(|| crate::i18n::tr(&language(), "Consultation prescription").to_string());
                            let issued_date = prescription.signed_at.clone().unwrap_or_default();
                            let medicine_lines = prescription.medicines.as_array().map(|rows| {
                                rows.iter().map(|medicine| {
                                    let name = medicine.get("name").and_then(serde_json::Value::as_str).unwrap_or("Medicine");
                                    let dose = medicine.get("dose").and_then(serde_json::Value::as_str).unwrap_or("");
                                    let frequency = medicine.get("frequency").and_then(serde_json::Value::as_str).unwrap_or("");
                                    let duration = medicine.get("duration").and_then(serde_json::Value::as_str).unwrap_or("");
                                    [name, dose, frequency, duration].into_iter().filter(|v| !v.is_empty()).collect::<Vec<_>>().join(" · ")
                                }).collect::<Vec<_>>().join("\n")
                            }).unwrap_or_default();
                            let prescription_instructions = prescription.instructions.clone().unwrap_or_default();
                            let prescription_follow_up = prescription.follow_up_on.clone().unwrap_or_default();
                            rsx! {
                            div { class: "ml-request-card",
                                div { class: "ml-request-head",
                                    strong { "{diagnosis}" }
                                    span { class: "ml-pill ml-pill--success", {crate::i18n::tr(&language(), "ISSUED")} }
                                }
                                p { class: "ml-small ml-muted", {format!("{}: {issued_date}", crate::i18n::tr(&language(), "Issued"))} }
                                if !medicine_lines.is_empty() {
                                    p { class: "ml-small", {crate::i18n::tr(&language(), "Medicines")} }
                                    p { class: "ml-small ml-muted", "{medicine_lines}" }
                                }
                                if !prescription_instructions.is_empty() {
                                    p { class: "ml-small", {format!("{}: {prescription_instructions}", crate::i18n::tr(&language(), "Instructions"))} }
                                }
                                if !prescription_follow_up.is_empty() {
                                    p { class: "ml-small", {format!("{}: {prescription_follow_up}", crate::i18n::tr(&language(), "Follow-up"))} }
                                }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: health_vault_prescription_opening_ids().contains(&prescription_id),
                                    onclick: move |_| {
                                        let client = api.read().as_ref().ok().cloned();
                                        let active_session = session();
                                        let (doctor_url, doctor_key) = doctor_endpoint_config();
                                        let id = prescription_id.clone();
                                        health_error.set(None);
                                        let mut opening_ids = health_vault_prescription_opening_ids();
                                        if !opening_ids.contains(&id) {
                                            opening_ids.push(id.clone());
                                        }
                                        health_vault_prescription_opening_ids.set(opening_ids);
                                        spawn(async move {
                                            if let (Some(client), Some(active_session)) = (client, active_session) {
                                                match client.signed_prescription_url(&active_session, &doctor_url, &doctor_key, &id).await {
                                                    Ok((updated_session, url)) => {
                                                        session.set(Some(updated_session));
                                                        open_patient_document_url(&url);
                                                    }
                                                    Err(err) => health_error.set(Some(err.to_string())),
                                                }
                                            }
                                            let mut opening_ids = health_vault_prescription_opening_ids();
                                            opening_ids.retain(|opening_id| opening_id != &id);
                                            health_vault_prescription_opening_ids.set(opening_ids);
                                        });
                                    },
                                    if health_vault_prescription_opening_ids().contains(&prescription_id) {
                                        {crate::i18n::tr(&language(), "Opening prescription…")}
                                    } else {
                                        {crate::i18n::tr(&language(), "Open prescription PDF")}
                                    }
                                }
                            }
                            }
                        })}
                    }
                }
                }
                if let Some(url) = health_document_url() {
                    div { class: "ml-card ml-list",
                        p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Encrypted document. Opened securely on this device.")} }
                        button {
                            r#type: "button",
                            class: "ml-button ml-button--primary ml-button--block",
                            onclick: move |_| open_patient_document_url(&url),
                            {crate::i18n::tr(&language(), "Open selected document")}
                        }
                    }
                }
            }
        },
        UserTab::Profile => {
            let total_consultations = consultations().len();
            let total_records = health_records().len() + patient_prescriptions().len();
            let current_lang = language();
            #[allow(clippy::too_many_arguments)]
            fn open_patient_profile_editor(
                profile: Signal<Option<PatientProfile>>,
                mut full_name: Signal<String>,
                mut phone: Signal<String>,
                mut date_of_birth: Signal<String>,
                mut locality: Signal<String>,
                mut is_new_profile: Signal<bool>,
                mut error: Signal<Option<String>>,
                mut screen: Signal<Screen>,
            ) {
                if let Some(saved) = profile() {
                    full_name.set(saved.full_name);
                    phone.set(saved.phone.unwrap_or_default());
                    date_of_birth.set(saved.date_of_birth.unwrap_or_default());
                    locality.set(saved.locality.unwrap_or_default());
                    is_new_profile.set(false);
                    error.set(None);
                    screen.set(Screen::CompleteProfile);
                }
            }
            rsx! {
                section { class: "ml-main is-subtab", key: "{114}",
                    div { class: "ml-page-top",
                        h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Account")} }
                    }
                    if profile().is_some() {
                        div { class: "ml-acct-hero",
                            div { class: "ml-acct-hero-top",
                                div { class: "ml-acct-avatar", "{profile_initial}" }
                                div { class: "ml-acct-identity",
                                    h2 { class: "ml-acct-name", "{profile_name}" }
                                    p { class: "ml-acct-sub", "{signed_in_email}" }
                                }
                                button {
                                    class: "ml-acct-edit-btn",
                                    onclick: move |_| open_patient_profile_editor(profile, full_name, phone, date_of_birth, locality, is_new_profile, error, screen),
                                    {crate::i18n::tr(&language(), "Edit")}
                                }
                            }
                            div { class: "ml-acct-meta-strip",
                                div { class: "ml-acct-meta-cell",
                                    span { class: "ml-acct-meta-label", {crate::i18n::tr(&language(), "Mobile")} }
                                    span { class: "ml-acct-meta-val", "{profile_phone}" }
                                }
                                div { class: "ml-acct-meta-cell",
                                    span { class: "ml-acct-meta-label", {crate::i18n::tr(&language(), "DOB")} }
                                    span { class: "ml-acct-meta-val", "{profile_dob}" }
                                }
                                div { class: "ml-acct-meta-cell",
                                    span { class: "ml-acct-meta-label", {crate::i18n::tr(&language(), "Locality")} }
                                    span { class: "ml-acct-meta-val", "{profile_locality}" }
                                }
                            }
                        }
                    } else {
                        div { class: "ml-card ml-empty", {crate::i18n::tr(&language(), "Your profile has not been loaded yet.")} }
                    }
                    p { class: "ml-acct-group-title", {crate::i18n::tr(&language(), "Care & Health Records")} }
                    div { class: "ml-acct-menu",
                        AccountMenuRow {
                            icon: ClinicalIcon::Activity,
                            title: crate::i18n::tr(&language(), "My Visits").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "Consultation history & live call updates").to_string()),
                            trailing_badge: Some(format!("{total_consultations} {}", crate::i18n::tr(&language(), "visits"))),
                            on_click: move |_| selected.set(UserTab::Activity),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Records,
                            title: crate::i18n::tr(&language(), "Medical Vault").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "Lab reports, scans & prescriptions").to_string()),
                            trailing_badge: Some(format!("{total_records} {}", crate::i18n::tr(&language(), "records"))),
                            on_click: move |_| selected.set(UserTab::Health),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::PhoneCall,
                            title: crate::i18n::tr(&language(), "Call Doctor").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "Instant audio doctor consultation").to_string()),
                            trailing_badge: Some(crate::i18n::tr(&language(), "Instant care").to_string()),
                            on_click: move |_| selected.set(UserTab::Call),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Wallet,
                            title: crate::i18n::tr(&language(), "Wallet").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "Add money & view wallet transactions").to_string()),
                            trailing_badge: Some(wallet_balance_display.clone()),
                            on_click: move |_| {
                                wallet_error.set(None);
                                wallet_notice.set(None);
                                carecore_open.set(false);
                                qa_open.set(false);
                                walk_open.set(false);
                                wallet_open.set(true);
                            },
                        }
                    }
                    p { class: "ml-acct-group-title", {crate::i18n::tr(&language(), "Account & Preferences")} }
                    div { class: "ml-acct-menu",
                        AccountMenuRow {
                            icon: ClinicalIcon::Location,
                            title: crate::i18n::tr(&language(), "Saved location").to_string(),
                            subtitle: Some(profile_locality.clone()),
                            trailing_badge: Some(crate::i18n::tr(&language(), "Edit").to_string()),
                            on_click: move |_| open_patient_profile_editor(profile, full_name, phone, date_of_birth, locality, is_new_profile, error, screen),
                        }
                        div { class: "ml-acct-lang-row",
                            div { style: "display:flex;align-items:center;gap:12px;",
                                div { class: "ml-acct-row-icon", SvgIcon { icon: ClinicalIcon::Globe, size: 19 } }
                                div { class: "ml-acct-row-copy",
                                    span { class: "ml-acct-row-title", {crate::i18n::tr(&language(), "Language")} }
                                    span { class: "ml-acct-row-sub", {crate::i18n::tr(&language(), "Interface & audio preferences")} }
                                }
                            }
                            div { class: "ml-acct-lang-pills",
                                for (code, label) in [("en", "EN"), ("hi", "हिन्दी"), ("bn", "বাংলা")] {
                                    {
                                        let active = current_lang == code;
                                        let code_str = code.to_string();
                                        rsx! {
                                            button {
                                                key: "{code}",
                                                class: if active { "ml-acct-lang-chip is-active" } else { "ml-acct-lang-chip" },
                                                onclick: move |_| {
                                                    let next_language = crate::i18n::Language::from_code(&code_str).code().to_string();
                                                    language.set(next_language.clone());
                                                    let profile_snapshot = (*profile.peek()).clone();
                                                    if let Some(mut current_profile) = profile_snapshot {
                                                        current_profile.preferred_language = next_language.clone();
                                                        profile.set(Some(current_profile));
                                                    }
                                                    let client = api.read().as_ref().ok().cloned();
                                                    let active_session = session();
                                                    if let (Some(client), Some(active_session)) = (client, active_session) {
                                                        spawn(async move {
                                                            match client.set_patient_language(&active_session, &next_language).await {
                                                                Ok(updated_session) => session.set(Some(updated_session)),
                                                                Err(err) => error.set(Some(format!("Language changed on this screen but could not be saved to your account: {err}"))),
                                                            }
                                                        });
                                                    }
                                                },
                                                "{label}"
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    p { class: "ml-acct-group-title", {crate::i18n::tr(&language(), "Help & Legal")} }
                    div { class: "ml-acct-menu",
                        AccountMenuRow {
                            icon: ClinicalIcon::HelpCircle,
                            title: crate::i18n::tr(&language(), "Help & Support").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "Raise a support ticket").to_string()),
                            on_click: move |_| { support_error.set(None); support_notice.set(None); info_page.set(Some("contact".to_string())); },
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Info,
                            title: crate::i18n::tr(&language(), "About Medlive").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "Platform overview & care model").to_string()),
                            on_click: move |_| info_page.set(Some("about".to_string())),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Lock,
                            title: crate::i18n::tr(&language(), "Privacy policy").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "How your health records stay private").to_string()),
                            on_click: move |_| info_page.set(Some("privacy".to_string())),
                        }
                        AccountMenuRow {
                            icon: ClinicalIcon::Records,
                            title: crate::i18n::tr(&language(), "Terms and conditions").to_string(),
                            subtitle: Some(crate::i18n::tr(&language(), "Patient & consultation terms").to_string()),
                            on_click: move |_| info_page.set(Some("terms".to_string())),
                        }
                    }
                    button {
                        class: "ml-acct-logout",
                        disabled: is_loading(),
                        onclick: move |_| {
                            let active_session = session();
                            let api_client = api.read().clone();
                            let fcm_token = registered_fcm_token.peek().clone();
                            is_loading.set(true);
                            spawn(async move {
                                if let (Some(active_session), Ok(client)) = (active_session, api_client) {
                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                    let _ = client
                                        .unregister_push_token(
                                            &active_session,
                                            &doctor_url,
                                            &doctor_key,
                                            fcm_token.as_deref(),
                                        )
                                        .await;
                                    let _ = client.sign_out(&active_session).await;
                                    let _ = medlive_location::clear_document_cache();
                                }
                                registered_push_user.set(None);
                                registered_fcm_token.set(None);
                                session.set(None);
                                profile.set(None);
                                full_name.set(String::new());
                                email.set(String::new());
                                phone.set(String::new());
                                date_of_birth.set(String::new());
                                locality.set(String::new());
                                terms_accepted.set(false);
                                is_new_profile.set(true);
                                password.set(String::new());
                                confirm_password.set(String::new());
                                consultations.set(Vec::new());
                                health_records.set(Vec::new());
                                patient_prescriptions.set(Vec::new());
                                patient_wallet.set(None);
                                wallet_open.set(false);
                                wallet_error.set(None);
                                wallet_notice.set(None);
                                active_audio_call.set(None);
                                audio_call_status.set("not connected".to_string());
                                audio_call_error.set(String::new());
                                audio_call_muted.set(false);
                                selected_chat_id.set(None);
                                selected_detail_id.set(None);
                                consultation_detail.set(None);
                                detail_pdf_url.set(None);
                                chat_messages.set(Vec::new());
                                chat_input.set(String::new());
                                health_document_url.set(None);
                                health_record_title.set(String::new());
                                health_record_type.set("lab_report".to_string());
                                health_uploading.set(false);
                                live_call_request_id.set(None);
                                live_call_stage.set(None);
                                live_call_cancelling.set(false);
                                matched_doctor_preview.set(None);
                                patient_completed_celebration.set(None);
                                request_notice.set(None);
                                selected.set(UserTab::Home);
                                error.set(None);
                                consultation_error.set(None);
                                health_error.set(None);
                                notice.set(Some("You have been signed out on this device.".into()));
                                screen.set(Screen::SignIn);
                                language.set("en".to_string());
                                is_loading.set(false);
                            });
                        },
                        span { {crate::i18n::tr(&language(), "Sign out")} }
                    }
                    button {
                        class: "ml-acct-delete",
                        disabled: is_loading() || delete_busy(),
                        onclick: move |_| {
                            error.set(None);
                            delete_confirmed.set(false);
                            delete_modal_open.set(true);
                        },
                        span { {crate::i18n::tr(&language(), "Delete account")} }
                    }
                    p { class: "ml-acct-version", "•MedLive• · Version 0.1.0" }
                }
            }
        },
    };

    let location_caption = if detecting_location() {
        crate::i18n::tr(&language(), "Detecting location…").to_string()
    } else if let Some(live_label) = detected_locality() {
        live_label
    } else if !profile_locality_raw.trim().is_empty() {
        profile_locality_raw.clone()
    } else {
        crate::i18n::tr(&language(), "Detect location").to_string()
    };

    rsx! {
        style { "{styles()}" }
        div { class: "ml-app",
            if auth_restoring() {
                section { class: "ml-splash ml-splash--patient",
                    div { class: "ml-splash-inner",
                        img { class: "ml-splash-logo", src: asset!("/assets/medlive-patient-icon.png"), alt: "MedLive", decoding: "async" }
                        span { class: "ml-splash-title is-patient", "MedLive" }
                    }
                }
            } else if screen() != Screen::Main && onboarding_open() {
                OnboardingCarousel {
                    brand_title: "MedLive".to_string(),
                    brand_icon: Some(asset!("/assets/medlive-patient-icon.png")),
                    slides: vec![
                        OnboardingSlide {
                            title: crate::i18n::tr(&language(), "Get doctor audio calls\nsitting at home").to_string(),
                            description: crate::i18n::tr(&language(), "Connect with nearby verified clinicians in minutes.").to_string(),
                            hero_image: Some(asset!("/assets/onboard-patient-1.jpg")),
                        },
                        OnboardingSlide {
                            title: crate::i18n::tr(&language(), "Get your prescription\ninstant online").to_string(),
                            description: crate::i18n::tr(&language(), "Verified digital prescriptions saved to your Health Vault.").to_string(),
                            hero_image: Some(asset!("/assets/onboard-patient-2.jpg")),
                        },
                        OnboardingSlide {
                            title: crate::i18n::tr(&language(), "Follow up with doctors\nany time").to_string(),
                            description: crate::i18n::tr(&language(), "CareCore AI guidance, free Q&A & Walk&Earn rewards.").to_string(),
                            hero_image: None,
                        },
                    ],
                    doctor_variant: false,
                    skip_label: crate::i18n::tr(&language(), "Skip").to_string(),
                    next_label: crate::i18n::tr(&language(), "Continue").to_string(),
                    done_label: crate::i18n::tr(&language(), "Get Started").to_string(),
                    on_finish: move |_| {
                        spawn(async move {
                            let persisted = medlive_location::mark_completed_onboarding_async().await;
                            onboarding_open.set(!persisted);
                        });
                    },
                }
            } else if screen() == Screen::Main {
                if let Some(admin_notif) = active_admin_banner() {
                    {
                        let link = admin_notif.deep_link.clone().unwrap_or_else(|| "home".to_string());
                        let is_urgent = admin_notif.priority == "urgent" || admin_notif.notification_type == "emergency_broadcast";
                        rsx! {
                            div {
                                class: if is_urgent { "ml-alert ml-alert--error" } else { "ml-card" },
                                style: "margin:10px 14px 4px;padding:12px 14px;display:flex;align-items:flex-start;justify-content:space-between;gap:10px;border-radius:16px;",
                                div { style: "display:grid;gap:4px;min-width:0;flex:1;",
                                    strong { style: "font-size:13.5px;line-height:1.25;", "{admin_notif.title}" }
                                    p { class: "ml-small", style: "margin:0;opacity:0.9;line-height:1.35;", "{admin_notif.body}" }
                                }
                                div { style: "display:flex;gap:6px;align-items:center;flex-shrink:0;",
                                    if link != "home" && !link.is_empty() {
                                        button {
                                            class: "ml-button ml-button--primary",
                                            style: "width:auto;min-height:32px;padding:0 10px;font-size:12px;",
                                            onclick: move |_| {
                                                match link.as_str() {
                                                    "walk_earn" => { selected.set(UserTab::Home); walk_open.set(true); }
                                                    "wallet" => { selected.set(UserTab::Home); wallet_open.set(true); }
                                                    "health_records" => { walk_open.set(false); wallet_open.set(false); selected.set(UserTab::Health); }
                                                    "carecore_ai" => { selected.set(UserTab::Home); carecore_open.set(true); }
                                                    "qa" => { selected.set(UserTab::Home); qa_open.set(true); }
                                                    "activity" => { walk_open.set(false); wallet_open.set(false); selected.set(UserTab::Activity); }
                                                    "call" => { walk_open.set(false); wallet_open.set(false); selected.set(UserTab::Call); }
                                                    "profile" | "support" => { walk_open.set(false); wallet_open.set(false); selected.set(UserTab::Profile); }
                                                    _ => { selected.set(UserTab::Home); }
                                                }
                                                active_admin_banner.set(None);
                                            },
                                            {crate::i18n::tr(&language(), "Open")}
                                        }
                                    }
                                    button {
                                        class: "ml-button ml-button--secondary",
                                        style: "width:auto;min-height:32px;padding:0 10px;font-size:12px;",
                                        onclick: move |_| active_admin_banner.set(None),
                                        {crate::i18n::tr(&language(), "Dismiss")}
                                    }
                                }
                            }
                        }
                    }
                }
                if selected() == UserTab::Home && info_page().is_none() && !carecore_open() && !qa_open() && !wallet_open() && !walk_open() {
                    header { class: "ml-topbar",
                        div { class: "ml-loc-row",
                            button {
                                class: "ml-loc-pill",
                                disabled: detecting_location(),
                                onclick: move |_| {
                                    detecting_location.set(true);
                                    error.set(None);
                                    spawn(async move {
                                        match medlive_location::detect_current_locality_async(PositionOptions {
                                            enable_high_accuracy: true,
                                            timeout: 10_000,
                                            maximum_age: 60_000,
                                        }).await {
                                            Ok(loc) => {
                                                detected_locality.set(Some(loc.label));
                                            }
                                            Err(err) => {
                                                error.set(Some(format!("Could not detect live location: {err}")));
                                            }
                                        }
                                        detecting_location.set(false);
                                    });
                                },
                                SvgIcon { icon: ClinicalIcon::Location, size: 17 }
                                span { "{location_caption}" }
                                span { style: "font-size:12px; color:var(--color-text-tertiary);", "▾" }
                            }
                            button {
                                class: "ml-avatar",
                                aria_label: {crate::i18n::tr(&language(), "Open profile")},
                                onclick: move |_| selected.set(UserTab::Profile),
                                "{profile_avatar}"
                            }
                        }
                        div { class: "ml-search-action-row",
                            div { class: "ml-search-bar",
                                SvgIcon { icon: ClinicalIcon::Search, size: 17 }
                                input {
                                    class: "ml-search-input",
                                    r#type: "text",
                                    value: "{symptom_query}",
                                    placeholder: {crate::i18n::tr(&language(), "Search doctors, specialties & symptoms")},
                                    aria_label: {crate::i18n::tr(&language(), "Search doctors, specialties or symptoms")},
                                    oninput: move |event| {
                                        let next_q = event.value();
                                        symptom_query.set(next_q.clone());
                                        doctor_search_results.set(Vec::new());
                                        let trimmed = next_q.trim().to_string();
                                        let generation = doctor_search_generation.peek().wrapping_add(1);
                                        doctor_search_generation.set(generation);
                                        if trimmed.is_empty() {
                                            doctor_search_busy.set(false);
                                        } else if let Some(dir_client) = doctor_directory_client.read().as_ref().ok().cloned() {
                                            doctor_search_busy.set(true);
                                            spawn(async move {
                                                let result = dir_client.search_verified_doctors(&trimmed, 12).await;
                                                if *doctor_search_generation.peek() == generation {
                                                    if let Ok(docs) = result {
                                                        doctor_search_results.set(docs);
                                                    }
                                                    doctor_search_busy.set(false);
                                                }
                                            });
                                        } else {
                                            doctor_search_busy.set(false);
                                        }
                                    },
                                }
                                if !symptom_query().trim().is_empty() {
                                    button {
                                        class: "ml-search-clear",
                                        onclick: move |_| {
                                            let next_doctor_search_generation = doctor_search_generation.peek().wrapping_add(1);
                                            doctor_search_generation.set(next_doctor_search_generation);
                                            symptom_query.set(String::new());
                                            doctor_search_results.set(Vec::new());
                                            doctor_search_busy.set(false);
                                        },
                                        "×"
                                    }
                                }
                            }
                            button {
                                class: "ml-ai-ask-btn",
                                aria_label: "Ask CareCore AI",
                                onclick: move |_| {
                                    qa_open.set(false);
                                    wallet_open.set(false);
                                    info_page.set(None);
                                    carecore_open.set(true);
                                    if carecore_logs.peek().is_empty() {
                                        if let (Some(c), Some(s)) = (api.read().as_ref().ok().cloned(), session()) {
                                            spawn(async move {
                                                if let Ok((next_s, logs)) = c.list_carecore_ai_logs(&s).await {
                                                    if next_s.access_token != s.access_token {
                                                        session.set(Some(next_s));
                                                    }
                                                    carecore_logs.set(logs);
                                                }
                                            });
                                        }
                                    }
                                },
                                div { class: "ml-ai-ask-top",
                                    SvgIcon { icon: ClinicalIcon::Sparkles, size: 11 }
                                    span { {crate::i18n::tr(&language(), "Ask")} }
                                }
                                span { class: "ml-ai-ask-brand", "CareCore AI" }
                            }
                        }
                    }
                }
                main {
                    if wallet_open() {
                        section { class: "ml-main is-subtab", key: "{120}",
                            div { style: "display:flex;align-items:center;justify-content:flex-start;gap:10px;",
                                button {
                                    r#type: "button",
                                    class: "ml-auth-back",
                                    aria_label: crate::i18n::tr(&language(), "Back"),
                                    onclick: move |_| wallet_open.set(false),
                                    SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                                }
                            }
                            div { class: "ml-wallet-hero",
                                div { class: "ml-wallet-card-top",
                                    span { class: "ml-wallet-brand-lockup",
                                        span { class: "ml-wallet-chip" }
                                        span { {crate::i18n::tr(&language(), "MedLive Wallet")} }
                                    }
                                    SvgIcon { icon: ClinicalIcon::ShieldCheck, size: 18 }
                                }
                                h1 { class: "ml-wallet-balance", "{wallet_balance_display}" }
                                div { class: "ml-wallet-meta-row",
                                    span { {crate::i18n::tr(&language(), "Instant consultation credits")} }
                                    span { {format!("{} {}", patient_wallet().map(|w| w.transactions.len()).unwrap_or(0), crate::i18n::tr(&language(), "ledger entries"))} }
                                }
                            }
                            if let Some(msg) = wallet_error() {
                                div { class: "ml-alert ml-alert--error", role: "alert", "{msg}" }
                            }
                            if let Some(msg) = wallet_notice() {
                                div { class: "ml-alert ml-alert--success", role: "status", "{msg}" }
                            }
                            div { class: "ml-card ml-list",
                                h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Add money to Wallet")} }
                                div { class: "ml-wallet-presets",
                                    for preset in ["200", "500", "1000", "2000"] {
                                        {
                                            let active = wallet_amount_input().trim() == preset;
                                            let p_val = preset.to_string();
                                            rsx! {
                                                button {
                                                    key: "{preset}",
                                                    class: if active { "ml-wallet-preset-chip is-active" } else { "ml-wallet-preset-chip" },
                                                    disabled: wallet_busy(),
                                                    onclick: move |_| wallet_amount_input.set(p_val.clone()),
                                                    "+₹{preset}"
                                                }
                                            }
                                        }
                                    }
                                }
                                label { {crate::i18n::tr(&language(), "Enter amount (₹)")} }
                                input {
                                    r#type: "number",
                                    min: "100",
                                    max: "50000",
                                    step: "1",
                                    value: "{wallet_amount_input}",
                                    placeholder: {crate::i18n::tr(&language(), "e.g. 500")},
                                    oninput: move |e| wallet_amount_input.set(e.value()),
                                }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: wallet_busy(),
                                    onclick: move |_| {
                                        let parsed_rupees = wallet_amount_input().trim().parse::<f64>().ok();
                                        let amount_paise = parsed_rupees
                                            .filter(|v| v.is_finite() && *v >= 100.0 && *v <= 50_000.0)
                                            .map(|v| (v * 100.0).round() as i32);
                                        let Some(amount_paise) = amount_paise else {
                                            wallet_error.set(Some("Enter an amount between ₹100 and ₹50,000.".to_string()));
                                            return;
                                        };
                                        let client = api.read().as_ref().ok().cloned();
                                        let active_session = session();
                                        let (doctor_url, doctor_key) = doctor_endpoint_config();
                                        wallet_busy.set(true);
                                        wallet_error.set(None);
                                        wallet_notice.set(None);
                                        spawn(async move {
                                            if let (Some(client), Some(active_session)) = (client, active_session) {
                                                match client.top_up_patient_wallet(
                                                    &active_session,
                                                    &doctor_url,
                                                    &doctor_key,
                                                    amount_paise,
                                                    Some("Added money to MedLive Wallet"),
                                                ).await {
                                                    Ok((updated_session, updated_wallet)) => {
                                                        session.set(Some(updated_session));
                                                        let new_disp = format!("₹{:.2}", updated_wallet.balance_paise as f64 / 100.0);
                                                        patient_wallet.set(Some(updated_wallet));
                                                        error.set(None);
                                                        wallet_notice.set(Some(format!(
                                                            "₹{:.0} added to your MedLive Wallet. Available balance: {new_disp}.",
                                                            amount_paise as f64 / 100.0
                                                        )));
                                                    }
                                                    Err(err) => wallet_error.set(Some(err.to_string())),
                                                }
                                            } else {
                                                wallet_error.set(Some("Sign in again to add money to your wallet.".to_string()));
                                            }
                                            wallet_busy.set(false);
                                        });
                                    },
                                    if wallet_busy() {
                                        {crate::i18n::tr(&language(), "Adding money…").to_string()}
                                    } else {
                                        {format!("{} ₹{} {}", crate::i18n::tr(&language(), "Add"), wallet_amount_input().trim(), crate::i18n::tr(&language(), "to Wallet"))}
                                    }
                                }
                                if !wallet_below_consultation_fee {
                                    button {
                                        class: "ml-button ml-button--secondary ml-button--block",
                                        onclick: move |_| {
                                            wallet_open.set(false);
                                            selected.set(UserTab::Call);
                                        },
                                        SvgIcon { icon: ClinicalIcon::PhoneCall, size: 17 }
                                        span { {format!("Call a Doctor Now ({consultation_fee_display})")} }
                                    }
                                }
                            }
                            div { class: "ml-section-head",
                                h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Wallet activity")} }
                            }
                            {
                                let txs = patient_wallet().map(|w| w.transactions).unwrap_or_default();
                                if txs.is_empty() {
                                    rsx! {
                                        div { class: "ml-card ml-empty",
                                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "No wallet transactions yet. Add money above to start a consultation.")} }
                                        }
                                    }
                                } else {
                                    rsx! {
                                        div { class: "ml-txn-list",
                                            for tx in txs {
                                                {
                                                    let is_credit = tx.amount_paise >= 0;
                                                    let amt_str = if is_credit {
                                                        format!("+₹{:.2}", tx.amount_paise as f64 / 100.0)
                                                    } else {
                                                        format!("-₹{:.2}", tx.amount_paise.abs() as f64 / 100.0)
                                                    };
                                                    let label_key = match tx.entry_type.as_str() {
                                                        "topup" => "WALLET TOP-UP",
                                                        "consultation_debit" => "CONSULTATION DEBIT",
                                                        "consultation_refund" => "WALLET REFUND",
                                                        _ => "WALLET ENTRY",
                                                    };
                                                    let label = crate::i18n::tr(&language(), label_key);
                                                    let desc = tx.description.unwrap_or_else(|| label.to_string());
                                                    let created = medlive_design_system::format_short_datetime(
                                                        tx.created_at.as_deref().unwrap_or(""),
                                                    );
                                                    let bal_after = format!("{}: ₹{:.2}", crate::i18n::tr(&language(), "Balance"), tx.balance_after_paise as f64 / 100.0);
                                                    rsx! {
                                                        div { key: "{tx.id}", class: "ml-txn-row",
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
                                                                span { class: "ml-txn-title", "{desc}" }
                                                                span { class: "ml-txn-sub", "{created}" }
                                                            }
                                                            div { class: "ml-txn-right",
                                                                span { class: if is_credit { "ml-txn-amt is-credit" } else { "ml-txn-amt is-debit" }, "{amt_str}" }
                                                                span { class: if is_credit { "ml-txn-status is-credit" } else { "ml-txn-status" }, "{bal_after}" }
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
                    } else if carecore_open() {
                        section { class: "ml-main is-subtab ml-ai-shell", key: "{121}",
                            div { class: "ml-ai-header",
                                button {
                                    r#type: "button",
                                    class: "ml-auth-back",
                                    aria_label: crate::i18n::tr(&language(), "Back"),
                                    onclick: move |_| carecore_open.set(false),
                                    SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                                }
                                div { class: "ml-ai-header-copy",
                                    div { class: "ml-ai-header-title-row",
                                        h1 { class: "ml-ai-title", {crate::i18n::tr(&language(), "CareCore AI")} }
                                        span { class: "ml-ai-badge", {crate::i18n::tr(&language(), "AI Guide")} }
                                    }
                                    p { class: "ml-ai-subtitle", {crate::i18n::tr(&language(), "Symptom guide & specialist match")} }
                                }
                            }
                            div { class: "ml-ai-safety-note",
                                SvgIcon { icon: ClinicalIcon::Info, size: 14 }
                                span { {crate::i18n::tr(&language(), "General guidance only · For emergencies call 112")} }
                            }
                            div { class: "ml-ai-composer-dock",
                                div { class: "ml-ai-composer-form",
                                    input {
                                        class: "ml-ai-composer-input",
                                        value: "{carecore_input}",
                                        placeholder: {crate::i18n::tr(&language(), "Describe symptoms or health question…")},
                                        oninput: move |e| carecore_input.set(e.value()),
                                        onkeydown: move |evt| {
                                            if evt.key() == Key::Enter {
                                                submit_carecore_prompt(
                                                    api.read().as_ref().ok().cloned(),
                                                    session(),
                                                    language(),
                                                    carecore_input(),
                                                    true,
                                                    session,
                                                    carecore_logs,
                                                    carecore_input,
                                                    carecore_busy,
                                                    error,
                                                );
                                            }
                                        },
                                    }
                                    button {
                                        r#type: "button",
                                        class: "ml-ai-send-btn",
                                        aria_label: crate::i18n::tr(&language(), "Send"),
                                        disabled: carecore_busy() || carecore_input().trim().is_empty(),
                                        onclick: move |_| {
                                            submit_carecore_prompt(
                                                api.read().as_ref().ok().cloned(),
                                                session(),
                                                language(),
                                                carecore_input(),
                                                true,
                                                session,
                                                carecore_logs,
                                                carecore_input,
                                                carecore_busy,
                                                error,
                                            );
                                        },
                                        SvgIcon { icon: ClinicalIcon::Send, size: 18 }
                                    }
                                }
                            }
                            if let Some(message) = error() {
                                div { class: "ml-alert ml-alert--error", style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                                    span { "{message}" }
                                    button { class: "ml-section-link", onclick: move |_| error.set(None), "×" }
                                }
                            }
                            div { class: "ml-ai-canvas",
                                if carecore_logs().is_empty() && !carecore_busy() {
                                    div { class: "ml-ai-welcome",
                                        div { class: "ml-ai-orb",
                                            SvgIcon { icon: ClinicalIcon::Sparkles, size: 24 }
                                        }
                                        h2 { class: "ml-ai-welcome-title", {crate::i18n::tr(&language(), "What symptom can I help clarify?")} }
                                        p { class: "ml-ai-welcome-sub", {crate::i18n::tr(&language(), "Describe how you feel and get the right specialist recommendation.")} }
                                        div { class: "ml-ai-starters",
                                            for (quick_chip, chip_icon) in [
                                                ("Fever & body ache", ClinicalIcon::Fever),
                                                ("Sore throat & cough", ClinicalIcon::Cough),
                                                ("Acidity & stomach pain", ClinicalIcon::Stomach),
                                                ("Skin rash & itching", ClinicalIcon::Skin),
                                            ] {
                                                button {
                                                    key: "{quick_chip}",
                                                    r#type: "button",
                                                    class: "ml-ai-starter",
                                                    disabled: carecore_busy(),
                                                    onclick: move |_| {
                                                        submit_carecore_prompt(
                                                            api.read().as_ref().ok().cloned(),
                                                            session(),
                                                            language(),
                                                            quick_chip.to_string(),
                                                            false,
                                                            session,
                                                            carecore_logs,
                                                            carecore_input,
                                                            carecore_busy,
                                                            error,
                                                        );
                                                    },
                                                    span { class: "ml-ai-starter-icon",
                                                        SvgIcon { icon: chip_icon, size: 16 }
                                                    }
                                                    span { {crate::i18n::tr(&language(), quick_chip)} }
                                                }
                                            }
                                        }
                                    }
                                } else {
                                    div { class: "ml-ai-thread",
                                        if carecore_busy() {
                                            div { class: "ml-ai-msg-bot",
                                                div { class: "ml-ai-bot-head",
                                                    span { class: "ml-ai-bot-brand",
                                                        span { class: "ml-ai-bot-dot",
                                                            SvgIcon { icon: ClinicalIcon::Sparkles, size: 12 }
                                                        }
                                                        span { {crate::i18n::tr(&language(), "CareCore AI")} }
                                                    }
                                                }
                                                p { class: "ml-ai-bot-body ml-muted", {crate::i18n::tr(&language(), "Thinking…")} }
                                            }
                                        }
                                        for item in carecore_logs() {
                                            {
                                                let spec = item.detected_specialty.clone().unwrap_or_else(|| "General Medicine".to_string());
                                                let prompt_copy = item.user_prompt.clone();
                                                let urgency_tone = match item.urgency_level.as_str() {
                                                    "urgent" => "danger",
                                                    "soon" => "warning",
                                                    _ => "info",
                                                };
                                                rsx! {
                                                    div { key: "{item.id}", style: "display:flex;flex-direction:column;gap:10px;",
                                                        div { class: "ml-ai-msg-user", "{item.user_prompt}" }
                                                        div { class: "ml-ai-msg-bot",
                                                            div { class: "ml-ai-bot-head",
                                                                span { class: "ml-ai-bot-brand",
                                                                    span { class: "ml-ai-bot-dot",
                                                                        SvgIcon { icon: ClinicalIcon::Sparkles, size: 12 }
                                                                    }
                                                                    span { {crate::i18n::tr(&language(), "CareCore AI")} }
                                                                }
                                                                StatusPill { label: crate::i18n::tr(&language(), spec.as_str()).to_string(), tone: Some(urgency_tone.to_string()) }
                                                            }
                                                            p { class: "ml-ai-bot-body", "{item.ai_response}" }
                                                            div { class: "ml-ai-spec-row",
                                                                button {
                                                                    r#type: "button",
                                                                    class: "ml-button ml-button--primary ml-ai-spec-cta",
                                                                    onclick: move |_| {
                                                                        let sp = Some(spec.clone());
                                                                        let sym = Some(prompt_copy.clone());
                                                                        carecore_open.set(false);
                                                                        request_direct_doctor_call(
                                                                            api.read().as_ref().ok().cloned(), session(), language(),
                                                                            sp, sym,
                                                                            session, selected, consultations, consultation_request_busy,
                                                                            live_call_request_id, live_call_stage, matched_doctor_preview,
                                                                            request_notice, error, consultation_error,
                                                                            patient_wallet, wallet_open, wallet_error, wallet_notice,
                                                                            active_audio_call, audio_call_loading, audio_call_status,
                                                                            audio_call_error, audio_call_muted, audio_call_diag,
                                                                        );
                                                                    },
                                                                    {format!("{} {}", crate::i18n::tr(&language(), "Consult"), crate::i18n::tr(&language(), spec.as_str()))}
                                                                }
                                                                button {
                                                                    r#type: "button",
                                                                    class: "ml-ai-spec-qa",
                                                                    onclick: move |_| {
                                                                        carecore_open.set(false);
                                                                        qa_open.set(true);
                                                                    },
                                                                    {crate::i18n::tr(&language(), "Ask Free Doctor Q&A")}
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
                    } else if qa_open() {
                        section { class: "ml-main is-subtab", key: "{122}",
                            div { style: "display:flex;align-items:center;justify-content:flex-start;gap:10px;",
                                button {
                                    r#type: "button",
                                    class: "ml-auth-back",
                                    aria_label: crate::i18n::tr(&language(), "Back"),
                                    onclick: move |_| qa_open.set(false),
                                    SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                                }
                            }
                            SectionHeading { title: crate::i18n::tr(&language(), "Free Doctor Q&A").to_string(), subtitle: None }
                            div { class: "ml-card ml-list",
                                h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Ask a free question")} }
                                div { class: "ml-form-field",
                                    label { {crate::i18n::tr(&language(), "Health topic / specialty")} }
                                    select {
                                        value: "{qa_ask_specialty}",
                                        oninput: move |e| qa_ask_specialty.set(e.value()),
                                        option { value: "General Medicine", {crate::i18n::tr(&language(), "General Medicine")} }
                                        option { value: "Dermatology", {crate::i18n::tr(&language(), "Dermatology")} }
                                        option { value: "Cardiology", {crate::i18n::tr(&language(), "Cardiology")} }
                                        option { value: "Gastroenterology", {crate::i18n::tr(&language(), "Gastroenterology")} }
                                        option { value: "Pediatrics", {crate::i18n::tr(&language(), "Pediatrics")} }
                                        option { value: "Psychiatry", {crate::i18n::tr(&language(), "Psychiatry")} }
                                    }
                                }
                                textarea {
                                    value: "{qa_ask_text}",
                                    placeholder: {crate::i18n::tr(&language(), "Ask your question clearly (e.g., symptoms, duration, age)…")},
                                    oninput: move |e| qa_ask_text.set(e.value()),
                                }
                                label { class: "ml-consent-row",
                                    input {
                                        r#type: "checkbox",
                                        checked: qa_ask_anonymous(),
                                        onchange: move |e| qa_ask_anonymous.set(e.checked()),
                                    }
                                    span { {crate::i18n::tr(&language(), "Post anonymously (do not display my name)")} }
                                }
                                if let Some(msg) = qa_error() { div { class: "ml-alert ml-alert--error", "{msg}" } }
                                if let Some(msg) = qa_notice() { div { class: "ml-alert ml-alert--success", "{msg}" } }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: qa_busy() || qa_ask_text().trim().len() < 10,
                                    onclick: move |_| {
                                        let Some(dir_client) = doctor_directory_client.read().as_ref().ok().cloned() else { return; };
                                        let current_session = session();
                                        let author = if qa_ask_anonymous() {
                                            "Anonymous Patient".to_string()
                                        } else {
                                            profile().map(|p| p.full_name).unwrap_or_else(|| "Patient".to_string())
                                        };
                                        let spec = qa_ask_specialty();
                                        let text = qa_ask_text();
                                        qa_busy.set(true);
                                        qa_error.set(None);
                                        qa_notice.set(None);
                                        spawn(async move {
                                            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                            match dir_client.submit_community_question(current_session.as_ref(), &doctor_url, &doctor_key, &author, &spec, &text).await {
                                                Ok(created) => {
                                                    let mut rows = qa_questions();
                                                    rows.insert(0, created);
                                                    qa_questions.set(rows);
                                                    qa_ask_text.set(String::new());
                                                    qa_notice.set(Some("Your question is posted. A verified doctor will respond shortly.".to_string()));
                                                }
                                                Err(err) => qa_error.set(Some(err.to_string())),
                                            }
                                            qa_busy.set(false);
                                        });
                                    },
                                    if qa_busy() {
                                        {crate::i18n::tr(&language(), "Submitting…")}
                                    } else {
                                        {crate::i18n::tr(&language(), "Post free question")}
                                    }
                                }
                            }
                            div { class: "ml-segmented",
                                button {
                                    class: if qa_filter() == "all" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                    onclick: move |_| qa_filter.set("all".to_string()),
                                    {crate::i18n::tr(&language(), "All")}
                                }
                                button {
                                    class: if qa_filter() == "answered" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                    onclick: move |_| qa_filter.set("answered".to_string()),
                                    {crate::i18n::tr(&language(), "Answered")}
                                }
                                button {
                                    class: if qa_filter() == "open" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                    onclick: move |_| qa_filter.set("open".to_string()),
                                    {crate::i18n::tr(&language(), "Open")}
                                }
                            }
                            {
                                let all_items = if qa_questions().is_empty() { default_curated_qa_items() } else { qa_questions() };
                                let f = qa_filter();
                                let filtered_qa: Vec<CommunityQaQuestion> = all_items.into_iter().filter(|q| match f.as_str() {
                                    "answered" => q.status == "answered" || !q.answers.is_empty(),
                                    "open" => q.status != "answered" && q.answers.is_empty(),
                                    _ => true,
                                }).collect();
                                rsx! {
                                    for item in filtered_qa {
                                        div { key: "{item.id}", class: "ml-card ml-list",
                                            div { class: "ml-qa-card-top",
                                                span { class: "ml-small ml-muted", {format!("{} · {}", item.author_label, crate::i18n::tr(&language(), item.specialty.as_str()))} }
                                                StatusPill {
                                                    label: crate::i18n::tr(&language(), if !item.answers.is_empty() || item.status == "answered" { "Answered" } else { "Open" }).to_string(),
                                                    tone: Some(if !item.answers.is_empty() || item.status == "answered" { "success" } else { "warning" }.to_string()),
                                                }
                                            }
                                            h3 { class: "ml-section-title", "{item.question}" }
                                            if let Some(ans) = item.answers.first() {
                                                div { class: "ml-info-card", style: "background:var(--color-background-muted);padding:12px;border-radius:14px;",
                                                    strong { class: "ml-small", style: "color:var(--color-clinical-indigo);", "Dr. {ans.doctor_name} · {ans.doctor_specialty}" }
                                                    p { class: "ml-small", style: "margin:6px 0 0;line-height:1.5;", "{ans.answer}" }
                                                }
                                            } else {
                                                p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Awaiting answer from a verified doctor.")} }
                                            }
                                            div { class: "ml-qa-foot",
                                                span { {format!("{} {}", item.views_count, crate::i18n::tr(&language(), "views"))} }
                                                button {
                                                    class: "ml-section-link",
                                                    onclick: move |_| {
                                                        let spec = Some(item.specialty.clone());
                                                        let q_copy = Some(item.question.clone());
                                                        qa_open.set(false);
                                                        request_direct_doctor_call(
                                                            api.read().as_ref().ok().cloned(), session(), language(),
                                                            spec, q_copy,
                                                            session, selected, consultations, consultation_request_busy,
                                                            live_call_request_id, live_call_stage, matched_doctor_preview,
                                                            request_notice, error, consultation_error,
                                                            patient_wallet, wallet_open, wallet_error, wallet_notice,
                                                            active_audio_call, audio_call_loading, audio_call_status,
                                                            audio_call_error, audio_call_muted, audio_call_diag,
                                                        );
                                                    },
                                                    {format!("{} {} →", crate::i18n::tr(&language(), "Consult"), crate::i18n::tr(&language(), item.specialty.as_str()))}
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else if walk_open() {
                        {
                            let today_iso = ist_date_iso_days_ago(0);
                            let dev_snap = walk_device();
                            let w_sum = walk_summary();
                            let logs = w_sum.as_ref().map(|s| s.daily_logs.clone()).unwrap_or_default();
                            let server_today_steps = logs.iter()
                                .find(|l| l.activity_date == today_iso)
                                .map(|l| l.steps)
                                .unwrap_or(0);
                            let display_today_steps = server_today_steps.max(dev_snap.today_steps);
                            let unsynced_steps = (dev_snap.today_steps - server_today_steps).max(0);
                            let daily_goal = w_sum.as_ref().map(|s| s.daily_step_goal).filter(|g| *g >= 1000).unwrap_or(6000);
                            let today_coins = logs.iter().find(|l| l.activity_date == today_iso).map(|l| l.coins_awarded).unwrap_or(0);
                            let coin_balance = w_sum.as_ref().map(|s| s.coin_balance).unwrap_or(0);
                            let lifetime_coins = w_sum.as_ref().map(|s| s.lifetime_coins_earned).unwrap_or(0);
                            let lifetime_steps = w_sum.as_ref().map(|s| s.lifetime_steps).unwrap_or(0) + unsynced_steps;
                            let paise_per_coin = w_sum.as_ref().map(|s| s.paise_per_coin).unwrap_or(0).max(0);
                            let rupees_str = format!("₹{:.2}", (coin_balance.saturating_mul(paise_per_coin) as f64) / 100.0);
                            let lifetime_rupees_str = format!("₹{:.2}", (lifetime_coins.saturating_mul(paise_per_coin) as f64) / 100.0);
                            let today_km = (display_today_steps as f64) * 0.00076;
                            let today_kcal = (display_today_steps as f64 * 0.04).round() as i64;
                            let progress_pct = ((display_today_steps as f64) / (daily_goal.max(1) as f64)).clamp(0.0, 1.0);
                            let goal_pct_int = (progress_pct * 100.0).round() as i64;
                            let dash_offset = format!("{:.2}", 289.03 * (1.0 - progress_pct));
                            let milestone_steps = display_today_steps % 1000;
                            let milestone_pct = ((milestone_steps as f64 / 1000.0) * 100.0).clamp(0.0, 100.0);
                            let next_thousand_left = 1000 - milestone_steps;

                            // Active streak (days with >= 500 steps counting backwards from today or yesterday)
                            let mut streak_days = 0i64;
                            for offset in 0..30i64 {
                                let d_iso = ist_date_iso_days_ago(offset);
                                let d_steps = if offset == 0 {
                                    display_today_steps
                                } else {
                                    logs.iter().find(|l| l.activity_date == d_iso).map(|l| l.steps).unwrap_or(0)
                                };
                                if d_steps >= 500 {
                                    streak_days += 1;
                                } else if offset > 0 {
                                    break;
                                }
                            }

                            let chart_span = walk_chart_days();
                            let chart_series: Vec<(String, String, i64, i64, f64, i64)> = (0..chart_span)
                                .rev()
                                .map(|days_ago| {
                                    let iso = ist_date_iso_days_ago(days_ago as i64);
                                    let found = logs.iter().find(|l| l.activity_date == iso);
                                    let steps = if days_ago == 0 {
                                        display_today_steps
                                    } else {
                                        found.map(|l| l.steps).unwrap_or(0)
                                    };
                                    // Coin totals are read from the server ledger only.
                                    // Device steps are display/sync data and must not imply minted rewards.
                                    let coins = found.map(|l| l.coins_awarded).unwrap_or(0);
                                    let km = found
                                        .map(|l| l.distance_meters as f64 / 1000.0)
                                        .unwrap_or_else(|| steps as f64 * 0.00076);
                                    let kcal = found
                                        .map(|l| l.calories)
                                        .unwrap_or_else(|| (steps as f64 * 0.04).round() as i64);
                                    let label = if days_ago == 0 {
                                        "Today".to_string()
                                    } else {
                                        short_date_label(&iso)
                                    };
                                    (iso, label, steps, coins, km, kcal)
                                })
                                .collect();
                            let span_total_steps: i64 = chart_series.iter().map(|(_, _, s, _, _, _)| *s).sum();
                            let max_chart_steps = chart_series
                                .iter()
                                .map(|(_, _, s, _, _, _)| *s)
                                .max()
                                .unwrap_or(daily_goal)
                                .max(daily_goal)
                                .max(1000);
                            let active_date_iso = walk_selected_date().unwrap_or_else(|| today_iso.clone());
                            let selected_day = chart_series
                                .iter()
                                .find(|(iso, _, _, _, _, _)| *iso == active_date_iso)
                                .cloned()
                                .unwrap_or_else(|| (
                                    today_iso.clone(),
                                    "Today".to_string(),
                                    display_today_steps,
                                    today_coins,
                                    today_km,
                                    today_kcal,
                                ));

                            // Build high-precision SVG coordinates across the active timeframe
                            let n_pts = chart_series.len().max(1);
                            let bar_half_w = if n_pts <= 7 { 5.5 } else if n_pts <= 14 { 3.2 } else { 1.9 };
                            let points: Vec<(String, String, i64, i64, f64, f64, bool)> = chart_series
                                .iter()
                                .enumerate()
                                .map(|(idx, (iso, lbl, steps, coins, _, _))| {
                                    let x = if n_pts <= 1 {
                                        160.0
                                    } else {
                                        20.0 + (idx as f64) * 280.0 / ((n_pts - 1) as f64)
                                    };
                                    let ratio = (*steps as f64 / max_chart_steps as f64).clamp(0.0, 1.0);
                                    let y = 128.0 - (ratio * 106.0);
                                    let show_lbl = n_pts <= 7
                                        || idx == n_pts - 1
                                        || idx == 0
                                        || (n_pts <= 14 && idx % 3 == 0)
                                        || (n_pts > 14 && idx % 7 == 0);
                                    (iso.clone(), lbl.clone(), *steps, *coins, x, y, show_lbl)
                                })
                                .collect();
                            let line_path = {
                                let mut d = String::new();
                                for (i, (_, _, _, _, x, y, _)) in points.iter().enumerate() {
                                    if i == 0 {
                                        d.push_str(&format!("M {x:.1} {y:.1}"));
                                    } else {
                                        let (_, _, _, _, px, py, _) = points[i - 1];
                                        let cx = (px + x) / 2.0;
                                        d.push_str(&format!(" C {cx:.1} {py:.1}, {cx:.1} {y:.1}, {x:.1} {y:.1}"));
                                    }
                                }
                                d
                            };
                            let area_path = if let (Some(first), Some(last)) = (points.first(), points.last()) {
                                format!("{line_path} L {:.1} 128.0 L {:.1} 128.0 Z", last.4, first.4)
                            } else {
                                String::new()
                            };
                            let goal_ratio = (daily_goal as f64 / max_chart_steps as f64).clamp(0.0, 1.0);
                            let y_goal = 128.0 - (goal_ratio * 106.0);
                            let goal_k_label = format!("{:.1}{}", daily_goal as f64 / 1000.0, crate::i18n::tr(&language(), "k goal"));

                            let walk_txs = w_sum.as_ref().map(|s| s.transactions.clone()).unwrap_or_default();
                            let walk_withdraws = w_sum.as_ref().map(|s| s.withdrawals.clone()).unwrap_or_default();
                            let redeem_preview_coins = walk_coins_input().trim().parse::<i64>().unwrap_or(0).max(0);
                            let redeem_preview_rupees = format!("₹{:.2}", (redeem_preview_coins.saturating_mul(paise_per_coin) as f64) / 100.0);
                            let hero_dash_offset = format!("{:.2}", 326.73 * (1.0 - progress_pct));
                            let week_rings: Vec<(String, String, String, bool)> = (0..7)
                                .rev()
                                .map(|days_ago| {
                                    let iso = ist_date_iso_days_ago(days_ago as i64);
                                    let steps = if days_ago == 0 {
                                        display_today_steps
                                    } else {
                                        logs.iter().find(|l| l.activity_date == iso).map(|l| l.steps).unwrap_or(0)
                                    };
                                    let ratio = (steps as f64 / daily_goal.max(1) as f64).clamp(0.0, 1.0);
                                    let ring_offset = format!("{:.2}", 69.12 * (1.0 - ratio));
                                    let short_day = if days_ago == 0 {
                                        "Today".to_string()
                                    } else {
                                        short_date_label(&iso).split_whitespace().next().unwrap_or("").to_string()
                                    };
                                    (iso, short_day, ring_offset, steps >= daily_goal)
                                })
                                .collect();
                            let sensor_granted = dev_snap.permission == medlive_location::PermissionState::Granted || !cfg!(target_os = "android");

                            rsx! {
                                section { class: "ml-main is-subtab", key: "{123}",
                                    // Clean Top Header & Auto-Sync Status Pill
                                    div { class: "ml-walk-header",
                                        div { class: "ml-walk-header-left",
                                            button {
                                                r#type: "button",
                                                class: "ml-auth-back",
                                                aria_label: crate::i18n::tr(&language(), "Back"),
                                                onclick: move |_| walk_open.set(false),
                                                SvgIcon { icon: ClinicalIcon::Back, size: 18 }
                                            }
                                            div { class: "ml-walk-header-copy",
                                                h1 { class: "ml-walk-header-title", {crate::i18n::tr(&language(), "Walk & Earn")} }
                                                span { class: "ml-walk-header-sub",
                                                    {format!("{lifetime_steps} {} · {streak_days}d streak", crate::i18n::tr(&language(), "all-time"))}
                                                }
                                            }
                                        }
                                        span {
                                            class: if sensor_granted { "ml-walk-sensor-pill" } else { "ml-walk-sensor-pill is-pending" },
                                            span { class: "ml-walk-sensor-dot" }
                                            if walk_auto_syncing() || walk_busy() {
                                                {crate::i18n::tr(&language(), "Syncing…")}
                                            } else if sensor_granted {
                                                {crate::i18n::tr(&language(), "Auto-sync")}
                                            } else {
                                                {crate::i18n::tr(&language(), "Sync paused")}
                                            }
                                        }
                                    }

                                    // 7-Day Weekly Mini Activity Rings Strip (Apple Fitness Mobbin pattern)
                                    div { class: "ml-walk-week-strip",
                                        for (w_iso, w_lbl, w_offset, w_goal_hit) in week_rings.iter() {
                                            {
                                                let clicked_iso = w_iso.clone();
                                                let is_sel = *w_iso == selected_day.0;
                                                rsx! {
                                                    button {
                                                        key: "wk-{w_iso}",
                                                        r#type: "button",
                                                        class: if is_sel { "ml-walk-week-day is-active" } else { "ml-walk-week-day" },
                                                        onclick: move |_| walk_selected_date.set(Some(clicked_iso.clone())),
                                                        span { class: "ml-walk-week-label", "{w_lbl}" }
                                                        svg {
                                                            class: "ml-walk-mini-ring",
                                                            view_box: "0 0 28 28",
                                                            "aria-hidden": "true",
                                                            circle {
                                                                cx: "14", cy: "14", r: "11",
                                                                fill: "none",
                                                                stroke: "rgba(148, 163, 184, 0.25)",
                                                                stroke_width: "3.2",
                                                            }
                                                            circle {
                                                                cx: "14", cy: "14", r: "11",
                                                                fill: "none",
                                                                stroke: if *w_goal_hit { "#10B981" } else { "#1976D2" },
                                                                stroke_width: "3.2",
                                                                stroke_linecap: "round",
                                                                stroke_dasharray: "69.12",
                                                                stroke_dashoffset: "{w_offset}",
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // Centerpiece Radial Ring Summary Card
                                    div { class: "ml-walk-summary-card",
                                        div { class: "ml-walk-ring-hero",
                                            div { class: "ml-walk-ring-stage",
                                                svg {
                                                    style: "width:128px;height:128px;transform:rotate(-90deg);",
                                                    view_box: "0 0 128 128",
                                                    "aria-hidden": "true",
                                                    defs {
                                                        linearGradient { id: "ml-walk-ring-grad", x1: "0%", y1: "0%", x2: "100%", y2: "100%",
                                                            stop { offset: "0%", stop_color: "#23338E" }
                                                            stop { offset: "55%", stop_color: "#1976D2" }
                                                            stop { offset: "100%", stop_color: "#14BEF0" }
                                                        }
                                                    }
                                                    circle {
                                                        cx: "64", cy: "64", r: "52",
                                                        fill: "none",
                                                        stroke: "rgba(148, 163, 184, 0.22)",
                                                        stroke_width: "10",
                                                    }
                                                    circle {
                                                        cx: "64", cy: "64", r: "52",
                                                        fill: "none",
                                                        stroke: "url(#ml-walk-ring-grad)",
                                                        stroke_width: "10",
                                                        stroke_linecap: "round",
                                                        stroke_dasharray: "326.73",
                                                        stroke_dashoffset: "{hero_dash_offset}",
                                                    }
                                                }
                                                div { class: "ml-walk-ring-center",
                                                    span { class: "ml-walk-ring-val", "{goal_pct_int}%" }
                                                    span { class: "ml-walk-ring-cap", {crate::i18n::tr(&language(), "Goal")} }
                                                }
                                            }
                                            div { class: "ml-walk-ring-summary",
                                                span { class: "ml-walk-eyebrow-pill", {crate::i18n::tr(&language(), "Today's steps")} }
                                                h2 { class: "ml-walk-steps-big", "{display_today_steps}" }
                                                span { class: "ml-walk-goal-sub", {format!("of {} daily goal", daily_goal)} }
                                                div { class: "ml-walk-milestone-wrap",
                                                    div { style: "display:flex;align-items:center;justify-content:space-between;gap:6px;",
                                                        span { class: "ml-walk-coin-sub", "{milestone_steps} / 1,000" }
                                                        span { style: "font-size:11px;font-weight:800;color:#1976D2;", "+20c in {next_thousand_left}" }
                                                    }
                                                    div { class: "ml-walk-milestone-track",
                                                        div {
                                                            class: "ml-walk-milestone-fill",
                                                            style: "width:{milestone_pct:.0}%;",
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // 2-Column Bento Summary Tiles (Apple Fitness Summary aesthetic)
                                    div { class: "ml-walk-bento-grid",
                                        div { class: "ml-walk-bento-tile",
                                            div { class: "ml-walk-bento-top",
                                                span { class: "ml-walk-bento-label", {crate::i18n::tr(&language(), "Coin Wallet")} }
                                                svg {
                                                    width: "22", height: "22", view_box: "0 0 28 28",
                                                    "aria-hidden": "true",
                                                    defs {
                                                        linearGradient { id: "ml-coin-gold", x1: "0", y1: "0", x2: "1", y2: "1",
                                                            stop { offset: "0%", stop_color: "#FBBF24" }
                                                            stop { offset: "100%", stop_color: "#D97706" }
                                                        }
                                                    }
                                                    circle { cx: "14", cy: "14", r: "13", fill: "url(#ml-coin-gold)" }
                                                    circle { cx: "14", cy: "14", r: "9.5", fill: "none", stroke: "rgba(255,255,255,0.45)", stroke_width: "1.2" }
                                                    path { d: "M14 8.5v11M10.5 12h7M10.5 16h7", stroke: "#FFFBEB", stroke_width: "1.7", stroke_linecap: "round" }
                                                }
                                            }
                                            strong { class: "ml-walk-bento-val", "{coin_balance}" }
                                            span { class: "ml-walk-bento-meta is-accent",
                                                {format!("{rupees_str} · +{today_coins}c {}", crate::i18n::tr(&language(), "Today"))}
                                            }
                                        }
                                        div { class: "ml-walk-bento-tile",
                                            div { class: "ml-walk-bento-top",
                                                span { class: "ml-walk-bento-label", {crate::i18n::tr(&language(), "Distance & Burn")} }
                                                SvgIcon { icon: ClinicalIcon::Footprints, size: 17 }
                                            }
                                            strong { class: "ml-walk-bento-val", "{today_km:.2} km" }
                                            span { class: "ml-walk-bento-meta",
                                                {format!("{today_kcal} kcal · {streak_days}d {}", crate::i18n::tr(&language(), "Streak"))}
                                            }
                                        }
                                    }

                                    if let Some(msg) = walk_error() {
                                        div { class: "ml-alert ml-alert--error", role: "alert", "{msg}" }
                                    }
                                    if let Some(msg) = walk_notice() {
                                        div { class: "ml-alert ml-alert--success", role: "status", "{msg}" }
                                    }

                                    // Show step sensor prompt only when permission is required on Android
                                    if dev_snap.permission != medlive_location::PermissionState::Granted && cfg!(target_os = "android") {
                                        div { class: "ml-card ml-list",
                                            div { style: "display:flex;align-items:center;justify-content:space-between;gap:10px;",
                                                div { style: "display:grid;gap:2px;",
                                                    strong { class: "ml-small", {crate::i18n::tr(&language(), "Physical Activity permission needed")} }
                                                    span { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Allow step access so MedLive can count daily walking automatically.")} }
                                                }
                                                button {
                                                    class: "ml-button ml-button--primary",
                                                    style: "width:auto;min-width:118px;padding:0 12px;",
                                                    disabled: walk_busy(),
                                                    onclick: move |_| {
                                                        walk_error.set(None);
                                                        walk_notice.set(None);
                                                        let client = api.read().as_ref().ok().cloned();
                                                        let mut sess_sig = session;
                                                        let mut w_sum_sig = walk_summary;
                                                        let mut w_sync_sig = walk_auto_syncing;
                                                        let mut w_last_sig = walk_last_synced_steps;
                                                        let mut w_generation_sig = walk_sync_generation;
                                                        let mut w_notice_sig = walk_notice;
                                                        spawn(async move {
                                                            match medlive_location::request_activity_permission_async().await {
                                                                Ok(snap) => {
                                                                    walk_device.set(snap.clone());
                                                                    if snap.permission == medlive_location::PermissionState::Granted {
                                                                        if let Ok(read) = medlive_location::read_device_today_steps_async().await {
                                                                            let steps = read.today_steps;
                                                                            walk_device.set(read);
                                                                            if let Some(client) = client {
                                                                                auto_sync_walk_steps_if_needed(
                                                                                    &client,
                                                                                    &mut sess_sig,
                                                                                    &mut w_sum_sig,
                                                                                    &mut w_sync_sig,
                                                                                    &mut w_last_sig,
                                                                                    &mut w_generation_sig,
                                                                                    &mut w_notice_sig,
                                                                                    true,
                                                                                    steps,
                                                                                )
                                                                                .await;
                                                                            }
                                                                        }
                                                                        walk_notice.set(Some("Auto-sync enabled! Steps & coins update automatically.".to_string()));
                                                                    } else {
                                                                        walk_notice.set(Some("Allow the Android Physical Activity prompt — auto-sync will start immediately.".to_string()));
                                                                    }
                                                                }
                                                                Err(err) => walk_error.set(Some(err.to_string())),
                                                            }
                                                        });
                                                    },
                                                    {crate::i18n::tr(&language(), "Grant Access")}
                                                }
                                            }
                                        }
                                    }

                                    // High-Precision Interactive SVG Activity Graph + Daily Progress Strip
                                    div { class: "ml-card ml-walk-chart-card",
                                        div { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                                            div { style: "display:grid;gap:2px;",
                                                h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Activity Trends")} }
                                                span { class: "ml-small ml-muted", {format!("{span_total_steps} {} · {chart_span}D", crate::i18n::tr(&language(), "steps"))} }
                                            }
                                            div { class: "ml-seg-control", role: "tablist", aria_label: {crate::i18n::tr(&language(), "Activity timeframe")},
                                                for span_days in [7usize, 14usize, 30usize] {
                                                    {
                                                        let active = chart_span == span_days;
                                                        rsx! {
                                                            button {
                                                                key: "{span_days}",
                                                                r#type: "button",
                                                                role: "tab",
                                                                aria_selected: active,
                                                                class: if active { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                                                onclick: move |_| walk_chart_days.set(span_days),
                                                                "{span_days}D"
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        div { class: "ml-walk-tooltip",
                                            div { style: "display:grid;gap:2px;",
                                                span { class: "ml-small ml-muted", "{selected_day.1} · {selected_day.0}" }
                                                strong { class: "ml-walk-tooltip-val",
                                                    "{selected_day.2} steps · {selected_day.4:.2} km · {selected_day.5} kcal"
                                                }
                                            }
                                            span { class: "ml-wallet-tx-credit", "+{selected_day.3} coins" }
                                        }
                                        svg {
                                            class: "ml-walk-svg-chart",
                                            view_box: "0 0 320 156",
                                            defs {
                                                linearGradient { id: "ml-walk-area-grad", x1: "0", y1: "0", x2: "0", y2: "1",
                                                    stop { offset: "0%", stop_color: "#0AA6D8", stop_opacity: "0.32" }
                                                    stop { offset: "100%", stop_color: "#101E5A", stop_opacity: "0.0" }
                                                }
                                            }
                                            line { x1: "14", y1: "22", x2: "306", y2: "22", stroke: "#EEF2F6", stroke_width: "1" }
                                            line { x1: "14", y1: "75", x2: "306", y2: "75", stroke: "#EEF2F6", stroke_width: "1" }
                                            line { x1: "14", y1: "128", x2: "306", y2: "128", stroke: "#E2E8F0", stroke_width: "1.2" }
                                            line {
                                                x1: "14", y1: "{y_goal:.1}", x2: "306", y2: "{y_goal:.1}",
                                                stroke: "#94A3B8", stroke_width: "1", stroke_dasharray: "4 4",
                                            }
                                            text {
                                                x: "304", y: "{y_goal - 4.0:.1}",
                                                text_anchor: "end",
                                                font_size: "9",
                                                font_weight: "700",
                                                fill: "#64748B",
                                                "{goal_k_label}"
                                            }
                                            if !area_path.is_empty() {
                                                path { d: "{area_path}", fill: "url(#ml-walk-area-grad)" }
                                            }
                                            for (iso, _lbl, _steps, _coins, x, y, _show) in points.iter() {
                                                {
                                                    let bar_h = (128.0 - y).max(2.0);
                                                    let bx = x - bar_half_w;
                                                    let is_sel = *iso == selected_day.0;
                                                    rsx! {
                                                        rect {
                                                            key: "bar-{iso}",
                                                            x: "{bx:.1}",
                                                            y: "{y:.1}",
                                                            width: "{bar_half_w * 2.0:.1}",
                                                            height: "{bar_h:.1}",
                                                            rx: "{bar_half_w:.1}",
                                                            fill: if is_sel { "rgba(10, 166, 216, 0.30)" } else { "rgba(16, 30, 90, 0.08)" },
                                                        }
                                                    }
                                                }
                                            }
                                            if !line_path.is_empty() {
                                                path {
                                                    d: "{line_path}",
                                                    fill: "none",
                                                    stroke: "#101E5A",
                                                    stroke_width: "2.4",
                                                    stroke_linecap: "round",
                                                    stroke_linejoin: "round",
                                                }
                                            }
                                            for (iso, lbl, _steps, _coins, x, y, show_lbl) in points.iter() {
                                                {
                                                    let is_sel = *iso == selected_day.0;
                                                    let clicked_iso = iso.clone();
                                                    let short_tick = lbl.strip_suffix(" ").unwrap_or(lbl).to_string();
                                                    rsx! {
                                                        g {
                                                            key: "pt-{iso}",
                                                            style: "cursor:pointer;",
                                                            onclick: move |_| walk_selected_date.set(Some(clicked_iso.clone())),
                                                            if is_sel {
                                                                line {
                                                                    x1: "{x:.1}", y1: "{y:.1}", x2: "{x:.1}", y2: "128",
                                                                    stroke: "#0AA6D8", stroke_width: "1.4", stroke_dasharray: "3 3",
                                                                }
                                                                circle { cx: "{x:.1}", cy: "{y:.1}", r: "9", fill: "rgba(10,166,216,0.22)" }
                                                            }
                                                            circle {
                                                                cx: "{x:.1}", cy: "{y:.1}",
                                                                r: if is_sel { "4.6" } else if n_pts <= 14 { "3.2" } else { "2.2" },
                                                                fill: if is_sel { "#0AA6D8" } else { "#FFFFFF" },
                                                                stroke: "#101E5A",
                                                                stroke_width: if is_sel { "2.2" } else { "1.8" },
                                                            }
                                                            circle { cx: "{x:.1}", cy: "{y:.1}", r: "13", fill: "transparent" }
                                                            if *show_lbl {
                                                                text {
                                                                    x: "{x:.1}", y: "147",
                                                                    text_anchor: "middle",
                                                                    font_size: "9.5",
                                                                    font_weight: if is_sel { "800" } else { "600" },
                                                                    fill: if is_sel { "#101E5A" } else { "#64748B" },
                                                                    "{short_tick}"
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        div { class: "ml-walk-date-strip",
                                            for (iso, lbl, steps, coins, _km, _kcal) in chart_series.iter().rev() {
                                                {
                                                    let is_sel = *iso == selected_day.0;
                                                    let clicked_iso = iso.clone();
                                                    let day_fill_pct = ((*steps as f64 / daily_goal.max(1) as f64) * 100.0).clamp(0.0, 100.0);
                                                    rsx! {
                                                        button {
                                                            key: "pill-{iso}",
                                                            r#type: "button",
                                                            class: if is_sel { "ml-walk-date-pill is-active" } else { "ml-walk-date-pill" },
                                                            onclick: move |_| walk_selected_date.set(Some(clicked_iso.clone())),
                                                            strong { "{lbl}" }
                                                            span { "{steps} · +{coins}c" }
                                                            div { class: "ml-walk-day-bar",
                                                                span { style: "width:{day_fill_pct:.0}%;" }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }

                                    // Fintech Redeem & Payout Card
                                    div { class: "ml-card ml-list",
                                        div { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;",
                                            div { style: "display:flex;align-items:center;gap:8px;",
                                                SvgIcon { icon: ClinicalIcon::Award, size: 18 }
                                                h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Redeem & Payout")} }
                                            }
                                            span { class: "ml-small ml-muted", {format!("{} {lifetime_coins}c ({lifetime_rupees_str})", crate::i18n::tr(&language(), "Earned"))} }
                                        }
                                        div { class: "ml-seg-control is-full",
                                            for (ch_id, ch_label) in [("wallet", "MedLive Wallet"), ("upi", "UPI Payout"), ("bank", "Bank Transfer")] {
                                                {
                                                    let active = walk_withdraw_tab() == ch_id;
                                                    let id_str = ch_id.to_string();
                                                    let ch_text = crate::i18n::tr(&language(), ch_label);
                                                    rsx! {
                                                        button {
                                                            key: "{ch_id}",
                                                            r#type: "button",
                                                            class: if active { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                                            onclick: move |_| walk_withdraw_tab.set(id_str.clone()),
                                                            "{ch_text}"
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        div { class: "ml-wallet-presets",
                                            for (preset, rs_lbl) in [("50", "₹5"), ("100", "₹10"), ("200", "₹20"), ("500", "₹50")] {
                                                {
                                                    let active = walk_coins_input().trim() == preset;
                                                    let p_str = preset.to_string();
                                                    rsx! {
                                                        button {
                                                            key: "wc-{preset}",
                                                            class: if active { "ml-wallet-preset-chip is-active" } else { "ml-wallet-preset-chip" },
                                                            onclick: move |_| walk_coins_input.set(p_str.clone()),
                                                            "{preset}c · {rs_lbl}"
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        label { {format!("{} ({redeem_preview_rupees} · {})", crate::i18n::tr(&language(), "Coins to redeem"), crate::i18n::tr(&language(), "10 coins = ₹1"))} }
                                        input {
                                            r#type: "number",
                                            min: "50",
                                            max: "100000",
                                            value: "{walk_coins_input}",
                                            placeholder: {crate::i18n::tr(&language(), "Enter coins e.g. 100")},
                                            oninput: move |e| walk_coins_input.set(e.value()),
                                        }
                                        if walk_withdraw_tab() != "wallet" {
                                            label {
                                                if walk_withdraw_tab() == "upi" {
                                                    {crate::i18n::tr(&language(), "UPI ID")}
                                                } else {
                                                    {crate::i18n::tr(&language(), "Bank Account & IFSC")}
                                                }
                                            }
                                            input {
                                                value: "{walk_withdraw_dest}",
                                                placeholder: if walk_withdraw_tab() == "upi" { "yourname@upi" } else { "A/C ending 1234 · SBIN0001234" },
                                                oninput: move |e| walk_withdraw_dest.set(e.value()),
                                            }
                                        }
                                        button {
                                            class: "ml-button ml-button--primary ml-button--block",
                                            disabled: walk_busy(),
                                            onclick: move |_| {
                                                let coins = walk_coins_input().trim().parse::<i64>().unwrap_or(0);
                                                let tab = walk_withdraw_tab();
                                                let dest = walk_withdraw_dest().trim().to_string();
                                                let client = api.read().as_ref().ok().cloned();
                                                let active_session = session();
                                                walk_busy.set(true);
                                                walk_error.set(None);
                                                walk_notice.set(None);
                                                spawn(async move {
                                                    if let (Some(client), Some(active_session)) = (client, active_session) {
                                                        let (doctor_url, doctor_key) = doctor_endpoint_config();
                                                        if tab == "wallet" {
                                                            match client.redeem_walk_coins_to_wallet(&active_session, &doctor_url, &doctor_key, coins).await {
                                                                Ok((updated_session, updated)) => {
                                                                    session.set(Some(updated_session));
                                                                    if let Some(updated_wallet) = updated.wallet.clone() {
                                                                        patient_wallet.set(Some(updated_wallet));
                                                                    }
                                                                    let rs = format!("₹{:.2}", (updated.credited_paise.max(0) as f64) / 100.0);
                                                                    let already_completed = updated.redemption_already_completed;
                                                                    walk_summary.set(Some(updated));
                                                                    if already_completed {
                                                                        walk_notice.set(Some(format!("Your previous {coins}-coin transfer was already completed. No additional coins were deducted.")));
                                                                    } else {
                                                                        walk_notice.set(Some(format!("Transferred {coins} coins ({rs}) to your MedLive Wallet!")));
                                                                    }
                                                                }
                                                                Err(err) => walk_error.set(Some(err.to_string())),
                                                            }
                                                        } else {
                                                            match client.request_walk_withdrawal(&active_session, coins, &tab, &dest).await {
                                                                Ok((updated_session, updated)) => {
                                                                    session.set(Some(updated_session));
                                                                    walk_summary.set(Some(updated));
                                                                    walk_withdraw_dest.set(String::new());
                                                                    let paise_per_coin = walk_summary.peek().as_ref().map(|summary| summary.paise_per_coin).unwrap_or(0).max(0);
                                                                    let rs = format!("₹{:.2}", (coins.saturating_mul(paise_per_coin) as f64) / 100.0);
                                                                    walk_notice.set(Some(format!("Withdrawal request for {rs} ({coins} coins) submitted.")));
                                                                    let _ = medlive_location::show_local_notification_async(
                                                                        "walk_reward",
                                                                        "Walk & Earn Payout Requested",
                                                                        &format!("Your request for {rs} ({coins} coins) has been submitted for settlement."),
                                                                        "walk_earn",
                                                                    ).await;
                                                                }
                                                                Err(err) => walk_error.set(Some(err.to_string())),
                                                            }
                                                        }
                                                    }
                                                    walk_busy.set(false);
                                                });
                                            },
                                            if walk_withdraw_tab() == "wallet" {
                                                {format!("{} {redeem_preview_rupees} {} ({}: 50c)", crate::i18n::tr(&language(), "Redeem"), crate::i18n::tr(&language(), "to MedLive Wallet"), crate::i18n::tr(&language(), "Min"))}
                                            } else {
                                                {format!("{} {redeem_preview_rupees} {} ({}: 200c)", crate::i18n::tr(&language(), "Request"), crate::i18n::tr(&language(), "Payout"), crate::i18n::tr(&language(), "Min"))}
                                            }
                                        }
                                    }

                                    // Unified Segmented History & Ledger Card
                                    div { class: "ml-card ml-list",
                                        div { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;",
                                            h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Activity & Rewards")} }
                                            div { class: "ml-seg-control", role: "tablist",
                                                button {
                                                    r#type: "button",
                                                    role: "tab",
                                                    aria_selected: walk_history_tab() == "calendar",
                                                    class: if walk_history_tab() == "calendar" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                                    onclick: move |_| walk_history_tab.set("calendar".to_string()),
                                                    {crate::i18n::tr(&language(), "Walking History")}
                                                }
                                                button {
                                                    r#type: "button",
                                                    role: "tab",
                                                    aria_selected: walk_history_tab() == "ledger",
                                                    class: if walk_history_tab() == "ledger" { "ml-seg-btn is-active" } else { "ml-seg-btn" },
                                                    onclick: move |_| walk_history_tab.set("ledger".to_string()),
                                                    {crate::i18n::tr(&language(), "Rewards & Payouts")}
                                                }
                                            }
                                        }
                                        if walk_history_tab() == "calendar" {
                                            if logs.is_empty() {
                                                p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Sync your daily steps above to build your verified walking calendar.")} }
                                            } else {
                                                div { class: "ml-walk-ledger-list",
                                                    for day in logs.iter().take(15) {
                                                        div { key: "wlog-{day.activity_date}", class: "ml-walk-ledger-row",
                                                            div { style: "display:grid;gap:2px;min-width:0;",
                                                                strong { class: "ml-small", {format!("{} · {} {}", short_date_label(&day.activity_date), day.steps, crate::i18n::tr(&language(), "steps"))} }
                                                                span { class: "ml-small ml-muted",
                                                                    "{(day.distance_meters as f64) / 1000.0:.2} km · {day.calories} kcal"
                                                                }
                                                            }
                                                            span { class: "ml-wallet-tx-credit", {format!("+{}c", day.coins_awarded)} }
                                                        }
                                                    }
                                                }
                                            }
                                        } else if walk_withdraws.is_empty() && walk_txs.is_empty() {
                                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Your earned coins, wallet transfers and payouts will appear here.")} }
                                        } else {
                                            div { class: "ml-walk-ledger-list",
                                                for w in walk_withdraws.iter().take(10) {
                                                    div { key: "wwd-{w.id}", class: "ml-walk-ledger-row",
                                                        div { style: "display:grid;gap:2px;min-width:0;",
                                                            strong { class: "ml-small", "{w.destination_label} · ₹{w.amount_paise / 100}.{w.amount_paise % 100:02}" }
                                                            span { class: "ml-small ml-muted",
                                                                {format!("{} {} · {}", w.coins_spent, crate::i18n::tr(&language(), "coins"), medlive_design_system::format_short_datetime(w.created_at.as_deref().unwrap_or("")))}
                                                            }
                                                        }
                                                        StatusPill {
                                                            label: match w.status.as_str() {
                                                                "completed" | "paid" => crate::i18n::tr(&language(), "Completed").to_string(),
                                                                "pending_review" => crate::i18n::tr(&language(), "Processing").to_string(),
                                                                _ => w.status.clone(),
                                                            },
                                                            tone: Some(if w.status == "completed" || w.status == "paid" { "success".to_string() } else { "info".to_string() }),
                                                        }
                                                    }
                                                }
                                                for tx in walk_txs.iter().take(12) {
                                                    div { key: "wtx-{tx.id}", class: "ml-walk-ledger-row",
                                                        div { style: "display:grid;gap:2px;min-width:0;",
                                                            strong { class: "ml-small", {tx.description.as_deref().unwrap_or_else(|| crate::i18n::tr(&language(), "Walk&Earn activity"))} }
                                                            span { class: "ml-small ml-muted",
                                                                {format!("{} · {}: {} {}", medlive_design_system::format_short_datetime(tx.created_at.as_deref().unwrap_or("")), crate::i18n::tr(&language(), "Bal"), tx.coins_after, crate::i18n::tr(&language(), "coins"))}
                                                            }
                                                        }
                                                        span {
                                                            class: if tx.coins_delta >= 0 { "ml-wallet-tx-credit" } else { "ml-wallet-tx-debit" },
                                                            if tx.coins_delta >= 0 {
                                                                "+{tx.coins_delta}c"
                                                            } else {
                                                                "{tx.coins_delta}c"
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
                    } else if let Some(page_name) = info_page() {
                        if page_name == "contact" {
                            ContactPage {
                                app_role: "patient".to_string(),
                                language: language(),
                                on_back: move |_| { info_page.set(None); },
                                on_submit: move |data: ContactRequestData| {
                                    let api_client = api.read().as_ref().ok().cloned();
                                    let active_session = session();
                                    support_busy.set(true);
                                    support_error.set(None);
                                    support_notice.set(None);
                                    spawn(async move {
                                        if let (Some(client), Some(active_session)) = (api_client, active_session) {
                                            match client.submit_support_request(&active_session, &data.category, &data.subject, &data.message).await {
                                                Ok((updated_session, _request)) => {
                                                    session.set(Some(updated_session));
                                                    support_notice.set(Some("Your support request was submitted successfully.".to_string()));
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
                                language: language(),
                            }
                        }
                    } else {
                        {main_page}
                    }
                }
                nav { class: "ml-bottom-nav", aria_label: {crate::i18n::tr(&language(), "Main navigation")},
                    BottomTabButton {
                        icon: ClinicalIcon::Home,
                        label: crate::i18n::text(&language(), "home").to_string(),
                        active: selected() == UserTab::Home,
                        aria_label: Some(crate::i18n::tr(&language(), "Home").to_string()),
                        on_click: move |_| { carecore_open.set(false); qa_open.set(false); wallet_open.set(false); walk_open.set(false); selected_detail_id.set(None); selected_chat_id.set(None); selected.set(UserTab::Home); },
                    }
                    BottomTabButton {
                        icon: ClinicalIcon::PhoneCall,
                        label: crate::i18n::text(&language(), "call").to_string(),
                        active: selected() == UserTab::Call,
                        aria_label: Some(crate::i18n::tr(&language(), "Call").to_string()),
                        on_click: move |_| { carecore_open.set(false); qa_open.set(false); wallet_open.set(false); walk_open.set(false); selected_detail_id.set(None); selected_chat_id.set(None); selected.set(UserTab::Call); },
                    }
                    BottomTabButton {
                        icon: ClinicalIcon::Activity,
                        label: crate::i18n::text(&language(), "activity").to_string(),
                        active: selected() == UserTab::Activity,
                        badge_count: if active_consultation_badge > 0 { Some(active_consultation_badge) } else { None },
                        aria_label: Some(crate::i18n::tr(&language(), "Activity").to_string()),
                        on_click: move |_| { carecore_open.set(false); qa_open.set(false); wallet_open.set(false); walk_open.set(false); selected_detail_id.set(None); selected_chat_id.set(None); selected.set(UserTab::Activity); },
                    }
                    BottomTabButton {
                        icon: ClinicalIcon::Records,
                        label: crate::i18n::text(&language(), "health").to_string(),
                        active: selected() == UserTab::Health,
                        aria_label: Some(crate::i18n::tr(&language(), "Health records").to_string()),
                        on_click: move |_| { carecore_open.set(false); qa_open.set(false); wallet_open.set(false); walk_open.set(false); selected_detail_id.set(None); selected_chat_id.set(None); selected.set(UserTab::Health); },
                    }
                    BottomTabButton {
                        icon: ClinicalIcon::User,
                        label: crate::i18n::text(&language(), "profile").to_string(),
                        active: selected() == UserTab::Profile,
                        aria_label: Some(crate::i18n::tr(&language(), "Profile").to_string()),
                        on_click: move |_| { carecore_open.set(false); qa_open.set(false); wallet_open.set(false); walk_open.set(false); selected_detail_id.set(None); selected_chat_id.set(None); selected.set(UserTab::Profile); },
                    }
                }
                if selected() == UserTab::Home && info_page().is_none() && !carecore_open() && !qa_open() && !wallet_open() && !walk_open() {
                    button {
                        id: "ml-walk-fab",
                        r#type: "button",
                        class: "ml-walk-fab",
                        aria_label: {crate::i18n::tr(&language(), "Open Walk and Earn")},
                        onclick: move |_| {
                            walk_error.set(None);
                            walk_notice.set(None);
                            carecore_open.set(false);
                            qa_open.set(false);
                            wallet_open.set(false);
                            walk_open.set(true);
                            let client = api.read().as_ref().ok().cloned();
                            let active_session = session();
                            walk_busy.set(walk_summary().is_none());
                            spawn(async move {
                                if let Ok(snap) = medlive_location::check_activity_permission_async().await {
                                    let granted = snap.permission == medlive_location::PermissionState::Granted;
                                    walk_device.set(snap);
                                    if granted {
                                        if let Ok(read) = medlive_location::read_device_today_steps_async().await {
                                            walk_device.set(read);
                                        }
                                    }
                                }
                            });
                            spawn(async move {
                                if let (Some(client), Some(active_session)) = (client, active_session) {
                                    match client.get_walk_summary(&active_session).await {
                                        Ok((updated_session, summary)) => {
                                            session.set(Some(updated_session));
                                            walk_summary.set(Some(summary));
                                        }
                                        Err(err) => walk_error.set(Some(err.to_string())),
                                    }
                                }
                                walk_busy.set(false);
                            });
                        },
                        span { class: "ml-walk-fab-orb",
                            img {
                                class: "ml-walk-fab-img",
                                src: asset!("/assets/walk-earn-badge.jpg"),
                                alt: "Walk & Earn",
                                decoding: "async",
                            }
                        }
                        span { class: "ml-walk-fab-label", {crate::i18n::tr(&language(), "Walk&Earn")} }
                    }
                }
            } else if let Some(page_name) = info_page() {
                main { class: "ml-main is-subtab", key: "{124}",
                    InformationPage {
                        page: page_name,
                        on_back: move |_| { info_page.set(None); },
                    }
                }
            } else {
                {auth_page}
            }
            if let Some(completed_cid) = patient_completed_celebration() {
                {
                    let payment_summary = consultations()
                        .into_iter()
                        .find(|row| row.id == completed_cid)
                        .map(|row| {
                            if row.payment_status == "refunded" {
                                format!(
                                    "{} ₹{:.2} {}",
                                    crate::i18n::tr(&language(), "Refund amount"),
                                    f64::from(row.patient_price_paise) / 100.0,
                                    crate::i18n::tr(&language(), "credited to your MedLive Wallet")
                                )
                            } else if row.payment_status == "paid" {
                                format!(
                                    "{} · ₹{:.2}",
                                    crate::i18n::tr(&language(), "Consultation payment"),
                                    f64::from(row.patient_price_paise) / 100.0
                                )
                            } else {
                                format!(
                                    "{} · {}",
                                    crate::i18n::tr(&language(), "Payment status"),
                                    crate::i18n::tr(&language(), row.payment_status.replace('_', " ").as_str())
                                )
                            }
                        })
                        .unwrap_or_else(|| crate::i18n::tr(&language(), "Your consultation has been completed.").to_string());
                    let target_cid = completed_cid.clone();
                    rsx! {
                        div {
                            class: "ml-celebrate-overlay",
                            role: "dialog",
                            "aria-modal": "true",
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
                                        h2 { class: "ml-celebrate-title", {crate::i18n::tr(&language(), "Consultation completed")} }
                                        p { class: "ml-celebrate-sub", {crate::i18n::tr(&language(), "Your doctor has completed your consultation.")} }
                                    }
                                }
                                div { class: "ml-celebrate-receipt",
                                    div { class: "ml-celebrate-row",
                                        span { class: "ml-celebrate-label", {crate::i18n::tr(&language(), "Consultation status")} }
                                        span { class: "ml-celebrate-balance", {crate::i18n::tr(&language(), "Completed")} }
                                    }
                                    div { class: "ml-celebrate-divider" }
                                    div { class: "ml-celebrate-row",
                                        span { class: "ml-celebrate-label", {crate::i18n::tr(&language(), "Payment")} }
                                        span { class: "ml-celebrate-balance", "{payment_summary}" }
                                    }
                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Your consultation summary, doctor's notes and any issued prescription are available in Consultant Activity.")} }
                                }
                                div { class: "ml-celebrate-actions",
                                    button {
                                        class: "ml-button ml-button--secondary",
                                        onclick: move |_| patient_completed_celebration.set(None),
                                        {crate::i18n::tr(&language(), "Done")}
                                    }
                                    button {
                                        class: "ml-button ml-button--primary",
                                        onclick: move |_| {
                                            patient_completed_celebration.set(None);
                                            open_patient_consultation_detail(
                                                api.read().as_ref().ok().cloned(),
                                                session(),
                                                target_cid.clone(),
                                                selected,
                                                selected_chat_id,
                                                selected_detail_id,
                                                consultation_detail,
                                                consultation_detail_loading,
                                                consultation_detail_error,
                                                detail_pdf_url,
                                                session,
                                            );
                                        },
                                        {crate::i18n::tr(&language(), "View consultation")}
                                    }
                                }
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
                        h2 { class: "ml-modal-title", {crate::i18n::tr(&language(), "Delete your MedLive account?")} }
                        p { class: "ml-modal-copy",
                            {crate::i18n::tr(&language(), "Your profile, saved records, consent logs and sign-in credentials will be permanently deleted. This action cannot be undone.")}
                        }
                        if let Some(err) = error() {
                            div { class: "ml-alert ml-alert--error", role: "alert", "{err}" }
                        }
                        label { class: "ml-consent-row",
                            input {
                                r#type: "checkbox",
                                checked: delete_confirmed(),
                                onchange: move |evt| delete_confirmed.set(evt.checked()),
                            }
                            span { {crate::i18n::tr(&language(), "I understand this permanently deletes my account and health vault.")} }
                        }
                        div { class: "ml-modal-actions",
                            button {
                                class: "ml-button ml-button--secondary",
                                disabled: delete_busy(),
                                onclick: move |_| {
                                    delete_modal_open.set(false);
                                    delete_confirmed.set(false);
                                },
                                {crate::i18n::tr(&language(), "Cancel")}
                            }
                            button {
                                class: "ml-button ml-button--danger",
                                disabled: !delete_confirmed() || delete_busy(),
                                onclick: move |_| {
                                    let Some(mut active_session) = session() else { return; };
                                    let Ok(client) = api.read().clone() else { return; };
                                    let (doctor_url, doctor_key) = doctor_endpoint_config();
                                    let current_consults = consultations();
                                    let current_records = health_records();
                                    delete_busy.set(true);
                                    error.set(None);
                                    spawn(async move {
                                        for req in current_consults.into_iter().filter(|c| matches!(c.status.as_str(), "pending" | "offered" | "payment_pending")) {
                                            if let Ok((next_session, _bal)) = client.cancel_consultation_request(&active_session, &doctor_url, &doctor_key, &req.id).await {
                                                active_session = next_session;
                                            }
                                        }
                                        for rec in current_records {
                                            if let Ok(next_session) = client.delete_patient_health_record(&active_session, &doctor_url, &doctor_key, &rec.id).await {
                                                active_session = next_session;
                                            }
                                        }
                                        match client.delete_patient_account(&active_session).await {
                                            Ok(()) => {
                                                document::eval("window.medliveAudio?.hangup();");
                                                let _ = medlive_location::clear_document_cache();
                                                session.set(None);
                                                profile.set(None);
                                                password.set(String::new());
                                                confirm_password.set(String::new());
                                                consultations.set(Vec::new());
                                                health_records.set(Vec::new());
                                                patient_prescriptions.set(Vec::new());
                                                patient_wallet.set(None);
                                                wallet_open.set(false);
                                                wallet_error.set(None);
                                                wallet_notice.set(None);
                                                active_audio_call.set(None);
                                                audio_call_status.set("not connected".to_string());
                                                audio_call_error.set(String::new());
                                                audio_call_muted.set(false);
                                                selected_chat_id.set(None);
                                selected_detail_id.set(None);
                                consultation_detail.set(None);
                                detail_pdf_url.set(None);
                                                chat_messages.set(Vec::new());
                                                chat_input.set(String::new());
                                                health_document_url.set(None);
                                                detected_locality.set(None);
                                                live_call_request_id.set(None);
                                                live_call_stage.set(None);
                                                matched_doctor_preview.set(None);
                                                delete_modal_open.set(false);
                                                delete_confirmed.set(false);
                                                selected.set(UserTab::Home);
                                                error.set(None);
                                                notice.set(Some("Your account has been permanently deleted.".into()));
                                                screen.set(Screen::SignIn);
                                            }
                                            Err(err) => {
                                                error.set(Some(format!("Could not delete account: {err}")));
                                            }
                                        }
                                        delete_busy.set(false);
                                    });
                                },
                                if delete_busy() {
                                    {crate::i18n::tr(&language(), "Deleting…")}
                                } else {
                                    {crate::i18n::tr(&language(), "Permanently delete account")}
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn submit_carecore_prompt(
    client: Option<SupabaseClient>,
    active_session: Option<AuthSession>,
    language_code: String,
    prompt: String,
    clear_input: bool,
    mut session_signal: Signal<Option<AuthSession>>,
    mut logs_signal: Signal<Vec<CareCoreAiLog>>,
    mut input_signal: Signal<String>,
    mut busy_signal: Signal<bool>,
    mut error_signal: Signal<Option<String>>,
) {
    let trimmed = prompt.trim().to_string();
    if trimmed.is_empty() || *busy_signal.peek() {
        return;
    }
    if let (Some(c), Some(s)) = (client, active_session) {
        let (doctor_url, doctor_key) = doctor_endpoint_config();
        let hist_now = logs_signal();
        busy_signal.set(true);
        error_signal.set(None);
        spawn(async move {
            match c
                .ask_carecore_ai(&s, &doctor_url, &doctor_key, &trimmed, &language_code, &hist_now)
                .await
            {
                Ok((next_s, log, _logged)) => {
                    session_signal.set(Some(next_s));
                    let mut rows = logs_signal();
                    rows.insert(0, log);
                    logs_signal.set(rows);
                    if clear_input {
                        input_signal.set(String::new());
                    }
                }
                Err(err) => error_signal.set(Some(err.to_string())),
            }
            busy_signal.set(false);
        });
    }
}

fn request_direct_doctor_call(
    patient_client: Option<SupabaseClient>,
    active_session: Option<AuthSession>,
    language_code: String,
    specialty_hint: Option<String>,
    symptoms_summary: Option<String>,
    mut session_signal: Signal<Option<AuthSession>>,
    mut selected_tab: Signal<UserTab>,
    mut consultations_signal: Signal<Vec<PatientConsultation>>,
    mut busy_signal: Signal<bool>,
    mut live_call_request_id: Signal<Option<String>>,
    mut live_call_stage: Signal<Option<String>>,
    mut matched_doctor_preview: Signal<Option<MatchedDoctorSummary>>,
    mut notice_signal: Signal<Option<String>>,
    mut error_signal: Signal<Option<String>>,
    mut consultation_error_signal: Signal<Option<String>>,
    mut patient_wallet_signal: Signal<Option<medlive_supabase::PatientWalletSummary>>,
    mut wallet_open_signal: Signal<bool>,
    mut wallet_error_signal: Signal<Option<String>>,
    mut wallet_notice_signal: Signal<Option<String>>,
    active_audio_call: Signal<Option<AudioCallSession>>,
    audio_call_loading: Signal<bool>,
    audio_call_status: Signal<String>,
    audio_call_error: Signal<String>,
    audio_call_muted: Signal<bool>,
    audio_call_diag: Signal<String>,
) {
    if *busy_signal.peek() || active_audio_call.peek().is_some() {
        return;
    }
    document::eval(AUDIO_CTX_UNLOCK_JS);
    busy_signal.set(true);
    notice_signal.set(None);
    error_signal.set(None);
    consultation_error_signal.set(None);
    matched_doctor_preview.set(None);
    live_call_stage.set(Some("Checking MedLive Wallet balance…".to_string()));
    spawn(async move {
        if let (Some(client), Some(mut active_session)) = (patient_client, active_session) {
            let (doctor_url, doctor_key) = doctor_endpoint_config();
            let existing_wallet = { patient_wallet_signal.peek().clone() };
            let wallet_summary = match existing_wallet {
                Some(existing) => existing,
                None => match client.get_patient_wallet_summary(&active_session, &doctor_url, &doctor_key).await {
                    Ok((next_s, summary)) => {
                        if next_s.access_token != active_session.access_token {
                            session_signal.set(Some(next_s.clone()));
                        }
                        active_session = next_s;
                        patient_wallet_signal.set(Some(summary.clone()));
                        summary
                    }
                    Err(err) => {
                        live_call_stage.set(None);
                        wallet_error_signal.set(Some(err.to_string()));
                        wallet_notice_signal.set(None);
                        error_signal.set(Some(err.to_string()));
                        busy_signal.set(false);
                        return;
                    }
                },
            };

            let consultation_fee_paise = wallet_summary.effective_consultation_fee_paise();
            if wallet_summary.balance_paise < consultation_fee_paise {
                live_call_stage.set(None);
                let msg = format!(
                    "Insufficient MedLive Wallet balance (₹{:.2}). Add at least ₹{:.2} before calling a doctor.",
                    wallet_summary.balance_paise as f64 / 100.0,
                    consultation_fee_paise as f64 / 100.0
                );
                wallet_error_signal.set(Some(msg.clone()));
                wallet_notice_signal.set(None);
                wallet_open_signal.set(true);
                error_signal.set(Some(msg));
                busy_signal.set(false);
                return;
            }

            live_call_stage.set(Some("Preparing audio & location…".to_string()));
            if !medlive_location::check_microphone_permission_async().await {
                let _ = medlive_location::request_microphone_permission_async().await;
            }
            let position = match Geolocation::get_current_position_with_permission_request_async(PositionOptions {
                enable_high_accuracy: true,
                timeout: 12_000,
                maximum_age: 5_000,
            }).await {
                Ok(pos) => pos,
                Err(err) => {
                    live_call_stage.set(None);
                    error_signal.set(Some(format!(
                        "Live location is required to find the nearest online doctor: {err}. Allow location access and enable GPS, then tap Call a doctor again."
                    )));
                    busy_signal.set(false);
                    return;
                }
            };

            let coords = position.coords;
            live_call_stage.set(Some("Finding the nearest available doctor…".to_string()));
            let input = ConsultationRequestInput {
                request_type: "standard".to_string(),
                specialty: specialty_hint,
                symptoms_summary,
                patient_latitude: Some(coords.latitude),
                patient_longitude: Some(coords.longitude),
                immediate_dispatch: true,
                allow_specialty_fallback: false,
            };
            match client.request_consultation(&active_session, &doctor_url, &doctor_key, &input).await {
                Ok((updated_session, created)) => {
                    let mut cur_session = updated_session.clone();
                    if updated_session.access_token != active_session.access_token {
                        session_signal.set(Some(updated_session.clone()));
                    }
                    match client.list_patient_consultations(&cur_session, &doctor_url, &doctor_key).await {
                        Ok((next_session, rows)) => {
                            cur_session = next_session.clone();
                            consultations_signal.set(rows);
                            consultation_error_signal.set(None);
                        }
                        Err(err) => consultation_error_signal.set(Some(format!("Request created, but Activity could not refresh: {err}"))),
                    }
                    if let Ok((next_session, summary)) = client.get_patient_wallet_summary(&cur_session, &doctor_url, &doctor_key).await {
                        cur_session = next_session;
                        patient_wallet_signal.set(Some(summary));
                    }
                    if cur_session.access_token != active_session.access_token {
                        session_signal.set(Some(cur_session.clone()));
                    }
                    if created.online_doctor_found == Some(false) || created.request_status == "expired" {
                        live_call_request_id.set(None);
                        matched_doctor_preview.set(None);
                        live_call_stage.set(None);
                        error_signal.set(Some(created.message.unwrap_or_else(|| {
                            "No verified doctor is currently online nearby right now. The consultation fee was refunded to your MedLive Wallet.".to_string()
                        })));
                    } else {
                        matched_doctor_preview.set(created.matched_doctor.clone());
                        selected_tab.set(UserTab::Activity);
                        if created.request_status == "in_progress" {
                            live_call_request_id.set(None);
                            live_call_stage.set(Some("Connecting your active audio consultation…".to_string()));
                            let patient_id = cur_session.user.id.clone();
                            busy_signal.set(false);
                            connect_consultation_audio_call(
                                client,
                                cur_session,
                                doctor_url,
                                doctor_key,
                                created.request_id,
                                patient_id,
                                session_signal,
                                active_audio_call,
                                audio_call_loading,
                                audio_call_status,
                                audio_call_error,
                                audio_call_muted,
                                audio_call_diag,
                                live_call_stage,
                            ).await;
                            return;
                        }
                        let status_message = format_doctor_ringing_label(created.matched_doctor.as_ref());
                        live_call_stage.set(Some(status_message.clone()));
                        notice_signal.set(Some(status_message));
                        live_call_request_id.set(Some(created.request_id));
                    }
                }
                Err(err) => {
                    live_call_stage.set(None);
                    let msg = err.to_string();
                    if msg.to_ascii_lowercase().contains("insufficient wallet balance")
                        || msg.contains("402")
                    {
                        if let Ok((next_s, summary)) = client.get_patient_wallet_summary(&active_session, &doctor_url, &doctor_key).await {
                            session_signal.set(Some(next_s));
                            patient_wallet_signal.set(Some(summary));
                        }
                        wallet_error_signal.set(Some(msg.clone()));
                        wallet_notice_signal.set(None);
                        wallet_open_signal.set(true);
                    }
                    error_signal.set(Some(msg));
                }
            }
        } else {
            live_call_stage.set(None);
            error_signal.set(Some(crate::i18n::tr(&language_code, "Sign in to request a doctor call.").to_string()));
        }
        busy_signal.set(false);
    });
}

#[component]
fn AuthBackButton(language: String, on_click: EventHandler<()>) -> Element {
    rsx! {
        button {
            r#type: "button",
            class: "ml-auth-back",
            aria_label: crate::i18n::tr(&language, "Back"),
            onclick: move |_| on_click.call(()),
            SvgIcon { icon: ClinicalIcon::Back, size: 18 }
        }
    }
}

#[component]
fn AuthMessages(error: Option<String>, notice: Option<String>) -> Element {
    rsx! {
        if let Some(message) = error {
            div { class: "ml-alert ml-alert--error", role: "alert", aria_live: "assertive", "{message}" }
        }
        if let Some(message) = notice {
            div { class: "ml-alert ml-alert--success", role: "status", aria_live: "polite", "{message}" }
        }
    }
}
