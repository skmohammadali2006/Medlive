//! Minimal typed Supabase Auth + PostgREST client for Medlive.
//!
//! This crate uses Supabase's documented HTTP APIs. It never accepts or embeds
//! a service-role/secret key. The publishable key is public app configuration;
//! all row access is enforced by database grants and RLS.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use medlive_crypto::{decrypt_with_data_key, encrypt_with_data_key, resource_aad, EncryptedEnvelope};
use reqwest::{header, Client, Response, StatusCode};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use thiserror::Error;

const PROFILE_SELECT: &str =
    "id,full_name,phone,date_of_birth,locality,preferred_language,profile_encrypted,created_at";

#[derive(Clone, Debug, Error, PartialEq)]
pub enum SupabaseError {
    #[error("Supabase is not configured. Set MEDLIVE_SUPABASE_URL and MEDLIVE_SUPABASE_PUBLISHABLE_KEY before building.")]
    ConfigurationMissing,
    #[error("Supabase configuration is invalid: {0}")]
    InvalidConfiguration(String),
    #[error("Could not reach the Medlive service. Check your connection and try again.")]
    Network,
    #[error("The Medlive service returned an unexpected response.")]
    InvalidResponse,
    #[error("{0}")]
    Api(String),
    #[error("Your session has expired. Please sign in again.")]
    SessionExpired,
}

#[derive(Clone)]
pub struct SupabaseClient {
    http: Client,
    base_url: String,
    publishable_key: String,
    key_broker_url: Option<String>,
    refresh_state: Arc<tokio::sync::Mutex<Option<(String, AuthSession)>>>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthUser {
    pub id: String,
    pub email: Option<String>,
    pub phone: Option<String>,
    /// Used only to prefill non-authoritative display fields.
    /// Never use user_metadata for permissions, roles, or RLS decisions.
    pub user_metadata: Value,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthSession {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: Option<i64>,
    pub user: AuthUser,
}

#[derive(Deserialize)]
struct RawUser {
    id: String,
    email: Option<String>,
    phone: Option<String>,
    #[serde(default)]
    user_metadata: Value,
}

#[derive(Deserialize)]
struct RawSession {
    access_token: String,
    refresh_token: String,
    expires_in: Option<i64>,
    expires_at: Option<i64>,
    user: RawUser,
}

#[derive(Serialize)]
struct SignUpRequest<'a> {
    email: &'a str,
    password: &'a str,
    data: SignUpMetadata<'a>,
}

#[derive(Serialize)]
struct SignUpMetadata<'a> {
    full_name: &'a str,
}

#[derive(Serialize)]
struct PasswordRequest<'a> {
    email: &'a str,
    password: &'a str,
}

#[derive(Serialize)]
struct RefreshRequest<'a> {
    refresh_token: &'a str,
}

#[derive(Serialize)]
struct RecoverRequest<'a> {
    email: &'a str,
}


#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SupportRequest {
    pub id: String,
    pub user_id: String,
    pub category: String,
    pub subject: String,
    pub message: String,
    pub status: String,
    pub created_at: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatientProfile {
    pub id: String,
    pub full_name: String,
    pub phone: Option<String>,
    pub date_of_birth: Option<String>,
    pub locality: Option<String>,
    #[serde(default = "default_patient_language")]
    pub preferred_language: String,
    #[serde(default)]
    pub profile_encrypted: bool,
    pub created_at: Option<String>,
}

fn default_patient_language() -> String { "en".to_string() }

/// Decode the JSON contract stored in consultation_symptoms envelopes.
fn decode_consultation_symptoms_json(plaintext: &[u8]) -> Result<String, SupabaseError> {
    let payload: Value = serde_json::from_slice(plaintext)
        .map_err(|_| SupabaseError::InvalidResponse)?;
    payload
        .get("symptoms_summary")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or(SupabaseError::InvalidResponse)
}

#[derive(Clone, PartialEq, Eq)]
pub struct PatientProfileInput {
    pub full_name: String,
    pub phone: Option<String>,
    pub date_of_birth: Option<String>,
    pub locality: Option<String>,
    pub preferred_language: String,
}

#[derive(Serialize)]
struct ConsentInsert<'a> {
    patient_id: &'a str,
    consent_type: &'a str,
    policy_version: &'a str,
}

#[derive(Serialize)]
struct DoctorConsentInsert<'a> {
    doctor_id: &'a str,
    consent_type: &'a str,
    policy_version: &'a str,
}


const DOCTOR_PROFILE_SELECT: &str = "id,full_name,phone,bio,years_experience,registration_number,registration_council,verification_status,is_accepting_requests,max_concurrent_consultations,signature_storage_path,profile_encrypted,signature_encrypted,created_at";
const DOCTOR_REQUEST_SELECT: &str = "id,patient_id,patient_display_name,specialty,patient_locality,request_type,status,payment_status,offer_attempt_count,offer_expires_at,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,created_at,accepted_at,completed_at";


#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatientHealthRecord {
    pub id: String,
    pub patient_id: String,
    pub record_type: String,
    pub title: String,
    pub storage_path: String,
    pub mime_type: Option<String>,
    pub recorded_on: Option<String>,
    pub created_at: Option<String>,
    #[serde(default)]
    pub metadata_encrypted: bool,
    #[serde(default)]
    pub file_encrypted: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub struct PatientHealthRecordUpload {
    pub title: String,
    pub record_type: String,
    pub file_name: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
    pub recorded_on: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorCredential {
    pub id: String,
    pub doctor_id: String,
    pub credential_type: String,
    pub title: String,
    pub storage_path: String,
    pub review_status: String,
    pub reviewer_note: Option<String>,
    pub submitted_at: Option<String>,
    pub reviewed_at: Option<String>,
    #[serde(default)]
    pub metadata_encrypted: bool,
    #[serde(default)]
    pub file_encrypted: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub struct DoctorCredentialUpload {
    pub credential_type: String,
    pub title: String,
    pub file_name: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct DoctorSignatureUpload {
    pub file_name: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorProfile {
    pub id: String,
    pub full_name: String,
    pub phone: Option<String>,
    pub bio: Option<String>,
    pub years_experience: i16,
    pub registration_number: Option<String>,
    pub registration_council: Option<String>,
    pub verification_status: String,
    pub is_accepting_requests: bool,
    pub max_concurrent_consultations: i16,
    #[serde(default)]
    pub signature_storage_path: Option<String>,
    #[serde(default)]
    pub profile_encrypted: bool,
    #[serde(default)]
    pub signature_encrypted: bool,
    pub created_at: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct DoctorProfileInput {
    pub full_name: String,
    pub phone: Option<String>,
    pub bio: Option<String>,
    pub years_experience: i16,
    pub registration_number: String,
    pub registration_council: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorRequest {
    pub id: String,
    pub patient_id: String,
    pub patient_display_name: Option<String>,
    pub specialty: Option<String>,
    pub patient_locality: Option<String>,
    pub request_type: String,
    pub status: String,
    pub payment_status: String,
    pub offer_attempt_count: i32,
    pub offer_expires_at: Option<String>,
    pub symptoms_summary: Option<String>,
    pub patient_price_paise: i32,
    pub doctor_entitlement_paise: i32,
    pub platform_fee_paise: i32,
    pub created_at: Option<String>,
    pub accepted_at: Option<String>,
    pub completed_at: Option<String>,
}


#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct DoctorServiceArea {
    pub id: String,
    pub locality: String,
    pub city: String,
    pub state: String,
    pub country_code: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub radius_km: f64,
}

#[derive(Clone, PartialEq)]
pub struct DoctorServiceAreaInput {
    pub locality: String,
    pub city: String,
    pub state: String,
    pub latitude: f64,
    pub longitude: f64,
    pub radius_km: f64,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorAvailability {
    pub id: String,
    pub weekday: i16,
    pub start_time: String,
    pub end_time: String,
    pub timezone: String,
    pub is_enabled: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub struct DoctorAvailabilityInput {
    pub weekday: i16,
    pub start_time: String,
    pub end_time: String,
    pub timezone: String,
    pub is_enabled: bool,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClinicalNote {
    pub id: String,
    pub consultation_id: String,
    pub doctor_id: String,
    pub subjective: Option<String>,
    pub objective: Option<String>,
    pub assessment: Option<String>,
    pub plan: Option<String>,
    pub ai_draft: Option<String>,
    pub ai_draft_status: String,
    pub approved_at: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct ClinicalNoteInput {
    pub consultation_id: String,
    pub subjective: Option<String>,
    pub objective: Option<String>,
    pub assessment: Option<String>,
    pub plan: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Prescription {
    pub id: String,
    pub consultation_id: String,
    pub doctor_id: String,
    pub patient_id: String,
    pub diagnosis: Option<String>,
    pub medicines: Value,
    pub instructions: Option<String>,
    pub follow_up_on: Option<String>,
    pub status: String,
    pub signed_at: Option<String>,
    pub created_at: Option<String>,
    #[serde(default)]
    pub pdf_storage_path: Option<String>,
    #[serde(default)]
    pub pdf_sha256: Option<String>,
}

fn deserialize_pdf_availability<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Value::deserialize(deserializer)?;
    Ok(match value {
        Value::Bool(available) => available,
        // Older my-consultations responses returned the private object key.
        // Treat a non-empty key as availability, but never retain or expose it.
        Value::String(storage_path) => !storage_path.trim().is_empty(),
        Value::Null => false,
        _ => false,
    })
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatientPrescription {
    pub id: String,
    pub consultation_id: String,
    pub diagnosis: Option<String>,
    pub medicines: Value,
    pub instructions: Option<String>,
    pub follow_up_on: Option<String>,
    pub status: String,
    pub signed_at: Option<String>,
    pub created_at: Option<String>,
    #[serde(
        default,
        alias = "pdf_storage_path",
        deserialize_with = "deserialize_pdf_availability"
    )]
    pub has_pdf: bool,
    #[serde(default)]
    pub encrypted: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub struct PrescriptionInput {
    pub consultation_id: String,
    pub patient_id: String,
    pub diagnosis: Option<String>,
    pub medicines: Value,
    pub instructions: Option<String>,
    pub follow_up_on: Option<String>,
}


#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorWithdrawalRequest {
    pub id: String,
    pub doctor_id: String,
    pub amount_paise: i32,
    pub method: String,
    pub upi_id: Option<String>,
    pub status: String,
    pub requested_at: Option<String>,
    pub reviewed_at: Option<String>,
    pub processed_at: Option<String>,
    pub admin_note: Option<String>,
    pub transfer_reference: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorWalletSummary {
    pub earned_paise: i64,
    pub paid_out_paise: i64,
    pub pending_withdrawal_paise: i64,
    pub available_paise: i64,
    #[serde(default)]
    pub pending_payment_paise: i64,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct DoctorBankPayoutDetails {
    pub beneficiary_name: String,
    pub bank_name: String,
    pub account_number: String,
    pub ifsc_code: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatientWalletTransaction {
    pub id: String,
    pub entry_type: String,
    pub amount_paise: i64,
    #[serde(default)]
    pub balance_after_paise: i64,
    #[serde(default)]
    pub currency: String,
    #[serde(default)]
    pub consultation_id: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct PatientWalletSummary {
    pub balance_paise: i64,
    #[serde(default)]
    pub currency: String,
    #[serde(default)]
    pub consultation_fee_paise: i64,
    #[serde(default)]
    pub transactions: Vec<PatientWalletTransaction>,
}

impl PatientWalletSummary {
    /// Use the standard fee when an older response omits it or returns zero.
    pub fn effective_consultation_fee_paise(&self) -> i64 {
        if self.consultation_fee_paise > 0 {
            self.consultation_fee_paise
        } else {
            20_000
        }
    }
}

/// Computes the display-only walk coin estimate, respecting the server's 50,000-step daily cap.
pub fn compute_walk_coins(steps: i64) -> i64 {
    steps.clamp(0, 50_000) * 20 / 1000
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalkDayLog {
    pub activity_date: String,
    #[serde(default)]
    pub steps: i64,
    #[serde(default)]
    pub coins_awarded: i64,
    #[serde(default)]
    pub distance_meters: i64,
    #[serde(default)]
    pub calories: i64,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalkTransaction {
    pub id: String,
    pub entry_type: String,
    pub coins_delta: i64,
    #[serde(default)]
    pub coins_after: i64,
    #[serde(default)]
    pub rupees_paise: i64,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WalkWithdrawal {
    pub id: String,
    pub coins_spent: i64,
    pub amount_paise: i64,
    pub channel: String,
    #[serde(default)]
    pub destination_label: String,
    pub status: String,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct WalkSummary {
    pub coin_balance: i64,
    #[serde(default)]
    pub lifetime_coins_earned: i64,
    #[serde(default)]
    pub lifetime_steps: i64,
    #[serde(default)]
    pub daily_step_goal: i64,
    #[serde(default)]
    pub coins_per_1000_steps: i64,
    #[serde(default)]
    pub paise_per_coin: i64,
    #[serde(default)]
    pub newly_earned_coins: i64,
    #[serde(default)]
    pub credited_paise: i64,
    #[serde(default)]
    pub redemption_already_completed: bool,
    #[serde(default)]
    pub wallet: Option<PatientWalletSummary>,
    #[serde(default)]
    pub daily_logs: Vec<WalkDayLog>,
    #[serde(default)]
    pub transactions: Vec<WalkTransaction>,
    #[serde(default)]
    pub withdrawals: Vec<WalkWithdrawal>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DoctorLedgerEntry {
    pub id: String,
    pub entry_type: String,
    pub amount_paise: i32,
    pub currency: String,
    pub description: Option<String>,
    pub created_at: Option<String>,
}



#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatientFavoriteDoctor {
    pub doctor_id: String,
    pub created_at: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct VerifiedDoctor {
    pub id: String,
    pub full_name: String,
    pub avatar_path: Option<String>,
    pub bio: Option<String>,
    pub years_experience: i16,
    pub specialty: String,
    pub locality: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country_code: Option<String>,
    #[serde(default)]
    pub distance_km: Option<f64>,
    #[serde(default)]
    pub is_online: Option<bool>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CareCoreAiLog {
    #[serde(default)]
    pub id: String,
    pub patient_id: String,
    pub user_prompt: String,
    pub ai_response: String,
    #[serde(default)]
    pub detected_specialty: Option<String>,
    #[serde(default = "default_ai_urgency")]
    pub urgency_level: String,
    #[serde(default = "default_ai_model")]
    pub model_name: String,
    #[serde(default)]
    pub created_at: Option<String>,
}

fn default_ai_urgency() -> String {
    "routine".to_string()
}

fn default_ai_model() -> String {
    "carecore-ai-triage-v1".to_string()
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommunityQaAnswer {
    pub id: String,
    pub question_id: String,
    #[serde(default)]
    pub doctor_id: Option<String>,
    pub doctor_name: String,
    pub doctor_specialty: String,
    pub answer: String,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommunityQaQuestion {
    pub id: String,
    #[serde(default)]
    pub patient_id: Option<String>,
    pub author_label: String,
    pub specialty: String,
    pub question: String,
    pub status: String,
    #[serde(default)]
    pub views_count: i32,
    #[serde(default)]
    pub helpful_count: i32,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub answers: Vec<CommunityQaAnswer>,
}

/// Deterministic clinical triage + specialty suggestion for CareCore AI before/alongside open-source LLM integration.
pub fn build_carecore_ai_triage(prompt: &str) -> (String, String, &'static str) {
    let q = prompt.trim().to_ascii_lowercase();
    let is_emergency = q.contains("chest pain")
        || q.contains("heart attack")
        || q.contains("difficulty breathing")
        || q.contains("shortness of breath")
        || q.contains("severe bleeding")
        || q.contains("unconscious")
        || q.contains("seizure")
        || q.contains("stroke");
    if is_emergency {
        return (
            "Urgent warning: These symptoms can indicate a serious emergency. Please dial 112 or visit the nearest emergency department immediately. If you are stable and need immediate medical guidance while getting help, connect with a doctor right away."
                .to_string(),
            "Cardiology".to_string(),
            "urgent",
        );
    }
    if q.contains("bp") || q.contains("blood pressure") || q.contains("palpit") || q.contains("heart") {
        return (
            "For elevated blood pressure, racing heartbeat, or mild chest discomfort without severe breathlessness: sit and rest quietly, check your BP cuff reading twice after 5 minutes, avoid excess salt or caffeine today, and consult a Cardiologist or General Physician to review readings safely."
                .to_string(),
            "Cardiology".to_string(),
            "soon",
        );
    }
    if q.contains("rash") || q.contains("itch") || q.contains("skin") || q.contains("acne") || q.contains("hair") || q.contains("allergy") {
        return (
            "Skin rashes, itching, or flare-ups are best evaluated by a Dermatologist. Keep the area clean and dry, avoid harsh perfumed soaps or unprescribed steroid creams, and share a clear photo inside consultation chat after connecting."
                .to_string(),
            "Dermatology".to_string(),
            "routine",
        );
    }
    if q.contains("child") || q.contains("baby") || q.contains("kid") || q.contains("infant") || q.contains("pediatric") {
        return (
            "For children or infants with fever, cough, vomiting, or reduced feeding: monitor temperature, keep oral fluids/ORS going in small sips, avoid adult fever medications without dosing guidance, and speak directly with a Pediatrician."
                .to_string(),
            "Pediatrics".to_string(),
            "soon",
        );
    }
    if q.contains("stomach") || q.contains("acidity") || q.contains("gas") || q.contains("nausea") || q.contains("vomit") || q.contains("diarrhea") || q.contains("gastr") {
        return (
            "For stomach pain, acidity, bloating, or loose stools: sip ORS or plain water regularly, stick to light easily digestible meals (khichdi, banana, toast), avoid spicy/oily food and NSAIDs on an empty stomach, and consult a doctor if pain intensifies or persists beyond 24 hours."
                .to_string(),
            "Gastroenterology".to_string(),
            "routine",
        );
    }
    if q.contains("stress") || q.contains("anxiety") || q.contains("sleep") || q.contains("insomnia") || q.contains("depress") || q.contains("panic") {
        return (
            "Trouble sleeping, persistent stress, or anxious thoughts are very treatable. Try slow box breathing, limit screens and caffeine 90 minutes before bed, and talk confidentially on audio with a Psychiatry / Wellness specialist for structured support."
                .to_string(),
            "Psychiatry".to_string(),
            "routine",
        );
    }
    if q.contains("headache") || q.contains("migraine") || q.contains("pain") || q.contains("back") || q.contains("body ache") {
        return (
            "For headaches or body pain: stay hydrated, rest in a quiet low-light room, check your temperature and blood pressure if available, and consult a General Physician to rule out migraine, sinus strain, or dehydration. Seek urgent help if sudden worst-ever headache or vision changes occur."
                .to_string(),
            "General Medicine".to_string(),
            "routine",
        );
    }
    if q.contains("fever") || q.contains("cold") || q.contains("cough") || q.contains("throat") || q.contains("flu") {
        return (
            "Fever, sore throat, and cough commonly reflect seasonal viral or respiratory infections. Track your temperature every 4-6 hours, stay well hydrated with warm fluids, rest, and connect with a verified General Physician for safe tailored treatment and an e-prescription."
                .to_string(),
            "General Medicine".to_string(),
            "routine",
        );
    }
    (
        "Thank you for sharing how you are feeling. To give you safe, personalised clinical guidance, a verified General Physician can review your symptom duration, vitals, and medicines directly over a private audio call."
            .to_string(),
        "General Medicine".to_string(),
        "routine",
    )
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MatchedDoctorSummary {
    pub id: String,
    pub full_name: String,
    pub specialty: String,
    #[serde(default)]
    pub locality: Option<String>,
    #[serde(default)]
    pub city: Option<String>,
    #[serde(default)]
    pub distance_km: Option<f64>,
    #[serde(default)]
    pub years_experience: Option<i16>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LiveCoordinateSample {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy_meters: Option<f64>,
}

impl LiveCoordinateSample {
    pub fn is_valid(&self) -> bool {
        self.latitude.is_finite()
            && (-90.0..=90.0).contains(&self.latitude)
            && self.longitude.is_finite()
            && (-180.0..=180.0).contains(&self.longitude)
            && self.accuracy_meters.is_none_or(|accuracy| accuracy.is_finite() && accuracy >= 0.0)
    }
}

#[derive(Clone, PartialEq)]
pub struct ConsultationRequestInput {
    pub request_type: String,
    pub specialty: Option<String>,
    pub symptoms_summary: Option<String>,
    pub patient_latitude: Option<f64>,
    pub patient_longitude: Option<f64>,
    pub immediate_dispatch: bool,
    pub allow_specialty_fallback: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct ConsultationRequestCreated {
    pub request_id: String,
    pub assigned_doctor_id: Option<String>,
    pub request_status: String,
    pub payment_status: String,
    #[serde(default)]
    pub offer_expires_at: Option<String>,
    #[serde(default)]
    pub matched_doctor: Option<MatchedDoctorSummary>,
    #[serde(default)]
    pub online_doctor_found: Option<bool>,
    #[serde(default)]
    pub reused_active: Option<bool>,
    #[serde(default)]
    pub wallet_balance_paise: Option<i64>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Deserialize)]
struct ConsultationRequestEnvelope {
    request: ConsultationRequestCreated,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct ConsultationCallStatus {
    pub request: PatientConsultation,
    #[serde(default)]
    pub matched_doctor: Option<MatchedDoctorSummary>,
    #[serde(default)]
    pub active_call: Option<AudioCallSession>,
    #[serde(default)]
    pub wallet_balance_paise: Option<i64>,
}

#[derive(Deserialize)]
struct CancelConsultationResponse {
    #[serde(default)]
    wallet_balance_paise: Option<i64>,
}


#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConsultationMessage {
    pub id: String,
    pub consultation_id: String,
    pub sender_id: String,
    pub message_type: String,
    pub body: Option<String>,
    #[serde(default)]
    pub storage_path: Option<String>,
    #[serde(default)]
    pub attachment_encrypted: bool,
    #[serde(default)]
    pub attachment_url: Option<String>,
    pub created_at: Option<String>,
}

#[derive(Deserialize)]
struct ConsultationMessagesEnvelope {
    messages: Vec<ConsultationMessage>,
    #[serde(default)]
    patient_id: Option<String>,
}

#[derive(Deserialize)]
struct ConsultationMessageEnvelope {
    message: ConsultationMessage,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct PatientConsultation {
    pub id: String,
    #[serde(default)]
    pub doctor_id: Option<String>,
    pub specialty: Option<String>,
    pub request_type: String,
    pub status: String,
    pub payment_status: String,
    pub symptoms_summary: Option<String>,
    pub patient_price_paise: i32,
    pub doctor_entitlement_paise: i32,
    pub platform_fee_paise: i32,
    #[serde(default)]
    pub offer_attempt_count: Option<i32>,
    #[serde(default)]
    pub offer_expires_at: Option<String>,
    pub created_at: Option<String>,
    pub accepted_at: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct ConsultationDoctorSummary {
    pub id: String,
    pub full_name: String,
    #[serde(default)]
    pub years_experience: Option<i32>,
    #[serde(default)]
    pub registration_number: Option<String>,
    #[serde(default)]
    pub registration_council: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct PatientClinicalNote {
    pub id: String,
    #[serde(default)]
    pub subjective: Option<String>,
    #[serde(default)]
    pub objective: Option<String>,
    #[serde(default)]
    pub assessment: Option<String>,
    #[serde(default)]
    pub plan: Option<String>,
    #[serde(default)]
    pub approved_at: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TranscriptSegment {
    pub id: String,
    #[serde(default)]
    pub seq: i64,
    pub speaker_role: String,
    pub speaker_name: String,
    #[serde(default)]
    pub language_mode: String,
    #[serde(default)]
    pub detected_language: String,
    pub transcript_text: String,
    #[serde(default)]
    pub english_translation: Option<String>,
    #[serde(default)]
    pub started_at_ms: i64,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TranscriptSummary {
    pub consultation_id: String,
    #[serde(default)]
    pub chief_complaint: Option<String>,
    pub summary_text: String,
    #[serde(default)]
    pub key_points: Vec<String>,
    #[serde(default)]
    pub languages_used: Vec<String>,
    #[serde(default)]
    pub segment_count: i64,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
pub struct PatientConsultationDetail {
    pub consultation: PatientConsultation,
    #[serde(default)]
    pub doctor: Option<ConsultationDoctorSummary>,
    #[serde(default)]
    pub clinical_note: Option<PatientClinicalNote>,
    #[serde(default)]
    pub clinical_note_encrypted: bool,
    #[serde(default)]
    pub prescriptions: Vec<PatientPrescription>,
    #[serde(default)]
    pub messages: Vec<ConsultationMessage>,
    #[serde(default)]
    pub transcript_segments: Vec<TranscriptSegment>,
    #[serde(default)]
    pub transcript_summary: Option<TranscriptSummary>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatientVaultRecordForDoctor {
    pub id: String,
    #[serde(default)]
    pub patient_id: Option<String>,
    #[serde(default)]
    pub record_type: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub storage_path: String,
    #[serde(default)]
    pub mime_type: Option<String>,
    #[serde(default)]
    pub recorded_on: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub download_url: Option<String>,
    #[serde(default)]
    pub metadata_encrypted: bool,
    #[serde(default)]
    pub file_encrypted: bool,
}

#[derive(Clone, PartialEq, Eq, Default, Deserialize)]
pub struct DoctorPatientContextResponse {
    #[serde(default)]
    pub patient_id: String,
    #[serde(default)]
    pub consultation_id: String,
    #[serde(default)]
    pub vault_unlocked: bool,
    #[serde(default)]
    pub locked_reason: Option<String>,
    #[serde(default)]
    pub health_vault: Vec<PatientVaultRecordForDoctor>,
    #[serde(default)]
    pub previous_consultations: Vec<PatientConsultationDetail>,
}

#[derive(Deserialize)]
struct PatientConsultationsEnvelope {
    consultations: Vec<PatientConsultation>,
}


#[derive(Serialize)]
struct DoctorSpecialtyInsert<'a> {
    doctor_id: &'a str,
    specialty: &'a str,
}

#[derive(Serialize)]
struct DoctorProfileInsert<'a> {
    id: &'a str,
    full_name: &'a str,
    bio: &'a Option<String>,
    years_experience: i16,
}


fn safe_storage_filename(file_name: &str) -> String {
    let name = file_name.rsplit(['/', '\\']).next().unwrap_or("upload");
    let cleaned: String = name
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_'))
        .take(80)
        .collect();
    if cleaned.is_empty() { "upload".to_string() } else { cleaned }
}

fn storage_content_type_allowed(mime_type: &str) -> bool {
    matches!(mime_type, "application/pdf" | "image/jpeg" | "image/png")
}

fn file_signature_matches(mime_type: &str, bytes: &[u8]) -> bool {
    match mime_type {
        "application/pdf" => bytes.starts_with(b"%PDF-"),
        "image/jpeg" => bytes.len() >= 3 && bytes[0..3] == [0xff, 0xd8, 0xff],
        "image/png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        _ => false,
    }
}

#[derive(Deserialize)]
struct R2UploadTicket {
    upload_url: String,
    object_key: String,
    content_type: String,
    #[serde(default)]
    media_content_type: String,
    #[serde(default)]
    encrypted: bool,
    #[serde(default)]
    credential_encrypted: bool,
    #[serde(default)]
    signature_encrypted: bool,
    max_bytes: u64,
}

#[derive(Deserialize)]
struct BrokerGeneratedDataKey {
    plaintext_key_b64: String,
    wrapped_dek_b64: String,
    algorithm: String,
}

#[derive(Deserialize)]
struct BrokerUnwrappedDataKey {
    plaintext_key_b64: String,
    envelope_version: u8,
    algorithm: String,
    nonce_b64: String,
    ciphertext_b64: Option<String>,
    storage_path: Option<String>,
    ciphertext_sha256: Option<String>,
    content_type: Option<String>,
}

#[derive(Deserialize)]
struct BrokerBatchUnwrappedDataKey {
    resource_type: String,
    resource_id: String,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    plaintext_key_b64: Option<String>,
    #[serde(default)]
    envelope_version: Option<u8>,
    #[serde(default)]
    algorithm: Option<String>,
    #[serde(default)]
    nonce_b64: Option<String>,
    #[serde(default)]
    ciphertext_b64: Option<String>,
    #[serde(default)]
    storage_path: Option<String>,
    #[serde(default)]
    ciphertext_sha256: Option<String>,
    #[serde(default)]
    content_type: Option<String>,
}

#[derive(Deserialize)]
struct BrokerBatchUnwrappedDataKeys {
    #[serde(default)]
    results: Vec<BrokerBatchUnwrappedDataKey>,
}

#[derive(Deserialize)]
struct R2UrlEnvelope {
    download_url: String,
    #[serde(default)]
    file_encrypted: bool,
    #[serde(default)]
    patient_id: Option<String>,
    #[serde(default)]
    consultation_id: Option<String>,
}

#[derive(Deserialize)]
struct R2PatientRecordEnvelope {
    record: PatientHealthRecord,
}

#[derive(Deserialize)]
struct R2CredentialEnvelope {
    credential: DoctorCredential,
}

#[derive(Deserialize)]
struct R2MessageEnvelope {
    message: ConsultationMessage,
}

#[derive(Deserialize)]
struct R2PrescriptionEnvelope {
    prescription: Prescription,
}

#[derive(Deserialize)]
struct R2PatientPrescriptionsEnvelope {
    prescriptions: Vec<PatientPrescription>,
}


fn deserialize_optional_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value.as_str().unwrap_or_default().to_string())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveBannerConfig {
    #[serde(default, deserialize_with = "deserialize_optional_string")]
    pub title: String,
    #[serde(default)]
    pub cta_label: String,
    /// Allow-listed in-app action key for the live banner CTA.
    #[serde(default)]
    pub cta_action: String,
    #[serde(default)]
    pub footer: String,
    #[serde(default)]
    pub tone: String,
    #[serde(default)]
    pub is_live: bool,
    #[serde(default)]
    pub live_label: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize, Serialize)]
pub struct RecentAdminNotification {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub notification_type: String,
    #[serde(default)]
    pub audience: String,
    #[serde(default)]
    pub target_user_id: Option<String>,
    #[serde(default)]
    pub deep_link: Option<String>,
    #[serde(default)]
    pub priority: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub struct AppRemoteConfig {
    #[serde(default)]
    pub maintenance_mode: bool,
    #[serde(default)]
    pub emergency_banner: String,
    #[serde(default)]
    pub carecore_ai_enabled: Option<bool>,
    #[serde(default)]
    pub walk_and_earn_enabled: Option<bool>,
    #[serde(default)]
    pub live_banners: Vec<LiveBannerConfig>,
    #[serde(default)]
    pub recent_notifications: Vec<RecentAdminNotification>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AudioCallSession {
    pub id: String,
    pub consultation_id: String,
    pub doctor_id: String,
    pub patient_id: String,
    pub status: String,
    pub room_id: Option<String>,
    pub initiated_by: Option<String>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub duration_seconds: Option<i32>,
    pub patient_joined_at: Option<String>,
    pub doctor_joined_at: Option<String>,
    #[serde(default, skip_serializing)]
    pub ice_servers: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AudioCallSignal {
    pub sequence: i64,
    pub signal_type: String,
    pub payload: Value,
    pub created_at: Option<String>,
}

#[derive(Deserialize)]
struct AudioCallEnvelope {
    call: AudioCallSession,
    #[serde(default)]
    ice_servers: Option<Value>,
}

#[derive(Deserialize)]
struct ActiveAudioCallEnvelope {
    call: Option<AudioCallSession>,
}

#[derive(Deserialize)]
struct AudioIceServersEnvelope {
    ice_servers: Value,
}

#[derive(Deserialize)]
struct AudioSignalSentEnvelope {
    sequence: Option<i64>,
    sent: bool,
}

#[derive(Deserialize)]
struct AudioSignalsEnvelope {
    signals: Vec<AudioCallSignal>,
}

pub enum SignUpOutcome {
    Session(AuthSession),
    EmailConfirmationRequired,
}

impl SupabaseClient {
    pub fn new(base_url: &str, publishable_key: &str) -> Result<Self, SupabaseError> {
        let parsed = reqwest::Url::parse(base_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the project URL is not a valid URL".into()))?;

        let is_local_http = parsed.scheme() == "http"
            && matches!(parsed.host_str(), Some("localhost" | "127.0.0.1"));
        if parsed.scheme() != "https" && !is_local_http {
            return Err(SupabaseError::InvalidConfiguration(
                "HTTPS is required, except for local development".into(),
            ));
        }
        if parsed.host_str().is_none() || publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration(
                "the project URL or publishable key is empty".into(),
            ));
        }

        let http = Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(12))
            .pool_max_idle_per_host(8)
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_keepalive(Duration::from_secs(30))
            .build()
            .map_err(|_| SupabaseError::InvalidConfiguration("could not initialise the HTTP client".into()))?;

        Ok(Self {
            http,
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            publishable_key: publishable_key.trim().to_string(),
            key_broker_url: None,
            refresh_state: Arc::new(tokio::sync::Mutex::new(None)),
        })
    }

    /// Attach the separately hosted medical key broker to this client.
    /// The broker URL is public endpoint configuration, not a secret.
    pub fn new_with_key_broker(
        base_url: &str,
        publishable_key: &str,
        key_broker_url: &str,
    ) -> Result<Self, SupabaseError> {
        let mut client = Self::new(base_url, publishable_key)?;
        let broker = key_broker_url.trim();
        if !broker.is_empty() {
            let parsed = reqwest::Url::parse(broker)
                .map_err(|_| SupabaseError::InvalidConfiguration("the medical key broker URL is invalid".into()))?;
            if parsed.scheme() != "https" || parsed.host_str().is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "the medical key broker must use HTTPS".into(),
                ));
            }
            client.key_broker_url = Some(broker.trim_end_matches('/').to_string());
        }
        Ok(client)
    }

    fn auth_url(&self, path: &str) -> String {
        format!("{}/auth/v1/{}", self.base_url, path.trim_start_matches('/'))
    }

    fn rest_url(&self, path: &str) -> String {
        format!("{}/rest/v1/{}", self.base_url, path.trim_start_matches('/'))
    }

    fn rpc_url(&self, fn_name: &str) -> String {
        format!("{}/rest/v1/rpc/{}", self.base_url, fn_name.trim_start_matches('/'))
    }

    fn public_headers(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        request
            .header("apikey", &self.publishable_key)
            .header(header::ACCEPT, "application/json")
    }

    fn authenticated_headers(
        &self,
        request: reqwest::RequestBuilder,
        session: &AuthSession,
    ) -> reqwest::RequestBuilder {
        self.public_headers(request)
            .bearer_auth(&session.access_token)
    }

    async fn read_json<T: DeserializeOwned>(
        response: Response,
    ) -> Result<T, SupabaseError> {
        let status = response.status();
        let bytes = response.bytes().await.map_err(|_| SupabaseError::Network)?;

        let value: Value = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).map_err(|_| {
                if status.is_success() {
                    SupabaseError::InvalidResponse
                } else {
                    SupabaseError::Api("The request could not be completed.".into())
                }
            })?
        };

        if !status.is_success() {
            return Err(Self::api_error(status, &value));
        }

        serde_json::from_value(value).map_err(|_| SupabaseError::InvalidResponse)
    }

    async fn expect_success(response: Response) -> Result<(), SupabaseError> {
        let status = response.status();
        let bytes = response.bytes().await.map_err(|_| SupabaseError::Network)?;
        if status.is_success() {
            return Ok(());
        }

        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Err(Self::api_error(status, &value))
    }

    fn api_error(status: StatusCode, value: &Value) -> SupabaseError {
        let raw = value
            .get("msg")
            .or_else(|| value.get("message"))
            .or_else(|| value.get("error_description"))
            .or_else(|| value.get("error"))
            .and_then(Value::as_str)
            .unwrap_or("");

        let lower = raw.to_ascii_lowercase();
        let safe_message = if status == StatusCode::TOO_MANY_REQUESTS {
            "Too many attempts. Wait a little and try again."
        } else if lower.contains("invalid login credentials") {
            "The email or password is incorrect."
        } else if lower.contains("email not confirmed") {
            "Confirm your email address before signing in."
        } else if lower.contains("already registered") || lower.contains("user already registered") {
            "An account already exists for this email address. Try signing in."
        } else if lower.contains("password") && lower.contains("weak") {
            "Choose a stronger password."
        } else if status == StatusCode::FORBIDDEN
            && (lower.contains("permission denied")
                || lower.contains("insufficient_privilege")
                || lower.contains("row-level security")
                || lower.contains("not allowed"))
        {
            "This action is not permitted by database grants yet. Apply the latest Supabase SQL migration."
        } else if lower.contains("delete_my_account")
            && (status == StatusCode::NOT_FOUND
                || lower.contains("could not find the function")
                || lower.contains("schema cache"))
        {
            "Account deletion is not set up on this Supabase project yet. Run the account deletion SQL migration."
        } else if status == StatusCode::PAYMENT_REQUIRED || lower.contains("insufficient wallet balance") {
            return SupabaseError::Api(
                "Insufficient wallet balance. Refresh your MedLive Wallet to check the current consultation fee before placing a call.".to_string(),
            );
        } else if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            "Your session could not be verified. Sign in again."
        } else if status == StatusCode::SERVICE_UNAVAILABLE && (
            lower.contains("r2_not_configured")
                || lower.contains("private document storage is not configured")
                || lower.contains("r2 is not configured")
        ) {
            "Private document storage is not configured. Add R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME to the Doctor project's Edge Function secrets."
        } else if status == StatusCode::SERVICE_UNAVAILABLE && (
            lower.contains("supabase_admin_key_missing")
                || lower.contains("supabase_service_role_key")
        ) {
            "Doctor project server credentials are not configured. Check the Doctor project's Edge Function environment."
        } else if status == StatusCode::SERVICE_UNAVAILABLE && lower.contains("audio relay") {
            "Audio calling is not configured. Add TURN_KEY_ID and TURN_KEY_API_TOKEN to the Doctor project's Edge Function secrets."
        } else if status == StatusCode::NOT_FOUND && (
            lower.contains("requested function was not found")
                || lower.contains("could not find the function")
                || lower.contains("function not found")
        ) {
            "A required Medlive backend function is missing. Deploy the current Edge Functions to the Doctor Supabase project."
        } else if status == StatusCode::SERVICE_UNAVAILABLE || status.is_server_error() {
            "The Medlive service is temporarily unavailable. Try again shortly."
        } else if !raw.is_empty() {
            raw
        } else {
            "The request could not be completed. Check your details and try again."
        };

        SupabaseError::Api(safe_message.to_string())
    }

    fn session_from_raw(raw: RawSession) -> AuthSession {
        let expires_at = raw.expires_at.or_else(|| {
            raw.expires_in.and_then(|seconds| {
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .ok()
                    .map(|now| now.as_secs() as i64 + seconds)
            })
        });

        AuthSession {
            access_token: raw.access_token,
            refresh_token: raw.refresh_token,
            expires_at,
            user: AuthUser {
                id: raw.user.id,
                email: raw.user.email,
                phone: raw.user.phone,
                user_metadata: raw.user.user_metadata,
            },
        }
    }

    pub async fn sign_up(
        &self,
        email: &str,
        password: &str,
        full_name: &str,
    ) -> Result<SignUpOutcome, SupabaseError> {
        let response = self.public_headers(
            self.http.post(self.auth_url("signup")),
        )
        .json(&SignUpRequest {
            email,
            password,
            data: SignUpMetadata { full_name },
        })
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        let status = response.status();
        let bytes = response.bytes().await.map_err(|_| SupabaseError::Network)?;
        let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);

        if !status.is_success() {
            return Err(Self::api_error(status, &value));
        }

        if value.get("access_token").and_then(Value::as_str).is_some() {
            let raw: RawSession =
                serde_json::from_value(value).map_err(|_| SupabaseError::InvalidResponse)?;
            Ok(SignUpOutcome::Session(Self::session_from_raw(raw)))
        } else {
            // Supabase returns a user without a session when email confirmation
            // is enabled. Do not mark that user as authenticated.
            Ok(SignUpOutcome::EmailConfirmationRequired)
        }
    }

    pub async fn sign_in(
        &self,
        email: &str,
        password: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let response = self.public_headers(
            self.http.post(self.auth_url("token"))
                .query(&[("grant_type", "password")]),
        )
        .json(&PasswordRequest { email, password })
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        let raw: RawSession = Self::read_json(response).await?;
        Ok(Self::session_from_raw(raw))
    }

    pub async fn refresh_session(
        &self,
        session: &AuthSession,
    ) -> Result<AuthSession, SupabaseError> {
        let response = self.public_headers(
            self.http.post(self.auth_url("token"))
                .query(&[("grant_type", "refresh_token")]),
        )
        .json(&RefreshRequest {
            refresh_token: &session.refresh_token,
        })
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        let raw: RawSession = Self::read_json(response).await?;
        Ok(Self::session_from_raw(raw))
    }

    pub async fn refresh_if_expiring(
        &self,
        session: &AuthSession,
    ) -> Result<AuthSession, SupabaseError> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);

        // Refresh when expiry is missing or close. A persisted session should
        // never be treated as valid forever just because its expiry was omitted.
        if !session.expires_at.is_none_or(|expiry| expiry <= now + 90) {
            return Ok(session.clone());
        }

        // Supabase rotates refresh tokens. Concurrent API calls often share the
        // same expiring session, so they must share one refresh request and its
        // replacement token rather than racing the one-time refresh token.
        let mut refresh_state = self.refresh_state.lock().await;
        if let Some((previous_refresh_token, refreshed_session)) = refresh_state.as_ref()
            && previous_refresh_token == &session.refresh_token
        {
            return Ok(refreshed_session.clone());
        }

        let refreshed_session = self.refresh_session(session).await?;
        *refresh_state = Some((session.refresh_token.clone(), refreshed_session.clone()));
        Ok(refreshed_session)
    }

    pub async fn request_password_reset(&self, email: &str) -> Result<(), SupabaseError> {
        let response = self.public_headers(
            self.http.post(self.auth_url("recover")),
        )
        .json(&RecoverRequest { email })
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        Self::expect_success(response).await
    }


    pub async fn submit_support_request(
        &self,
        session: &AuthSession,
        category: &str,
        subject: &str,
        message: &str,
    ) -> Result<(AuthSession, SupportRequest), SupabaseError> {
        let category = category.trim();
        let subject = subject.trim();
        let message = message.trim();
        if !matches!(category, "account" | "consultation" | "medical_records" | "doctor_verification" | "billing" | "privacy" | "other") {
            return Err(SupabaseError::Api("Choose a valid support category.".into()));
        }
        if !(4..=120).contains(&subject.chars().count()) {
            return Err(SupabaseError::Api("Subject must contain 4 to 120 characters.".into()));
        }
        if !(10..=4000).contains(&message.chars().count()) {
            return Err(SupabaseError::Api("Message must contain 10 to 4,000 characters.".into()));
        }

        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("support_requests"))
                .header("Prefer", "return=representation"),
            &valid_session,
        ).json(&json!({
            "user_id": valid_session.user.id,
            "category": category,
            "subject": subject,
            "message": message,
        })).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<SupportRequest> = Self::read_json(response).await?;
        let request = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
        Ok((valid_session, request))
    }

    pub async fn list_support_requests(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<SupportRequest>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let user_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("support_requests"))
                .query(&[
                    ("select", "id,user_id,category,subject,message,status,created_at"),
                    ("user_id", user_filter.as_str()),
                    ("order", "created_at.desc"),
                    ("limit", "50"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let rows: Vec<SupportRequest> = Self::read_json(response).await?;
        Ok((valid_session, rows))
    }

    pub async fn sign_out(&self, session: &AuthSession) -> Result<(), SupabaseError> {
        let response = self.authenticated_headers(
            self.http.post(self.auth_url("logout")),
            session,
        )
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        Self::expect_success(response).await
    }

    pub async fn get_patient_profile(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Option<PatientProfile>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let id_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("patient_profiles"))
                .query(&[
                    ("select", PROFILE_SELECT),
                    ("id", id_filter.as_str()),
                ]),
            &valid_session,
        )
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        let profiles: Vec<PatientProfile> = Self::read_json(response).await?;
        let Some(mut profile) = profiles.into_iter().next() else {
            return Ok((valid_session, None));
        };

        // Legacy profiles remain readable during the staged migration. New or
        // updated profiles carry no clear PII in their Postgres row.
        if profile.profile_encrypted {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Secure Patient profile decryption requires MEDLIVE_KEY_BROKER_URL.".into(),
                ));
            }
            let scope = json!({
                "project": "patient",
                "auth_project": "patient",
                "resource_type": "patient_profile",
                "resource_id": valid_session.user.id,
                "patient_id": valid_session.user.id,
                "consultation_id": null,
                "purpose": "patient_profile_management",
            });
            let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
                &valid_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await?;
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: ciphertext_b64.to_string(),
            };
            let aad = resource_aad("patient", "patient_profile", &valid_session.user.id);
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("The Patient profile could not be authenticated or decrypted.".into()))?,
            );
            let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
            profile.full_name = clear.get("full_name").and_then(Value::as_str)
                .ok_or(SupabaseError::InvalidResponse)?.to_string();
            profile.phone = clear.get("phone").and_then(Value::as_str).map(str::to_string);
            profile.date_of_birth = clear.get("date_of_birth").and_then(Value::as_str).map(str::to_string);
            profile.locality = clear.get("locality").and_then(Value::as_str).map(str::to_string);
            return Ok((unwrapped_session, Some(profile)));
        }

        // Migrate a legacy plaintext profile on the authenticated device as
        // soon as the KMS broker is configured. No service-role export or
        // server-side plaintext migration is used.
        if !profile.profile_encrypted
            && self.key_broker_url.is_some()
            && !profile.full_name.trim().is_empty()
        {
            let migration_input = PatientProfileInput {
                full_name: profile.full_name.clone(),
                phone: profile.phone.clone(),
                date_of_birth: profile.date_of_birth.clone(),
                locality: profile.locality.clone(),
                preferred_language: profile.preferred_language.clone(),
            };
            let (migrated_session, encrypted_profile) =
                self.upsert_patient_profile(&valid_session, &migration_input).await?;
            return Ok((migrated_session, Some(encrypted_profile)));
        }

        Ok((valid_session, Some(profile)))
    }

    pub async fn upsert_patient_profile(
        &self,
        session: &AuthSession,
        input: &PatientProfileInput,
    ) -> Result<(AuthSession, PatientProfile), SupabaseError> {
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure Patient profile encryption requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let profile_id = valid_session.user.id.clone();
        let scope = json!({
            "project": "patient",
            "auth_project": "patient",
            "resource_type": "patient_profile",
            "resource_id": profile_id,
            "patient_id": valid_session.user.id,
            "consultation_id": null,
            "purpose": "patient_profile_management",
        });
        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) = self.call_key_broker(
            &valid_session,
            "/v1/data-keys/generate",
            scope.clone(),
        ).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();

        #[derive(Serialize)]
        struct PatientProfilePayload<'a> {
            full_name: &'a str,
            phone: &'a Option<String>,
            date_of_birth: &'a Option<String>,
            locality: &'a Option<String>,
        }
        let profile_payload = PatientProfilePayload {
            full_name: input.full_name.trim(),
            phone: &input.phone,
            date_of_birth: &input.date_of_birth,
            locality: &input.locality,
        };
        let plaintext = Zeroizing::new(
            serde_json::to_vec(&profile_payload).map_err(|_| SupabaseError::InvalidResponse)?,
        );
        let aad = resource_aad("patient", "patient_profile", &profile_id);
        let encrypted = encrypt_with_data_key(&data_key, &plaintext, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;

        // The broker inserts the metadata-only profile row and its current
        // envelope in one transaction, then clears any prior plaintext fields.
        let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
            &generated_session,
            "/v1/envelopes/register",
            json!({
                "project": "patient",
                "auth_project": "patient",
                "resource_type": "patient_profile",
                "resource_id": profile_id,
                "patient_id": valid_session.user.id,
                "consultation_id": null,
                "purpose": "patient_profile_management",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "ciphertext_b64": encrypted.ciphertext,
                "content_type": "application/json",
            }),
        ).await?;

        // Language is a non-clinical preference required for UI localisation.
        let id_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.patch(self.rest_url("patient_profiles"))
                .query(&[("id", id_filter.as_str())])
                .header("Prefer", "return=minimal"),
            &registered_session,
        )
        .json(&json!({ "preferred_language": input.preferred_language }))
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;

        let profile = PatientProfile {
            id: valid_session.user.id.clone(),
            full_name: input.full_name.trim().to_string(),
            phone: input.phone.clone(),
            date_of_birth: input.date_of_birth.clone(),
            locality: input.locality.clone(),
            preferred_language: input.preferred_language.clone(),
            profile_encrypted: true,
            created_at: None,
        };
        Ok((registered_session, profile))
    }


    /// Refuses legacy text-only service areas. Nearby matching requires validated coordinates.
    pub async fn add_doctor_service_area(
        &self,
        _session: &AuthSession,
        _locality: &str,
        _city: &str,
        _state: &str,
    ) -> Result<AuthSession, SupabaseError> {
        Err(SupabaseError::Api(
            "A GPS-verified clinic location is required. Add the service area from the Doctor Profile screen.".into(),
        ))
    }

    pub async fn add_doctor_specialty(
        &self,
        session: &AuthSession,
        specialty: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let specialty = specialty.trim();
        if specialty.chars().count() < 2 || specialty.chars().count() > 80 {
            return Err(SupabaseError::Api("Enter a valid medical speciality.".into()));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("doctor_specialties"))
                .query(&[("on_conflict", "doctor_id,specialty")])
                .header("Prefer", "resolution=ignore-duplicates,return=minimal"),
            &valid_session,
        ).json(&[DoctorSpecialtyInsert {
            doctor_id: &valid_session.user.id,
            specialty,
        }]).send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }





    async fn call_r2<T: DeserializeOwned>(
        &self,
        session: &AuthSession,
        project_url: &str,
        publishable_key: &str,
        payload: Value,
    ) -> Result<(AuthSession, T), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = reqwest::Url::parse(project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the storage service project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the storage service URL or publishable key is invalid".into()));
        }
        let url = format!("{}/functions/v1/r2-files", project_url.trim().trim_end_matches('/'));
        let response = self.http.post(url)
            .header("apikey", publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&payload)
            .send().await.map_err(|_| SupabaseError::Network)?;
        let parsed: T = Self::read_json(response).await?;
        Ok((valid_session, parsed))
    }

    async fn call_key_broker<T: DeserializeOwned>(
        &self,
        session: &AuthSession,
        endpoint: &str,
        payload: Value,
    ) -> Result<(AuthSession, T), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = self.key_broker_url.as_deref().ok_or_else(|| {
            SupabaseError::InvalidConfiguration(
                "the independent medical key broker is not configured; set MEDLIVE_KEY_BROKER_URL and rebuild".into(),
            )
        })?;
        let url = format!("{}/{}", base.trim_end_matches('/'), endpoint.trim_start_matches('/'));
        let response = self.http.post(url)
            .bearer_auth(&valid_session.access_token)
            .header(header::ACCEPT, "application/json")
            .json(&payload)
            .send().await.map_err(|_| SupabaseError::Network)?;
        let parsed: T = Self::read_json(response).await?;
        Ok((valid_session, parsed))
    }

    async fn download_r2_object(&self, download_url: &str, max_bytes: usize) -> Result<Vec<u8>, SupabaseError> {
        let parsed = reqwest::Url::parse(download_url).map_err(|_| SupabaseError::InvalidResponse)?;
        let host = parsed.host_str().unwrap_or_default();
        if parsed.scheme() != "https" || !host.ends_with(".r2.cloudflarestorage.com") {
            return Err(SupabaseError::InvalidResponse);
        }
        let response = self.http.get(parsed).send().await.map_err(|_| SupabaseError::Network)?;
        let status = response.status();
        if !status.is_success() {
            return Err(SupabaseError::Api("The private medical document could not be downloaded.".into()));
        }
        if response.content_length().is_some_and(|size| size > max_bytes as u64) {
            return Err(SupabaseError::Api("The encrypted medical document is larger than expected.".into()));
        }
        let bytes = response.bytes().await.map_err(|_| SupabaseError::Network)?;
        if bytes.is_empty() || bytes.len() > max_bytes {
            return Err(SupabaseError::InvalidResponse);
        }
        Ok(bytes.to_vec())
    }

    fn decode_data_key(value: &str) -> Result<Zeroizing<Vec<u8>>, SupabaseError> {
        let key = BASE64.decode(value).map_err(|_| SupabaseError::InvalidResponse)?;
        if key.len() != 32 {
            return Err(SupabaseError::InvalidResponse);
        }
        Ok(Zeroizing::new(key))
    }

    fn decrypt_batch_resource(
        resource_type: &str,
        resource_id: &str,
        envelope: &BrokerBatchUnwrappedDataKey,
    ) -> Result<Zeroizing<Vec<u8>>, SupabaseError> {
        if envelope.resource_type != resource_type
            || envelope.resource_id != resource_id
            || envelope.error.is_some()
            || envelope.envelope_version != Some(1)
            || envelope.algorithm.as_deref() != Some("AES-256-GCM")
        {
            return Err(SupabaseError::InvalidResponse);
        }
        let ciphertext_b64 = envelope.ciphertext_b64.as_deref()
            .ok_or(SupabaseError::InvalidResponse)?;
        let mut ciphertext = BASE64.decode(ciphertext_b64)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        if let Some(expected_digest) = envelope.ciphertext_sha256.as_deref()
            && !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&ciphertext))
        {
            ciphertext.zeroize();
            return Err(SupabaseError::Api("The encrypted medical resource failed its integrity check.".into()));
        }
        let plaintext_key = envelope.plaintext_key_b64.as_deref()
            .ok_or(SupabaseError::InvalidResponse)?;
        let data_key = Self::decode_data_key(plaintext_key)?;
        let nonce = envelope.nonce_b64.as_deref()
            .ok_or(SupabaseError::InvalidResponse)?;
        let encrypted = EncryptedEnvelope {
            version: envelope.envelope_version.unwrap_or_default(),
            algorithm: envelope.algorithm.clone().unwrap_or_default(),
            nonce: nonce.to_string(),
            ciphertext: BASE64.encode(&ciphertext),
        };
        ciphertext.zeroize();
        let aad = resource_aad("doctor", resource_type, resource_id);
        let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
            .map_err(|_| SupabaseError::Api("The medical resource could not be authenticated or decrypted.".into()))?;
        Ok(Zeroizing::new(plaintext))
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    async fn upload_r2_object(
        &self,
        upload_url: &str,
        content_type: &str,
        bytes: Vec<u8>,
    ) -> Result<(), SupabaseError> {
        let parsed = reqwest::Url::parse(upload_url)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        if parsed.scheme() != "https"
            || !parsed.host_str().unwrap_or_default().ends_with(".r2.cloudflarestorage.com") {
            return Err(SupabaseError::InvalidResponse);
        }
        let response = self.http.put(parsed)
            .header(header::CONTENT_TYPE, content_type)
            .header("cache-control", "private, no-store")
            .body(bytes)
            .send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await
    }

    pub async fn list_patient_health_records(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<PatientHealthRecord>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let patient_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("patient_health_records"))
                .query(&[
                    ("select", "id,patient_id,record_type,title,storage_path,mime_type,recorded_on,created_at,metadata_encrypted,file_encrypted"),
                    ("patient_id", patient_filter.as_str()),
                    ("order", "created_at.desc"),
                    ("limit", "100"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<PatientHealthRecord> = Self::read_json(response).await?;
        let mut current_session = valid_session;

        for record in rows.iter_mut().filter(|row| row.metadata_encrypted) {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Secure Health Vault metadata requires MEDLIVE_KEY_BROKER_URL.".into(),
                ));
            }
            let scope = json!({
                "project": "patient",
                "auth_project": "patient",
                "resource_type": "patient_health_vault_metadata",
                "resource_id": record.id,
                "patient_id": current_session.user.id,
                "consultation_id": null,
                "purpose": "patient_vault_view",
            });
            let (unwrapped_session, mut envelope) =
                self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await?;
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_b64 = envelope.ciphertext_b64.as_deref()
                .ok_or(SupabaseError::InvalidResponse)?;
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: ciphertext_b64.to_string(),
            };
            let aad = resource_aad("patient", "patient_health_vault_metadata", &record.id);
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("Health Vault metadata could not be authenticated or decrypted.".into()))?,
            );
            let metadata: Value = serde_json::from_slice(&plaintext)
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let title = metadata.get("title").and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty() && value.chars().count() <= 160)
                .ok_or(SupabaseError::InvalidResponse)?;
            let record_type = metadata.get("record_type").and_then(Value::as_str)
                .filter(|value| matches!(*value, "lab_report" | "prescription" | "imaging" | "discharge_summary" | "other"))
                .ok_or(SupabaseError::InvalidResponse)?;
            let mime_type = metadata.get("mime_type").and_then(Value::as_str)
                .filter(|value| matches!(*value, "application/pdf" | "image/jpeg" | "image/png"))
                .ok_or(SupabaseError::InvalidResponse)?;
            record.title = title.to_string();
            record.record_type = record_type.to_string();
            record.mime_type = Some(mime_type.to_string());
            record.recorded_on = metadata.get("recorded_on")
                .and_then(Value::as_str).map(str::to_string);
            current_session = unwrapped_session;
        }

        Ok((current_session, rows))
    }

    /// Mirrors a patient's Health Vault record index to Doctor Supabase so a treating physician can view them only during an active call.
    pub async fn sync_patient_vault_index(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        records: &[PatientHealthRecord],
    ) {
        if records.is_empty() {
            return;
        }
        let payload_rows: Vec<Value> = records
            .iter()
            .take(60)
            .map(|r| {
                json!({
                    "id": r.id,
                    "record_type": if r.metadata_encrypted { "other" } else { r.record_type.as_str() },
                    "title": if r.metadata_encrypted { "[encrypted]" } else { r.title.as_str() },
                    "storage_path": r.storage_path,
                    "mime_type": if r.metadata_encrypted { Some("application/octet-stream") } else { r.mime_type.as_deref() },
                    "recorded_on": if r.metadata_encrypted { None } else { r.recorded_on.as_deref() },
                    "metadata_encrypted": r.metadata_encrypted,
                    "file_encrypted": r.file_encrypted,
                    "created_at": r.created_at,
                })
            })
            .collect();
        let _: Result<(AuthSession, Value), SupabaseError> = self
            .call_r2(
                session,
                doctor_project_url,
                doctor_publishable_key,
                json!({
                    "action": "sync-patient-vault-index",
                    "records": payload_rows,
                }),
            )
            .await;
    }

    /// Loads patient previous consultations (notes, transcripts, prescriptions, chat) and active-call-only Health Vault records.
    pub async fn get_doctor_patient_context(
        &self,
        session: &AuthSession,
        consultation_id: &str,
    ) -> Result<(AuthSession, DoctorPatientContextResponse), SupabaseError> {
        let base = self.base_url.clone();
        let key = self.publishable_key.clone();
        let (mut current_session, mut context): (AuthSession, DoctorPatientContextResponse) =
            self.call_r2(
                session,
                &base,
                &key,
                json!({
                    "action": "doctor-patient-context",
                    "consultation_id": consultation_id.trim(),
                }),
            ).await?;

        for record in context.health_vault.iter_mut().filter(|item| item.metadata_encrypted) {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Secure Health Vault metadata access requires MEDLIVE_KEY_BROKER_URL.".into(),
                ));
            }
            let scope = json!({
                "project": "patient",
                "auth_project": "doctor",
                "resource_type": "patient_health_vault_metadata",
                "resource_id": record.id,
                "patient_id": context.patient_id,
                "consultation_id": context.consultation_id,
                "purpose": "patient_vault_view",
            });
            let (unwrapped_session, mut envelope) =
                self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await?;
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_b64 = envelope.ciphertext_b64.as_deref()
                .ok_or(SupabaseError::InvalidResponse)?;
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: ciphertext_b64.to_string(),
            };
            let aad = resource_aad("patient", "patient_health_vault_metadata", &record.id);
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("Patient Health Vault metadata could not be authenticated or decrypted.".into()))?,
            );
            let metadata: Value = serde_json::from_slice(&plaintext)
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let title = metadata.get("title").and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty() && value.chars().count() <= 160)
                .ok_or(SupabaseError::InvalidResponse)?;
            let record_type = metadata.get("record_type").and_then(Value::as_str)
                .filter(|value| matches!(*value, "lab_report" | "prescription" | "imaging" | "discharge_summary" | "other"))
                .ok_or(SupabaseError::InvalidResponse)?;
            let mime_type = metadata.get("mime_type").and_then(Value::as_str)
                .filter(|value| matches!(*value, "application/pdf" | "image/jpeg" | "image/png"))
                .ok_or(SupabaseError::InvalidResponse)?;
            record.title = title.to_string();
            record.record_type = record_type.to_string();
            record.mime_type = Some(mime_type.to_string());
            record.recorded_on = metadata.get("recorded_on")
                .and_then(Value::as_str).map(str::to_string);
            current_session = unwrapped_session;
        }

        // Prior consultations are returned as metadata shells by the R2
        // endpoint. Decrypt each protected resource on this device, scoped to
        // the original consultation and patient while the current call is active.
        for prior in context.previous_consultations.iter_mut() {
            let prior_id = prior.consultation.id.clone();
            let patient_id = context.patient_id.clone();

            if prior.consultation.symptoms_summary.as_deref() == Some("[encrypted]") {
                let scope = json!({
                    "project": "doctor",
                    "auth_project": "doctor",
                    "resource_type": "consultation_symptoms",
                    "resource_id": prior_id,
                    "patient_id": patient_id,
                    "consultation_id": prior_id,
                    "purpose": "consultation",
                });
                match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session, "/v1/data-keys/unwrap", scope,
                ).await {
                    Ok((next_session, mut envelope)) => {
                        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                            return Err(SupabaseError::InvalidResponse);
                        }
                        let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                        envelope.plaintext_key_b64.zeroize();
                        let encrypted = EncryptedEnvelope {
                            version: envelope.envelope_version,
                            algorithm: envelope.algorithm,
                            nonce: envelope.nonce_b64,
                            ciphertext: ciphertext_b64.to_string(),
                        };
                        let aad = resource_aad("doctor", "consultation_symptoms", &prior_id);
                        let plaintext = Zeroizing::new(
                            decrypt_with_data_key(&data_key, &encrypted, &aad)
                                .map_err(|_| SupabaseError::Api("Prior consultation symptoms could not be authenticated or decrypted.".into()))?,
                        );
                        prior.consultation.symptoms_summary = Some(decode_consultation_symptoms_json(plaintext.as_slice())?);
                        current_session = next_session;
                    }
                    Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                        prior.consultation.symptoms_summary = None;
                    }
                    Err(error) => return Err(error),
                }
            }

            if let Some(note) = prior.clinical_note.as_mut() {
                let note_encrypted = [
                    note.subjective.as_deref(),
                    note.objective.as_deref(),
                    note.assessment.as_deref(),
                    note.plan.as_deref(),
                ].contains(&Some("[encrypted]"));
                if note_encrypted {
                    let scope = json!({
                        "project": "doctor",
                        "auth_project": "doctor",
                        "resource_type": "clinical_note",
                        "resource_id": note.id,
                        "patient_id": patient_id,
                        "consultation_id": prior_id,
                        "purpose": "consultation",
                    });
                    match self.call_key_broker::<BrokerUnwrappedDataKey>(
                        &current_session, "/v1/data-keys/unwrap", scope,
                    ).await {
                        Ok((next_session, mut envelope)) => {
                            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                                return Err(SupabaseError::InvalidResponse);
                            }
                            let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                            envelope.plaintext_key_b64.zeroize();
                            let encrypted = EncryptedEnvelope {
                                version: envelope.envelope_version,
                                algorithm: envelope.algorithm,
                                nonce: envelope.nonce_b64,
                                ciphertext: ciphertext_b64.to_string(),
                            };
                            let aad = resource_aad("doctor", "clinical_note", &note.id);
                            let plaintext = Zeroizing::new(
                                decrypt_with_data_key(&data_key, &encrypted, &aad)
                                    .map_err(|_| SupabaseError::Api("Prior clinical note could not be authenticated or decrypted.".into()))?,
                            );
                            let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
                            note.subjective = clear.get("subjective").and_then(Value::as_str).map(str::to_string);
                            note.objective = clear.get("objective").and_then(Value::as_str).map(str::to_string);
                            note.assessment = clear.get("assessment").and_then(Value::as_str).map(str::to_string);
                            note.plan = clear.get("plan").and_then(Value::as_str).map(str::to_string);
                            current_session = next_session;
                        }
                        Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                            note.subjective = None;
                            note.objective = None;
                            note.assessment = None;
                            note.plan = None;
                        }
                        Err(error) => return Err(error),
                    }
                }
            }

            for prescription in prior.prescriptions.iter_mut() {
                if prescription.diagnosis.as_deref() != Some("[encrypted]") &&
                    prescription.instructions.as_deref() != Some("[encrypted]") {
                    continue;
                }
                let scope = json!({
                    "project": "doctor",
                    "auth_project": "doctor",
                    "resource_type": "prescription",
                    "resource_id": prescription.id,
                    "patient_id": patient_id,
                    "consultation_id": prior_id,
                    "purpose": "consultation",
                });
                match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session, "/v1/data-keys/unwrap", scope,
                ).await {
                    Ok((next_session, mut envelope)) => {
                        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                            return Err(SupabaseError::InvalidResponse);
                        }
                        let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                        envelope.plaintext_key_b64.zeroize();
                        let encrypted = EncryptedEnvelope {
                            version: envelope.envelope_version,
                            algorithm: envelope.algorithm,
                            nonce: envelope.nonce_b64,
                            ciphertext: ciphertext_b64.to_string(),
                        };
                        let aad = resource_aad("doctor", "prescription", &prescription.id);
                        let plaintext = Zeroizing::new(
                            decrypt_with_data_key(&data_key, &encrypted, &aad)
                                .map_err(|_| SupabaseError::Api("Prior prescription could not be authenticated or decrypted.".into()))?,
                        );
                        let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
                        prescription.diagnosis = clear.get("diagnosis").and_then(Value::as_str).map(str::to_string);
                        prescription.medicines = clear.get("medicines").cloned().unwrap_or_else(|| json!([]));
                        prescription.instructions = clear.get("instructions").and_then(Value::as_str).map(str::to_string);
                        prescription.follow_up_on = clear.get("follow_up_on").and_then(Value::as_str).map(str::to_string);
                        prescription.encrypted = false;
                        current_session = next_session;
                    }
                    Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                        prescription.diagnosis = None;
                        prescription.medicines = json!([]);
                        prescription.instructions = None;
                        prescription.follow_up_on = None;
                        prescription.encrypted = false;
                    }
                    Err(error) => return Err(error),
                }
            }

            for message in prior.messages.iter_mut() {
                if message.body.as_deref() == Some("[encrypted]") {
                    let scope = json!({
                        "project": "doctor",
                        "auth_project": "doctor",
                        "resource_type": "consultation_message",
                        "resource_id": message.id,
                        "patient_id": patient_id,
                        "consultation_id": prior_id,
                        "purpose": "consultation",
                    });
                    match self.call_key_broker::<BrokerUnwrappedDataKey>(
                        &current_session, "/v1/data-keys/unwrap", scope,
                    ).await {
                        Ok((next_session, mut envelope)) => {
                            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                                return Err(SupabaseError::InvalidResponse);
                            }
                            let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                            let ciphertext_bytes = BASE64.decode(ciphertext_b64).map_err(|_| SupabaseError::InvalidResponse)?;
                            let expected_digest = envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                            if !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&ciphertext_bytes)) {
                                return Err(SupabaseError::Api("Prior chat message failed its integrity check.".into()));
                            }
                            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                            envelope.plaintext_key_b64.zeroize();
                            let encrypted = EncryptedEnvelope {
                                version: envelope.envelope_version,
                                algorithm: envelope.algorithm,
                                nonce: envelope.nonce_b64,
                                ciphertext: ciphertext_b64.to_string(),
                            };
                            let aad = resource_aad("doctor", "consultation_message", &message.id);
                            let plaintext = Zeroizing::new(
                                decrypt_with_data_key(&data_key, &encrypted, &aad)
                                    .map_err(|_| SupabaseError::Api("Prior chat message could not be authenticated or decrypted.".into()))?,
                            );
                            message.body = String::from_utf8(plaintext.to_vec()).ok();
                            current_session = next_session;
                        }
                        Err(SupabaseError::Api(error)) if error.contains("Encrypted key envelope was not found") => {
                            message.body = Some("Encrypted message unavailable".into());
                        }
                        Err(error) => return Err(error),
                    }
                }

                if message.attachment_encrypted && message.storage_path.is_some() {
                    match self.get_doctor_context_file_url(
                        &current_session,
                        &context.consultation_id,
                        "prior_attachment",
                        &message.id,
                        message.storage_path.as_deref(),
                    ).await {
                        Ok((next_session, url)) => {
                            current_session = next_session;
                            message.attachment_url = Some(url);
                        }
                        Err(SupabaseError::Api(message_error)) if message_error.contains("Encrypted key envelope was not found") => {
                            message.attachment_url = None;
                        }
                        Err(error) => return Err(error),
                    }
                }
            }

            for segment in prior.transcript_segments.iter_mut() {
                if segment.transcript_text != "[encrypted]" {
                    continue;
                }
                let scope = json!({
                    "project": "doctor",
                    "auth_project": "doctor",
                    "resource_type": "transcript_segment",
                    "resource_id": segment.id,
                    "patient_id": patient_id,
                    "consultation_id": prior_id,
                    "purpose": "consultation",
                });
                match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session, "/v1/data-keys/unwrap", scope,
                ).await {
                    Ok((next_session, mut envelope)) => {
                        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                            return Err(SupabaseError::InvalidResponse);
                        }
                        let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                        envelope.plaintext_key_b64.zeroize();
                        let encrypted = EncryptedEnvelope {
                            version: envelope.envelope_version,
                            algorithm: envelope.algorithm,
                            nonce: envelope.nonce_b64,
                            ciphertext: ciphertext_b64.to_string(),
                        };
                        let aad = resource_aad("doctor", "transcript_segment", &segment.id);
                        let plaintext = Zeroizing::new(
                            decrypt_with_data_key(&data_key, &encrypted, &aad)
                                .map_err(|_| SupabaseError::Api("Prior transcript segment could not be authenticated or decrypted.".into()))?,
                        );
                        let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
                        segment.speaker_name = clear.get("speaker_name").and_then(Value::as_str).unwrap_or(&segment.speaker_role).to_string();
                        segment.transcript_text = clear.get("transcript_text").and_then(Value::as_str).unwrap_or_default().to_string();
                        segment.english_translation = clear.get("english_translation").and_then(Value::as_str).map(str::to_string);
                        current_session = next_session;
                    }
                    Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                        segment.transcript_text = "Transcript segment unavailable".into();
                    }
                    Err(error) => return Err(error),
                }
            }

            if let Some(summary) = prior.transcript_summary.as_mut()
                && summary.summary_text == "[encrypted]"
            {
                    let scope = json!({
                        "project": "doctor",
                        "auth_project": "doctor",
                        "resource_type": "transcript_summary",
                        "resource_id": prior_id,
                        "patient_id": patient_id,
                        "consultation_id": prior_id,
                        "purpose": "consultation",
                    });
                    match self.call_key_broker::<BrokerUnwrappedDataKey>(
                        &current_session, "/v1/data-keys/unwrap", scope,
                    ).await {
                        Ok((next_session, mut envelope)) => {
                            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                                return Err(SupabaseError::InvalidResponse);
                            }
                            let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                            envelope.plaintext_key_b64.zeroize();
                            let encrypted = EncryptedEnvelope {
                                version: envelope.envelope_version,
                                algorithm: envelope.algorithm,
                                nonce: envelope.nonce_b64,
                                ciphertext: ciphertext_b64.to_string(),
                            };
                            let aad = resource_aad("doctor", "transcript_summary", &prior_id);
                            let plaintext = Zeroizing::new(
                                decrypt_with_data_key(&data_key, &encrypted, &aad)
                                    .map_err(|_| SupabaseError::Api("Prior transcript summary could not be authenticated or decrypted.".into()))?,
                            );
                            let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
                            summary.chief_complaint = clear.get("chief_complaint").and_then(Value::as_str).map(str::to_string);
                            summary.summary_text = clear.get("summary_text").and_then(Value::as_str).unwrap_or_default().to_string();
                            summary.key_points = clear.get("key_points").and_then(Value::as_array)
                                .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
                                .unwrap_or_default();
                            summary.languages_used = clear.get("languages_used").and_then(Value::as_array)
                                .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
                                .unwrap_or_default();
                            current_session = next_session;
                        }
                        Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                            summary.summary_text = "Transcript summary unavailable".into();
                        }
                        Err(error) => return Err(error),
                    }
            }
        }

        Ok((current_session, context))
    }

    /// Opens an active-call Health Vault document. New encrypted records are
    /// downloaded as ciphertext and authenticated/decrypted locally on device.
    /// Legacy files without an envelope remain readable during migration.
    pub async fn get_doctor_context_file_url(
        &self,
        session: &AuthSession,
        consultation_id: &str,
        kind: &str,
        id: &str,
        storage_path: Option<&str>,
    ) -> Result<(AuthSession, String), SupabaseError> {
        let base = self.base_url.clone();
        let key = self.publishable_key.clone();
        let (valid_session, signed): (AuthSession, R2UrlEnvelope) = self
            .call_r2(
                session,
                &base,
                &key,
                json!({
                    "action": "doctor-vault-download-url",
                    "consultation_id": consultation_id.trim(),
                    "kind": kind,
                    "id": id.trim(),
                    "storage_path": storage_path.unwrap_or(""),
                }),
            )
            .await?;

        if kind == "prior_prescription" && signed.file_encrypted {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Encrypted prescription PDFs require MEDLIVE_KEY_BROKER_URL.".into(),
                ));
            }
            let patient_id = signed.patient_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let signed_consultation_id = signed.consultation_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let scope = json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "prescription_pdf",
                "resource_id": id.trim(),
                "patient_id": patient_id,
                "consultation_id": signed_consultation_id,
                "purpose": "consultation",
            });
            let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
                &valid_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await.map_err(|error| match error {
                SupabaseError::Api(message) if message.contains("Encrypted key envelope was not found") =>
                    SupabaseError::Api("The prescription is marked encrypted but its key envelope is missing.".into()),
                other => other,
            })?;
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1
                || envelope.content_type.as_deref() != Some("application/pdf") {
                return Err(SupabaseError::InvalidResponse);
            }
            let encrypted_bytes = if let Some(inline) = envelope.ciphertext_b64.as_deref() {
                BASE64.decode(inline).map_err(|_| SupabaseError::InvalidResponse)?
            } else {
                self.download_r2_object(&signed.download_url, 20 * 1024 * 1024 + 16).await?
            };
            let expected_digest = envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            if !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&encrypted_bytes)) {
                return Err(SupabaseError::Api("The encrypted prescription PDF failed its integrity check.".into()));
            }
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: BASE64.encode(&encrypted_bytes),
            };
            let aad = resource_aad("doctor", "prescription_pdf", id.trim());
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("The prior prescription PDF could not be authenticated or decrypted.".into()))?,
            );
            if !file_signature_matches("application/pdf", &plaintext[..]) {
                return Err(SupabaseError::Api("The decrypted prescription file is not a valid PDF.".into()));
            }
            let data_url = format!("data:application/pdf;base64,{}", BASE64.encode(&plaintext[..]));
            return Ok((unwrapped_session, data_url));
        }

        if kind == "prior_attachment" && signed.file_encrypted {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Encrypted consultation attachments require MEDLIVE_KEY_BROKER_URL.".into(),
                ));
            }
            let patient_id = signed.patient_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let signed_consultation_id = signed.consultation_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let scope = json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "consultation_attachment",
                "resource_id": id.trim(),
                "patient_id": patient_id,
                "consultation_id": signed_consultation_id,
                "purpose": "consultation",
            });
            let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
                &valid_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await.map_err(|error| match error {
                SupabaseError::Api(message) if message.contains("Encrypted key envelope was not found") =>
                    SupabaseError::Api("The attachment is marked encrypted but its key envelope is missing.".into()),
                other => other,
            })?;
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let content_type = match envelope.content_type.as_deref() {
                Some("application/pdf") => "application/pdf",
                Some("image/jpeg") => "image/jpeg",
                Some("image/png") => "image/png",
                _ => return Err(SupabaseError::InvalidResponse),
            };
            let encrypted_bytes = if let Some(inline) = envelope.ciphertext_b64.as_deref() {
                BASE64.decode(inline).map_err(|_| SupabaseError::InvalidResponse)?
            } else {
                self.download_r2_object(&signed.download_url, 15 * 1024 * 1024 + 16).await?
            };
            let expected_digest = envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            if !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&encrypted_bytes)) {
                return Err(SupabaseError::Api("The encrypted consultation attachment failed its integrity check.".into()));
            }
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: BASE64.encode(&encrypted_bytes),
            };
            let aad = resource_aad("doctor", "consultation_attachment", id.trim());
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("The consultation attachment could not be authenticated or decrypted.".into()))?,
            );
            if !file_signature_matches(content_type, &plaintext[..]) {
                return Err(SupabaseError::Api("The decrypted consultation attachment has an invalid file signature.".into()));
            }
            let data_url = format!("data:{content_type};base64,{}", BASE64.encode(&plaintext[..]));
            return Ok((unwrapped_session, data_url));
        }

        if kind == "patient_vault" && signed.file_encrypted {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Encrypted Patient Health Vault files require MEDLIVE_KEY_BROKER_URL.".into(),
                ));
            }
            let patient_id = signed.patient_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let scope = json!({
                "project": "patient",
                "auth_project": "doctor",
                "resource_type": "patient_health_record",
                "resource_id": id.trim(),
                "patient_id": patient_id,
                "consultation_id": consultation_id.trim(),
                "purpose": "patient_vault_view",
            });
            let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
                &valid_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await.map_err(|error| match error {
                SupabaseError::Api(message) if message.contains("Encrypted key envelope was not found") =>
                    SupabaseError::Api("The Health Vault file is marked encrypted but its key envelope is missing.".into()),
                other => other,
            })?;
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let content_type = match envelope.content_type.as_deref() {
                Some("application/pdf") => "application/pdf",
                Some("image/jpeg") => "image/jpeg",
                Some("image/png") => "image/png",
                _ => return Err(SupabaseError::InvalidResponse),
            };
            let encrypted_bytes = if let Some(inline) = envelope.ciphertext_b64.as_deref() {
                BASE64.decode(inline).map_err(|_| SupabaseError::InvalidResponse)?
            } else {
                self.download_r2_object(&signed.download_url, 20 * 1024 * 1024 + 16).await?
            };
            let expected_digest = envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            if !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&encrypted_bytes)) {
                return Err(SupabaseError::Api("The encrypted medical document failed its integrity check.".into()));
            }
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: BASE64.encode(&encrypted_bytes),
            };
            let aad = resource_aad("patient", "patient_health_record", id.trim());
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("The Patient Health Vault file could not be authenticated or decrypted.".into()))?,
            );
            if !file_signature_matches(content_type, &plaintext[..]) {
                return Err(SupabaseError::Api("The decrypted Patient Health Vault file has an invalid signature.".into()));
            }
            let data_url = format!("data:{content_type};base64,{}", BASE64.encode(&plaintext[..]));
            return Ok((unwrapped_session, data_url));
        }

        // Only records explicitly marked as legacy plaintext may return a
        // signed URL. Encrypted R2 objects have been decrypted above.
        Ok((valid_session, signed.download_url))
    }

    pub async fn upload_patient_health_record(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        input: &PatientHealthRecordUpload,
    ) -> Result<(AuthSession, PatientHealthRecord), SupabaseError> {
        let title = input.title.trim();
        if title.is_empty() || title.chars().count() > 160 {
            return Err(SupabaseError::Api("Record title must contain 1 to 160 characters.".into()));
        }
        if !matches!(input.record_type.as_str(), "lab_report" | "prescription" | "imaging" | "discharge_summary" | "other") {
            return Err(SupabaseError::Api("Choose a valid medical record type.".into()));
        }
        if !storage_content_type_allowed(&input.mime_type)
            || input.bytes.is_empty()
            || input.bytes.len() > 20 * 1024 * 1024
            || !file_signature_matches(&input.mime_type, &input.bytes)
        {
            return Err(SupabaseError::Api("Choose a valid PDF, JPEG or PNG file smaller than 20 MB.".into()));
        }

        // Allocate a stable resource ID before encryption. The same ID is
        // authenticated by AES-GCM, recorded in the envelope and inserted into
        // patient_health_records by the R2 completion endpoint.
        let record_id = uuid::Uuid::new_v4().to_string();
        let patient_id = session.user.id.clone();
        let scope = json!({
            "project": "patient",
            "auth_project": "patient",
            "resource_type": "patient_health_record",
            "resource_id": record_id,
            "patient_id": patient_id,
            "consultation_id": null,
            "purpose": "patient_vault_upload",
        });
        let (valid_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) = self.call_key_broker(
            session,
            "/v1/data-keys/generate",
            scope.clone(),
        ).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();
        let aad = resource_aad("patient", "patient_health_record", &record_id);
        let encrypted = encrypt_with_data_key(&data_key, &input.bytes, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        let ciphertext_bytes = BASE64.decode(&encrypted.ciphertext)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        if ciphertext_bytes.len() != input.bytes.len() + 16 {
            return Err(SupabaseError::InvalidResponse);
        }
        let ciphertext_digest = Self::sha256_hex(&ciphertext_bytes);

        let (upload_session, ticket): (AuthSession, R2UploadTicket) = self.call_r2(
            &valid_session,
            doctor_project_url,
            doctor_publishable_key,
            json!({
                "action": "prepare-upload",
                "kind": "patient_record",
                "encrypted": true,
                "resource_id": record_id,
                "file_name": "encrypted.bin",
                "file_size": ciphertext_bytes.len(),
                "mime_type": input.mime_type,
            }),
        ).await?;
        if !ticket.encrypted
            || ticket.content_type != "application/octet-stream"
            || ticket.media_content_type != input.mime_type
            || ciphertext_bytes.len() as u64 > ticket.max_bytes
        {
            return Err(SupabaseError::Api("The private storage service rejected this encrypted upload.".into()));
        }

        self.upload_r2_object(
            &ticket.upload_url,
            &ticket.content_type,
            ciphertext_bytes.clone(),
        ).await?;

        let (completed_session, result): (AuthSession, R2PatientRecordEnvelope) = self.call_r2(
            &upload_session,
            doctor_project_url,
            doctor_publishable_key,
            json!({
                "action": "complete-upload",
                "kind": "patient_record",
                "encrypted": true,
                "resource_id": record_id,
                "object_key": ticket.object_key.clone(),
                "mime_type": input.mime_type,
                "title": "[encrypted]",
                "record_type": "other",
                "recorded_on": null,
            }),
        ).await?;

        // The wrapped DEK and object pointer are committed only after the
        // encrypted object and its owner-bound metadata record exist.
        let register_result: Result<(AuthSession, Value), SupabaseError> = self.call_key_broker(
            &completed_session,
            "/v1/envelopes/register",
            json!({
                "project": "patient",
                "auth_project": "patient",
                "resource_type": "patient_health_record",
                "resource_id": record_id,
                "patient_id": patient_id,
                "consultation_id": null,
                "purpose": "patient_vault_upload",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "storage_path": ticket.object_key,
                "ciphertext_sha256": ciphertext_digest,
                "content_type": input.mime_type,
            }),
        ).await;
        let registered_session = match register_result {
            Ok((registered_session, _)) => registered_session,
            Err(error) => {
                // Do not leave a newly uploaded document visible without its
                // key envelope. The R2 endpoint also removes the object.
                let _ = self.call_r2::<Value>(
                    &completed_session,
                    doctor_project_url,
                    doctor_publishable_key,
                    json!({"action": "delete-patient-record", "id": record_id}),
                ).await;
                return Err(error);
            }
        };

        let metadata_registration: Result<(AuthSession, Value), SupabaseError> = async {
            let metadata_scope = json!({
                "project": "patient",
                "auth_project": "patient",
                "resource_type": "patient_health_vault_metadata",
                "resource_id": record_id,
                "patient_id": patient_id,
                "consultation_id": null,
                "purpose": "patient_vault_upload",
            });
            let (metadata_session, mut metadata_key): (AuthSession, BrokerGeneratedDataKey) =
                self.call_key_broker(
                    &registered_session,
                    "/v1/data-keys/generate",
                    metadata_scope.clone(),
                ).await?;
            if metadata_key.algorithm != "AES-256-GCM" {
                return Err(SupabaseError::InvalidResponse);
            }
            let metadata_data_key = Self::decode_data_key(&metadata_key.plaintext_key_b64)?;
            metadata_key.plaintext_key_b64.zeroize();
            let metadata_plaintext = Zeroizing::new(
                serde_json::to_vec(&json!({
                    "title": title,
                    "record_type": input.record_type,
                    "mime_type": input.mime_type,
                    "recorded_on": input.recorded_on,
                })).map_err(|_| SupabaseError::InvalidResponse)?,
            );
            let metadata_aad = resource_aad(
                "patient",
                "patient_health_vault_metadata",
                &record_id,
            );
            let encrypted_metadata = encrypt_with_data_key(
                &metadata_data_key,
                &metadata_plaintext,
                &metadata_aad,
            ).map_err(|_| SupabaseError::InvalidResponse)?;

            self.call_key_broker(
                &metadata_session,
                "/v1/envelopes/register",
                json!({
                    "project": "patient",
                    "auth_project": "patient",
                    "resource_type": "patient_health_vault_metadata",
                    "resource_id": record_id,
                    "patient_id": patient_id,
                    "consultation_id": null,
                    "purpose": "patient_vault_upload",
                    "wrapped_dek_b64": metadata_key.wrapped_dek_b64,
                    "nonce_b64": encrypted_metadata.nonce,
                    "ciphertext_b64": encrypted_metadata.ciphertext,
                    "content_type": "application/json",
                }),
            ).await
        }.await;

        match metadata_registration {
            Ok((metadata_session, _)) => {
                let mut record = result.record;
                // Return this newly entered metadata only to the local Patient UI.
                // Both Supabase projects persist marker values, not the metadata.
                record.metadata_encrypted = true;
                record.file_encrypted = true;
                record.title = title.to_string();
                record.record_type = input.record_type.clone();
                record.mime_type = Some(input.mime_type.clone());
                record.recorded_on = input.recorded_on.clone();
                Ok((metadata_session, record))
            }
            Err(error) => {
                // Remove the object and Patient row if the second envelope fails.
                // The Patient-side cleanup trigger removes the first envelope too.
                let _ = self.call_r2::<Value>(
                    &registered_session,
                    doctor_project_url,
                    doctor_publishable_key,
                    json!({"action": "delete-patient-record", "id": record_id}),
                ).await;
                Err(error)
            }
        }
    }

    pub async fn signed_patient_health_record_url(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        record_id: &str,
    ) -> Result<(AuthSession, String), SupabaseError> {
        let valid_id = record_id.trim();
        if valid_id.is_empty() {
            return Err(SupabaseError::InvalidResponse);
        }
        let (valid_session, result): (AuthSession, R2UrlEnvelope) = self.call_r2(
            session,
            doctor_project_url,
            doctor_publishable_key,
            json!({"action": "download-url", "kind": "patient_record", "id": valid_id}),
        ).await?;

        // Only rows explicitly marked as legacy plaintext may return a signed
        // object URL. An encrypted row must be decrypted locally or fail closed.
        if !result.file_encrypted {
            return Ok((valid_session, result.download_url));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Encrypted Health Vault files require MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }

        let scope = json!({
            "project": "patient",
            "auth_project": "patient",
            "resource_type": "patient_health_record",
            "resource_id": valid_id,
            "patient_id": valid_session.user.id,
            "consultation_id": null,
            "purpose": "patient_vault_view",
        });
        let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
            &valid_session,
            "/v1/data-keys/unwrap",
            scope,
        ).await.map_err(|error| match error {
            SupabaseError::Api(message) if message.contains("Encrypted key envelope was not found") =>
                SupabaseError::Api("The Health Vault file is marked encrypted but its key envelope is missing.".into()),
            other => other,
        })?;

        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
            return Err(SupabaseError::InvalidResponse);
        }
        let content_type = match envelope.content_type.as_deref() {
            Some("application/pdf") => "application/pdf",
            Some("image/jpeg") => "image/jpeg",
            Some("image/png") => "image/png",
            _ => return Err(SupabaseError::InvalidResponse),
        };
        let ciphertext = if let Some(inline) = envelope.ciphertext_b64.as_deref() {
            BASE64.decode(inline).map_err(|_| SupabaseError::InvalidResponse)?
        } else {
            self.download_r2_object(&result.download_url, 20 * 1024 * 1024 + 16).await?
        };
        let expected_digest = envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        if !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&ciphertext)) {
            return Err(SupabaseError::Api("The encrypted medical document failed its integrity check.".into()));
        }

        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
        envelope.plaintext_key_b64.zeroize();
        let encrypted = EncryptedEnvelope {
            version: envelope.envelope_version,
            algorithm: envelope.algorithm,
            nonce: envelope.nonce_b64,
            ciphertext: BASE64.encode(&ciphertext),
        };
        let aad = resource_aad("patient", "patient_health_record", valid_id);
        let plaintext = Zeroizing::new(
            decrypt_with_data_key(&data_key, &encrypted, &aad)
                .map_err(|_| SupabaseError::Api("The medical document could not be authenticated or decrypted.".into()))?,
        );
        if !file_signature_matches(content_type, &plaintext[..]) {
            return Err(SupabaseError::Api("The decrypted Health Vault file has an invalid file signature.".into()));
        }
        let data_url = format!("data:{content_type};base64,{}", BASE64.encode(&plaintext[..]));
        Ok((unwrapped_session, data_url))
    }

    pub async fn delete_patient_health_record(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        record_id: &str,
    ) -> Result<AuthSession, SupabaseError> {
        #[derive(Deserialize)]
        struct DeleteResult { deleted: bool }
        let (valid_session, result): (AuthSession, DeleteResult) = self.call_r2(
            session,
            doctor_project_url,
            doctor_publishable_key,
            json!({"action": "delete-patient-record", "id": record_id}),
        ).await?;
        if !result.deleted {
            return Err(SupabaseError::Api("The medical record could not be deleted.".into()));
        }
        Ok(valid_session)
    }

    pub async fn list_patient_favorite_doctors(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<PatientFavoriteDoctor>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let patient_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("patient_favorite_doctors"))
                .query(&[
                    ("select", "doctor_id,created_at"),
                    ("patient_id", patient_filter.as_str()),
                    ("order", "created_at.desc"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let rows: Vec<PatientFavoriteDoctor> = Self::read_json(response).await?;
        Ok((valid_session, rows))
    }

    pub async fn add_patient_favorite_doctor(
        &self,
        session: &AuthSession,
        doctor_id: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("patient_favorite_doctors"))
                .query(&[("on_conflict", "patient_id,doctor_id")])
                .header("Prefer", "resolution=ignore-duplicates,return=minimal"),
            &valid_session,
        ).json(&json!({"patient_id": valid_session.user.id, "doctor_id": doctor_id}))
         .send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    pub async fn remove_patient_favorite_doctor(
        &self,
        session: &AuthSession,
        doctor_id: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let patient_filter = format!("eq.{}", valid_session.user.id);
        let doctor_filter = format!("eq.{doctor_id}");
        let response = self.authenticated_headers(
            self.http.delete(self.rest_url("patient_favorite_doctors"))
                .query(&[("patient_id", patient_filter.as_str()), ("doctor_id", doctor_filter.as_str())]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    pub async fn list_verified_doctors(&self) -> Result<Vec<VerifiedDoctor>, SupabaseError> {
        let response = self.public_headers(
            self.http.get(self.rest_url("verified_doctor_directory"))
                .query(&[
                    ("select", "id,full_name,avatar_path,bio,years_experience,specialty,locality,city,state,country_code"),
                    ("order", "full_name.asc"),
                    ("limit", "100"),
                ]),
        ).send().await.map_err(|_| SupabaseError::Network)?;
        Self::read_json(response).await
    }




    async fn call_audio_broker<T: DeserializeOwned>(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        payload: Value,
    ) -> Result<(AuthSession, T), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = reqwest::Url::parse(doctor_project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the doctor project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || doctor_publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the doctor project URL or publishable key is invalid".into()));
        }
        let url = format!("{}/functions/v1/audio-call", doctor_project_url.trim().trim_end_matches('/'));
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&payload)
            .send().await.map_err(|_| SupabaseError::Network)?;
        let parsed: T = Self::read_json(response).await?;
        Ok((valid_session, parsed))
    }

    pub async fn start_audio_call(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<(AuthSession, AudioCallSession), SupabaseError> {
        self.start_audio_call_with_location(
            session,
            doctor_project_url,
            doctor_publishable_key,
            consultation_id,
            None,
        )
        .await
    }

    pub async fn start_audio_call_with_location(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
        location: Option<LiveCoordinateSample>,
    ) -> Result<(AuthSession, AudioCallSession), SupabaseError> {
        if location.as_ref().is_some_and(|location| !location.is_valid()) {
            return Err(SupabaseError::Api("Live location coordinates are invalid.".into()));
        }

        let mut payload = json!({"action":"start","consultation_id":consultation_id});
        if let Some(loc) = location {
            payload["location"] = json!(loc);
        }
        let (valid_session, mut envelope): (AuthSession, AudioCallEnvelope) = self.call_audio_broker(
            session, doctor_project_url, doctor_publishable_key,
            payload,
        ).await?;
        envelope.call.ice_servers = envelope.ice_servers;
        Ok((valid_session, envelope.call))
    }

    pub async fn get_active_audio_call(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<(AuthSession, Option<AudioCallSession>), SupabaseError> {
        let (valid_session, envelope): (AuthSession, ActiveAudioCallEnvelope) = self.call_audio_broker(
            session, doctor_project_url, doctor_publishable_key,
            json!({"action":"active","consultation_id":consultation_id}),
        ).await?;
        Ok((valid_session, envelope.call))
    }

    pub async fn accept_audio_call(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        call: &AudioCallSession,
    ) -> Result<(AuthSession, AudioCallSession), SupabaseError> {
        self.accept_audio_call_with_location(
            session,
            doctor_project_url,
            doctor_publishable_key,
            call,
            None,
        )
        .await
    }

    pub async fn accept_audio_call_with_location(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        call: &AudioCallSession,
        location: Option<LiveCoordinateSample>,
    ) -> Result<(AuthSession, AudioCallSession), SupabaseError> {
        if location.as_ref().is_some_and(|location| !location.is_valid()) {
            return Err(SupabaseError::Api("Live location coordinates are invalid.".into()));
        }

        let room_id = call.room_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let mut payload = json!({"action":"accept","session_id":call.id,"room_id":room_id});
        if let Some(loc) = location {
            payload["location"] = json!(loc);
        }
        let (valid_session, mut envelope): (AuthSession, AudioCallEnvelope) = self.call_audio_broker(
            session, doctor_project_url, doctor_publishable_key,
            payload,
        ).await?;
        envelope.call.ice_servers = envelope.ice_servers;
        Ok((valid_session, envelope.call))
    }

    /// Fetches synced remote config & live home carousel banners from Doctor Supabase (`app_remote_configs`).
    pub async fn get_app_remote_config(
        &self,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        app_target: &str,
    ) -> Option<AppRemoteConfig> {
        let base = doctor_project_url.trim().trim_end_matches('/');
        if base.is_empty() || doctor_publishable_key.trim().is_empty() {
            return None;
        }
        let url = format!("{base}/rest/v1/app_remote_configs");
        let target_eq = format!("eq.{app_target}");
        let res = self
            .http
            .get(&url)
            .query(&[("app_target", target_eq.as_str()), ("select", "config"), ("limit", "1")])
            .header("apikey", doctor_publishable_key.trim())
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let rows: Vec<Value> = res.json().await.ok()?;
        let cfg = rows.first()?.get("config")?.clone();
        serde_json::from_value::<AppRemoteConfig>(cfg).ok()
    }

    pub async fn get_audio_ice_servers(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        call: &AudioCallSession,
    ) -> Result<(AuthSession, Value), SupabaseError> {
        let room_id = call.room_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let (valid_session, envelope): (AuthSession, AudioIceServersEnvelope) = self.call_audio_broker(
            session, doctor_project_url, doctor_publishable_key,
            json!({"action":"ice-config","session_id":call.id,"room_id":room_id}),
        ).await?;
        Ok((valid_session, envelope.ice_servers))
    }

    pub async fn send_audio_signal(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        call: &AudioCallSession,
        signal_type: &str,
        payload: Value,
    ) -> Result<(AuthSession, Option<i64>), SupabaseError> {
        if !matches!(signal_type,"offer"|"answer"|"ice-candidate"|"peer-state") {
            return Err(SupabaseError::Api("Invalid audio signaling event.".into()));
        }
        if payload.to_string().len() > 48_000 {
            return Err(SupabaseError::Api("The audio signaling message is too large.".into()));
        }
        let room_id = call.room_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let (valid_session, envelope): (AuthSession, AudioSignalSentEnvelope) = self.call_audio_broker(
            session, doctor_project_url, doctor_publishable_key,
            json!({
                "action":"signal",
                "session_id":call.id,
                "room_id":room_id,
                "signal_type":signal_type,
                "payload":payload,
            }),
        ).await?;
        if !envelope.sent {
            return Err(SupabaseError::Api("The audio signaling message was not accepted.".into()));
        }
        Ok((valid_session, envelope.sequence))
    }

    pub async fn poll_audio_signals(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        call: &AudioCallSession,
        after_sequence: i64,
    ) -> Result<(AuthSession, Vec<AudioCallSignal>), SupabaseError> {
        let room_id = call.room_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let (valid_session, envelope): (AuthSession, AudioSignalsEnvelope) = self.call_audio_broker(
            session, doctor_project_url, doctor_publishable_key,
            json!({
                "action":"poll",
                "session_id":call.id,
                "room_id":room_id,
                "after_sequence":after_sequence,
            }),
        ).await?;
        Ok((valid_session, envelope.signals))
    }

    pub async fn end_audio_call(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        call: &AudioCallSession,
        failed: bool,
    ) -> Result<(AuthSession, AudioCallSession), SupabaseError> {
        self.end_audio_call_with_location(
            session,
            doctor_project_url,
            doctor_publishable_key,
            call,
            failed,
            None,
        )
        .await
    }

    pub async fn end_audio_call_with_location(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        call: &AudioCallSession,
        failed: bool,
        location: Option<LiveCoordinateSample>,
    ) -> Result<(AuthSession, AudioCallSession), SupabaseError> {
        if location.as_ref().is_some_and(|location| !location.is_valid()) {
            return Err(SupabaseError::Api("Live location coordinates are invalid.".into()));
        }

        let room_id = call.room_id.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let mut payload = json!({
            "action": if failed { "fail" } else { "end" },
            "session_id": call.id,
            "room_id": room_id,
        });
        if let Some(loc) = location {
            payload["location"] = json!(loc);
        }
        let (valid_session, envelope): (AuthSession, AudioCallEnvelope) = self.call_audio_broker(
            session, doctor_project_url, doctor_publishable_key,
            payload,
        ).await?;
        Ok((valid_session, envelope.call))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn log_consultation_location(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
        audio_session_id: Option<&str>,
        event_stage: &str,
        location: LiveCoordinateSample,
    ) -> Result<AuthSession, SupabaseError> {
        if !location.is_valid() {
            return Err(SupabaseError::Api("Live location coordinates are invalid.".into()));
        }

        let mut payload = json!({
            "action": "log-location",
            "consultation_id": consultation_id,
            "event_stage": event_stage,
            "location": location,
        });
        if let Some(sid) = audio_session_id {
            payload["session_id"] = json!(sid);
        }
        let (valid_session, _): (AuthSession, Value) = self.call_audio_broker(
            session,
            doctor_project_url,
            doctor_publishable_key,
            payload,
        ).await?;
        Ok(valid_session)
    }

    pub async fn list_consultation_messages(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<(AuthSession, Vec<ConsultationMessage>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = reqwest::Url::parse(doctor_project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the doctor project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || doctor_publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the doctor project URL or publishable key is invalid".into()));
        }
        let url = format!("{}/functions/v1/consultation-chat", doctor_project_url.trim().trim_end_matches('/'));
        let response = self.http.get(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .query(&[("consultation_id", consultation_id.trim())])
            .send().await.map_err(|_| SupabaseError::Network)?;
        let envelope: ConsultationMessagesEnvelope = Self::read_json(response).await?;
        let auth_project = if self.base_url.trim_end_matches('/') == doctor_project_url.trim().trim_end_matches('/') {
            "doctor"
        } else {
            "patient"
        };
        let patient_id = envelope.patient_id.unwrap_or_else(|| {
            if auth_project == "patient" { valid_session.user.id.clone() } else { String::new() }
        });
        let mut current_session = valid_session;
        let mut messages = Vec::with_capacity(envelope.messages.len());

        for mut message in envelope.messages {
            if message.body.as_deref() == Some("[encrypted]") {
                if self.key_broker_url.is_none() || patient_id.is_empty() {
                    return Err(SupabaseError::InvalidConfiguration(
                        "Secure consultation messaging is not configured on this build.".into(),
                    ));
                }
                let scope = json!({
                    "project": "doctor",
                    "auth_project": auth_project,
                    "resource_type": "consultation_message",
                    "resource_id": message.id,
                    "patient_id": patient_id,
                    "consultation_id": consultation_id.trim(),
                    "purpose": "consultation",
                });
                let (unwrapped_session, mut key_envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await {
                    Ok(value) => value,
                    // A marker-only row without an envelope contains no readable message body.
                    Err(SupabaseError::Api(error)) if error.contains("Encrypted key envelope was not found") => continue,
                    Err(error) => return Err(error),
                };
                if key_envelope.algorithm != "AES-256-GCM" || key_envelope.envelope_version != 1 {
                    return Err(SupabaseError::InvalidResponse);
                }
                let ciphertext_b64 = key_envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                let ciphertext_bytes = BASE64.decode(ciphertext_b64).map_err(|_| SupabaseError::InvalidResponse)?;
                let expected_digest = key_envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                if !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&ciphertext_bytes)) {
                    return Err(SupabaseError::Api("The encrypted consultation message failed its integrity check.".into()));
                }
                let data_key = Self::decode_data_key(&key_envelope.plaintext_key_b64)?;
                key_envelope.plaintext_key_b64.zeroize();
                let encrypted = EncryptedEnvelope {
                    version: key_envelope.envelope_version,
                    algorithm: key_envelope.algorithm,
                    nonce: key_envelope.nonce_b64,
                    ciphertext: ciphertext_b64.to_string(),
                };
                let aad = resource_aad("doctor", "consultation_message", &message.id);
                let plaintext = Zeroizing::new(
                    decrypt_with_data_key(&data_key, &encrypted, &aad)
                        .map_err(|_| SupabaseError::Api("The consultation message could not be authenticated or decrypted.".into()))?,
                );
                let clear = String::from_utf8(plaintext.to_vec()).map_err(|_| SupabaseError::InvalidResponse)?;
                if clear.trim().is_empty() {
                    return Err(SupabaseError::InvalidResponse);
                }
                message.body = Some(clear);
                current_session = unwrapped_session;
            }

            if message.attachment_encrypted && message.storage_path.is_some() {
                if self.key_broker_url.is_none() || patient_id.is_empty() {
                    return Err(SupabaseError::InvalidConfiguration(
                        "Secure consultation attachments are not configured on this build.".into(),
                    ));
                }
                // Encrypted attachments have no public-facing URL in chat payloads.
                // Request a short-lived ciphertext URL through the authenticated
                // R2 endpoint, then decrypt it locally before constructing a data URI.
                let (download_session, download): (AuthSession, R2UrlEnvelope) = self.call_r2(
                    &current_session,
                    doctor_project_url,
                    doctor_publishable_key,
                    json!({
                        "action": "download-url",
                        "kind": "consultation_attachment",
                        "id": message.id,
                    }),
                ).await?;
                if !download.file_encrypted || download.download_url.trim().is_empty() {
                    return Err(SupabaseError::Api("The consultation attachment is not registered as encrypted storage.".into()));
                }
                let download_url = download.download_url;
                current_session = download_session;
                let scope = json!({
                    "project": "doctor",
                    "auth_project": auth_project,
                    "resource_type": "consultation_attachment",
                    "resource_id": message.id,
                    "patient_id": patient_id,
                    "consultation_id": consultation_id.trim(),
                    "purpose": "consultation",
                });
                let (unwrapped_session, mut key_envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await {
                    Ok(value) => value,
                    // A secure attachment with no envelope must never be opened as plaintext.
                    Err(SupabaseError::Api(error)) if error.contains("Encrypted key envelope was not found") => continue,
                    Err(error) => return Err(error),
                };
                if key_envelope.algorithm != "AES-256-GCM" || key_envelope.envelope_version != 1 {
                    return Err(SupabaseError::InvalidResponse);
                }
                let expected_path = format!(
                    "consultations/{}/attachments/{}/encrypted.bin",
                    consultation_id.trim(),
                    message.id,
                );
                if key_envelope.storage_path.as_deref() != Some(expected_path.as_str())
                    || message.storage_path.as_deref() != Some(expected_path.as_str()) {
                    return Err(SupabaseError::Api("The attachment storage reference does not match its exact message resource.".into()));
                }
                let encrypted_bytes = self.download_r2_object(&download_url, 15 * 1024 * 1024 + 16).await?;
                let expected_digest = key_envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                if !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&encrypted_bytes)) {
                    return Err(SupabaseError::Api("The encrypted consultation attachment failed its integrity check.".into()));
                }
                let data_key = Self::decode_data_key(&key_envelope.plaintext_key_b64)?;
                key_envelope.plaintext_key_b64.zeroize();
                let encrypted = EncryptedEnvelope {
                    version: key_envelope.envelope_version,
                    algorithm: key_envelope.algorithm,
                    nonce: key_envelope.nonce_b64,
                    ciphertext: BASE64.encode(&encrypted_bytes),
                };
                let aad = resource_aad("doctor", "consultation_attachment", &message.id);
                let plaintext = Zeroizing::new(
                    decrypt_with_data_key(&data_key, &encrypted, &aad)
                        .map_err(|_| SupabaseError::Api("The consultation attachment could not be authenticated or decrypted.".into()))?,
                );
                let mime = match key_envelope.content_type.as_deref() {
                    Some("application/pdf") => "application/pdf",
                    Some("image/jpeg") => "image/jpeg",
                    Some("image/png") => "image/png",
                    _ => return Err(SupabaseError::InvalidResponse),
                };
                if !file_signature_matches(mime, &plaintext[..]) {
                    return Err(SupabaseError::Api("The decrypted consultation attachment has an invalid file signature.".into()));
                }
                message.attachment_url = Some(format!("data:{mime};base64,{}", BASE64.encode(&plaintext[..])));
                current_session = unwrapped_session;
            }

            messages.push(message);
        }
        Ok((current_session, messages))
    }

    pub async fn send_consultation_message(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
        body: &str,
    ) -> Result<(AuthSession, ConsultationMessage), SupabaseError> {
        let body = body.trim();
        if body.is_empty() || body.chars().count() > 4000 {
            return Err(SupabaseError::Api("Messages must contain 1 to 4,000 characters.".into()));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "The independent medical key broker is required for secure consultation messages.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = reqwest::Url::parse(doctor_project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the doctor project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || doctor_publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the doctor project URL or publishable key is invalid".into()));
        }

        let url = format!("{}/functions/v1/consultation-chat", doctor_project_url.trim().trim_end_matches('/'));
        // The function returns the server-verified patient owner for this consultation.
        let context_response = self.http.get(&url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .query(&[("consultation_id", consultation_id.trim())])
            .send().await.map_err(|_| SupabaseError::Network)?;
        let context: ConsultationMessagesEnvelope = Self::read_json(context_response).await?;
        let auth_project = if self.base_url.trim_end_matches('/') == doctor_project_url.trim().trim_end_matches('/') {
            "doctor"
        } else {
            "patient"
        };
        let patient_id = context.patient_id.unwrap_or_else(|| {
            if auth_project == "patient" { valid_session.user.id.clone() } else { String::new() }
        });
        if patient_id.is_empty() {
            return Err(SupabaseError::InvalidResponse);
        }

        // Create a non-clinical marker row first so the broker can verify that
        // the sender is a participant and owns this exact message resource.
        let resource_id = uuid::Uuid::new_v4().to_string();
        let response = self.http.post(&url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "consultation_id": consultation_id.trim(),
                "resource_id": resource_id,
                "encrypted": true,
                "body": "[encrypted]",
            }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        let created: ConsultationMessageEnvelope = Self::read_json(response).await?;
        if created.message.id != resource_id {
            return Err(SupabaseError::InvalidResponse);
        }

        let scope = json!({
            "project": "doctor",
            "auth_project": auth_project,
            "resource_type": "consultation_message",
            "resource_id": resource_id,
            "patient_id": patient_id,
            "consultation_id": consultation_id.trim(),
            "purpose": "consultation",
        });
        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) = self.call_key_broker(
            &valid_session,
            "/v1/data-keys/generate",
            scope.clone(),
        ).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();
        let aad = resource_aad("doctor", "consultation_message", &resource_id);
        let encrypted = encrypt_with_data_key(&data_key, body.as_bytes(), &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;

        let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
            &generated_session,
            "/v1/envelopes/register",
            json!({
                "project": "doctor",
                "auth_project": auth_project,
                "resource_type": "consultation_message",
                "resource_id": resource_id,
                "patient_id": patient_id,
                "consultation_id": consultation_id.trim(),
                "purpose": "consultation",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "ciphertext_b64": encrypted.ciphertext,
                "content_type": "text/plain; charset=utf-8",
            }),
        ).await?;

        let mut message = created.message;
        message.body = Some(body.to_string());
        Ok((registered_session, message))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn send_consultation_attachment(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
        file_name: &str,
        mime_type: &str,
        bytes: Vec<u8>,
    ) -> Result<(AuthSession, ConsultationMessage), SupabaseError> {
        if !storage_content_type_allowed(mime_type)
            || bytes.is_empty()
            || bytes.len() > 15 * 1024 * 1024
            || !file_signature_matches(mime_type, &bytes)
        {
            return Err(SupabaseError::Api("Choose a valid PDF, JPEG or PNG attachment smaller than 15 MB.".into()));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "The independent medical key broker is required for secure consultation attachments.".into(),
            ));
        }

        let valid_session = self.refresh_if_expiring(session).await?;
        let chat_url = Self::doctor_function_url(
            doctor_project_url,
            doctor_publishable_key,
            "consultation-chat",
        )?;
        let context_response = self.http.get(&chat_url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .query(&[("consultation_id", consultation_id.trim())])
            .send().await.map_err(|_| SupabaseError::Network)?;
        let context: ConsultationMessagesEnvelope = Self::read_json(context_response).await?;
        let auth_project = if self.base_url.trim_end_matches('/') == doctor_project_url.trim().trim_end_matches('/') {
            "doctor"
        } else {
            "patient"
        };
        let patient_id = context.patient_id.unwrap_or_else(|| {
            if auth_project == "patient" { valid_session.user.id.clone() } else { String::new() }
        });
        if patient_id.is_empty() {
            return Err(SupabaseError::InvalidResponse);
        }

        let resource_id = uuid::Uuid::new_v4().to_string();
        let scope = json!({
            "project": "doctor",
            "auth_project": auth_project,
            "resource_type": "consultation_attachment",
            "resource_id": resource_id,
            "patient_id": patient_id,
            "consultation_id": consultation_id.trim(),
            "purpose": "consultation",
        });
        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) = self.call_key_broker(
            &valid_session,
            "/v1/data-keys/generate",
            scope,
        ).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();
        let aad = resource_aad("doctor", "consultation_attachment", &resource_id);
        let encrypted = encrypt_with_data_key(&data_key, &bytes, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        let ciphertext_bytes = BASE64.decode(&encrypted.ciphertext)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        if ciphertext_bytes.len() != bytes.len() + 16 {
            return Err(SupabaseError::InvalidResponse);
        }
        let ciphertext_digest = Self::sha256_hex(&ciphertext_bytes);

        let safe_name = safe_storage_filename(file_name);
        let (upload_session, ticket): (AuthSession, R2UploadTicket) = self.call_r2(
            &generated_session,
            doctor_project_url,
            doctor_publishable_key,
            json!({
                "action": "prepare-upload",
                "kind": "consultation_attachment",
                "consultation_id": consultation_id.trim(),
                "resource_id": resource_id,
                "file_name": safe_name,
                "file_size": ciphertext_bytes.len(),
                "mime_type": mime_type,
                "encrypted": true,
            }),
        ).await?;
        if !ticket.encrypted || ticket.content_type != "application/octet-stream"
            || ciphertext_bytes.len() as u64 > ticket.max_bytes {
            return Err(SupabaseError::Api("The storage service rejected this encrypted attachment.".into()));
        }

        if let Err(error) = self.upload_r2_object(
            &ticket.upload_url,
            &ticket.content_type,
            ciphertext_bytes.clone(),
        ).await {
            let _: Result<(AuthSession, Value), SupabaseError> = self.call_r2(
                &upload_session,
                doctor_project_url,
                doctor_publishable_key,
                json!({
                    "action": "rollback-encrypted-attachment",
                    "consultation_id": consultation_id.trim(),
                    "resource_id": resource_id,
                    "object_key": ticket.object_key,
                }),
            ).await;
            return Err(error);
        }

        let completed: Result<(AuthSession, R2MessageEnvelope), SupabaseError> = self.call_r2(
            &upload_session,
            doctor_project_url,
            doctor_publishable_key,
            json!({
                "action": "complete-upload",
                "kind": "consultation_attachment",
                "consultation_id": consultation_id.trim(),
                "resource_id": resource_id,
                "object_key": ticket.object_key,
                "mime_type": mime_type,
                "encrypted": true,
            }),
        ).await;
        let (complete_session, created) = match completed {
            Ok(value) => value,
            Err(error) => {
                let _: Result<(AuthSession, Value), SupabaseError> = self.call_r2(
                    &upload_session,
                    doctor_project_url,
                    doctor_publishable_key,
                    json!({
                        "action": "rollback-encrypted-attachment",
                        "consultation_id": consultation_id.trim(),
                        "resource_id": resource_id,
                        "object_key": ticket.object_key,
                    }),
                ).await;
                return Err(error);
            }
        };
        if created.message.id != resource_id {
            let _: Result<(AuthSession, Value), SupabaseError> = self.call_r2(
                &complete_session,
                doctor_project_url,
                doctor_publishable_key,
                json!({
                    "action": "rollback-encrypted-attachment",
                    "consultation_id": consultation_id.trim(),
                    "resource_id": resource_id,
                    "object_key": ticket.object_key,
                }),
            ).await;
            return Err(SupabaseError::InvalidResponse);
        }

        let registered: Result<(AuthSession, Value), SupabaseError> = self.call_key_broker(
            &complete_session,
            "/v1/envelopes/register",
            json!({
                "project": "doctor",
                "auth_project": auth_project,
                "resource_type": "consultation_attachment",
                "resource_id": resource_id,
                "patient_id": patient_id,
                "consultation_id": consultation_id.trim(),
                "purpose": "consultation",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "storage_path": ticket.object_key,
                "ciphertext_sha256": ciphertext_digest,
                "content_type": mime_type,
            }),
        ).await;
        let (registered_session, _) = match registered {
            Ok(value) => value,
            Err(error) => {
                let _: Result<(AuthSession, Value), SupabaseError> = self.call_r2(
                    &complete_session,
                    doctor_project_url,
                    doctor_publishable_key,
                    json!({
                        "action": "rollback-encrypted-attachment",
                        "consultation_id": consultation_id.trim(),
                        "resource_id": resource_id,
                        "object_key": ticket.object_key,
                    }),
                ).await;
                return Err(error);
            }
        };

        Ok((registered_session, created.message))
    }

    async fn hydrate_patient_consultation_symptoms(
        &self,
        session: &AuthSession,
        request: &mut PatientConsultation,
    ) -> Result<AuthSession, SupabaseError> {
        let is_marker = request.symptoms_summary.as_deref() == Some("[encrypted]");
        if !is_marker {
            return Ok(session.clone());
        }
        if self.key_broker_url.is_none() {
            request.symptoms_summary = None;
            return Ok(session.clone());
        }

        let scope = json!({
            "project": "doctor",
            "auth_project": "patient",
            "resource_type": "consultation_symptoms",
            "resource_id": request.id,
            "patient_id": session.user.id,
            "consultation_id": request.id,
            "purpose": "consultation",
        });
        let (unwrapped_session, mut envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
            session,
            "/v1/data-keys/unwrap",
            scope,
        ).await {
            Ok(value) => value,
            Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                request.symptoms_summary = None;
                return Ok(session.clone());
            }
            Err(error) => return Err(error),
        };
        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
            return Err(SupabaseError::InvalidResponse);
        }
        let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
        envelope.plaintext_key_b64.zeroize();
        let encrypted = EncryptedEnvelope {
            version: envelope.envelope_version,
            algorithm: envelope.algorithm,
            nonce: envelope.nonce_b64,
            ciphertext: ciphertext_b64.to_string(),
        };
        let aad = resource_aad("doctor", "consultation_symptoms", &request.id);
        let plaintext = Zeroizing::new(
            decrypt_with_data_key(&data_key, &encrypted, &aad)
                .map_err(|_| SupabaseError::Api("Consultation symptoms could not be authenticated or decrypted.".into()))?,
        );
        let symptoms = decode_consultation_symptoms_json(plaintext.as_slice())?;
        request.symptoms_summary = Some(symptoms);
        Ok(unwrapped_session)
    }

    pub async fn list_patient_consultations(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
    ) -> Result<(AuthSession, Vec<PatientConsultation>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = reqwest::Url::parse(doctor_project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the doctor project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || doctor_publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the doctor project URL or publishable key is invalid".into()));
        }
        let url = format!("{}/functions/v1/my-consultations", doctor_project_url.trim().trim_end_matches('/'));
        let response = self.http.get(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .send().await.map_err(|_| SupabaseError::Network)?;
        let envelope: PatientConsultationsEnvelope = Self::read_json(response).await?;
        let mut consultations = envelope.consultations;
        let mut current_session = valid_session;
        for consultation in consultations.iter_mut() {
            current_session = self.hydrate_patient_consultation_symptoms(
                &current_session,
                consultation,
            ).await?;
        }
        Ok((current_session, consultations))
    }

    pub async fn get_patient_consultation_detail(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<(AuthSession, PatientConsultationDetail), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "my-consultations")?;
        let response = self.http.get(url)
            .query(&[("consultation_id", consultation_id.trim())])
            .header("apikey", doctor_publishable_key.trim())
            .header("x-medlive-local-decryption", "v1")
            .bearer_auth(&valid_session.access_token)
            .send().await.map_err(|_| SupabaseError::Network)?;
        let mut detail: PatientConsultationDetail = Self::read_json(response).await?;
        let mut current_session = valid_session;
        current_session = self.hydrate_patient_consultation_symptoms(
            &current_session,
            &mut detail.consultation,
        ).await?;

        // The Patient app unwraps the Doctor project's encrypted SOAP note
        // directly with the independent broker, then decrypts it on-device.
        // The Edge Function returns only the note shell for this capability.
        if detail.clinical_note_encrypted {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Secure clinical-note access is not configured on this build.".into(),
                ));
            }
            let note_id = detail.clinical_note.as_ref()
                .map(|note| note.id.clone())
                .ok_or(SupabaseError::InvalidResponse)?;
            let scope = json!({
                "project": "doctor",
                "auth_project": "patient",
                "resource_type": "clinical_note",
                "resource_id": note_id,
                "patient_id": current_session.user.id.clone(),
                "consultation_id": consultation_id.trim(),
                "purpose": "consultation",
            });
            match self.call_key_broker::<BrokerUnwrappedDataKey>(
                &current_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await {
                Ok((unwrapped_session, mut envelope)) => {
                    if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                        return Err(SupabaseError::InvalidResponse);
                    }
                    let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                    let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                    envelope.plaintext_key_b64.zeroize();
                    let encrypted = EncryptedEnvelope {
                        version: envelope.envelope_version,
                        algorithm: envelope.algorithm,
                        nonce: envelope.nonce_b64,
                        ciphertext: ciphertext_b64.to_string(),
                    };
                    let aad = resource_aad("doctor", "clinical_note", &note_id);
                    let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
                        .map_err(|_| SupabaseError::Api("The approved clinical note could not be authenticated or decrypted on this device.".into()))?;
                    let payload: Value = serde_json::from_slice(&plaintext)
                        .map_err(|_| SupabaseError::InvalidResponse)?;
                    if let Some(note) = detail.clinical_note.as_mut() {
                        note.subjective = payload.get("subjective").and_then(Value::as_str).map(str::to_string);
                        note.objective = payload.get("objective").and_then(Value::as_str).map(str::to_string);
                        note.assessment = payload.get("assessment").and_then(Value::as_str).map(str::to_string);
                        note.plan = payload.get("plan").and_then(Value::as_str).map(str::to_string);
                    }
                    current_session = unwrapped_session;
                    detail.clinical_note_encrypted = false;
                }
                Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                    // Missing envelope means this individual note is redacted.
                    // Other consultation details and chat remain accessible.
                    if let Some(note) = detail.clinical_note.as_mut() {
                        note.subjective = None;
                        note.objective = None;
                        note.assessment = None;
                        note.plan = None;
                    }
                    detail.clinical_note_encrypted = false;
                }
                Err(error) => return Err(error),
            }
        }

        for prescription in detail.prescriptions.iter_mut().filter(|row| row.encrypted) {
            let scope = json!({
                "project": "doctor",
                "auth_project": "patient",
                "resource_type": "prescription",
                "resource_id": prescription.id,
                "patient_id": current_session.user.id,
                "consultation_id": consultation_id.trim(),
                "purpose": "consultation",
            });
            let (unwrapped_session, mut envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
                &current_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await {
                Ok(value) => value,
                Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                    prescription.diagnosis = None;
                    prescription.medicines = json!([]);
                    prescription.instructions = None;
                    prescription.follow_up_on = None;
                    prescription.encrypted = false;
                    continue;
                }
                Err(error) => return Err(error),
            };
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: ciphertext_b64.to_string(),
            };
            let aad = resource_aad("doctor", "prescription", &prescription.id);
            let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
                .map_err(|_| SupabaseError::Api("The issued prescription could not be authenticated or decrypted.".into()))?;
            let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
            prescription.diagnosis = clear.get("diagnosis").and_then(Value::as_str).map(str::to_string);
            prescription.medicines = clear.get("medicines").cloned().unwrap_or_else(|| json!([]));
            prescription.instructions = clear.get("instructions").and_then(Value::as_str).map(str::to_string);
            prescription.follow_up_on = clear.get("follow_up_on").and_then(Value::as_str).map(str::to_string);
            prescription.encrypted = false;
            current_session = unwrapped_session;
        }
        // Reuse the same authenticated decryption paths as the live consultation
        // views. This hydrates encrypted chat attachments and transcript material
        // instead of exposing the database's "[encrypted]" marker to the Patient UI.
        let (messages_session, messages) = self.list_consultation_messages(
            &current_session,
            doctor_project_url,
            doctor_publishable_key,
            consultation_id,
        ).await?;
        current_session = messages_session;
        detail.messages = messages;

        let (transcript_session, segments, summary) = self.list_consultation_transcript(
            &current_session,
            doctor_project_url,
            doctor_publishable_key,
            consultation_id,
            None,
        ).await?;
        current_session = transcript_session;
        detail.transcript_segments = segments;
        detail.transcript_summary = summary;

        Ok((current_session, detail))
    }

    pub async fn list_consultation_transcript(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
        after_seq: Option<i64>,
    ) -> Result<(AuthSession, Vec<TranscriptSegment>, Option<TranscriptSummary>), SupabaseError> {
        #[derive(Deserialize)]
        struct TranscriptEnvelope {
            #[serde(default)]
            patient_id: Option<String>,
            #[serde(default)]
            segments: Vec<TranscriptSegment>,
            #[serde(default)]
            summary: Option<TranscriptSummary>,
        }

        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "consultation-transcript")?;
        let mut req = self
            .http
            .get(url)
            .query(&[("consultation_id", consultation_id.trim())]);
        if let Some(cursor) = after_seq {
            let cursor_str = cursor.to_string();
            req = req.query(&[("after_seq", cursor_str.as_str())]);
        }
        let response = req
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let mut envelope: TranscriptEnvelope = Self::read_json(response).await?;
        let auth_project = if self.base_url.trim_end_matches('/') == doctor_project_url.trim().trim_end_matches('/') {
            "doctor"
        } else {
            "patient"
        };
        let patient_id = envelope.patient_id.take().unwrap_or_else(|| {
            if auth_project == "patient" { valid_session.user.id.clone() } else { String::new() }
        });
        let mut current_session = valid_session;
        let encrypted_segment_ids = envelope.segments.iter()
            .filter(|segment| segment.transcript_text == "[encrypted]")
            .map(|segment| segment.id.clone())
            .collect::<Vec<_>>();
        let mut batch_envelopes = Vec::<BrokerBatchUnwrappedDataKey>::new();

        // A bounded batch replaces one broker request per transcript segment.
        // Twenty is the broker's maximum batch size and keeps request bodies small.
        for chunk in encrypted_segment_ids.chunks(20) {
            let resources = chunk.iter().map(|resource_id| json!({
                "resource_type": "transcript_segment",
                "resource_id": resource_id,
                "patient_id": patient_id,
                "consultation_id": consultation_id.trim(),
            })).collect::<Vec<_>>();
            let (next_session, mut batch): (AuthSession, BrokerBatchUnwrappedDataKeys) =
                self.call_key_broker(
                    &current_session,
                    "/v1/data-keys/unwrap-batch",
                    json!({
                        "project": "doctor",
                        "auth_project": auth_project,
                        "resources": resources,
                        "purpose": "consultation",
                    }),
                ).await?;
            current_session = next_session;
            batch_envelopes.append(&mut batch.results);
        }

        let mut segments = Vec::with_capacity(envelope.segments.len());
        for mut segment in envelope.segments {
            if segment.transcript_text == "[encrypted]" {
                let key_envelope = batch_envelopes.iter()
                    .find(|item| item.resource_type == "transcript_segment" && item.resource_id == segment.id)
                    .ok_or(SupabaseError::InvalidResponse)?;
                if key_envelope.error.as_deref() == Some("not_found") {
                    continue;
                }
                if key_envelope.envelope_version != Some(1)
                    || key_envelope.algorithm.as_deref() != Some("AES-256-GCM")
                {
                    return Err(SupabaseError::InvalidResponse);
                }
                let ciphertext_b64 = key_envelope.ciphertext_b64.as_deref()
                    .ok_or(SupabaseError::InvalidResponse)?;
                let mut encrypted_bytes = BASE64.decode(ciphertext_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                if let Some(expected_digest) = key_envelope.ciphertext_sha256.as_deref()
                    && !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&encrypted_bytes))
                {
                    encrypted_bytes.zeroize();
                    return Err(SupabaseError::Api(
                        "The encrypted transcript segment failed its integrity check.".into(),
                    ));
                }
                let plaintext_key = key_envelope.plaintext_key_b64.as_deref()
                    .ok_or(SupabaseError::InvalidResponse)?;
                let data_key = Self::decode_data_key(plaintext_key)?;
                let nonce = key_envelope.nonce_b64.as_deref()
                    .ok_or(SupabaseError::InvalidResponse)?;
                let encrypted = EncryptedEnvelope {
                    version: key_envelope.envelope_version.unwrap_or_default(),
                    algorithm: key_envelope.algorithm.clone().unwrap_or_default(),
                    nonce: nonce.to_string(),
                    ciphertext: BASE64.encode(&encrypted_bytes),
                };
                encrypted_bytes.zeroize();
                let aad = resource_aad("doctor", "transcript_segment", &segment.id);
                let plaintext = Zeroizing::new(
                    decrypt_with_data_key(&data_key, &encrypted, &aad)
                        .map_err(|_| SupabaseError::Api(
                            "The transcript segment could not be authenticated or decrypted.".into(),
                        ))?,
                );
                let clear: Value = serde_json::from_slice(&plaintext)
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                segment.speaker_name = clear.get("speaker_name").and_then(Value::as_str)
                    .unwrap_or(&segment.speaker_role).to_string();
                segment.transcript_text = clear.get("transcript_text").and_then(Value::as_str)
                    .unwrap_or_default().to_string();
                segment.english_translation = clear.get("english_translation").and_then(Value::as_str)
                    .map(str::to_string);
                if segment.transcript_text.is_empty() {
                    return Err(SupabaseError::InvalidResponse);
                }
            }
            segments.push(segment);
        }

        let mut summary = envelope.summary;
        if let Some(summary_row) = summary.as_mut()
            && summary_row.summary_text == "[encrypted]"
        {
                if self.key_broker_url.is_none() || patient_id.is_empty() {
                    return Err(SupabaseError::InvalidConfiguration(
                        "Secure consultation summaries are not configured on this build.".into(),
                    ));
                }
                let scope = json!({
                    "project": "doctor",
                    "auth_project": auth_project,
                    "resource_type": "transcript_summary",
                    "resource_id": consultation_id.trim(),
                    "patient_id": patient_id,
                    "consultation_id": consultation_id.trim(),
                    "purpose": "consultation",
                });
                match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await {
                    Ok((unwrapped_session, mut key_envelope)) => {
                        if key_envelope.algorithm != "AES-256-GCM" || key_envelope.envelope_version != 1 {
                            return Err(SupabaseError::InvalidResponse);
                        }
                        let ciphertext_b64 = key_envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                        let data_key = Self::decode_data_key(&key_envelope.plaintext_key_b64)?;
                        key_envelope.plaintext_key_b64.zeroize();
                        let encrypted = EncryptedEnvelope {
                            version: key_envelope.envelope_version,
                            algorithm: key_envelope.algorithm,
                            nonce: key_envelope.nonce_b64,
                            ciphertext: ciphertext_b64.to_string(),
                        };
                        let aad = resource_aad("doctor", "transcript_summary", consultation_id.trim());
                        let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
                            .map_err(|_| SupabaseError::Api("The transcript summary could not be authenticated or decrypted.".into()))?;
                        let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
                        summary_row.chief_complaint = clear.get("chief_complaint").and_then(Value::as_str).map(str::to_string);
                        summary_row.summary_text = clear.get("summary_text").and_then(Value::as_str)
                            .unwrap_or_default().to_string();
                        summary_row.key_points = clear.get("key_points").and_then(Value::as_array)
                            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
                            .unwrap_or_default();
                        summary_row.languages_used = clear.get("languages_used").and_then(Value::as_array)
                            .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
                            .unwrap_or_default();
                        summary_row.segment_count = clear.get("segment_count").and_then(Value::as_i64)
                            .unwrap_or(summary_row.segment_count);
                        current_session = unwrapped_session;
                    }
                    Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                        // A marker-only summary can be left by a failed first-time registration.
                        // It has no clinical content and must not break the transcript screen.
                        summary = None;
                    }
                    Err(error) => return Err(error),
                }
        }

        Ok((current_session, segments, summary))
    }

    pub async fn summarize_consultation_transcript(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<(AuthSession, Option<TranscriptSummary>), SupabaseError> {
        #[derive(Deserialize)]
        struct SummaryEnvelope {
            #[serde(default)]
            summary: Option<TranscriptSummary>,
        }

        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "consultation-transcript")?;
        let response = self
            .http
            .post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "action": "summarize",
                "consultation_id": consultation_id.trim(),
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let env: SummaryEnvelope = Self::read_json(response).await?;
        Ok((valid_session, env.summary))
    }

    fn doctor_function_url(
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        function_name: &str,
    ) -> Result<String, SupabaseError> {
        let base = reqwest::Url::parse(doctor_project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the doctor project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || doctor_publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the doctor project URL or publishable key is invalid".into()));
        }
        Ok(format!(
            "{}/functions/v1/{}",
            doctor_project_url.trim().trim_end_matches('/'),
            function_name
        ))
    }

    pub async fn request_consultation(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        input: &ConsultationRequestInput,
    ) -> Result<(AuthSession, ConsultationRequestCreated), SupabaseError> {
        if !matches!(input.request_type.as_str(), "standard" | "emergency") {
            return Err(SupabaseError::Api("Invalid consultation type.".into()));
        }
        match (input.patient_latitude, input.patient_longitude) {
            (Some(latitude), Some(longitude))
                if latitude.is_finite()
                    && (-90.0..=90.0).contains(&latitude)
                    && longitude.is_finite()
                    && (-180.0..=180.0).contains(&longitude) => {}
            (None, None) => {}
            _ => return Err(SupabaseError::Api("Patient location coordinates are invalid or incomplete.".into())),
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "request-consultation")?;
        let symptoms = input.symptoms_summary.as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let symptoms_present = symptoms.is_some();
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "request_type": input.request_type,
                "specialty": input.specialty,
                // Never send new-client clinical symptoms in plaintext.
                "symptoms_present": symptoms_present,
                "symptoms_summary": null,
                "patient_latitude": input.patient_latitude,
                "patient_longitude": input.patient_longitude,
                "immediate_dispatch": input.immediate_dispatch,
                "allow_specialty_fallback": input.allow_specialty_fallback,
            }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        let envelope: ConsultationRequestEnvelope = Self::read_json(response).await?;
        let created = envelope.request;

        if let Some(symptoms) = symptoms.filter(|_| created.reused_active != Some(true)) {
            let request_id = created.request_id.clone();
            let registration = async {
                let scope = json!({
                    "project": "doctor",
                    "auth_project": "patient",
                    "resource_type": "consultation_symptoms",
                    "resource_id": request_id,
                    "patient_id": valid_session.user.id,
                    "consultation_id": request_id,
                    "purpose": "consultation",
                });
                let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) =
                    self.call_key_broker(
                        &valid_session,
                        "/v1/data-keys/generate",
                        scope.clone(),
                    ).await?;
                if key_material.algorithm != "AES-256-GCM" {
                    return Err(SupabaseError::InvalidResponse);
                }
                let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
                key_material.plaintext_key_b64.zeroize();
                let plaintext = Zeroizing::new(
                    serde_json::to_vec(&json!({ "symptoms_summary": symptoms }))
                        .map_err(|_| SupabaseError::InvalidResponse)?,
                );
                let aad = resource_aad("doctor", "consultation_symptoms", &request_id);
                let encrypted = encrypt_with_data_key(&data_key, &plaintext, &aad)
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
                    &generated_session,
                    "/v1/envelopes/register",
                    json!({
                        "project": "doctor",
                        "auth_project": "patient",
                        "resource_type": "consultation_symptoms",
                        "resource_id": request_id,
                        "patient_id": valid_session.user.id,
                        "consultation_id": request_id,
                        "purpose": "consultation",
                        "wrapped_dek_b64": key_material.wrapped_dek_b64,
                        "nonce_b64": encrypted.nonce,
                        "ciphertext_b64": encrypted.ciphertext,
                        "content_type": "application/json",
                    }),
                ).await?;
                Ok::<AuthSession, SupabaseError>(registered_session)
            }.await;

            let registered_session = match registration {
                Ok(session) => session,
                Err(error) => {
                    // The request is created without dispatch when symptoms are
                    // present. A failed envelope registration therefore cancels
                    // the pending request and lets the server refund as usual.
                    let _ = self.cancel_consultation_request(
                        &valid_session,
                        doctor_project_url,
                        doctor_publishable_key,
                        &request_id,
                    ).await;
                    return Err(error);
                }
            };

            if input.immediate_dispatch {
                let resume_url = Self::doctor_function_url(
                    doctor_project_url,
                    doctor_publishable_key,
                    "request-consultation",
                )?;
                let resume_response = self.http.post(resume_url)
                    .header("apikey", doctor_publishable_key.trim())
                    .bearer_auth(&registered_session.access_token)
                    .json(&json!({
                        "action": "resume",
                        "request_id": request_id,
                    }))
                    .send()
                    .await
                    .map_err(|_| SupabaseError::Network)?;
                let _: Value = Self::read_json(resume_response).await?;
            }
            return Ok((registered_session, created));
        }

        Ok((valid_session, created))
    }

    pub async fn get_consultation_call_status(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<(AuthSession, ConsultationCallStatus), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "request-consultation")?;
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({ "action": "call_status", "request_id": consultation_id }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        let mut status: ConsultationCallStatus = Self::read_json(response).await?;
        let updated_session = self.hydrate_patient_consultation_symptoms(
            &valid_session,
            &mut status.request,
        ).await?;
        Ok((updated_session, status))
    }

    pub async fn cancel_consultation_request(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<(AuthSession, Option<i64>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "request-consultation")?;
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({ "action": "cancel", "request_id": consultation_id }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        let parsed: CancelConsultationResponse = Self::read_json(response).await?;
        Ok((valid_session, parsed.wallet_balance_paise))
    }

    pub async fn get_patient_wallet_summary(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
    ) -> Result<(AuthSession, PatientWalletSummary), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "patient-wallet")?;
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({ "action": "summary" }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        let summary: PatientWalletSummary = Self::read_json(response).await?;
        Ok((valid_session, summary))
    }

    pub async fn top_up_patient_wallet(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        amount_paise: i32,
        note: Option<&str>,
    ) -> Result<(AuthSession, PatientWalletSummary), SupabaseError> {
        if !(10_000..=5_000_000).contains(&amount_paise) {
            return Err(SupabaseError::Api(
                "Enter an amount between ₹100 and ₹50,000 to add to your wallet.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "patient-wallet")?;
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "action": "topup",
                "amount_paise": amount_paise,
                "note": note.unwrap_or("Added money to MedLive Wallet"),
            }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        let summary: PatientWalletSummary = Self::read_json(response).await?;
        Ok((valid_session, summary))
    }

    async fn fetch_walk_summary_inner(
        &self,
        valid_session: &AuthSession,
    ) -> Result<WalkSummary, SupabaseError> {
        #[derive(Deserialize)]
        struct WalkBalanceRpcRow {
            coin_balance: i64,
            lifetime_coins_earned: i64,
            lifetime_steps: i64,
            daily_step_goal: i64,
            #[serde(default)]
            coins_per_1000_steps: i64,
            #[serde(default)]
            paise_per_coin: i64,
        }

        let summary_res = self
            .authenticated_headers(self.http.post(self.rpc_url("get_my_walk_summary")), valid_session)
            .json(&json!({}))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let rows: Vec<WalkBalanceRpcRow> = Self::read_json(summary_res).await?;
        let head = rows.into_iter().next().ok_or_else(|| {
            SupabaseError::Api("Could not load Walk&Earn account summary.".into())
        })?;

        let pid_filter = format!("eq.{}", valid_session.user.id);
        let logs_res = self
            .authenticated_headers(
                self.http.get(self.rest_url("patient_walk_daily_logs")).query(&[
                    ("select", "activity_date,steps,coins_awarded,distance_meters,calories,source,updated_at"),
                    ("patient_id", pid_filter.as_str()),
                    ("order", "activity_date.desc"),
                    ("limit", "31"),
                ]),
                valid_session,
            )
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let daily_logs: Vec<WalkDayLog> = if logs_res.status().is_success() {
            Self::read_json(logs_res).await.unwrap_or_default()
        } else {
            Vec::new()
        };

        let tx_res = self
            .authenticated_headers(
                self.http.get(self.rest_url("patient_walk_transactions")).query(&[
                    ("select", "id,entry_type,coins_delta,coins_after,rupees_paise,description,created_at"),
                    ("patient_id", pid_filter.as_str()),
                    ("order", "created_at.desc"),
                    ("limit", "40"),
                ]),
                valid_session,
            )
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let transactions: Vec<WalkTransaction> = if tx_res.status().is_success() {
            Self::read_json(tx_res).await.unwrap_or_default()
        } else {
            Vec::new()
        };

        let wd_res = self
            .authenticated_headers(
                self.http.get(self.rest_url("patient_walk_withdrawals")).query(&[
                    ("select", "id,coins_spent,amount_paise,channel,destination_label,status,created_at"),
                    ("patient_id", pid_filter.as_str()),
                    ("order", "created_at.desc"),
                    ("limit", "30"),
                ]),
                valid_session,
            )
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let withdrawals: Vec<WalkWithdrawal> = if wd_res.status().is_success() {
            Self::read_json(wd_res).await.unwrap_or_default()
        } else {
            Vec::new()
        };

        Ok(WalkSummary {
            coin_balance: head.coin_balance,
            lifetime_coins_earned: head.lifetime_coins_earned,
            lifetime_steps: head.lifetime_steps,
            daily_step_goal: head.daily_step_goal,
            coins_per_1000_steps: head.coins_per_1000_steps,
            paise_per_coin: head.paise_per_coin,
            newly_earned_coins: 0,
            credited_paise: 0,
            redemption_already_completed: false,
            wallet: None,
            daily_logs,
            transactions,
            withdrawals,
        })
    }

    pub async fn get_walk_summary(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, WalkSummary), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let summary = self.fetch_walk_summary_inner(&valid_session).await?;
        Ok((valid_session, summary))
    }

    pub async fn sync_walk_steps(
        &self,
        session: &AuthSession,
        activity_date: &str,
        steps: i64,
        _source: &str,
        daily_goal: Option<i64>,
    ) -> Result<(AuthSession, WalkSummary), SupabaseError> {
        #[derive(Deserialize)]
        struct SyncStepRow {
            #[serde(default)]
            newly_earned_coins: i64,
        }

        let valid_session = self.refresh_if_expiring(session).await?;
        let sync_res = self
            .authenticated_headers(self.http.post(self.rpc_url("sync_my_walk_steps")), &valid_session)
            .json(&json!({
                "p_activity_date": activity_date.trim(),
                "p_steps": steps.clamp(0, 50_000),
                "p_source": "client_unverified",
                "p_daily_goal": daily_goal,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let rows: Vec<SyncStepRow> = Self::read_json(sync_res).await?;
        let gained = rows.into_iter().next().map(|r| r.newly_earned_coins).unwrap_or(0);
        let mut summary = self.fetch_walk_summary_inner(&valid_session).await?;
        summary.newly_earned_coins = gained;
        Ok((valid_session, summary))
    }

    pub async fn redeem_walk_coins_to_wallet(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        coins: i64,
    ) -> Result<(AuthSession, WalkSummary), SupabaseError> {
        #[derive(Deserialize)]
        struct BeginRedemptionRow {
            withdrawal_id: String,
            #[serde(default)]
            coins_spent: i64,
            #[serde(default)]
            amount_paise: i64,
            #[serde(default)]
            coin_balance: i64,
            #[serde(default)]
            already_completed: bool,
        }
        #[derive(Deserialize)]
        struct BridgeWalletResponse {
            wallet: PatientWalletSummary,
            #[serde(default)]
            credited_paise: i64,
            #[serde(default)]
            already_completed: bool,
        }

        if !(50..=100_000).contains(&coins) {
            return Err(SupabaseError::Api(
                "Minimum 50 coins (₹5) required to redeem to MedLive Wallet.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        // Keep a pre-debit summary so a successful bridge credit can still be
        // reported when the subsequent summary refresh is temporarily offline.
        let fallback_summary = self.fetch_walk_summary_inner(&valid_session).await?;

        // begin_my_walk_wallet_redemption is idempotent for an in-flight row.
        // Each intentional redemption gets a new key. The retry loop below
        // reuses this key, so a retried request cannot create a second debit.
        let request_id = uuid::Uuid::new_v4().to_string();

        // Retry the identical RPC after an ambiguous transport/5xx result so
        // we can recover its withdrawal_id without creating a second debit.
        let mut begin_response = None;
        for attempt in 0..2 {
            let response = self
                .authenticated_headers(
                    self.http.post(self.rpc_url("begin_my_walk_wallet_redemption")),
                    &valid_session,
                )
                .json(&json!({ "p_coins": coins, "p_request_id": request_id.clone() }))
                .send()
                .await;
            match response {
                Ok(response) if response.status().is_server_error() && attempt == 0 => continue,
                Ok(response) => {
                    begin_response = Some(response);
                    break;
                }
                Err(_) if attempt == 0 => continue,
                Err(_) => {
                    return Err(SupabaseError::Api(
                        "We could not confirm the Walk&Earn redemption. Retry the same action to resume it safely. An in-flight redemption is reused and coins are not deducted twice.".into(),
                    ));
                }
            }
        }
        let begin_response = begin_response.ok_or_else(|| {
            SupabaseError::Api("Could not confirm the Walk&Earn redemption. Please retry.".into())
        })?;
        let rows: Vec<BeginRedemptionRow> = Self::read_json(begin_response).await.map_err(|err| {
            match err {
                SupabaseError::Network => SupabaseError::Api(
                    "We could not confirm the Walk&Earn redemption. Retry the same action to recover any in-flight redemption without another coin deduction.".into(),
                ),
                other => other,
            }
        })?;
        let claimed = rows.into_iter().next().ok_or_else(|| {
            SupabaseError::Api("Could not start Walk&Earn wallet transfer.".into())
        })?;

        let url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "patient-wallet")?;
        // The bridge and Doctor-side credit RPC are idempotent by withdrawal_id.
        // Every retry below reuses that exact ID, never a fresh debit.
        let mut bridge_response = None;
        for attempt in 0..3 {
            let response = self.http.post(&url)
                .header("apikey", doctor_publishable_key.trim())
                .bearer_auth(&valid_session.access_token)
                .json(&json!({
                    "action": "walk_redeem_wallet",
                    "withdrawal_id": claimed.withdrawal_id,
                }))
                .send()
                .await;
            match response {
                Ok(response) if response.status().is_server_error() && attempt < 2 => continue,
                Ok(response) if response.status().is_server_error() => {
                    return Err(SupabaseError::Api(
                        "Your coins are reserved in a pending wallet transfer. Tap redeem again to resume this same transfer. The original coins will not be deducted again.".into(),
                    ));
                }
                Ok(response) => {
                    bridge_response = Some(response);
                    break;
                }
                Err(_) if attempt < 2 => continue,
                Err(_) => {
                    return Err(SupabaseError::Api(
                        "Your coins are reserved in a pending wallet transfer. Tap redeem again to resume this same transfer. The original coins will not be deducted again.".into(),
                    ));
                }
            }
        }
        let bridge_response = bridge_response.ok_or_else(|| {
            SupabaseError::Api(
                "Your coins are reserved in a pending wallet transfer. Retry to resume the same transfer without another deduction.".into(),
            )
        })?;
        let bridge: BridgeWalletResponse = Self::read_json(bridge_response).await.map_err(|err| {
            match err {
                SupabaseError::Network => SupabaseError::Api(
                    "Your coins are reserved in a pending wallet transfer. Retry to resume the same transfer without another deduction.".into(),
                ),
                other => other,
            }
        })?;

        let mut summary = self
            .fetch_walk_summary_inner(&valid_session)
            .await
            .unwrap_or(fallback_summary);
        summary.coin_balance = claimed.coin_balance;
        summary.wallet = Some(bridge.wallet);
        summary.newly_earned_coins = 0;
        summary.credited_paise = if bridge.credited_paise > 0 {
            bridge.credited_paise
        } else {
            claimed.amount_paise
        };
        summary.redemption_already_completed = claimed.already_completed || bridge.already_completed;
        let _ = claimed.coins_spent;
        Ok((valid_session, summary))
    }

    pub async fn request_walk_withdrawal(
        &self,
        session: &AuthSession,
        coins: i64,
        channel: &str,
        destination: &str,
    ) -> Result<(AuthSession, WalkSummary), SupabaseError> {
        if !(200..=100_000).contains(&coins) {
            return Err(SupabaseError::Api(
                "Minimum 200 coins (₹20) required for UPI or Bank withdrawal.".into(),
            ));
        }
        if destination.trim().len() < 4 {
            return Err(SupabaseError::Api(
                "Enter a valid UPI ID or bank account reference.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let res = self
            .authenticated_headers(
                self.http.post(self.rpc_url("request_my_walk_withdrawal")),
                &valid_session,
            )
            .json(&json!({
                "p_coins": coins,
                "p_channel": channel,
                "p_destination": destination.trim(),
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let _: serde_json::Value = Self::read_json(res).await?;
        let summary = self.fetch_walk_summary_inner(&valid_session).await?;
        Ok((valid_session, summary))
    }


    pub async fn update_doctor_profile(
        &self,
        session: &AuthSession,
        input: &DoctorProfileInput,
    ) -> Result<(AuthSession, DoctorProfile), SupabaseError> {
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure Doctor profile encryption requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let id_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.patch(self.rest_url("doctor_profiles"))
                .query(&[("id", id_filter.as_str())])
                .header("Prefer", "return=minimal"),
            &valid_session,
        ).json(&json!({
            "full_name": input.full_name,
            "bio": input.bio,
            "years_experience": input.years_experience,
        })).send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        let private_session = self.upsert_doctor_private_profile(&valid_session, input).await?;
        let (session, profile) = self.get_doctor_profile(&private_session).await?;
        let profile = profile.ok_or(SupabaseError::InvalidResponse)?;
        Ok((session, profile))
    }


    pub async fn list_verified_doctors_nearby(
        &self,
        latitude: f64,
        longitude: f64,
        radius_km: f64,
        specialty: Option<&str>,
    ) -> Result<Vec<VerifiedDoctor>, SupabaseError> {
        if !latitude.is_finite() || !(-90.0..=90.0).contains(&latitude)
            || !longitude.is_finite() || !(-180.0..=180.0).contains(&longitude)
            || !radius_km.is_finite() || !(1.0..=100.0).contains(&radius_km)
        {
            return Err(SupabaseError::Api("A valid location and search radius are required.".into()));
        }
        let response = self.public_headers(
            self.http.post(self.rest_url("rpc/find_nearby_verified_doctors")),
        ).json(&json!({
            "p_patient_latitude": latitude,
            "p_patient_longitude": longitude,
            "p_radius_km": radius_km,
            "p_specialty": specialty,
        })).send().await.map_err(|_| SupabaseError::Network)?;
        Self::read_json(response).await
    }

    pub async fn list_my_doctor_service_areas(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<DoctorServiceArea>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("rpc/list_my_doctor_service_areas")),
            &valid_session,
        ).json(&json!({})).send().await.map_err(|_| SupabaseError::Network)?;
        let rows: Vec<DoctorServiceArea> = Self::read_json(response).await?;
        Ok((valid_session, rows))
    }

    pub async fn upsert_doctor_service_area(
        &self,
        session: &AuthSession,
        input: &DoctorServiceAreaInput,
    ) -> Result<(AuthSession, DoctorServiceArea), SupabaseError> {
        if input.locality.trim().len() < 2 || input.city.trim().len() < 2 || input.state.trim().len() < 2
            || !input.latitude.is_finite() || !(-90.0..=90.0).contains(&input.latitude)
            || !input.longitude.is_finite() || !(-180.0..=180.0).contains(&input.longitude)
            || !input.radius_km.is_finite() || !(1.0..=100.0).contains(&input.radius_km)
        {
            return Err(SupabaseError::Api("Enter a valid clinic location and a service radius from 1 to 100 km.".into()));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("rpc/upsert_doctor_service_area")),
            &valid_session,
        ).json(&json!({
            "p_locality": input.locality.trim(),
            "p_city": input.city.trim(),
            "p_state": input.state.trim(),
            "p_latitude": input.latitude,
            "p_longitude": input.longitude,
            "p_radius_km": input.radius_km,
        })).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<DoctorServiceArea> = Self::read_json(response).await?;
        let area = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
        Ok((valid_session, area))
    }

    pub async fn list_doctor_availability(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<DoctorAvailability>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("doctor_availability"))
                .query(&[
                    ("select", "id,weekday,start_time,end_time,timezone,is_enabled"),
                    ("doctor_id", doctor_filter.as_str()),
                    ("order", "weekday.asc,start_time.asc"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let rows: Vec<DoctorAvailability> = Self::read_json(response).await?;
        Ok((valid_session, rows))
    }

    pub async fn add_doctor_availability(
        &self,
        session: &AuthSession,
        input: &DoctorAvailabilityInput,
    ) -> Result<(AuthSession, DoctorAvailability), SupabaseError> {
        if !(0..=6).contains(&input.weekday) || input.start_time >= input.end_time {
            return Err(SupabaseError::Api("Choose a valid weekday and a start time before the end time.".into()));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("doctor_availability"))
                .header("Prefer", "return=representation"),
            &valid_session,
        ).json(&json!({
            "doctor_id": valid_session.user.id,
            "weekday": input.weekday,
            "start_time": input.start_time,
            "end_time": input.end_time,
            "timezone": input.timezone,
            "is_enabled": input.is_enabled,
        })).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<DoctorAvailability> = Self::read_json(response).await?;
        let row = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
        Ok((valid_session, row))
    }

    pub async fn delete_doctor_availability(
        &self,
        session: &AuthSession,
        availability_id: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let id_filter = format!("eq.{availability_id}");
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.delete(self.rest_url("doctor_availability"))
                .query(&[("id", id_filter.as_str()), ("doctor_id", doctor_filter.as_str())]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    async fn doctor_consultation_patient_id(
        &self,
        session: &AuthSession,
        consultation_id: &str,
    ) -> Result<(AuthSession, String), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let consultation_filter = format!("eq.{}", consultation_id.trim());
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("consultation_requests"))
                .query(&[
                    ("select", "id,patient_id"),
                    ("id", consultation_filter.as_str()),
                    ("doctor_id", doctor_filter.as_str()),
                    ("limit", "1"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        #[derive(Deserialize)]
        struct ConsultationPatient {
            patient_id: String,
        }
        let mut rows: Vec<ConsultationPatient> = Self::read_json(response).await?;
        let row = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
        Ok((valid_session, row.patient_id))
    }

    pub async fn get_clinical_note(
        &self,
        session: &AuthSession,
        consultation_id: &str,
    ) -> Result<(AuthSession, Option<ClinicalNote>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let consultation_filter = format!("eq.{consultation_id}");
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("clinical_notes"))
                .query(&[
                    ("select", "id,consultation_id,doctor_id,subjective,objective,assessment,plan,ai_draft,ai_draft_status,approved_at,created_at,updated_at"),
                    ("consultation_id", consultation_filter.as_str()),
                    ("doctor_id", doctor_filter.as_str()),
                    ("limit", "1"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<ClinicalNote> = Self::read_json(response).await?;
        let Some(mut note) = rows.pop() else {
            return Ok((valid_session, None));
        };

        // Existing legacy notes remain readable until their encrypted envelope
        // is present. Once present, the key broker authorizes this doctor and
        // the SOAP narrative is decrypted locally on the device.
        if self.key_broker_url.is_none() {
            return Ok((valid_session, Some(note)));
        }
        let (session_with_patient, patient_id) = self
            .doctor_consultation_patient_id(&valid_session, consultation_id)
            .await?;
        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "clinical_note",
            "resource_id": note.id.clone(),
            "patient_id": patient_id,
            "consultation_id": consultation_id.trim(),
            "purpose": "doctor_clinical_document",
        });
        let (unwrapped_session, mut envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
            &session_with_patient,
            "/v1/data-keys/unwrap",
            scope,
        ).await {
            Ok(value) => value,
            Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                return Ok((session_with_patient, Some(note)));
            }
            Err(error) => return Err(error),
        };

        if envelope.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let ciphertext = BASE64.decode(ciphertext_b64).map_err(|_| SupabaseError::InvalidResponse)?;
        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
        envelope.plaintext_key_b64.zeroize();
        let encrypted = EncryptedEnvelope {
            version: envelope.envelope_version,
            algorithm: envelope.algorithm,
            nonce: envelope.nonce_b64,
            ciphertext: BASE64.encode(ciphertext),
        };
        let aad = resource_aad("doctor", "clinical_note", &note.id);
        let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
            .map_err(|_| SupabaseError::Api("The clinical note could not be authenticated or decrypted.".into()))?;
        let payload: Value = serde_json::from_slice(&plaintext)
            .map_err(|_| SupabaseError::InvalidResponse)?;

        note.subjective = payload.get("subjective").and_then(Value::as_str).map(str::to_string);
        note.objective = payload.get("objective").and_then(Value::as_str).map(str::to_string);
        note.assessment = payload.get("assessment").and_then(Value::as_str).map(str::to_string);
        note.plan = payload.get("plan").and_then(Value::as_str).map(str::to_string);
        note.ai_draft = payload.get("ai_draft").and_then(Value::as_str).map(str::to_string);

        Ok((unwrapped_session, Some(note)))
    }

    pub async fn save_clinical_note(
        &self,
        session: &AuthSession,
        input: &ClinicalNoteInput,
    ) -> Result<(AuthSession, ClinicalNote), SupabaseError> {
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "The independent medical key broker is not configured. Clinical notes are not saved as plaintext.".into(),
            ));
        }

        let (valid_session, existing) = self.get_clinical_note(session, &input.consultation_id).await?;
        let (session_with_patient, patient_id) = self
            .doctor_consultation_patient_id(&valid_session, &input.consultation_id)
            .await?;
        let doctor_id = session_with_patient.user.id.clone();

        let (resource_id, mut note) = if let Some(existing_note) = existing {
            (existing_note.id.clone(), existing_note)
        } else {
            // Create only a metadata shell. The narrative fields are NULL until
            // the broker atomically commits the envelope and finalizes the row.
            let response = self.authenticated_headers(
                self.http.post(self.rest_url("clinical_notes"))
                    .header("Prefer", "return=representation"),
                &session_with_patient,
            ).json(&json!({
                "consultation_id": input.consultation_id,
                "doctor_id": doctor_id,
            })).send().await.map_err(|_| SupabaseError::Network)?;
            let mut rows: Vec<ClinicalNote> = Self::read_json(response).await?;
            let row = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
            (row.id.clone(), row)
        };

        let payload = json!({
            "subjective": input.subjective,
            "objective": input.objective,
            "assessment": input.assessment,
            "plan": input.plan,
            "ai_draft": note.ai_draft.clone(),
        });
        let plaintext = serde_json::to_vec(&payload).map_err(|_| SupabaseError::InvalidResponse)?;
        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "clinical_note",
            "resource_id": resource_id,
            "patient_id": patient_id,
            "consultation_id": input.consultation_id.trim(),
            "purpose": "doctor_clinical_document",
        });
        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) = self.call_key_broker(
            &session_with_patient,
            "/v1/data-keys/generate",
            scope.clone(),
        ).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();
        let aad = resource_aad("doctor", "clinical_note", &resource_id);
        let encrypted = encrypt_with_data_key(&data_key, &plaintext, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;

        let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
            &generated_session,
            "/v1/envelopes/register",
            json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "clinical_note",
                "resource_id": resource_id,
                "patient_id": patient_id,
                "consultation_id": input.consultation_id,
                "purpose": "doctor_clinical_document",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "ciphertext_b64": encrypted.ciphertext,
                "content_type": "application/json",
            }),
        ).await?;

        note.subjective = input.subjective.clone();
        note.objective = input.objective.clone();
        note.assessment = input.assessment.clone();
        note.plan = input.plan.clone();
        Ok((registered_session, note))
    }

    pub async fn create_prescription_draft(
        &self,
        session: &AuthSession,
        input: &PrescriptionInput,
    ) -> Result<(AuthSession, Prescription), SupabaseError> {
        if !input.medicines.is_array() || input.medicines.as_array().is_some_and(Vec::is_empty) {
            return Err(SupabaseError::Api("Add at least one medicine before saving the prescription.".into()));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "The independent medical key broker is required for secure prescriptions.".into(),
            ));
        }

        let valid_session = self.refresh_if_expiring(session).await?;
        let resource_id = uuid::Uuid::new_v4().to_string();
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("prescriptions"))
                .header("Prefer", "return=representation"),
            &valid_session,
        ).json(&json!({
            "id": resource_id,
            "consultation_id": input.consultation_id,
            "doctor_id": valid_session.user.id,
            "patient_id": input.patient_id,
        })).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<Prescription> = Self::read_json(response).await?;
        let mut row = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
        if row.id != resource_id {
            return Err(SupabaseError::InvalidResponse);
        }

        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "prescription",
            "resource_id": resource_id,
            "patient_id": input.patient_id,
            "consultation_id": input.consultation_id,
            "purpose": "consultation",
        });
        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) = self.call_key_broker(
            &valid_session,
            "/v1/data-keys/generate",
            scope.clone(),
        ).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();
        let payload = json!({
            "diagnosis": input.diagnosis,
            "medicines": input.medicines,
            "instructions": input.instructions,
            "follow_up_on": input.follow_up_on,
        });
        let plaintext = serde_json::to_vec(&payload).map_err(|_| SupabaseError::InvalidResponse)?;
        let aad = resource_aad("doctor", "prescription", &resource_id);
        let encrypted = encrypt_with_data_key(&data_key, &plaintext, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;

        let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
            &generated_session,
            "/v1/envelopes/register",
            json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "prescription",
                "resource_id": resource_id,
                "patient_id": input.patient_id,
                "consultation_id": input.consultation_id,
                "purpose": "consultation",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "ciphertext_b64": encrypted.ciphertext,
                "content_type": "application/json",
            }),
        ).await?;

        row.diagnosis = input.diagnosis.clone();
        row.medicines = input.medicines.clone();
        row.instructions = input.instructions.clone();
        row.follow_up_on = input.follow_up_on.clone();
        Ok((registered_session, row))
    }

    pub async fn list_consultation_prescriptions(
        &self,
        session: &AuthSession,
        consultation_id: &str,
    ) -> Result<(AuthSession, Vec<Prescription>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let consultation_filter = format!("eq.{consultation_id}");
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("prescriptions"))
                .query(&[
                    ("select", "id,consultation_id,doctor_id,patient_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at,created_at,pdf_storage_path,pdf_sha256"),
                    ("consultation_id", consultation_filter.as_str()),
                    ("doctor_id", doctor_filter.as_str()),
                    ("order", "created_at.desc"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<Prescription> = Self::read_json(response).await?;
        let (mut current_session, patient_id) = self.doctor_consultation_patient_id(&valid_session, consultation_id).await?;
        let mut clear_rows = Vec::with_capacity(rows.len());

        for mut row in rows.drain(..) {
            if row.diagnosis.as_deref() == Some("[encrypted]") {
                if self.key_broker_url.is_none() {
                    return Err(SupabaseError::InvalidConfiguration(
                        "Secure prescription access is not configured on this build.".into(),
                    ));
                }
                let scope = json!({
                    "project": "doctor",
                    "auth_project": "doctor",
                    "resource_type": "prescription",
                    "resource_id": row.id,
                    "patient_id": patient_id,
                    "consultation_id": consultation_id.trim(),
                    "purpose": "consultation",
                });
                let (unwrapped_session, mut envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await {
                    Ok(value) => value,
                    Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                        // Do not fail the whole history page for a marker-only row
                        // left behind when envelope registration did not complete.
                        // This metadata-only prescription row has no committed envelope.
                        // Do not expose it as an issued prescription.
                        continue;
                    }
                    Err(error) => return Err(error),
                };
                if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                    return Err(SupabaseError::InvalidResponse);
                }
                let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                envelope.plaintext_key_b64.zeroize();
                let encrypted = EncryptedEnvelope {
                    version: envelope.envelope_version,
                    algorithm: envelope.algorithm,
                    nonce: envelope.nonce_b64,
                    ciphertext: ciphertext_b64.to_string(),
                };
                let aad = resource_aad("doctor", "prescription", &row.id);
                let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("The prescription could not be authenticated or decrypted.".into()))?;
                let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
                row.diagnosis = clear.get("diagnosis").and_then(Value::as_str).map(str::to_string);
                row.medicines = clear.get("medicines").cloned().unwrap_or_else(|| json!([]));
                row.instructions = clear.get("instructions").and_then(Value::as_str).map(str::to_string);
                row.follow_up_on = clear.get("follow_up_on").and_then(Value::as_str).map(str::to_string);
                current_session = unwrapped_session;
            } else if row.diagnosis.is_none() && row.medicines.as_array().is_some_and(Vec::is_empty) &&
                row.instructions.is_none() && row.follow_up_on.is_none() && row.status == "draft" {
                // A metadata-only shell with no envelope is an interrupted save.
                continue;
            }
            clear_rows.push(row);
        }
        Ok((current_session, clear_rows))
    }

    pub async fn acknowledge_prescription(
        &self,
        session: &AuthSession,
        prescription_id: &str,
    ) -> Result<(AuthSession, Prescription), SupabaseError> {
        let (valid_session, envelope): (AuthSession, R2PrescriptionEnvelope) = self.call_r2(
            session,
            &self.base_url,
            &self.publishable_key,
            json!({"action": "issue-prescription", "prescription_id": prescription_id}),
        ).await?;
        Ok((valid_session, envelope.prescription))
    }

    pub async fn signed_prescription_url(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        prescription_id: &str,
    ) -> Result<(AuthSession, String), SupabaseError> {
        let (valid_session, result): (AuthSession, R2UrlEnvelope) = self.call_r2(
            session,
            doctor_project_url,
            doctor_publishable_key,
            json!({"action": "download-url", "kind": "prescription", "id": prescription_id}),
        ).await?;

        // Only unencrypted legacy PDFs may use the raw signed URL. An encrypted
        // object is ciphertext and must never be returned as if it were a PDF.
        if !result.file_encrypted {
            return Ok((valid_session, result.download_url));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure prescription storage unavailable: MEDLIVE_KEY_BROKER_URL is required for encrypted prescription PDFs.".into(),
            ));
        }
        let patient_id = result.patient_id.unwrap_or_else(|| {
            if self.base_url.trim_end_matches('/') != doctor_project_url.trim().trim_end_matches('/') {
                valid_session.user.id.clone()
            } else {
                String::new()
            }
        });
        let consultation_id = result.consultation_id.unwrap_or_default();
        if patient_id.is_empty() || consultation_id.is_empty() {
            return Err(SupabaseError::InvalidResponse);
        }
        let auth_project = if self.base_url.trim_end_matches('/') == doctor_project_url.trim().trim_end_matches('/') {
            "doctor"
        } else {
            "patient"
        };
        let scope = json!({
            "project": "doctor",
            "auth_project": auth_project,
            "resource_type": "prescription_pdf",
            "resource_id": prescription_id.trim(),
            "patient_id": patient_id,
            "consultation_id": consultation_id,
            "purpose": "consultation",
        });
        let (unwrapped_session, mut envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
            &valid_session,
            "/v1/data-keys/unwrap",
            scope,
        ).await {
            Ok(value) => value,
            Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                return Err(SupabaseError::InvalidConfiguration(
                    "Secure prescription storage unavailable: the encrypted prescription key envelope is missing.".into(),
                ));
            }
            Err(error) => return Err(error),
        };
        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
            return Err(SupabaseError::InvalidResponse);
        }
        let encrypted_bytes = if let Some(inline) = envelope.ciphertext_b64.as_deref() {
            BASE64.decode(inline).map_err(|_| SupabaseError::InvalidResponse)?
        } else {
            self.download_r2_object(&result.download_url, 20 * 1024 * 1024 + 16).await?
        };
        if let Some(expected_digest) = envelope.ciphertext_sha256.as_deref()
            && !expected_digest.eq_ignore_ascii_case(&Self::sha256_hex(&encrypted_bytes))
        {
                return Err(SupabaseError::Api("The encrypted prescription PDF failed its integrity check.".into()));
        }
        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
        envelope.plaintext_key_b64.zeroize();
        let encrypted = EncryptedEnvelope {
            version: envelope.envelope_version,
            algorithm: envelope.algorithm,
            nonce: envelope.nonce_b64,
            ciphertext: BASE64.encode(&encrypted_bytes),
        };
        let aad = resource_aad("doctor", "prescription_pdf", prescription_id.trim());
        let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
            .map_err(|_| SupabaseError::Api("The prescription PDF could not be authenticated or decrypted.".into()))?;
        let data_url = format!("data:application/pdf;base64,{}", BASE64.encode(&plaintext[..]));
        Ok((unwrapped_session, data_url))
    }

    pub async fn list_patient_prescriptions(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
    ) -> Result<(AuthSession, Vec<PatientPrescription>), SupabaseError> {
        let (valid_session, envelope): (AuthSession, R2PatientPrescriptionsEnvelope) = self.call_r2(
            session,
            doctor_project_url,
            doctor_publishable_key,
            json!({"action": "list-patient-prescriptions"}),
        ).await?;
        let mut current_session = valid_session;
        let mut prescriptions = envelope.prescriptions;
        for prescription in prescriptions.iter_mut().filter(|row| row.encrypted) {
            let scope = json!({
                "project": "doctor",
                "auth_project": "patient",
                "resource_type": "prescription",
                "resource_id": prescription.id,
                "patient_id": current_session.user.id,
                "consultation_id": prescription.consultation_id,
                "purpose": "consultation",
            });
            let (unwrapped_session, mut key_envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
                &current_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await?;
            if key_envelope.algorithm != "AES-256-GCM" || key_envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_b64 = key_envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let data_key = Self::decode_data_key(&key_envelope.plaintext_key_b64)?;
            key_envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: key_envelope.envelope_version,
                algorithm: key_envelope.algorithm,
                nonce: key_envelope.nonce_b64,
                ciphertext: ciphertext_b64.to_string(),
            };
            let aad = resource_aad("doctor", "prescription", &prescription.id);
            let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
                .map_err(|_| SupabaseError::Api("The issued prescription could not be authenticated or decrypted.".into()))?;
            let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
            prescription.diagnosis = clear.get("diagnosis").and_then(Value::as_str).map(str::to_string);
            prescription.medicines = clear.get("medicines").cloned().unwrap_or_else(|| json!([]));
            prescription.instructions = clear.get("instructions").and_then(Value::as_str).map(str::to_string);
            prescription.follow_up_on = clear.get("follow_up_on").and_then(Value::as_str).map(str::to_string);
            prescription.encrypted = false;
            current_session = unwrapped_session;
        }
        Ok((current_session, prescriptions))
    }

    #[allow(clippy::too_many_arguments)]
    async fn store_doctor_credential_file_envelope(
        &self,
        session: &AuthSession,
        credential_id: &str,
        wrapped_dek_b64: &str,
        nonce_b64: &str,
        storage_path: &str,
        ciphertext_sha256: &str,
        content_type: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let payload = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "doctor_credential_file",
            "resource_id": credential_id,
            "patient_id": session.user.id,
            "consultation_id": null,
            "purpose": "doctor_credential_management",
            "wrapped_dek_b64": wrapped_dek_b64,
            "nonce_b64": nonce_b64,
            "storage_path": storage_path,
            "ciphertext_sha256": ciphertext_sha256,
            "content_type": content_type,
        });
        let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
            session,
            "/v1/envelopes/register",
            payload,
        ).await?;
        Ok(registered_session)
    }

    async fn store_doctor_credential_metadata(
        &self,
        session: &AuthSession,
        credential_id: &str,
        credential_type: &str,
        title: &str,
    ) -> Result<AuthSession, SupabaseError> {
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure Doctor credential metadata requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let doctor_id = valid_session.user.id.clone();
        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "doctor_credential_metadata",
            "resource_id": credential_id,
            "patient_id": doctor_id,
            "consultation_id": null,
            "purpose": "doctor_credential_management",
        });
        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) =
            self.call_key_broker(&valid_session, "/v1/data-keys/generate", scope.clone()).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();

        let plaintext = Zeroizing::new(serde_json::to_vec(&json!({
            "credential_type": credential_type,
            "title": title,
        })).map_err(|_| SupabaseError::InvalidResponse)?);
        let aad = resource_aad("doctor", "doctor_credential_metadata", credential_id);
        let encrypted = encrypt_with_data_key(&data_key, &plaintext, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;

        let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
            &generated_session,
            "/v1/envelopes/register",
            json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "doctor_credential_metadata",
                "resource_id": credential_id,
                "patient_id": valid_session.user.id,
                "consultation_id": null,
                "purpose": "doctor_credential_management",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "ciphertext_b64": encrypted.ciphertext,
                "content_type": "application/json",
            }),
        ).await?;
        Ok(registered_session)
    }

    async fn hydrate_doctor_credential_metadata(
        &self,
        session: &AuthSession,
        credential: &mut DoctorCredential,
    ) -> Result<AuthSession, SupabaseError> {
        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "doctor_credential_metadata",
            "resource_id": credential.id,
            "patient_id": session.user.id,
            "consultation_id": null,
            "purpose": "doctor_credential_management",
        });
        let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
            session,
            "/v1/data-keys/unwrap",
            scope,
        ).await?;
        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
            return Err(SupabaseError::InvalidResponse);
        }
        let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
        envelope.plaintext_key_b64.zeroize();
        let encrypted = EncryptedEnvelope {
            version: envelope.envelope_version,
            algorithm: envelope.algorithm,
            nonce: envelope.nonce_b64,
            ciphertext: ciphertext_b64.to_string(),
        };
        let aad = resource_aad("doctor", "doctor_credential_metadata", &credential.id);
        let plaintext = Zeroizing::new(
            decrypt_with_data_key(&data_key, &encrypted, &aad)
                .map_err(|_| SupabaseError::Api("Doctor credential metadata could not be authenticated or decrypted.".into()))?,
        );
        let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
        credential.title = clear.get("title").and_then(Value::as_str)
            .ok_or(SupabaseError::InvalidResponse)?.to_string();
        credential.credential_type = clear.get("credential_type").and_then(Value::as_str)
            .ok_or(SupabaseError::InvalidResponse)?.to_string();
        credential.metadata_encrypted = true;
        Ok(unwrapped_session)
    }

    pub async fn list_doctor_credentials(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<DoctorCredential>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("doctor_credentials"))
                .query(&[
                    ("select", "id,doctor_id,credential_type,title,storage_path,review_status,reviewer_note,submitted_at,reviewed_at,metadata_encrypted,file_encrypted"),
                    ("doctor_id", doctor_filter.as_str()),
                    ("order", "submitted_at.desc"),
                    ("limit", "50"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<DoctorCredential> = Self::read_json(response).await?;
        // Hide incomplete upload placeholders if an app process was terminated
        // before its encrypted object and both envelopes were committed.
        rows.retain(|credential| !(credential.title == "[pending]" && !credential.file_encrypted));
        let mut current_session = valid_session;

        for credential in rows.iter_mut() {
            if credential.metadata_encrypted {
                if self.key_broker_url.is_none() {
                    return Err(SupabaseError::InvalidConfiguration(
                        "Encrypted Doctor credential metadata requires MEDLIVE_KEY_BROKER_URL.".into(),
                    ));
                }
                current_session = self.hydrate_doctor_credential_metadata(&current_session, credential).await?;
            } else if self.key_broker_url.is_some()
                && (!credential.title.trim().is_empty() || !credential.credential_type.trim().is_empty())
            {
                // Legacy metadata is migrated on the authenticated Doctor device.
                current_session = self.store_doctor_credential_metadata(
                    &current_session,
                    &credential.id,
                    &credential.credential_type,
                    &credential.title,
                ).await?;
                credential.metadata_encrypted = true;
            }
        }
        Ok((current_session, rows))
    }

    pub async fn upload_doctor_credential(
        &self,
        session: &AuthSession,
        input: &DoctorCredentialUpload,
    ) -> Result<(AuthSession, DoctorCredential), SupabaseError> {
        let title = input.title.trim();
        if title.is_empty() || title.chars().count() > 160 {
            return Err(SupabaseError::Api("Credential title must contain 1 to 160 characters.".into()));
        }
        if !matches!(input.credential_type.as_str(), "medical_registration" | "degree" | "identity" | "specialty_certificate" | "other") {
            return Err(SupabaseError::Api("Choose a valid credential type.".into()));
        }
        if !storage_content_type_allowed(&input.mime_type)
            || input.bytes.is_empty()
            || input.bytes.len() > 20 * 1024 * 1024
            || !file_signature_matches(&input.mime_type, &input.bytes)
        {
            return Err(SupabaseError::Api("Choose a valid PDF, JPEG or PNG file smaller than 20 MB.".into()));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure Doctor credential encryption requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }

        let credential_id = uuid::Uuid::new_v4().to_string();

        // Create the owner-scoped marker row first. The broker authoriser requires
        // an existing Doctor-owned credential before it issues a file DEK.
        let (pending_session, _): (AuthSession, Value) = self.call_r2(
            session,
            &self.base_url,
            &self.publishable_key,
            json!({
                "action": "create-doctor-credential",
                "id": credential_id.clone(),
            }),
        ).await?;

        let result: Result<(AuthSession, DoctorCredential), SupabaseError> = async {
            let file_scope = json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "doctor_credential_file",
                "resource_id": credential_id.clone(),
                "patient_id": session.user.id,
                "consultation_id": null,
                "purpose": "doctor_credential_management",
            });
            let (generated_session, mut file_key): (AuthSession, BrokerGeneratedDataKey) =
                self.call_key_broker(&pending_session, "/v1/data-keys/generate", file_scope).await?;
            if file_key.algorithm != "AES-256-GCM" {
                return Err(SupabaseError::InvalidResponse);
            }
            let data_key = Self::decode_data_key(&file_key.plaintext_key_b64)?;
            file_key.plaintext_key_b64.zeroize();
            let file_aad = resource_aad("doctor", "doctor_credential_file", &credential_id);
            let encrypted_file = encrypt_with_data_key(&data_key, &input.bytes, &file_aad)
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let ciphertext_bytes = BASE64.decode(&encrypted_file.ciphertext)
                .map_err(|_| SupabaseError::InvalidResponse)?;
            if ciphertext_bytes.len() != input.bytes.len() + 16 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_digest = Self::sha256_hex(&ciphertext_bytes);

            let (upload_session, ticket): (AuthSession, R2UploadTicket) = self.call_r2(
                &generated_session,
                &self.base_url,
                &self.publishable_key,
                json!({
                    "action": "prepare-upload",
                    "kind": "doctor_credential",
                    "credential_encrypted": true,
                    "metadata_encrypted": true,
                    "resource_id": credential_id.clone(),
                    "file_name": "encrypted.bin",
                    "file_size": ciphertext_bytes.len(),
                    "mime_type": input.mime_type,
                }),
            ).await?;
            if !ticket.credential_encrypted
                || ticket.content_type != "application/octet-stream"
                || ticket.media_content_type != input.mime_type
                || ciphertext_bytes.len() as u64 > ticket.max_bytes
            {
                return Err(SupabaseError::Api("The private credential storage service rejected this encrypted upload.".into()));
            }

            self.upload_r2_object(
                &ticket.upload_url,
                &ticket.content_type,
                ciphertext_bytes.clone(),
            ).await?;

            let (completed_session, envelope): (AuthSession, R2CredentialEnvelope) = self.call_r2(
                &upload_session,
                &self.base_url,
                &self.publishable_key,
                json!({
                    "action": "complete-upload",
                    "kind": "doctor_credential",
                    "credential_encrypted": true,
                    "metadata_encrypted": true,
                    "resource_id": credential_id.clone(),
                    "object_key": ticket.object_key.clone(),
                    "mime_type": input.mime_type,
                    "title": "[encrypted]",
                    "credential_type": "other",
                }),
            ).await?;

            let file_registered_session = self.store_doctor_credential_file_envelope(
                &completed_session,
                &credential_id,
                &file_key.wrapped_dek_b64,
                &encrypted_file.nonce,
                &ticket.object_key,
                &ciphertext_digest,
                &input.mime_type,
            ).await?;

            let updated_session = self.store_doctor_credential_metadata(
                &file_registered_session,
                &credential_id,
                &input.credential_type,
                title,
            ).await?;

            let mut credential = envelope.credential;
            credential.title = title.to_string();
            credential.credential_type = input.credential_type.clone();
            credential.metadata_encrypted = true;
            credential.file_encrypted = true;
            Ok((updated_session, credential))
        }.await;

        if result.is_err() {
            // Idempotent rollback removes a partially uploaded object and the
            // pending marker row. SQL cascades clean any envelope already stored.
            let _ = self.call_r2::<Value>(
                &pending_session,
                &self.base_url,
                &self.publishable_key,
                json!({
                    "action": "delete-doctor-credential",
                    "id": credential_id,
                }),
            ).await;
        }

        result
    }

    pub async fn upload_doctor_signature(
        &self,
        session: &AuthSession,
        input: &DoctorSignatureUpload,
    ) -> Result<(AuthSession, DoctorProfile), SupabaseError> {
        if !matches!(input.mime_type.as_str(), "image/jpeg" | "image/png")
            || input.bytes.is_empty()
            || input.bytes.len() > 2 * 1024 * 1024
            || !file_signature_matches(&input.mime_type, &input.bytes)
        {
            return Err(SupabaseError::Api("Choose a valid PNG or JPG signature image smaller than 2 MB.".into()));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure Doctor signature encryption requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }

        let (profile_session, previous_profile) = self.get_doctor_profile(session).await?;
        let previous_profile = previous_profile.ok_or(SupabaseError::InvalidResponse)?;
        let previous_path = previous_profile.signature_storage_path.clone();
        let doctor_id = profile_session.user.id.clone();
        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "doctor_signature",
            "resource_id": doctor_id.clone(),
            "patient_id": profile_session.user.id,
            "consultation_id": null,
            "purpose": "doctor_profile_management",
        });

        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) =
            self.call_key_broker(&profile_session, "/v1/data-keys/generate", scope).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();

        let aad = resource_aad("doctor", "doctor_signature", &doctor_id);
        let encrypted_file = encrypt_with_data_key(&data_key, &input.bytes, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        let ciphertext_bytes = BASE64.decode(&encrypted_file.ciphertext)
            .map_err(|_| SupabaseError::InvalidResponse)?;
        if ciphertext_bytes.len() != input.bytes.len() + 16 {
            return Err(SupabaseError::InvalidResponse);
        }
        let ciphertext_digest = Self::sha256_hex(&ciphertext_bytes);

        let (upload_session, ticket): (AuthSession, R2UploadTicket) = self.call_r2(
            &generated_session,
            &self.base_url,
            &self.publishable_key,
            json!({
                "action": "prepare-upload",
                "kind": "doctor_signature",
                "signature_encrypted": true,
                "resource_id": doctor_id.clone(),
                "file_name": "encrypted.bin",
                "file_size": ciphertext_bytes.len(),
                "mime_type": input.mime_type.clone(),
            }),
        ).await?;
        if !ticket.signature_encrypted
            || ticket.content_type != "application/octet-stream"
            || ticket.media_content_type != input.mime_type
            || ciphertext_bytes.len() as u64 > ticket.max_bytes
        {
            return Err(SupabaseError::Api("The private signature storage service rejected this encrypted upload.".into()));
        }

        let object_key = ticket.object_key.clone();
        let upload_result: Result<(AuthSession, DoctorProfile), SupabaseError> = async {
            self.upload_r2_object(
                &ticket.upload_url,
                &ticket.content_type,
                ciphertext_bytes.clone(),
            ).await?;

            let (completed_session, _): (AuthSession, Value) = self.call_r2(
                &upload_session,
                &self.base_url,
                &self.publishable_key,
                json!({
                    "action": "complete-upload",
                    "kind": "doctor_signature",
                    "signature_encrypted": true,
                    "resource_id": doctor_id.clone(),
                    "object_key": object_key.clone(),
                    "mime_type": input.mime_type.clone(),
                }),
            ).await?;

            let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
                &completed_session,
                "/v1/envelopes/register",
                json!({
                    "project": "doctor",
                    "auth_project": "doctor",
                    "resource_type": "doctor_signature",
                    "resource_id": doctor_id.clone(),
                    "patient_id": completed_session.user.id,
                    "consultation_id": null,
                    "purpose": "doctor_profile_management",
                    "wrapped_dek_b64": key_material.wrapped_dek_b64.clone(),
                    "nonce_b64": encrypted_file.nonce.clone(),
                    "storage_path": object_key.clone(),
                    "ciphertext_sha256": ciphertext_digest.clone(),
                    "content_type": input.mime_type.clone(),
                }),
            ).await?;

            if let Some(old_key) = previous_path.as_deref()
                && old_key != object_key
            {
                    // The new envelope and profile pointer are already committed.
                    // Failure to remove an orphaned previous object must not turn
                    // a successful signature replacement into a client-visible failure.
                    let _ = self.call_r2::<Value>(
                        &registered_session,
                        &self.base_url,
                        &self.publishable_key,
                        json!({
                            "action": "delete-doctor-signature-object",
                            "object_key": old_key,
                        }),
                    ).await;
            }

            let (updated_session, profile) = self.get_doctor_profile(&registered_session).await?;
            let profile = profile.ok_or(SupabaseError::InvalidResponse)?;
            if profile.signature_storage_path.as_deref() != Some(object_key.as_str())
                || !profile.signature_encrypted
            {
                return Err(SupabaseError::InvalidResponse);
            }
            Ok((updated_session, profile))
        }.await;

        if upload_result.is_err() {
            // This endpoint refuses to delete the object if the broker already
            // committed it as the active Doctor profile signature.
            let _ = self.call_r2::<Value>(
                &upload_session,
                &self.base_url,
                &self.publishable_key,
                json!({
                    "action": "delete-doctor-signature-object",
                    "object_key": object_key,
                }),
            ).await;
        }
        upload_result
    }

    pub async fn signed_doctor_credential_url(
        &self,
        session: &AuthSession,
        credential_id: &str,
    ) -> Result<(AuthSession, String), SupabaseError> {
        let (valid_session, result): (AuthSession, R2UrlEnvelope) = self.call_r2(
            session,
            &self.base_url,
            &self.publishable_key,
            json!({"action": "download-url", "kind": "doctor_credential", "id": credential_id}),
        ).await?;
        if !result.file_encrypted {
            return Ok((valid_session, result.download_url));
        }
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure credential download requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }

        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "doctor_credential_file",
            "resource_id": credential_id,
            "patient_id": valid_session.user.id,
            "consultation_id": null,
            "purpose": "doctor_credential_management",
        });
        let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
            &valid_session,
            "/v1/data-keys/unwrap",
            scope,
        ).await?;
        if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
            return Err(SupabaseError::InvalidResponse);
        }

        let ciphertext = self.download_r2_object(&result.download_url, 20 * 1024 * 1024 + 16).await?;
        let expected_digest = envelope.ciphertext_sha256.as_deref().ok_or(SupabaseError::InvalidResponse)?;
        if Self::sha256_hex(&ciphertext) != expected_digest {
            return Err(SupabaseError::Api("The encrypted Doctor credential failed its SHA-256 integrity check.".into()));
        }
        let content_type = match envelope.content_type.as_deref() {
            Some("application/pdf") => "application/pdf",
            Some("image/jpeg") => "image/jpeg",
            Some("image/png") => "image/png",
            _ => return Err(SupabaseError::InvalidResponse),
        };

        let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
        envelope.plaintext_key_b64.zeroize();
        let encrypted = EncryptedEnvelope {
            version: envelope.envelope_version,
            algorithm: envelope.algorithm,
            nonce: envelope.nonce_b64,
            ciphertext: BASE64.encode(&ciphertext),
        };
        let aad = resource_aad("doctor", "doctor_credential_file", credential_id);
        let plaintext = Zeroizing::new(
            decrypt_with_data_key(&data_key, &encrypted, &aad)
                .map_err(|_| SupabaseError::Api("The encrypted Doctor credential failed authentication or decryption.".into()))?,
        );
        if !file_signature_matches(content_type, &plaintext) {
            return Err(SupabaseError::Api("The decrypted Doctor credential does not match its recorded file type.".into()));
        }
        let data_url = format!("data:{content_type};base64,{}", BASE64.encode(&plaintext[..]));
        Ok((unwrapped_session, data_url))
    }

    async fn upsert_doctor_private_profile(
        &self,
        session: &AuthSession,
        input: &DoctorProfileInput,
    ) -> Result<AuthSession, SupabaseError> {
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure Doctor profile encryption requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let doctor_id = valid_session.user.id.clone();
        let scope = json!({
            "project": "doctor",
            "auth_project": "doctor",
            "resource_type": "doctor_profile",
            "resource_id": doctor_id.clone(),
            "patient_id": valid_session.user.id,
            "consultation_id": null,
            "purpose": "doctor_profile_management",
        });
        let (generated_session, mut key_material): (AuthSession, BrokerGeneratedDataKey) =
            self.call_key_broker(&valid_session, "/v1/data-keys/generate", scope.clone()).await?;
        if key_material.algorithm != "AES-256-GCM" {
            return Err(SupabaseError::InvalidResponse);
        }
        let data_key = Self::decode_data_key(&key_material.plaintext_key_b64)?;
        key_material.plaintext_key_b64.zeroize();

        let plaintext = Zeroizing::new(serde_json::to_vec(&json!({
            "phone": input.phone,
            "registration_number": input.registration_number.trim(),
            "registration_council": input.registration_council.trim(),
        })).map_err(|_| SupabaseError::InvalidResponse)?);
        let aad = resource_aad("doctor", "doctor_profile", &doctor_id);
        let encrypted = encrypt_with_data_key(&data_key, &plaintext, &aad)
            .map_err(|_| SupabaseError::InvalidResponse)?;

        let (registered_session, _): (AuthSession, Value) = self.call_key_broker(
            &generated_session,
            "/v1/envelopes/register",
            json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "doctor_profile",
                "resource_id": doctor_id.clone(),
                "patient_id": valid_session.user.id,
                "consultation_id": null,
                "purpose": "doctor_profile_management",
                "wrapped_dek_b64": key_material.wrapped_dek_b64,
                "nonce_b64": encrypted.nonce,
                "ciphertext_b64": encrypted.ciphertext,
                "content_type": "application/json",
            }),
        ).await?;
        Ok(registered_session)
    }

    pub async fn get_doctor_profile(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Option<DoctorProfile>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let id_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("doctor_profiles"))
                .query(&[("select", DOCTOR_PROFILE_SELECT), ("id", id_filter.as_str())]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let profiles: Vec<DoctorProfile> = Self::read_json(response).await?;
        let Some(mut profile) = profiles.into_iter().next() else {
            return Ok((valid_session, None));
        };

        if profile.profile_encrypted {
            if self.key_broker_url.is_none() {
                return Err(SupabaseError::InvalidConfiguration(
                    "Secure Doctor profile decryption requires MEDLIVE_KEY_BROKER_URL.".into(),
                ));
            }
            let scope = json!({
                "project": "doctor",
                "auth_project": "doctor",
                "resource_type": "doctor_profile",
                "resource_id": valid_session.user.id,
                "patient_id": valid_session.user.id,
                "consultation_id": null,
                "purpose": "doctor_profile_management",
            });
            let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
                &valid_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await?;
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: ciphertext_b64.to_string(),
            };
            let aad = resource_aad("doctor", "doctor_profile", &valid_session.user.id);
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("The Doctor profile could not be authenticated or decrypted.".into()))?,
            );
            let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
            profile.phone = clear.get("phone").and_then(Value::as_str).map(str::to_string);
            profile.registration_number = clear.get("registration_number").and_then(Value::as_str)
                .filter(|value| !value.is_empty()).map(str::to_string);
            profile.registration_council = clear.get("registration_council").and_then(Value::as_str)
                .filter(|value| !value.is_empty()).map(str::to_string);
            return Ok((unwrapped_session, Some(profile)));
        }

        // Migrate legacy private Doctor fields locally once the broker is configured.
        if self.key_broker_url.is_some() {
            let input = DoctorProfileInput {
                full_name: profile.full_name.clone(),
                phone: profile.phone.clone(),
                bio: profile.bio.clone(),
                years_experience: profile.years_experience,
                registration_number: profile.registration_number.clone().unwrap_or_default(),
                registration_council: profile.registration_council.clone().unwrap_or_default(),
            };
            let migrated_session = self.upsert_doctor_private_profile(&valid_session, &input).await?;
            profile.phone = input.phone;
            profile.registration_number = if input.registration_number.is_empty() { None } else { Some(input.registration_number) };
            profile.registration_council = if input.registration_council.is_empty() { None } else { Some(input.registration_council) };
            profile.profile_encrypted = true;
            return Ok((migrated_session, Some(profile)));
        }

        Ok((valid_session, Some(profile)))
    }

    pub async fn create_doctor_profile(
        &self,
        session: &AuthSession,
        input: &DoctorProfileInput,
    ) -> Result<(AuthSession, DoctorProfile), SupabaseError> {
        if self.key_broker_url.is_none() {
            return Err(SupabaseError::InvalidConfiguration(
                "Secure Doctor profile encryption requires MEDLIVE_KEY_BROKER_URL.".into(),
            ));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("doctor_profiles"))
                .header("Prefer", "return=representation"),
            &valid_session,
        ).json(&DoctorProfileInsert {
            id: &valid_session.user.id,
            full_name: &input.full_name,
            bio: &input.bio,
            years_experience: input.years_experience,
        }).send().await.map_err(|_| SupabaseError::Network)?;
        let _: Vec<DoctorProfile> = Self::read_json(response).await?;
        let registered_session = self.upsert_doctor_private_profile(&valid_session, input).await?;
        let (final_session, profile) = self.get_doctor_profile(&registered_session).await?;
        let profile = profile.ok_or(SupabaseError::InvalidResponse)?;
        Ok((final_session, profile))
    }

    pub async fn set_doctor_online(
        &self,
        session: &AuthSession,
        online: bool,
    ) -> Result<AuthSession, SupabaseError> {
        let (valid_session, profile) = self.get_doctor_profile(session).await?;
        let profile = profile.ok_or_else(|| SupabaseError::Api("Complete your doctor profile first.".into()))?;
        if online && profile.verification_status != "verified" {
            return Err(SupabaseError::Api("Your professional profile must be verified before you can accept requests.".into()));
        }
        let id_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.patch(self.rest_url("doctor_profiles"))
                .query(&[("id", id_filter.as_str())])
                .header("Prefer", "return=minimal"),
            &valid_session,
        ).json(&json!({"is_accepting_requests": online}))
         .send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    async fn hydrate_doctor_patient_names(
        &self,
        session: &AuthSession,
        requests: &mut [DoctorRequest],
    ) -> Result<AuthSession, SupabaseError> {
        if self.key_broker_url.is_none() {
            return Ok(session.clone());
        }

        let mut current_session = session.clone();
        for request in requests.iter_mut() {
            if request.symptoms_summary.as_deref() == Some("[encrypted]") {
                let scope = json!({
                    "project": "doctor",
                    "auth_project": "doctor",
                    "resource_type": "consultation_symptoms",
                    "resource_id": request.id,
                    "patient_id": request.patient_id,
                    "consultation_id": request.id,
                    "purpose": "consultation",
                });
                let (unwrapped_session, mut envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await {
                    Ok(value) => value,
                    Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => {
                        request.symptoms_summary = None;
                        continue;
                    }
                    Err(error) => return Err(error),
                };
                if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                    return Err(SupabaseError::InvalidResponse);
                }
                let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                envelope.plaintext_key_b64.zeroize();
                let encrypted = EncryptedEnvelope {
                    version: envelope.envelope_version,
                    algorithm: envelope.algorithm,
                    nonce: envelope.nonce_b64,
                    ciphertext: ciphertext_b64.to_string(),
                };
                let aad = resource_aad("doctor", "consultation_symptoms", &request.id);
                let plaintext = Zeroizing::new(
                    decrypt_with_data_key(&data_key, &encrypted, &aad)
                        .map_err(|_| SupabaseError::Api("Consultation symptoms could not be authenticated or decrypted.".into()))?,
                );
                request.symptoms_summary = Some(
                    decode_consultation_symptoms_json(plaintext.as_slice())?
                );
                current_session = unwrapped_session;
            }

            if !matches!(request.status.as_str(), "accepted" | "in_progress" | "completed")
                || request.patient_id.trim().is_empty()
            {
                continue;
            }

            let scope = json!({
                "project": "patient",
                "auth_project": "doctor",
                "resource_type": "patient_profile",
                "resource_id": request.patient_id,
                "patient_id": request.patient_id,
                "consultation_id": request.id,
                "purpose": "consultation",
            });
            let (unwrapped_session, mut envelope) = match self.call_key_broker::<BrokerUnwrappedDataKey>(
                &current_session,
                "/v1/data-keys/unwrap",
                scope,
            ).await {
                Ok(value) => value,
                // Existing legacy accounts may not have migrated their profile yet.
                Err(SupabaseError::Api(message)) if message.contains("Encrypted key envelope was not found") => continue,
                Err(SupabaseError::InvalidConfiguration(_)) => return Ok(current_session),
                Err(error) => return Err(error),
            };
            if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                return Err(SupabaseError::InvalidResponse);
            }
            let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
            let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
            envelope.plaintext_key_b64.zeroize();
            let encrypted = EncryptedEnvelope {
                version: envelope.envelope_version,
                algorithm: envelope.algorithm,
                nonce: envelope.nonce_b64,
                ciphertext: ciphertext_b64.to_string(),
            };
            let aad = resource_aad("patient", "patient_profile", &request.patient_id);
            let plaintext = Zeroizing::new(
                decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("The Patient profile could not be authenticated or decrypted.".into()))?,
            );
            let profile: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
            if let Some(name) = profile.get("full_name").and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty() && name.chars().count() <= 120)
            {
                request.patient_display_name = Some(name.to_string());
            }
            current_session = unwrapped_session;
        }
        Ok(current_session)
    }

    pub async fn list_doctor_requests(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<DoctorRequest>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("consultation_requests"))
                .query(&[
                    ("select", DOCTOR_REQUEST_SELECT),
                    ("doctor_id", doctor_filter.as_str()),
                    ("order", "created_at.desc"),
                    ("limit", "50"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let mut requests: Vec<DoctorRequest> = Self::read_json(response).await?;
        let updated_session = self.hydrate_doctor_patient_names(&valid_session, &mut requests).await?;
        Ok((updated_session, requests))
    }

    pub async fn accept_and_start_doctor_request(
        &self,
        session: &AuthSession,
        request_id: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let accepted_session = self.update_doctor_request_status(session, request_id, "accepted").await?;
        let started_session = self.update_doctor_request_status(&accepted_session, request_id, "in_progress").await?;
        let _ = self.notify_consultation_status_push(&started_session, request_id).await;
        Ok(started_session)
    }

    pub async fn update_doctor_request_status(
        &self,
        session: &AuthSession,
        request_id: &str,
        status: &str,
    ) -> Result<AuthSession, SupabaseError> {
        if !matches!(status, "accepted" | "declined" | "in_progress" | "completed") {
            return Err(SupabaseError::Api("Invalid consultation status.".into()));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        if matches!(status, "accepted" | "declined") {
            let response = self.authenticated_headers(
                self.http.post(self.rest_url("rpc/respond_to_doctor_offer")),
                &valid_session,
            ).json(&json!({
                "p_request_id": request_id,
                "p_decision": status,
            })).send().await.map_err(|_| SupabaseError::Network)?;
            let _: Value = Self::read_json(response).await?;
        } else {
            let id_filter = format!("eq.{request_id}");
            let patch = json!({"status": status});
            let response = self.authenticated_headers(
                self.http.patch(self.rest_url("consultation_requests"))
                    .query(&[("id", id_filter.as_str())])
                    .header("Prefer", "return=minimal"),
                &valid_session,
            ).json(&patch).send().await.map_err(|_| SupabaseError::Network)?;
            Self::expect_success(response).await?;
            if status == "completed" {
                let _ = self.notify_consultation_status_push(&valid_session, request_id).await;
                let tx_url = format!("{}/functions/v1/consultation-transcript", self.base_url.trim_end_matches('/'));
                let _ = self
                    .authenticated_headers(self.http.post(tx_url), &valid_session)
                    .json(&json!({
                        "action": "summarize",
                        "consultation_id": request_id,
                    }))
                    .send()
                    .await;
            }
        }
        Ok(valid_session)
    }

    /// Registers an Android FCM token for instant notifications in either app.
    pub async fn register_push_token(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        fcm_token: &str,
        device_label: Option<&str>,
    ) -> Result<AuthSession, SupabaseError> {
        let trimmed_token = fcm_token.trim();
        if trimmed_token.is_empty() {
            return Ok(session.clone());
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = doctor_project_url.trim().trim_end_matches('/');
        if base.is_empty() || doctor_publishable_key.trim().is_empty() {
            return Ok(valid_session);
        }
        let url = format!("{base}/functions/v1/push-tokens");
        let response = self
            .http
            .post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "action": "register",
                "fcm_token": trimmed_token,
                "platform": "android",
                "device_label": device_label,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    /// Unregisters the user's FCM token(s) on sign-out.
    pub async fn unregister_push_token(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        fcm_token: Option<&str>,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = doctor_project_url.trim().trim_end_matches('/');
        if base.is_empty() || doctor_publishable_key.trim().is_empty() {
            return Ok(valid_session);
        }
        let url = format!("{base}/functions/v1/push-tokens");
        let response = self
            .http
            .post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "action": "unregister",
                "fcm_token": fcm_token.unwrap_or(""),
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    /// Triggers a server-verified consultation status notification to the patient from the assigned doctor's project.
    pub async fn notify_consultation_status_push(
        &self,
        session: &AuthSession,
        consultation_id: &str,
    ) -> Result<(), SupabaseError> {
        let url = format!("{}/functions/v1/push-tokens", self.base_url.trim_end_matches('/'));
        let response = self
            .authenticated_headers(self.http.post(url), session)
            .json(&json!({
                "action": "consultation_status",
                "consultation_id": consultation_id,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(())
    }

    pub async fn list_doctor_ledger(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<DoctorLedgerEntry>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("doctor_ledger_entries"))
                .query(&[
                    ("select", "id,entry_type,amount_paise,currency,description,created_at"),
                    ("doctor_id", doctor_filter.as_str()),
                    ("order", "created_at.desc"),
                    ("limit", "100"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let entries: Vec<DoctorLedgerEntry> = Self::read_json(response).await?;
        Ok((valid_session, entries))
    }



    pub async fn resume_consultation_matching(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        consultation_id: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let base = reqwest::Url::parse(doctor_project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the doctor project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || doctor_publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the doctor project URL or publishable key is invalid".into()));
        }
        let url = format!("{}/functions/v1/request-consultation", doctor_project_url.trim().trim_end_matches('/'));
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({ "action": "resume", "request_id": consultation_id }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    pub async fn request_doctor_withdrawal(
        &self,
        session: &AuthSession,
        amount_paise: i32,
        method: &str,
        upi_id: Option<&str>,
        bank_details: Option<&DoctorBankPayoutDetails>,
    ) -> Result<(AuthSession, DoctorWithdrawalRequest), SupabaseError> {
        if amount_paise < 10_000 {
            return Err(SupabaseError::Api("Minimum withdrawal is ₹100.".into()));
        }
        if !matches!(method, "online_upi" | "offline_manual") {
            return Err(SupabaseError::Api("Choose online UPI or offline bank transfer.".into()));
        }
        if method == "online_upi" {
            if upi_id.is_none_or(|v| !v.contains('@') || v.len() > 128) {
                return Err(SupabaseError::Api("Enter a valid UPI ID.".into()));
            }
            if bank_details.is_some() {
                return Err(SupabaseError::Api("Bank details are not used for UPI payout.".into()));
            }
        }
        if method == "offline_manual" {
            if upi_id.is_some() {
                return Err(SupabaseError::Api("UPI ID is not used for offline bank transfer.".into()));
            }
            let Some(details) = bank_details else {
                return Err(SupabaseError::Api("Enter your bank beneficiary details.".into()));
            };
            let account = details.account_number.trim();
            let ifsc = details.ifsc_code.trim().to_ascii_uppercase();
            if !(2..=120).contains(&details.beneficiary_name.trim().chars().count())
                || !(2..=120).contains(&details.bank_name.trim().chars().count())
                || !(9..=18).contains(&account.len())
                || !account.chars().all(|c| c.is_ascii_digit())
                || ifsc.len() != 11
                || !ifsc.chars().enumerate().all(|(i,c)| {
                    if i < 4 { c.is_ascii_alphabetic() }
                    else if i == 4 { c == '0' }
                    else { c.is_ascii_alphanumeric() }
                }) {
                return Err(SupabaseError::Api("Enter a valid account holder, bank name, account number and IFSC code.".into()));
            }
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("rpc/request_doctor_withdrawal")),
            &valid_session,
        ).json(&json!({
            "p_amount_paise": amount_paise,
            "p_method": method,
            "p_upi_id": upi_id,
            "p_bank_beneficiary_name": bank_details.map(|v| v.beneficiary_name.trim()),
            "p_bank_name": bank_details.map(|v| v.bank_name.trim()),
            "p_bank_account_number": bank_details.map(|v| v.account_number.trim()),
            "p_bank_ifsc_code": bank_details.map(|v| v.ifsc_code.trim().to_ascii_uppercase()),
        })).send().await.map_err(|_| SupabaseError::Network)?;
        let value: Value = Self::read_json(response).await?;
        let row = if value.is_array() { value.get(0).cloned().ok_or(SupabaseError::InvalidResponse)? } else { value };
        let request: DoctorWithdrawalRequest = serde_json::from_value(row).map_err(|_| SupabaseError::InvalidResponse)?;
        Ok((valid_session, request))
    }

    pub async fn set_patient_language(
        &self,
        session: &AuthSession,
        language: &str,
    ) -> Result<AuthSession, SupabaseError> {
        if !matches!(language, "en" | "hi" | "bn") {
            return Err(SupabaseError::Api("Choose English, Hindi or Bengali.".into()));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let id_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.patch(self.rest_url("patient_profiles"))
                .query(&[("id", id_filter.as_str())])
                .header("Prefer", "return=minimal"),
            &valid_session,
        ).json(&json!({ "preferred_language": language }))
            .send().await.map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    /// Searches verified doctors via `search_verified_doctors` RPC with automatic fallback
    /// to `verified_doctor_directory` view if the new RPC hasn't been applied yet.
    pub async fn search_verified_doctors(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<VerifiedDoctor>, SupabaseError> {
        let trimmed = query.trim();
        let rpc_res = self
            .public_headers(self.http.post(self.rpc_url("search_verified_doctors")))
            .json(&json!({
                "p_query": if trimmed.is_empty() { Value::Null } else { json!(trimmed) },
                "p_limit": limit.min(50) as i32,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;

        if rpc_res.status().is_success() {
            return Self::read_json(rpc_res).await;
        }

        let all = self.list_verified_doctors().await?;
        if trimmed.is_empty() {
            return Ok(all.into_iter().take(limit).collect());
        }
        let needle = trimmed.to_ascii_lowercase();
        Ok(all
            .into_iter()
            .filter(|doc| {
                doc.full_name.to_ascii_lowercase().contains(&needle)
                    || doc.specialty.to_ascii_lowercase().contains(&needle)
                    || doc.bio.as_deref().unwrap_or("").to_ascii_lowercase().contains(&needle)
                    || doc.locality.as_deref().unwrap_or("").to_ascii_lowercase().contains(&needle)
                    || doc.city.as_deref().unwrap_or("").to_ascii_lowercase().contains(&needle)
            })
            .take(limit)
            .collect())
    }

    /// Queries the doctor's own consultations via `search_doctor_cases` RPC with local fallback.
    pub async fn search_doctor_cases(
        &self,
        session: &AuthSession,
        query: &str,
        limit: usize,
    ) -> Result<(AuthSession, Vec<DoctorRequest>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let trimmed = query.trim();
        let rpc_res = self
            .authenticated_headers(self.http.post(self.rpc_url("search_doctor_cases")), &valid_session)
            .json(&json!({
                "p_query": if trimmed.is_empty() { Value::Null } else { json!(trimmed) },
                "p_limit": limit.min(50) as i32,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;

        if rpc_res.status().is_success() {
            let mut rows: Vec<DoctorRequest> = Self::read_json(rpc_res).await?;
            let updated_session = self.hydrate_doctor_patient_names(&valid_session, &mut rows).await?;
            return Ok((updated_session, rows));
        }
        self.list_doctor_requests(&valid_session).await
    }

    /// Loads CareCore AI history from `carecore_ai_logs` on Patient Supabase.
    pub async fn list_carecore_ai_logs(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<CareCoreAiLog>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let patient_filter = format!("eq.{}", valid_session.user.id);
        let response = self
            .authenticated_headers(
                self.http.get(self.rest_url("carecore_ai_logs")).query(&[
                    ("select", "id,patient_id,user_prompt,ai_response,detected_specialty,urgency_level,model_name,created_at"),
                    ("patient_id", patient_filter.as_str()),
                    ("order", "created_at.desc"),
                    ("limit", "40"),
                ]),
                &valid_session,
            )
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok((valid_session, Vec::new()));
        }
        let mut rows: Vec<CareCoreAiLog> = Self::read_json(response).await?;
        let mut current_session = valid_session;
        for row in rows.iter_mut() {
            if row.user_prompt == "[encrypted]" && row.ai_response == "[encrypted]" {
                if self.key_broker_url.is_none() {
                    return Err(SupabaseError::InvalidConfiguration(
                        "Secure CareCore history is not configured on this build.".into(),
                    ));
                }
                let scope = json!({
                    "project": "patient",
                    "auth_project": "patient",
                    "resource_type": "carecore_ai_log",
                    "resource_id": row.id,
                    "patient_id": current_session.user.id,
                    "purpose": "ai_clinical_processing",
                });
                let (unwrapped_session, mut envelope) = self.call_key_broker::<BrokerUnwrappedDataKey>(
                    &current_session,
                    "/v1/data-keys/unwrap",
                    scope,
                ).await?;
                if envelope.algorithm != "AES-256-GCM" || envelope.envelope_version != 1 {
                    return Err(SupabaseError::InvalidResponse);
                }
                let ciphertext_b64 = envelope.ciphertext_b64.as_deref().ok_or(SupabaseError::InvalidResponse)?;
                let data_key = Self::decode_data_key(&envelope.plaintext_key_b64)?;
                envelope.plaintext_key_b64.zeroize();
                let encrypted = EncryptedEnvelope {
                    version: envelope.envelope_version,
                    algorithm: envelope.algorithm,
                    nonce: envelope.nonce_b64,
                    ciphertext: ciphertext_b64.to_string(),
                };
                let aad = resource_aad("patient", "carecore_ai_log", &row.id);
                let plaintext = decrypt_with_data_key(&data_key, &encrypted, &aad)
                    .map_err(|_| SupabaseError::Api("CareCore history could not be authenticated or decrypted on this device.".into()))?;
                let clear: Value = serde_json::from_slice(&plaintext).map_err(|_| SupabaseError::InvalidResponse)?;
                row.user_prompt = clear.get("user_prompt").and_then(Value::as_str).unwrap_or_default().to_string();
                row.ai_response = clear.get("ai_response").and_then(Value::as_str).unwrap_or_default().to_string();
                if row.user_prompt.is_empty() || row.ai_response.is_empty() {
                    return Err(SupabaseError::InvalidResponse);
                }
                current_session = unwrapped_session;
            }
        }
        rows.retain(|row| !row.user_prompt.is_empty() && !row.ai_response.is_empty());
        Ok((current_session, rows))
    }

    /// Evaluates prompt via Doctor Supabase `carecore-ai` Gemini endpoint (using GEMINI_API_KEY)
    /// with CareCore clinical triage fallback, and logs every prompt + response into `carecore_ai_logs`.
    pub async fn ask_carecore_ai(
        &self,
        session: &AuthSession,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        user_prompt: &str,
        language: &str,
        history: &[CareCoreAiLog],
    ) -> Result<(AuthSession, CareCoreAiLog, bool), SupabaseError> {
        let cleaned = user_prompt.trim();
        if cleaned.is_empty() || cleaned.chars().count() > 2000 {
            return Err(SupabaseError::Api("Enter a health question up to 2000 characters.".into()));
        }
        let valid_session = self.refresh_if_expiring(session).await?;

        let (_, specialty, _) = build_carecore_ai_triage(cleaned);

        let ai_url = Self::doctor_function_url(doctor_project_url, doctor_publishable_key, "carecore-ai")
            .ok()
            .or_else(|| option_env!("MEDLIVE_CARECORE_AI_URL").filter(|v| !v.trim().is_empty()).map(str::to_string));

        let ai_endpoint = ai_url.ok_or_else(|| {
            SupabaseError::InvalidConfiguration(
                "CareCore AI endpoint is not configured in this build.".into(),
            )
        })?;
        let recent: Vec<Value> = history
            .iter()
            .take(4)
            .map(|h| json!({ "user_prompt": h.user_prompt, "ai_response": h.ai_response }))
            .collect();
        let ext_res = self
            .http
            .post(&ai_endpoint)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "prompt": cleaned,
                "language": language,
                "specialty_hint": specialty,
                "history": recent,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;

        let ext_status = ext_res.status();
        let ext_json: Value = ext_res.json().await.map_err(|_| SupabaseError::InvalidResponse)?;
        if !ext_status.is_success() || ext_json.get("configured").and_then(Value::as_bool) == Some(false) {
            let msg = ext_json
                .get("error")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .unwrap_or("CareCore AI Gemini service is unavailable. Check GEMINI_API_KEY and redeploy carecore-ai.");
            return Err(SupabaseError::Api(msg.to_string()));
        }

        // CareCore writes its own Patient log after verifying the Patient JWT.
        // The mobile client must never create authoritative AI usage history.
        let row = ext_json
            .get("log")
            .cloned()
            .ok_or_else(|| SupabaseError::Api("CareCore response was not saved to your history.".into()))?;
        let saved: CareCoreAiLog = serde_json::from_value(row).map_err(|_| SupabaseError::InvalidResponse)?;
        if saved.patient_id != valid_session.user.id
            || saved.id.starts_with("local-")
            || saved.ai_response.trim().is_empty()
        {
            return Err(SupabaseError::Api("CareCore history ownership could not be verified.".into()));
        }
        Ok((valid_session, saved, true))
    }

    pub async fn list_community_qa(&self, limit: usize) -> Result<Vec<CommunityQaQuestion>, SupabaseError> {
        let lim = limit.clamp(1, 50).to_string();
        let response = self
            .public_headers(
                self.http.get(self.rest_url("community_qa_questions")).query(&[
                    ("select", "id,patient_id,author_label,specialty,question,status,views_count,helpful_count,created_at,answers:community_qa_answers(id,question_id,doctor_id,doctor_name,doctor_specialty,answer,created_at)"),
                    ("order", "created_at.desc"),
                    ("limit", lim.as_str()),
                ]),
            )
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        Self::read_json(response).await
    }

    pub async fn submit_community_question(
        &self,
        session: Option<&AuthSession>,
        doctor_project_url: &str,
        doctor_publishable_key: &str,
        author_label: &str,
        specialty: &str,
        question: &str,
    ) -> Result<CommunityQaQuestion, SupabaseError> {
        let clean_q = question.trim();
        if clean_q.chars().count() < 10 || clean_q.chars().count() > 600 {
            return Err(SupabaseError::Api("Question must be between 10 and 600 characters.".into()));
        }
        let valid_session = self.refresh_if_expiring(
            session.ok_or_else(|| SupabaseError::Api("Sign in to submit a community question.".into()))?,
        ).await?;
        let base = reqwest::Url::parse(doctor_project_url.trim())
            .map_err(|_| SupabaseError::InvalidConfiguration("the doctor project URL is invalid".into()))?;
        if base.scheme() != "https" || base.host_str().is_none() || doctor_publishable_key.trim().is_empty() {
            return Err(SupabaseError::InvalidConfiguration("the doctor project URL or publishable key is invalid".into()));
        }
        let url = format!("{}/functions/v1/community-qa", doctor_project_url.trim().trim_end_matches('/'));
        let response = self.http.post(url)
            .header("apikey", doctor_publishable_key.trim())
            .bearer_auth(&valid_session.access_token)
            .json(&json!({
                "author_label": author_label.trim(),
                "specialty": specialty.trim(),
                "question": clean_q,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let value: Value = Self::read_json(response).await?;
        let row = value.get("question").cloned().ok_or(SupabaseError::InvalidResponse)?;
        serde_json::from_value(row).map_err(|_| SupabaseError::InvalidResponse)
    }

    pub async fn answer_community_question(
        &self,
        session: &AuthSession,
        question_id: &str,
        answer: &str,
    ) -> Result<(AuthSession, CommunityQaAnswer), SupabaseError> {
        let clean_a = answer.trim();
        if clean_a.chars().count() < 10 || clean_a.chars().count() > 2500 {
            return Err(SupabaseError::Api("Answer must be between 10 and 2500 characters.".into()));
        }
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self
            .authenticated_headers(
                self.http.post(self.rpc_url("answer_community_question")),
                &valid_session,
            )
            .json(&json!({
                "p_question_id": question_id,
                "p_answer": clean_a,
            }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        let value: Value = Self::read_json(response).await?;
        let row = if value.is_array() { value.get(0).cloned().ok_or(SupabaseError::InvalidResponse)? } else { value };
        let parsed: CommunityQaAnswer = serde_json::from_value(row).map_err(|_| SupabaseError::InvalidResponse)?;
        let notify_url = format!("{}/functions/v1/push-tokens", self.base_url.trim_end_matches('/'));
        let _ = self
            .authenticated_headers(self.http.post(notify_url), &valid_session)
            .json(&json!({
                "action": "community_qa_reply",
                "question_id": question_id,
            }))
            .send()
            .await;
        Ok((valid_session, parsed))
    }

    pub async fn increment_community_qa_view(
        &self,
        session: &AuthSession,
        question_id: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self
            .authenticated_headers(
                self.http.post(self.rpc_url("increment_community_qa_view")),
                &valid_session,
            )
            .json(&json!({ "p_question_id": question_id }))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    /// Invokes the `delete_my_account()` PostgreSQL RPC on the authenticated Supabase project
    /// (Patient or Doctor) to delete the caller's profile rows and `auth.users` account.
    async fn delete_current_account_via_rpc(
        &self,
        session: &AuthSession,
    ) -> Result<(), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self
            .authenticated_headers(
                self.http.post(self.rpc_url("delete_my_account")),
                &valid_session,
            )
            .json(&json!({}))
            .send()
            .await
            .map_err(|_| SupabaseError::Network)?;
        Self::expect_success(response).await?;
        Ok(())
    }

    pub async fn delete_patient_account(&self, session: &AuthSession) -> Result<(), SupabaseError> {
        self.delete_current_account_via_rpc(session).await
    }

    pub async fn delete_doctor_account(&self, session: &AuthSession) -> Result<(), SupabaseError> {
        self.delete_current_account_via_rpc(session).await
    }

    pub async fn list_doctor_withdrawals(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, Vec<DoctorWithdrawalRequest>), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let doctor_filter = format!("eq.{}", valid_session.user.id);
        let response = self.authenticated_headers(
            self.http.get(self.rest_url("doctor_withdrawal_requests"))
                .query(&[
                    ("select", "id,doctor_id,amount_paise,method,upi_id,status,requested_at,reviewed_at,processed_at,admin_note,transfer_reference"),
                    ("doctor_id", doctor_filter.as_str()),
                    ("order", "requested_at.desc"),
                    ("limit", "50"),
                ]),
            &valid_session,
        ).send().await.map_err(|_| SupabaseError::Network)?;
        let rows: Vec<DoctorWithdrawalRequest> = Self::read_json(response).await?;
        Ok((valid_session, rows))
    }

    pub async fn get_doctor_wallet_summary(
        &self,
        session: &AuthSession,
    ) -> Result<(AuthSession, DoctorWalletSummary), SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let response = self.authenticated_headers(
            self.http.post(self.rest_url("rpc/get_doctor_wallet_summary_v2")),
            &valid_session,
        ).json(&json!({})).send().await.map_err(|_| SupabaseError::Network)?;
        let mut rows: Vec<DoctorWalletSummary> = Self::read_json(response).await?;
        let summary = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
        Ok((valid_session, summary))
    }

    pub async fn record_doctor_initial_consents(
        &self,
        session: &AuthSession,
        terms_version: &str,
        privacy_version: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let events = [
            DoctorConsentInsert {
                doctor_id: &valid_session.user.id,
                consent_type: "terms",
                policy_version: terms_version,
            },
            DoctorConsentInsert {
                doctor_id: &valid_session.user.id,
                consent_type: "privacy",
                policy_version: privacy_version,
            },
        ];

        let response = self.authenticated_headers(
            self.http.post(self.rest_url("doctor_consent_events"))
                .query(&[("on_conflict", "doctor_id,consent_type,policy_version")])
                .header("Prefer", "resolution=ignore-duplicates,return=minimal"),
            &valid_session,
        )
        .json(&events)
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        Self::expect_success(response).await?;
        Ok(valid_session)
    }

    pub async fn record_initial_consents(
        &self,
        session: &AuthSession,
        terms_version: &str,
        privacy_version: &str,
    ) -> Result<AuthSession, SupabaseError> {
        let valid_session = self.refresh_if_expiring(session).await?;
        let events = [
            ConsentInsert {
                patient_id: &valid_session.user.id,
                consent_type: "terms",
                policy_version: terms_version,
            },
            ConsentInsert {
                patient_id: &valid_session.user.id,
                consent_type: "privacy",
                policy_version: privacy_version,
            },
        ];

        let response = self.authenticated_headers(
            self.http.post(self.rest_url("patient_consent_events"))
                .query(&[("on_conflict", "patient_id,consent_type,policy_version")])
                .header("Prefer", "resolution=ignore-duplicates,return=minimal"),
            &valid_session,
        )
        .json(&events)
        .send()
        .await
        .map_err(|_| SupabaseError::Network)?;

        Self::expect_success(response).await?;
        Ok(valid_session)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consultation_request_envelope_handles_legacy_and_instant_call_payloads() {
        let legacy = r#"{"request":{"request_id":"req-1","assigned_doctor_id":null,"request_status":"payment_pending","payment_status":"pending"}}"#;
        let parsed_legacy: ConsultationRequestEnvelope = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed_legacy.request.request_id, "req-1");
        assert_eq!(parsed_legacy.request.matched_doctor, None);
        assert_eq!(parsed_legacy.request.online_doctor_found, None);

        let instant = r#"{
            "request": {
                "request_id": "req-2",
                "assigned_doctor_id": "doc-1",
                "request_status": "offered",
                "payment_status": "deferred",
                "offer_expires_at": "2026-11-30T10:00:25Z",
                "online_doctor_found": true,
                "reused_active": false,
                "matched_doctor": {
                    "id": "doc-1",
                    "full_name": "Dr. Test",
                    "specialty": "General Physician",
                    "locality": "Newtown",
                    "city": "Kolkata",
                    "distance_km": 2.77,
                    "years_experience": 12
                }
            }
        }"#;
        let parsed_instant: ConsultationRequestEnvelope = serde_json::from_str(instant).unwrap();
        assert_eq!(parsed_instant.request.assigned_doctor_id.as_deref(), Some("doc-1"));
        assert_eq!(parsed_instant.request.online_doctor_found, Some(true));
        let doctor = parsed_instant.request.matched_doctor.unwrap();
        assert_eq!(doctor.full_name, "Dr. Test");
        assert_eq!(doctor.distance_km, Some(2.77));
    }

    #[test]
    fn consultation_call_status_deserializes_with_optional_audio_session() {
        let raw = r#"{
            "request": {
                "id": "req-3",
                "specialty": "Cardiology",
                "request_type": "standard",
                "status": "in_progress",
                "payment_status": "deferred",
                "symptoms_summary": null,
                "patient_price_paise": 20000,
                "doctor_entitlement_paise": 19000,
                "platform_fee_paise": 1000,
                "offer_attempt_count": 1,
                "offer_expires_at": null,
                "created_at": "2026-11-30T10:00:00Z",
                "accepted_at": "2026-11-30T10:00:05Z",
                "completed_at": null
            },
            "matched_doctor": {
                "id": "doc-2",
                "full_name": "Dr. Heart",
                "specialty": "Cardiology"
            },
            "active_call": {
                "id": "call-1",
                "consultation_id": "req-3",
                "doctor_id": "doc-2",
                "patient_id": "pat-1",
                "status": "ringing",
                "room_id": "room-1",
                "initiated_by": "doc-2",
                "started_at": null,
                "ended_at": null,
                "duration_seconds": null,
                "patient_joined_at": null,
                "doctor_joined_at": "2026-11-30T10:00:06Z"
            }
        }"#;
        let status: ConsultationCallStatus = serde_json::from_str(raw).unwrap();
        assert_eq!(status.request.status, "in_progress");
        assert_eq!(status.request.offer_attempt_count, Some(1));
        assert_eq!(status.matched_doctor.unwrap().full_name, "Dr. Heart");
        assert_eq!(status.active_call.unwrap().room_id.as_deref(), Some("room-1"));
    }

    #[test]
    fn rpc_url_and_permission_403_error_are_accurate() {
        let client = SupabaseClient::new("https://example.supabase.co", "sb_publishable_test").unwrap();
        assert_eq!(client.rpc_url("delete_my_account"), "https://example.supabase.co/rest/v1/rpc/delete_my_account");
        let err = SupabaseClient::api_error(
            StatusCode::FORBIDDEN,
            &serde_json::json!({ "message": "permission denied for table doctor_profiles" }),
        );
        assert!(err.to_string().contains("latest Supabase SQL migration"));
    }

    #[test]
    fn patient_wallet_summary_deserializes_with_transactions() {
        let raw = r#"{
            "balance_paise": 30000,
            "currency": "INR",
            "consultation_fee_paise": 20000,
            "transactions": [
                {
                    "id": "tx-2",
                    "entry_type": "consultation_debit",
                    "amount_paise": -20000,
                    "balance_after_paise": 30000,
                    "currency": "INR",
                    "consultation_id": "req-3",
                    "description": "Instant doctor consultation call",
                    "created_at": "2026-12-01T12:00:00Z"
                },
                {
                    "id": "tx-1",
                    "entry_type": "topup",
                    "amount_paise": 50000,
                    "balance_after_paise": 50000,
                    "currency": "INR",
                    "description": "Added money to MedLive Wallet",
                    "created_at": "2026-12-01T11:55:00Z"
                }
            ]
        }"#;
        let summary: PatientWalletSummary = serde_json::from_str(raw).unwrap();
        assert_eq!(summary.balance_paise, 30_000);
        assert_eq!(summary.consultation_fee_paise, 20_000);
        assert_eq!(summary.transactions.len(), 2);
        assert_eq!(summary.transactions[0].amount_paise, -20_000);
    }

    #[test]
    fn carecore_ai_triage_routes_specialties_and_urgencies() {
        let (reply, spec, urg) = build_carecore_ai_triage("severe chest pain and shortness of breath");
        assert_eq!(urg, "urgent");
        assert_eq!(spec, "Cardiology");
        assert!(reply.contains("112"));

        let (_reply2, spec2, urg2) = build_carecore_ai_triage("itchy skin rash for 3 days");
        assert_eq!(spec2, "Dermatology");
        assert_eq!(urg2, "routine");
    }

    #[test]
    fn compute_walk_coins_awards_20_per_1000_steps() {
        assert_eq!(compute_walk_coins(0), 0);
        assert_eq!(compute_walk_coins(999), 19);
        assert_eq!(compute_walk_coins(1000), 20);
        assert_eq!(compute_walk_coins(5000), 100);
        assert_eq!(compute_walk_coins(50_000), 1000);
        assert_eq!(compute_walk_coins(100_000), 1000);
        assert_eq!(compute_walk_coins(-100), 0);
    }

    #[test]
    fn walk_summary_deserializes_with_logs_and_withdrawals() {
        let raw = r#"{
            "coin_balance": 240,
            "lifetime_coins_earned": 440,
            "lifetime_steps": 22000,
            "daily_step_goal": 6000,
            "coins_per_1000_steps": 20,
            "paise_per_coin": 10,
            "daily_logs": [
                {
                    "activity_date": "2026-12-02",
                    "steps": 4500,
                    "coins_awarded": 90,
                    "distance_meters": 3420,
                    "calories": 180,
                    "source": "device_sensor"
                }
            ],
            "transactions": [],
            "withdrawals": [
                {
                    "id": "w1",
                    "coins_spent": 200,
                    "amount_paise": 2000,
                    "channel": "medlive_wallet",
                    "destination_label": "MedLive Wallet (Instant)",
                    "status": "completed"
                }
            ]
        }"#;
        let summary: WalkSummary = serde_json::from_str(raw).unwrap();
        assert_eq!(summary.coin_balance, 240);
        assert_eq!(summary.daily_logs.len(), 1);
        assert_eq!(summary.daily_logs[0].coins_awarded, 90);
        assert_eq!(summary.withdrawals[0].amount_paise, 2000);
    }

    #[test]
    fn patient_consultation_detail_deserializes_with_doctor_note_rx_and_chat() {
        let raw = r#"{
            "consultation": {
                "id": "c1",
                "doctor_id": "d1",
                "specialty": "General Medicine",
                "request_type": "standard",
                "status": "completed",
                "payment_status": "paid",
                "symptoms_summary": "Fever for 2 days",
                "patient_price_paise": 20000,
                "doctor_entitlement_paise": 19000,
                "platform_fee_paise": 1000,
                "created_at": "2026-12-01T10:00:00Z",
                "accepted_at": "2026-12-01T10:01:00Z",
                "completed_at": "2026-12-01T10:15:00Z"
            },
            "doctor": {
                "id": "d1",
                "full_name": "Dr. Ananya Sen",
                "years_experience": 8,
                "registration_number": "WBMC-44210",
                "registration_council": "West Bengal Medical Council"
            },
            "clinical_note": {
                "id": "n1",
                "subjective": "Low grade fever and body ache",
                "objective": "Afebrile on check, hydrated",
                "assessment": "Viral upper respiratory tract illness",
                "plan": "Rest, fluids and paracetamol SOS"
            },
            "prescriptions": [],
            "messages": []
        }"#;
        let detail: PatientConsultationDetail = serde_json::from_str(raw).unwrap();
        assert_eq!(detail.consultation.status, "completed");
        assert_eq!(detail.doctor.as_ref().unwrap().full_name, "Dr. Ananya Sen");
        assert_eq!(
            detail.clinical_note.as_ref().unwrap().assessment.as_deref(),
            Some("Viral upper respiratory tract illness")
        );
    }
}



#[cfg(test)]
mod live_banner_config_tests {
    use super::LiveBannerConfig;
    use serde_json::json;

    #[test]
    fn malformed_optional_banner_titles_do_not_discard_remote_config() {
        for value in [json!({}), json!({"title": null}), json!({"title": 42}), json!({"title": {}})] {
            let banner: LiveBannerConfig = serde_json::from_value(value)
                .expect("malformed optional title should not break banner parsing");
            assert!(banner.title.is_empty());
        }
        let banner: LiveBannerConfig = serde_json::from_value(json!({"title": "Emergency"}))
            .expect("string title should be preserved");
        assert_eq!(banner.title, "Emergency");
    }
}

#[cfg(test)]
mod patient_prescription_compat_tests {
    use super::PatientPrescription;
    use serde_json::json;

    #[test]
    fn patient_prescription_reads_legacy_storage_path_as_pdf_availability() {
        let prescription: PatientPrescription = serde_json::from_value(json!({
            "id": "rx-legacy",
            "consultation_id": "consultation-1",
            "diagnosis": null,
            "medicines": [],
            "instructions": null,
            "follow_up_on": null,
            "status": "signed",
            "signed_at": null,
            "created_at": null,
            "pdf_storage_path": "prescriptions/patient/rx-legacy.pdf"
        })).expect("legacy prescription payload should deserialize");
        assert!(prescription.has_pdf);
    }

    #[test]
    fn patient_prescription_reads_new_boolean_and_missing_pdf_as_expected() {
        let with_pdf: PatientPrescription = serde_json::from_value(json!({
            "id": "rx-current",
            "consultation_id": "consultation-1",
            "diagnosis": null,
            "medicines": [],
            "instructions": null,
            "follow_up_on": null,
            "status": "signed",
            "signed_at": null,
            "created_at": null,
            "has_pdf": true
        })).expect("current prescription payload should deserialize");
        assert!(with_pdf.has_pdf);

        let without_pdf: PatientPrescription = serde_json::from_value(json!({
            "id": "rx-none",
            "consultation_id": "consultation-1",
            "diagnosis": null,
            "medicines": [],
            "instructions": null,
            "follow_up_on": null,
            "status": "signed",
            "signed_at": null,
            "created_at": null
        })).expect("payload without a PDF should deserialize");
        assert!(!without_pdf.has_pdf);
    }
}
#[cfg(test)]
mod patient_wallet_fee_fallback_tests {
    use super::PatientWalletSummary;

    #[test]
    fn older_missing_or_zero_fee_uses_standard_fee() {
        let missing: PatientWalletSummary = serde_json::from_str(r#"{"balance_paise": 25000, "currency": "INR"}"#).unwrap();
        assert_eq!(missing.consultation_fee_paise, 0);
        assert_eq!(missing.effective_consultation_fee_paise(), 20_000);

        let zero: PatientWalletSummary = serde_json::from_str(r#"{"balance_paise": 25000, "consultation_fee_paise": 0}"#).unwrap();
        assert_eq!(zero.effective_consultation_fee_paise(), 20_000);
    }

    #[test]
    fn configured_fee_is_preserved() {
        let configured: PatientWalletSummary = serde_json::from_str(r#"{"balance_paise": 25000, "consultation_fee_paise": 15000}"#).unwrap();
        assert_eq!(configured.effective_consultation_fee_paise(), 15_000);
    }
}

#[cfg(test)]
mod consultation_symptoms_json_tests {
    use super::{decode_consultation_symptoms_json, SupabaseError};

    #[test]
    fn decodes_the_json_symptoms_summary_contract() {
        let plaintext = serde_json::to_vec(&serde_json::json!({
            "symptoms_summary": "Fever for two days"
        }))
        .unwrap();

        assert_eq!(
            decode_consultation_symptoms_json(&plaintext).unwrap(),
            "Fever for two days"
        );
    }

    #[test]
    fn rejects_raw_text_and_invalid_json_payloads() {
        assert_eq!(
            decode_consultation_symptoms_json(b"Fever for two days"),
            Err(SupabaseError::InvalidResponse)
        );
        assert_eq!(
            decode_consultation_symptoms_json(b"{"),
            Err(SupabaseError::InvalidResponse)
        );
    }

    #[test]
    fn rejects_missing_or_non_string_symptoms_summary() {
        for plaintext in [
            br#"{}"#.as_slice(),
            br#"{"symptoms_summary": null}"#.as_slice(),
            br#"{"symptoms_summary": 42}"#.as_slice(),
        ] {
            assert_eq!(
                decode_consultation_symptoms_json(plaintext),
                Err(SupabaseError::InvalidResponse)
            );
        }
    }
}
