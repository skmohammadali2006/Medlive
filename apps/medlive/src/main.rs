use dioxus::prelude::*;

mod validation;
mod i18n;
use medlive_design_system::{tokens, ChatBubble, ContactPage, ContactRequestData, EmptyState, InformationPage, InlineAlert, BRAND_NAME};
use medlive_location::{Geolocation, PositionOptions, SecureSessionStore};
use medlive_supabase::{
    AuthSession, ConsultationRequestInput, PatientProfile, PatientProfileInput, SignUpOutcome,
    AudioCallSession, ConsultationMessage, PatientConsultation, PatientHealthRecord,
    PatientHealthRecordUpload, SupabaseClient, SupabaseError, VerifiedDoctor,
};
use crate::validation::{
    normalize_email, normalize_phone, validate_full_name, validate_locality, validate_password,
};

const TERMS_VERSION: &str = "medlive-terms-draft-v1";
const PRIVACY_VERSION: &str = "medlive-privacy-draft-v1";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Screen {
    Welcome,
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
    Doctors,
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
            (Some(url), Some(key)) => SupabaseClient::new(url, key),
            _ => Err(SupabaseError::ConfigurationMissing),
        }
    });
    let mut screen = use_signal(|| Screen::Welcome);
    let mut selected = use_signal(|| UserTab::Home);
    let mut language = use_signal(|| "en".to_string());
    let mut info_page = use_signal(|| None::<String>);
    let mut support_busy = use_signal(|| false);
    let mut support_error = use_signal(|| None::<String>);
    let mut support_notice = use_signal(|| None::<String>);
    let mut session = use_signal(|| None::<AuthSession>);
    let mut auth_restoring = use_signal(|| true);
    let mut session_restore_complete = use_signal(|| false);
    let mut profile = use_signal(|| None::<PatientProfile>);
    let doctor_api = use_signal(|| {
        match (
            option_env!("MEDLIVE_DOCTOR_SUPABASE_URL"),
            option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY"),
        ) {
            (Some(url), Some(key)) => SupabaseClient::new(url, key),
            _ => Err(SupabaseError::ConfigurationMissing),
        }
    });
    let mut doctors = use_signal(Vec::<VerifiedDoctor>::new);
    let mut geolocation = use_signal(Geolocation::new);
    let mut patient_location = use_signal(|| None::<(f64, f64, f64)>);
    let mut location_radius_km = use_signal(|| "30".to_string());
    let mut location_loading = use_signal(|| false);
    let mut location_notice = use_signal(|| None::<String>);
    let mut favorite_doctors = use_signal(Vec::<String>::new);
    let mut health_records = use_signal(Vec::<PatientHealthRecord>::new);
    let mut patient_prescriptions = use_signal(Vec::<medlive_supabase::PatientPrescription>::new);
    let mut upi_payment_intent = use_signal(|| None::<medlive_supabase::UpiPaymentIntent>);
    let mut upi_payment_utr = use_signal(String::new);
    let mut upi_payment_busy = use_signal(|| false);
    let mut upi_submission_busy = use_signal(|| false);
    let mut matching_resume_busy = use_signal(|| false);
    let mut consultation_request_busy = use_signal(|| false);
    let mut upi_payment_error = use_signal(|| None::<String>);
    let mut upi_payment_notice = use_signal(|| None::<String>);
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
    let mut selected_chat_id = use_signal(|| None::<String>);
    let mut chat_messages = use_signal(Vec::<ConsultationMessage>::new);
    let mut chat_input = use_signal(String::new);
    let mut chat_loading = use_signal(|| false);
    let mut chat_sending = use_signal(|| false);
    let mut chat_attachment_sending = use_signal(|| false);
    let mut consultation_loading = use_signal(|| false);
    let mut consultation_error = use_signal(|| None::<String>);
    let mut doctor_loading = use_signal(|| false);
    let mut doctor_error = use_signal(|| None::<String>);
    let mut doctor_search = use_signal(String::new);
    let mut request_notice = use_signal(|| None::<String>);
    let mut is_new_profile = use_signal(|| true);
    let mut is_loading = use_signal(|| false);
    let mut error = use_signal(|| None::<String>);
    let mut notice = use_signal(|| None::<String>);

    let mut full_name = use_signal(String::new);
    let mut phone = use_signal(String::new);
    let mut email = use_signal(String::new);
    let mut password = use_signal(String::new);
    let mut confirm_password = use_signal(String::new);
    let mut date_of_birth = use_signal(String::new);
    let mut locality = use_signal(String::new);
    let mut terms_accepted = use_signal(|| false);

    use_effect(move || {
        let client = api.read().as_ref().ok().cloned();
        let stored = {
            let mut store = SecureSessionStore::new();
            store.load().ok().flatten()
        };
        spawn(async move {
            if let (Some(client), Some(serialized)) = (client, stored) {
                if let Ok(saved_session) = serde_json::from_str::<AuthSession>(&serialized) {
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
                            session.set(Some(updated_session));
                            is_new_profile.set(true);
                            screen.set(Screen::CompleteProfile);
                        }
                        Err(_) => {
                            let mut invalid_store = SecureSessionStore::new();
                            let _ = invalid_store.clear();
                        }
                    }
                } else {
                    let mut invalid_store = SecureSessionStore::new();
                    let _ = invalid_store.clear();
                }
            }
            session_restore_complete.set(true);
            auth_restoring.set(false);
        });
    });

    use_effect(move || {
        if !session_restore_complete() { return; }
        let current = session();
        let mut store = SecureSessionStore::new();
        match current {
            Some(active) => {
                if let Ok(serialized) = serde_json::to_string(&active) {
                    let _ = store.save(&serialized);
                }
            }
            None => { let _ = store.clear(); }
        }
    });

    use_effect(move || {
        let client = doctor_api.read().as_ref().ok().cloned();
        let current_location = patient_location();
        let radius = location_radius_km().parse::<f64>().unwrap_or(30.0).clamp(1.0, 100.0);
        if let Some(client) = client {
            doctor_loading.set(true);
            spawn(async move {
                let result = if let Some((latitude, longitude, _accuracy)) = current_location {
                    client.list_verified_doctors_nearby(latitude, longitude, radius, None).await
                } else {
                    client.list_verified_doctors().await
                };
                match result {
                    Ok(rows) => { doctors.set(rows); doctor_error.set(None); }
                    Err(err) => doctor_error.set(Some(err.to_string())),
                }
                doctor_loading.set(false);
            });
        }
    });

    use_effect(move || {
        if let Some(active_session) = session() {
            let patient_client = api.read().as_ref().ok().cloned();
            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
            if let Some(client) = patient_client {
                consultation_loading.set(true);
                spawn(async move {
                    match client.list_patient_consultations(&active_session, &doctor_url, &doctor_key).await {
                        Ok((updated_session, rows)) => {
                            // Persist refreshed credentials only. Writing an identical
                            // session here would retrigger this effect and all other
                            // session-backed loaders in a continuous request loop.
                            if updated_session.access_token != active_session.access_token {
                                session.set(Some(updated_session));
                            }
                            consultations.set(rows);
                            consultation_error.set(None);
                        }
                        Err(err) => consultation_error.set(Some(err.to_string())),
                    }
                    consultation_loading.set(false);
                });
            } else {
                consultation_loading.set(false);
                consultation_error.set(Some("Consultation client is not configured.".to_string()));
            }
        } else {
            consultations.set(Vec::new());
            consultation_loading.set(false);
            consultation_error.set(None);
        }
    });

    use_effect(move || {
        if let Some(active_session) = session() {
            let patient_client = api.read().as_ref().ok().cloned();
            if let Some(client) = patient_client {
                spawn(async move {
                    match client.list_patient_favorite_doctors(&active_session).await {
                        Ok((updated_session, rows)) => {
                            if updated_session.access_token != active_session.access_token {
                                session.set(Some(updated_session));
                            }
                            favorite_doctors.set(rows.into_iter().map(|row| row.doctor_id).collect());
                        }
                        Err(err) => doctor_error.set(Some(err.to_string())),
                    }
                });
            }
        } else {
            favorite_doctors.set(Vec::new());
        }
    });

    use_effect(move || {
        if let Some(active_session) = session() {
            let patient_client = api.read().as_ref().ok().cloned();
            if let Some(client) = patient_client {
                spawn(async move {
                    match client.list_patient_health_records(&active_session).await {
                        Ok((updated_session, rows)) => {
                            if updated_session.access_token != active_session.access_token {
                                session.set(Some(updated_session));
                            }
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
        let selected_id = selected_chat_id();
        let active_session = session();
        let consultation_is_active = selected_id.as_ref().is_some_and(|id| {
            consultations().iter().any(|item| &item.id == id && item.status == "in_progress")
        });
        if let (Some(consultation_id), Some(active_session)) = (selected_id, active_session) {
            let client = api.read().as_ref().ok().cloned();
            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
            if consultation_is_active {
                if let Some(client) = client {
                    chat_loading.set(true);
                    spawn(async move {
                        match client.list_consultation_messages(&active_session, &doctor_url, &doctor_key, &consultation_id).await {
                            Ok((updated_session, rows)) => {
                                if updated_session.access_token != active_session.access_token {
                                    session.set(Some(updated_session));
                                }
                                chat_messages.set(rows);
                                consultation_error.set(None);
                            }
                            Err(err) => consultation_error.set(Some(err.to_string())),
                        }
                        chat_loading.set(false);
                    });
                }
            } else {
                chat_messages.set(Vec::new());
            }
        } else {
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

    let styles = include_str!("../../../crates/medlive-design-system/assets/medlive.css");
    let signed_in_email = session().and_then(|active| active.user.email).unwrap_or_default();
    let current_patient_id = session().map(|active| active.user.id).unwrap_or_default();
    let profile_name = profile().as_ref().map(|saved| saved.full_name.clone()).unwrap_or_default();
    let profile_phone = profile().as_ref().and_then(|saved| saved.phone.clone()).unwrap_or_else(|| "Not added".into());
    let profile_dob = profile().as_ref().and_then(|saved| saved.date_of_birth.clone()).unwrap_or_else(|| "Not added".into());
    let profile_locality = profile().as_ref().and_then(|saved| saved.locality.clone()).unwrap_or_else(|| "Not added".into());
    let profile_initial = profile_name.chars().next().unwrap_or('M').to_uppercase().to_string();
    let profile_avatar = if profile_name.is_empty() { "ML".to_string() } else { profile_initial.clone() };
    let confirmation_email = email();
    let config_error = api.read().as_ref().err().map(ToString::to_string);
    let doctor_query = doctor_search().trim().to_lowercase();
    let visible_doctors: Vec<VerifiedDoctor> = doctors().into_iter().filter(|doctor| {
        doctor_query.is_empty()
            || doctor.full_name.to_lowercase().contains(&doctor_query)
            || doctor.specialty.to_lowercase().contains(&doctor_query)
            || doctor.city.as_deref().unwrap_or("").to_lowercase().contains(&doctor_query)
    }).collect();

    let auth_page = match screen() {
        Screen::Welcome => rsx! {
            section { class: "ml-auth-main",
                div { class: "ml-auth-brand",
                    img { class: "ml-auth-brand-image", src: asset!("/assets/medlive-patient-icon.png"), alt: "Medlive" }
                    span { "Medlive" }
                }
                div { class: "ml-auth-intro",
                    div { class: "ml-eyebrow", "YOUR HEALTH, MORE CONNECTED" }
                    h1 { class: "ml-auth-title", {crate::i18n::tr(&language(), "Good care starts with a conversation.")} }
                    p { class: "ml-page-description",
                        {crate::i18n::tr(&language(), "Connect with verified doctors through secure audio consultations. Keep your prescriptions and health information together.")}
                    }
                }
                div { class: "ml-auth-feature-list",
                    div { class: "ml-auth-feature",
                        span { class: "ml-auth-feature-icon", "＋" }
                        div {
                            strong { {crate::i18n::tr(&language(), "Verified medical professionals")} }
                            p { {crate::i18n::tr(&language(), "Find clinicians available for your locality.")} }
                        }
                    }
                    div { class: "ml-auth-feature",
                        span { class: "ml-auth-feature-icon", "◖" }
                        div {
                            strong { {crate::i18n::tr(&language(), "Private audio consultations")} }
                            p { {crate::i18n::tr(&language(), "Speak with a doctor and share reports in call chat.")} }
                        }
                    }
                    div { class: "ml-auth-feature",
                        span { class: "ml-auth-feature-icon", "▤" }
                        div {
                            strong { {crate::i18n::tr(&language(), "Your health records")} }
                            p { {crate::i18n::tr(&language(), "Keep prescriptions and consultation history organised.")} }
                        }
                    }
                }
                if let Some(message) = config_error {
                    div { class: "ml-alert ml-alert--warning", role: "status",
                        strong { {crate::i18n::tr(&language(), "Backend configuration required")} }
                        p { "{message}" }
                        p { {crate::i18n::tr(&language(), "Copy .env.example to .env, add your dedicated Medlive Supabase project URL and publishable key, then rebuild.")} }
                    }
                }
                button {
                    class: "ml-button ml-button--primary ml-button--block",
                    onclick: move |_| {
                        error.set(None);
                        notice.set(None);
                        screen.set(Screen::SignUp);
                    },
                    "Create your account"
                }
                button {
                    class: "ml-button ml-button--secondary ml-button--block ml-auth-secondary",
                    onclick: move |_| {
                        error.set(None);
                        notice.set(None);
                        screen.set(Screen::SignIn);
                    },
                    "I already have an account"
                }
                p { class: "ml-auth-footnote",
                    "Medlive is not an emergency response service. For a life-threatening emergency in India, call 112."
                }
                a { class: "ml-auth-emergency", href: "tel:112", "Call emergency services · 112" }
            }
        },
        Screen::SignUp => rsx! {
            section { class: "ml-auth-main",
                AuthBackButton { language: language(), on_click: move |_| { error.set(None); screen.set(Screen::Welcome); } }
                div { class: "ml-auth-heading",
                    div { class: "ml-eyebrow", "GET STARTED" }
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Create your Medlive account")} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "Use your email to create a secure patient account.")} }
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
                        p { class: "ml-field-help", {crate::i18n::tr(&language(), "We use this for account contact. It is not phone-verified in this release.")} }
                    }
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Email address")} }
                        input {
                            class: "ml-input",
                            r#type: "email",
                            value: email(),
                            placeholder: "you@example.com",
                            autocomplete: "email",
                            aria_label: {crate::i18n::tr(&language(), "Email address")},
                            oninput: move |event| email.set(event.value()),
                        }
                    }
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Password")} }
                        input {
                            class: "ml-input",
                            r#type: "password",
                            value: password(),
                            placeholder: {crate::i18n::tr(&language(), "At least 8 characters")},
                            autocomplete: "new-password",
                            aria_label: {crate::i18n::tr(&language(), "Password")},
                            oninput: move |event| password.set(event.value()),
                        }
                    }
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Confirm password")} }
                        input {
                            class: "ml-input",
                            r#type: "password",
                            value: confirm_password(),
                            placeholder: {crate::i18n::tr(&language(), "Enter your password again")},
                            autocomplete: "new-password",
                            aria_label: {crate::i18n::tr(&language(), "Confirm password")},
                            oninput: move |event| confirm_password.set(event.value()),
                        }
                    }
                    label { class: "ml-consent-row",
                        input {
                            r#type: "checkbox",
                            checked: terms_accepted(),
                            onchange: move |event| terms_accepted.set(event.checked()),
                            aria_label: {crate::i18n::tr(&language(), "Agree to the Terms of Service and Privacy Policy")},
                        }
                        span { {crate::i18n::tr(&language(), "I agree to the Medlive Terms of Service and Privacy Policy.")} }
                    }
                    p { class: "ml-field-help", {crate::i18n::tr(&language(), "The policy version recorded for this development build is a draft. Final policy text and public links must be approved before launch.")} }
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
                        if is_loading() { "Creating account…" } else { "Create account" }
                    }
                }
                p { class: "ml-auth-switch",
                    "Already registered? "
                    button { class: "ml-inline-button", onclick: move |_| { error.set(None); screen.set(Screen::SignIn); }, {crate::i18n::tr(&language(), "Sign in")} }
                }
            }
        },
        Screen::SignIn => rsx! {
            section { class: "ml-auth-main",
                AuthBackButton { language: language(), on_click: move |_| { error.set(None); screen.set(Screen::Welcome); } }
                div { class: "ml-auth-heading",
                    div { class: "ml-eyebrow", "WELCOME BACK" }
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Sign in to Medlive")} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "Access your consultations, profile and health records.")} }
                }
                AuthMessages { error: error(), notice: notice() }
                div { class: "ml-form-card",
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Email address")} }
                        input {
                            class: "ml-input",
                            r#type: "email",
                            value: email(),
                            placeholder: "you@example.com",
                            autocomplete: "email",
                            aria_label: {crate::i18n::tr(&language(), "Email address")},
                            oninput: move |event| email.set(event.value()),
                        }
                    }
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Password")} }
                        input {
                            class: "ml-input",
                            r#type: "password",
                            value: password(),
                            placeholder: {crate::i18n::tr(&language(), "Your password")},
                            autocomplete: "current-password",
                            aria_label: {crate::i18n::tr(&language(), "Password")},
                            oninput: move |event| password.set(event.value()),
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
                        if is_loading() { "Signing in…" } else { "Sign in" }
                    }
                }
                p { class: "ml-auth-switch",
                    "New to Medlive? "
                    button { class: "ml-inline-button", onclick: move |_| { error.set(None); screen.set(Screen::SignUp); }, {crate::i18n::tr(&language(), "Create account")} }
                }
            }
        },
        Screen::EmailConfirmation => rsx! {
            section { class: "ml-auth-main ml-auth-centred",
                div { class: "ml-auth-success-icon", "✉" }
                div { class: "ml-eyebrow", "ONE MORE STEP" }
                h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Check your email")} }
                p { class: "ml-page-description",
                    "We have requested an account confirmation link for "
                    strong { "{confirmation_email}" }
                    ". Open the message and confirm your address before signing in."
                }
                AuthMessages { error: error(), notice: notice() }
                button { class: "ml-button ml-button--primary ml-button--block", onclick: move |_| { error.set(None); screen.set(Screen::SignIn); }, {crate::i18n::tr(&language(), "I have confirmed my email")} }
                button { class: "ml-button ml-button--secondary ml-button--block", onclick: move |_| { error.set(None); screen.set(Screen::SignUp); }, {crate::i18n::tr(&language(), "Back to registration")} }
            }
        },
        Screen::ForgotPassword => rsx! {
            section { class: "ml-auth-main",
                AuthBackButton { language: language(), on_click: move |_| { error.set(None); screen.set(Screen::SignIn); } }
                div { class: "ml-auth-heading",
                    div { class: "ml-eyebrow", "ACCOUNT RECOVERY" }
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Reset your password")} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "We will send a recovery email to your registered address.")} }
                }
                AuthMessages { error: error(), notice: notice() }
                div { class: "ml-form-card",
                    div { class: "ml-form-field",
                        label { class: "ml-field-label", {crate::i18n::tr(&language(), "Email address")} }
                        input {
                            class: "ml-input",
                            r#type: "email",
                            value: email(),
                            placeholder: "you@example.com",
                            autocomplete: "email",
                            aria_label: {crate::i18n::tr(&language(), "Recovery email address")},
                            oninput: move |event| email.set(event.value()),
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
                        if is_loading() { "Sending…" } else { "Send recovery email" }
                    }
                }
                p { class: "ml-field-help ml-auth-footnote",
                    "Password recovery deep-link handling and the approved redirect URL must be configured before production release. See docs/onboarding-auth.md."
                }
            }
        },
        Screen::CompleteProfile => rsx! {
            section { class: "ml-auth-main",
                AuthBackButton { language: language(), on_click: move |_| {
                    if is_new_profile() { error.set(None); screen.set(Screen::SignIn); }
                    else { error.set(None); screen.set(Screen::Main); }
                } }
                div { class: "ml-auth-heading",
                    div { class: "ml-eyebrow", if is_new_profile() { "PROFILE SETUP" } else { "YOUR ACCOUNT" } }
                    h1 { class: "ml-page-heading", {if is_new_profile() { crate::i18n::tr(&language(), "A little about you") } else { crate::i18n::tr(&language(), "Edit your profile") }} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "Keep your patient details accurate so the care team can identify your account.")} }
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
                        p { class: "ml-field-help", {crate::i18n::tr(&language(), "Contact number. Phone verification is a separate step and is not claimed as complete here.")} }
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
                            span { {crate::i18n::tr(&language(), "I accept the Medlive Terms of Service and Privacy Policy.")} }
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
                        if is_loading() { "Saving profile…" } else { "Save and continue" }
                    }
                    if !is_new_profile() {
                        button {
                            class: "ml-button ml-button--secondary ml-button--block",
                            disabled: is_loading(),
                            onclick: move |_| { error.set(None); screen.set(Screen::Main); },
                            "Cancel"
                        }
                    }
                }
                p { class: "ml-auth-footnote", {crate::i18n::tr(&language(), "Only the details above are required for this profile. You can add more health information when you use the relevant features.")} }
            }
        },
        _ => rsx! {},
    };

    let main_page = match selected() {
        UserTab::Home => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "YOUR HEALTH, IN ONE PLACE" }
                    h1 { class: "ml-heading", {crate::i18n::tr(&language(), "Care that keeps up with you.")} }
                    p { class: "ml-subtitle", {crate::i18n::tr(&language(), "Find a verified doctor, get guidance and keep your health information together.")} }
                }
                section { class: "ml-hero",
                    div { class: "ml-hero-kicker", "MEDLIVE CARE NETWORK" }
                    h2 { class: "ml-hero-title", {crate::i18n::tr(&language(), "Talk to a doctor, wherever you are.")} }
                    p { class: "ml-hero-copy", {crate::i18n::tr(&language(), "Connect with a verified medical professional through a secure audio consultation.")} }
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
                            h3 { class: "ml-emergency-title", {crate::i18n::tr(&language(), "Need emergency help?")} }
                            p { class: "ml-emergency-copy", {crate::i18n::tr(&language(), "For a life-threatening emergency, call India's emergency number.")} }
                        }
                        a { class: "ml-button ml-button--danger", href: "tel:112", {crate::i18n::tr(&language(), "Call 112")} }
                        if patient_location().is_none() {
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Share your location in Explore doctors before requesting the nearest available doctor.")} }
                            button {
                                class: "ml-button ml-button--secondary ml-button--block",
                                onclick: move |_| selected.set(UserTab::Doctors),
                                {crate::i18n::tr(&language(), "Share location")}
                            }
                        }
                        button {
                            class: "ml-button ml-button--secondary",
                            disabled: consultation_request_busy() || patient_location().is_none(),
                            onclick: move |_| {
                                let patient_client = api.read().as_ref().ok().cloned();
                                let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                let active_session = session();
                                let coordinates = patient_location();
                                consultation_request_busy.set(true);
                                error.set(None); request_notice.set(None);
                                spawn(async move {
                                    if let (Some(client), Some(active_session), Some(fix)) = (patient_client, active_session, coordinates) {
                                        let input = ConsultationRequestInput {
                                            request_type: "emergency".to_string(),
                                            specialty: None,
                                            symptoms_summary: None,
                                            patient_latitude: Some(fix.0),
                                            patient_longitude: Some(fix.1),
                                        };
                                        match client.request_consultation(&active_session, &doctor_url, &doctor_key, &input).await {
                                            Ok((updated_session, created)) => {
                                                session.set(Some(updated_session.clone()));
                                                selected.set(UserTab::Activity);
                                                request_notice.set(Some(if created.request_status == "offered" {
                                                    crate::i18n::tr(&language(), "Your urgent request reached an available verified doctor. Keep your phone available.").to_string()
                                                } else {
                                                    crate::i18n::tr(&language(), "Your urgent request is searching for a nearby verified doctor. If this is life-threatening, call 112 now.").to_string()
                                                }));
                                                match client.list_patient_consultations(&updated_session, &doctor_url, &doctor_key).await {
                                                    Ok((next_session, rows)) => {
                                                        session.set(Some(next_session));
                                                        consultations.set(rows);
                                                    }
                                                    Err(err) => consultation_error.set(Some(format!("Urgent request created, but Activity could not refresh: {err}"))),
                                                }
                                            }
                                            Err(err) => error.set(Some(err.to_string())),
                                        }
                                    } else {
                                        error.set(Some(crate::i18n::tr(&language(), "Sign in, complete your patient profile and share your location before requesting an urgent doctor call. For immediate danger, call 112.").to_string()));
                                    }
                                    consultation_request_busy.set(false);
                                });
                            },
                            {if consultation_request_busy() { crate::i18n::tr(&language(), "Finding a nearby doctor…") } else { crate::i18n::tr(&language(), "Request urgent doctor call") }}
                        }
                    }
                }
                if let Some(message) = request_notice() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{message}" }
                }
                if let Some(message) = error() {
                    div { class: "ml-alert ml-alert--error", role: "alert", "{message}" }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Explore healthcare")} }
                        button { class: "ml-section-link", onclick: move |_| selected.set(UserTab::Doctors), {crate::i18n::tr(&language(), "View all")} }
                    }
                    div { class: "ml-grid-3",
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors), span { class: "ml-category-symbol", "✚" } span { class: "ml-category-label", {crate::i18n::tr(&language(), "General physician")} } }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors), span { class: "ml-category-symbol", "♡" } span { class: "ml-category-label", {crate::i18n::tr(&language(), "Cardiology")} } }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors), span { class: "ml-category-symbol", "✿" } span { class: "ml-category-label", {crate::i18n::tr(&language(), "Dermatology")} } }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors), span { class: "ml-category-symbol", "⌂" } span { class: "ml-category-label", {crate::i18n::tr(&language(), "Paediatrics")} } }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors), span { class: "ml-category-symbol", "☼" } span { class: "ml-category-label", {crate::i18n::tr(&language(), "Women's health")} } }
                        button { class: "ml-category", onclick: move |_| selected.set(UserTab::Doctors), span { class: "ml-category-symbol", "＋" } span { class: "ml-category-label", {crate::i18n::tr(&language(), "All specialities")} } }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Your care network")} }
                        span { class: "ml-pill", {crate::i18n::tr(&language(), "Verified network")} }
                    }
                    div { class: "ml-card",
                        div { class: "ml-doctor-row",
                            div { class: "ml-doctor-avatar", "MD" }
                            div { style: "flex:1",
                                strong { {crate::i18n::tr(&language(), "A growing network of verified clinicians")} }
                                p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "The directory shows only doctors whose professional verification is approved and who are accepting requests.")} }
                            }
                        }
                    }
                }
                section { class: "ml-section",
                    div { class: "ml-card ml-list",
                        div { class: "ml-section-head",
                            h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Your health records")} }
                            span { class: "ml-muted ml-small", {crate::i18n::tr(&language(), "Private")} }
                        }
                        p { class: "ml-subtitle", {crate::i18n::tr(&language(), "Keep prescriptions, reports and consultation summaries organised in one secure place.")} }
                        button { class: "ml-button ml-button--secondary ml-button--block", onclick: move |_| selected.set(UserTab::Health), {crate::i18n::tr(&language(), "Open health records")} }
                    }
                }
            }
        },
        UserTab::Doctors => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "MEDLIVE DOCTOR NETWORK" }
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Find the right doctor.")} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "Browse specialities and request an audio consultation.")} }
                }
                div { class: "ml-card ml-list",
                    h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Find verified doctors near you")} }
                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Location is requested only when you tap this button. Your exact coordinates are used for this search and emergency matching, not stored in your consultation record.")} }
                    label { {crate::i18n::tr(&language(), "Search radius")} }
                    select {
                        value: "{location_radius_km}",
                        oninput: move |e| location_radius_km.set(e.value()),
                        option { value: "5", "5 km" }
                        option { value: "10", "10 km" }
                        option { value: "20", "20 km" }
                        option { value: "30", "30 km" }
                        option { value: "50", "50 km" }
                        option { value: "100", "100 km" }
                    }
                    button {
                        class: "ml-button ml-button--primary ml-button--block",
                        disabled: location_loading(),
                        onclick: move |_| {
                            location_loading.set(true);
                            location_notice.set(None);
                            spawn(async move {
                                let result = Geolocation::get_current_position_with_permission_request_async(PositionOptions {
                                    enable_high_accuracy: true,
                                    timeout: 12_000,
                                    maximum_age: 30_000,
                                }).await;
                                match result {
                                    Ok(position) => {
                                        let coords = position.coords;
                                        if coords.accuracy > 10_000.0 {
                                            location_notice.set(Some(format!("Location accuracy is approximately {:.0} metres. You can still search, but a manually selected locality may be more reliable.", coords.accuracy)));
                                        } else {
                                            location_notice.set(Some(format!("Nearby doctor search centred on your location, accuracy about {:.0} metres.", coords.accuracy)));
                                        }
                                        patient_location.set(Some((coords.latitude, coords.longitude, coords.accuracy)));
                                    }
                                    Err(err) => {
                                        location_notice.set(Some(format!("Location is unavailable: {err}. Grant location access in the system prompt, then tap Use my current location again. You can also continue using your saved locality.")));
                                        patient_location.set(None);
                                    }
                                }
                                location_loading.set(false);
                            });
                        },
                        if location_loading() { "Checking device location…" } else if patient_location().is_some() { "Refresh my location" } else { "Use my current location" }
                    }
                    if let Some(message) = location_notice() {
                        div { class: "ml-alert ml-alert--info", "{message}" }
                    }
                    if let Some((_, _, accuracy)) = patient_location() {
                        p { class: "ml-small ml-muted", "Location active for this search only. Accuracy: {accuracy:.0} m." }
                    }
                }
                div { class: "ml-search",
                    span { class: "ml-muted", "⌕" }
                    input { r#type: "search", value: "{doctor_search}", placeholder: {crate::i18n::tr(&language(), "Search doctors or specialities")}, aria_label: {crate::i18n::tr(&language(), "Search doctors or specialities")}, oninput: move |e| doctor_search.set(e.value()) }
                }
                if let Some(message) = request_notice() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{message}" }
                }
                section { class: "ml-section",
                    p { class: "ml-small ml-muted", "Choosing a doctor card selects the speciality only. Medlive automatically offers your request to the nearest verified doctor who is available in that speciality. You do not directly book the doctor shown on the card." }
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Verified doctors")} }
                        span { class: "ml-muted ml-small", "{doctors().len()} available" }
                    }
                    if doctor_loading() {
                        div { class: "ml-card", p { class: "ml-muted", {crate::i18n::tr(&language(), "Loading verified doctors…")} } }
                    } else if let Some(message) = doctor_error() {
                        div { class: "ml-alert ml-alert--error", "{message}" }
                    } else if visible_doctors.is_empty() {
                        div { class: "ml-card", p { class: "ml-muted", {crate::i18n::tr(&language(), "No verified doctors match this search yet. Try another speciality or check again later.")} } }
                    } else {
                        {visible_doctors.iter().map(|doctor| {
                            let requested_specialty = doctor.specialty.clone();
                            let doctor_id_for_save = doctor.id.clone();
                            let is_saved_doctor = favorite_doctors().contains(&doctor.id);
                            let doctor_locality = doctor.locality.clone().unwrap_or_else(|| doctor.city.clone().unwrap_or_else(|| "Service area not listed".to_string()));
                            rsx! {
                            div { class: "ml-card ml-list",
                                div { class: "ml-doctor-row",
                                    div { class: "ml-doctor-avatar", "DR" }
                                    div { style: "flex:1",
                                        strong { "{doctor.full_name}" }
                                        p { class: "ml-small ml-muted", "{doctor.specialty} · {doctor.years_experience} years experience" }
                                        p { class: "ml-small ml-muted", "{doctor_locality}" }
                                        if let Some(distance) = doctor.distance_km {
                                            p { class: "ml-small ml-muted", "{distance:.1} km away" }
                                        }
                                    }
                                }
                                if let Some(description) = doctor.bio.clone() { p { class: "ml-small ml-muted", "{description}" } }
                                button {
                                    class: "ml-button ml-button--secondary ml-button--block",
                                    onclick: move |_| {
                                        let patient_client = api.read().as_ref().ok().cloned();
                                        let active_session = session();
                                        let doctor_id = doctor_id_for_save.clone();
                                        let is_saved = is_saved_doctor;
                                        spawn(async move {
                                            if let (Some(client), Some(active_session)) = (patient_client, active_session) {
                                                let result = if is_saved {
                                                    client.remove_patient_favorite_doctor(&active_session, &doctor_id).await
                                                } else {
                                                    client.add_patient_favorite_doctor(&active_session, &doctor_id).await
                                                };
                                                match result {
                                                    Ok(updated_session) => {
                                                        session.set(Some(updated_session));
                                                        let mut ids = favorite_doctors();
                                                        if is_saved { ids.retain(|saved_id| saved_id != &doctor_id); }
                                                        else if !ids.contains(&doctor_id) { ids.push(doctor_id); }
                                                        favorite_doctors.set(ids);
                                                    }
                                                    Err(err) => doctor_error.set(Some(err.to_string())),
                                                }
                                            }
                                        });
                                    },
                                    if is_saved_doctor { {crate::i18n::tr(&language(), "Saved doctor")} } else { {crate::i18n::tr(&language(), "Save doctor")} }
                                }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: consultation_request_busy() || upi_payment_busy() || patient_location().is_none(),
                                    onclick: move |_| {
                                        let patient_client = api.read().as_ref().ok().cloned();
                                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                        let active_session = session();
                                        let coordinates = patient_location();
                                        let specialty = requested_specialty.clone();
                                        request_notice.set(None); error.set(None);
                                        consultation_request_busy.set(true);
                                        spawn(async move {
                                            if let (Some(client), Some(active_session)) = (patient_client, active_session) {
                                                let input = ConsultationRequestInput {
                                                    request_type: "standard".to_string(),
                                                    specialty: Some(specialty),
                                                    symptoms_summary: None,
                                                    patient_latitude: coordinates.map(|fix| fix.0),
                                                    patient_longitude: coordinates.map(|fix| fix.1),
                                                };
                                                match client.request_consultation(&active_session, &doctor_url, &doctor_key, &input).await {
                                                    Ok((updated_session, created)) => {
                                                        session.set(Some(updated_session.clone()));
                                                        if created.request_status == "payment_pending" {
                                                            upi_payment_busy.set(true);
                                                            upi_payment_error.set(None);
                                                            upi_payment_notice.set(None);
                                                            match client.create_upi_payment(&updated_session, &doctor_url, &doctor_key, &created.request_id).await {
                                                                Ok((next_session, intent)) => {
                                                                    session.set(Some(next_session.clone()));
                                                                    upi_payment_intent.set(Some(intent));
                                                                    upi_payment_utr.set(String::new());
                                                                    selected.set(UserTab::Activity);
                                                                    request_notice.set(Some(crate::i18n::tr(&language(), "Scan the UPI QR and pay ₹200. Submit your UTR after payment. The doctor will be assigned after verification.").to_string()));
                                                                    match client.list_patient_consultations(&next_session, &doctor_url, &doctor_key).await {
                                                                        Ok((refreshed_session, rows)) => {
                                                                            session.set(Some(refreshed_session));
                                                                            consultations.set(rows);
                                                                        }
                                                                        Err(err) => consultation_error.set(Some(format!("UPI QR is ready, but Activity could not refresh: {err}"))),
                                                                    }
                                                                }
                                                                Err(err) => {
                                                                    upi_payment_error.set(Some(err.to_string()));
                                                                    request_notice.set(Some(crate::i18n::tr(&language(), "Your ₹200 consultation request was created, but the UPI QR could not be loaded. Open Activity and tap Pay by UPI to retry.").to_string()));
                                                                    selected.set(UserTab::Activity);
                                                                }
                                                            }
                                                            upi_payment_busy.set(false);
                                                        } else if created.request_status == "offered" {
                                                            request_notice.set(Some(crate::i18n::tr(&language(), "Your request is being offered to the nearest verified doctor who is available. Check Activity for updates.").to_string()));
                                                        } else {
                                                            request_notice.set(Some(crate::i18n::tr(&language(), "Your request is queued for the nearest verified available doctor. It will be matched after payment verification.").to_string()));
                                                        }
                                                    }
                                                    Err(err) => error.set(Some(err.to_string())),
                                                }
                                            } else {
                                                error.set(Some(crate::i18n::tr(&language(), "Sign in to request a consultation.").to_string()));
                                            }
                                            consultation_request_busy.set(false);
                                        });
                                    },
                                    if consultation_request_busy() { {crate::i18n::tr(&language(), "Finding a doctor…")} } else if patient_location().is_none() { {crate::i18n::tr(&language(), "Share location first")} } else { "Call nearest available doctor" }
                                }
                            }
                            }
                        })}
                    }
                }
                if let Some(message) = error() {
                    div { class: "ml-alert ml-alert--error", role: "alert", "{message}" }
                }
            }
        },
        UserTab::Activity => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "YOUR CARE" }
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Consultation activity.")} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "Track your consultation requests and completed care.")} }
                }
                if let Some(message) = request_notice() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{message}" }
                }
                if let Some(message) = upi_payment_error() {
                    div { class: "ml-alert ml-alert--error", role: "alert", "{message}" }
                }
                if let Some(message) = upi_payment_notice() {
                    div { class: "ml-alert ml-alert--success", role: "status", "{message}" }
                }
                if let Some(message) = consultation_error() {
                    div { class: "ml-alert ml-alert--error", role: "alert", "{message}" }
                }
                button {
                    class: "ml-button ml-button--secondary",
                    disabled: consultation_loading(),
                    onclick: move |_| {
                        let client = api.read().as_ref().ok().cloned();
                        let active_session = session();
                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                        consultation_loading.set(true);
                        consultation_error.set(None);
                        spawn(async move {
                            if let (Some(client), Some(active_session)) = (client, active_session) {
                                match client.list_patient_consultations(&active_session, &doctor_url, &doctor_key).await {
                                    Ok((updated_session, rows)) => {
                                        if updated_session.access_token != active_session.access_token {
                                            session.set(Some(updated_session));
                                        }
                                        consultations.set(rows);
                                    }
                                    Err(err) => consultation_error.set(Some(err.to_string())),
                                }
                            }
                            consultation_loading.set(false);
                        });
                    },
                    {crate::i18n::tr(&language(), "Refresh")}
                }
                if consultation_loading() {
                    div { class: "ml-card", p { class: "ml-muted", {crate::i18n::tr(&language(), "Loading consultation history…")} } }
                } else if let Some(message) = consultation_error() {
                    div { class: "ml-alert ml-alert--error", "{message}" }
                } else if consultations().is_empty() {
                    div { class: "ml-card ml-empty",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "No consultations yet")} }
                        p { class: "ml-subtitle", {crate::i18n::tr(&language(), "Your consultation requests and their status will appear here.")} }
                        button { class: "ml-button ml-button--primary", onclick: move |_| selected.set(UserTab::Doctors), {crate::i18n::tr(&language(), "Find a doctor")} }
                    }
                } else {
                    {consultations().into_iter().map(|item| {
                        let consultation_specialty = item.specialty.clone().unwrap_or_else(|| "Medical consultation".to_string());
                        let consultation_date = item.created_at.clone().unwrap_or_default();
                        let consultation_id_for_chat = item.id.clone();
                        let consultation_is_active = item.status == "in_progress";
                                    let resume_request_id = item.id.clone();
                                    let pay_consultation_id = item.id.clone();
                                    let audio_consultation_id = item.id.clone();
                                    let patient_id_for_call = current_patient_id.clone();
                        rsx! {
                        div { class: "ml-request-card",
                            div { class: "ml-request-head",
                                strong { "{consultation_specialty}" }
                                span { class: "ml-pill", "{item.status.to_uppercase()}" }
                            }
                            p { class: "ml-small ml-muted", "{item.request_type} · {consultation_date}" }
                            p { class: "ml-small", {if item.payment_status == "pending" || item.payment_status == "failed" { crate::i18n::tr(&language(), "Payment required: ₹200. No doctor has been assigned until payment confirmation.").to_string() } else if item.payment_status == "pending_verification" { crate::i18n::tr(&language(), "UPI reference submitted. Waiting for payment verification. A doctor has not been assigned yet.").to_string() } else if item.payment_status == "deferred" { crate::i18n::tr(&language(), "Emergency consultation. Care can proceed without prepayment. ₹200 is deferred until after care.").to_string() } else if item.payment_status == "paid" { crate::i18n::tr(&language(), "Payment verified. Doctor matching is in progress.").to_string() } else { format!("Payment status: {}", item.payment_status) }} }
                            if item.payment_status == "paid" || item.payment_status == "deferred" {
                                if item.status == "pending" || item.status == "declined" || item.status == "offered" {
                                    button {
                                        class: "ml-button ml-button--secondary ml-button--block",
                                        disabled: matching_resume_busy(),
                                        onclick: move |_| {
                                            let client = api.read().as_ref().ok().cloned();
                                            let active_session = session();
                                            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                            let request_id = resume_request_id.clone();
                                            matching_resume_busy.set(true);
                                            consultation_error.set(None);
                                            spawn(async move {
                                                if let (Some(client), Some(active_session)) = (client, active_session) {
                                                    match client.resume_consultation_matching(&active_session, &doctor_url, &doctor_key, &request_id).await {
                                                        Ok(updated_session) => {
                                                            session.set(Some(updated_session.clone()));
                                                            request_notice.set(Some("Doctor matching has been restarted. Check Activity again for the next offer.".to_string()));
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
                            }
                            if item.payment_status == "pending" || item.payment_status == "failed"
                                || (item.payment_status == "deferred" && item.status == "completed" && item.request_type == "emergency") {
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: upi_payment_busy(),
                                    onclick: move |_| {
                                        let client = api.read().as_ref().ok().cloned();
                                        let active_session = session();
                                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                        let request_id = pay_consultation_id.clone();
                                        upi_payment_busy.set(true);
                                        upi_payment_error.set(None);
                                        upi_payment_notice.set(None);
                                        spawn(async move {
                                            if let (Some(client), Some(active_session)) = (client, active_session) {
                                                match client.create_upi_payment(&active_session, &doctor_url, &doctor_key, &request_id).await {
                                                    Ok((updated_session, intent)) => {
                                                        session.set(Some(updated_session));
                                                        upi_payment_intent.set(Some(intent));
                                                        upi_payment_utr.set(String::new());
                                                    }
                                                    Err(err) => upi_payment_error.set(Some(err.to_string())),
                                                }
                                            } else {
                                                upi_payment_error.set(Some(crate::i18n::tr(&language(), "Sign in again before creating a UPI payment.").to_string()));
                                            }
                                            upi_payment_busy.set(false);
                                        });
                                    },
                                    if upi_payment_busy() { "Preparing UPI QR…" } else { "Pay ₹200 by UPI" }
                                }
                            }
                            if let Some(intent) = upi_payment_intent().filter(|intent| intent.consultation_id == item.id) {
                                div { class: "ml-card ml-list",
                                    h3 { class: "ml-section-title", {crate::i18n::tr(&language(), "Pay securely using UPI")} }
                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Scan this QR using any UPI app. Pay exactly ₹200.")} }
                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Use this QR for one ₹200 payment only. Do not scan and pay again while this transaction is awaiting verification.")} }
                                    img { class: "ml-upi-qr", src: "{intent.qr_code_data_url}", alt: "UPI payment QR code", width: "280", height: "280" }
                                    p { class: "ml-small",
                                        span { {crate::i18n::tr(&language(), "Payee:")} }
                                        span { " {intent.payee_name}" }
                                    }
                                    p { class: "ml-small",
                                        span { {crate::i18n::tr(&language(), "UPI ID:")} }
                                        span { " {intent.upi_vpa}" }
                                    }
                                    p { class: "ml-small",
                                        span { {crate::i18n::tr(&language(), "Transaction reference:")} }
                                        span { " {intent.transaction_reference}" }
                                    }
                                    a { class: "ml-button ml-button--secondary ml-button--block", href: "{intent.upi_uri}", {crate::i18n::tr(&language(), "Open UPI app")} }
                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "After payment, enter the UTR/reference shown in your UPI receipt below. Do not submit your bank PIN or OTP.")} }
                                    label { {crate::i18n::tr(&language(), "UPI UTR / transaction reference")} }
                                    input {
                                        value: "{upi_payment_utr}",
                                        placeholder: {crate::i18n::tr(&language(), "Enter UTR from payment receipt")},
                                        oninput: move |e| upi_payment_utr.set(e.value())
                                    }
                                    if let Some(message) = upi_payment_error() {
                                        div { class: "ml-alert ml-alert--error", role: "alert", "{message}" }
                                    }
                                    button {
                                        class: "ml-button ml-button--primary ml-button--block",
                                        disabled: upi_submission_busy() || upi_payment_utr().trim().len() < 6 || upi_payment_notice().is_some(),
                                        onclick: move |_| {
                                            let client = api.read().as_ref().ok().cloned();
                                            let active_session = session();
                                            let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                            let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                            let payment_id = intent.payment_id.clone();
                                            let utr = upi_payment_utr().trim().to_string();
                                            upi_submission_busy.set(true);
                                            upi_payment_error.set(None);
                                            upi_payment_notice.set(None);
                                            spawn(async move {
                                                if let (Some(client), Some(active_session)) = (client, active_session) {
                                                    match client.submit_upi_payment(&active_session, &doctor_url, &doctor_key, &payment_id, &utr).await {
                                                        Ok((updated_session, result)) => {
                                                            session.set(Some(updated_session.clone()));
                                                            upi_payment_notice.set(Some(result.message));
                                                            upi_payment_intent.set(None);
                                                            upi_payment_utr.set(String::new());
                                                            match client.list_patient_consultations(&updated_session, &doctor_url, &doctor_key).await {
                                                                Ok((next_session, rows)) => {
                                                                    session.set(Some(next_session));
                                                                    consultations.set(rows);
                                                                }
                                                                Err(err) => upi_payment_error.set(Some(format!("UTR submitted, but status refresh failed: {err}"))),
                                                            }
                                                        }
                                                        Err(err) => upi_payment_error.set(Some(err.to_string())),
                                                    }
                                                } else {
                                                    upi_payment_error.set(Some("Sign in again before submitting your UTR.".to_string()));
                                                }
                                                upi_submission_busy.set(false);
                                            });
                                        },
                                        {if upi_submission_busy() { crate::i18n::tr(&language(), "Submitting UTR…") } else { crate::i18n::tr(&language(), "Submit UTR for verification") }}
                                    }
                                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Your doctor is assigned only after Medlive verifies the UPI payment. QR generation alone does not confirm payment.")} }
                                }
                            }
                            if item.request_type == "emergency" {
                                p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Emergency escalation is not blocked by the standard upfront payment step. If this is life-threatening, call 112.")} }
                            }
                            if consultation_is_active {
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    disabled: audio_call_loading() || !matches!(audio_call_status().as_str(), "not connected" | "ended" | "failed" | "call declined"),
                                    onclick: move |_| {
                                        let client = api.read().as_ref().ok().cloned();
                                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                        let active_session = session();
                                        let consultation_id = audio_consultation_id.clone();
                                        let patient_id = patient_id_for_call.clone();
                                        audio_call_loading.set(true);
                                        audio_call_error.set(String::new());
                                        spawn(async move {
                                            if let (Some(client), Some(active_session)) = (client, active_session) {
                                                let (mut current_session, call_result) =
                                                    match client.get_active_audio_call(&active_session, &doctor_url, &doctor_key, &consultation_id).await {
                                                        Ok((updated_session, Some(call))) => (updated_session, Ok(call)),
                                                        Ok((updated_session, None)) => match client.start_audio_call(&updated_session, &doctor_url, &doctor_key, &consultation_id).await {
                                                            Ok((next_session, call)) => (next_session, Ok(call)),
                                                            Err(err) => (updated_session, Err(err)),
                                                        },
                                                        Err(err) => (active_session.clone(), Err(err)),
                                                    };
                                                match call_result {
                                                    Ok(mut call) => {
                                                        let role = if call.initiated_by.as_deref() == Some(patient_id.as_str()) {
                                                            "initiator"
                                                        } else if call.status == "ringing" {
                                                            match client.accept_audio_call(&current_session, &doctor_url, &doctor_key, &call).await {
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
                                                        match client.get_audio_ice_servers(&current_session, &doctor_url, &doctor_key, &call).await {
                                                            Ok((updated_session, ice_servers)) => {
                                                                let access_token = updated_session.access_token.clone();
                                                                session.set(Some(updated_session));
                                                                let config = serde_json::json!({
                                                                    "endpoint": format!("{}/functions/v1/audio-call", doctor_url.trim_end_matches('/')),
                                                                    "publishableKey": doctor_key,
                                                                    "accessToken": access_token,
                                                                    "call": call.clone(),
                                                                    "role": role,
                                                                    "iceServers": ice_servers,
                                                                });
                                                                active_audio_call.set(Some(call));
                                                                audio_call_status.set("connecting".to_string());
                                                                medlive_audio::launch_audio_client(
                                                                    &config,
                                                                    audio_call_status,
                                                                    audio_call_error,
                                                                    audio_call_muted,
                                                                );
                                                            }
                                                            Err(err) => audio_call_error.set(err.to_string()),
                                                        }
                                                    }
                                                    Err(err) => audio_call_error.set(err.to_string()),
                                                }
                                            } else {
                                                audio_call_error.set("Sign in again to start an audio call.".to_string());
                                            }
                                            audio_call_loading.set(false);
                                        });
                                    },
                                    if audio_call_loading() { "Preparing audio call…" } else { "Call doctor" }
                                }
                            }
                            if consultation_is_active {
                                button {
                                    class: "ml-button ml-button--secondary ml-button--block",
                                    onclick: move |_| selected_chat_id.set(Some(consultation_id_for_chat.clone())),
                                    "Open consultation chat"
                                }
                            }
                        }
                        }
                    })}
                }
                {selected_chat_id().map(|active_chat_id| {
                    let chat_id_for_attachment = active_chat_id.clone();
                    let chat_id_for_refresh = active_chat_id.clone();
                    let chat_id_for_text = active_chat_id.clone();
                    rsx! {
                    div { class: "ml-card ml-list",
                        div { class: "ml-request-head",
                            h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Consultation chat")} }
                            div { class: "ml-request-actions",
                                button { class: "ml-section-link", onclick: move |_| {
                                    let client = api.read().as_ref().ok().cloned();
                                    let active_session = session();
                                    let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                    let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                    let consultation_id = chat_id_for_refresh.clone();
                                    chat_loading.set(true);
                                    spawn(async move {
                                        if let (Some(client), Some(active_session)) = (client, active_session) {
                                            match client.list_consultation_messages(&active_session, &doctor_url, &doctor_key, &consultation_id).await {
                                                Ok((updated_session, messages)) => { session.set(Some(updated_session)); chat_messages.set(messages); }
                                                Err(err) => consultation_error.set(Some(err.to_string())),
                                            }
                                        }
                                        chat_loading.set(false);
                                    });
                                }, "Refresh" }
                                button { class: "ml-section-link", onclick: move |_| { selected_chat_id.set(None); chat_input.set(String::new()); }, {crate::i18n::tr(&language(), "Close")} }
                            }
                        }
                        p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Secure text messages and private PDF/JPEG/PNG attachments with your assigned doctor. Chat remains separate from the audio call, so messages stay available if a call reconnects.")} }
                        if chat_loading() {
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Loading messages…")} }
                        } else if chat_messages().is_empty() {
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "No messages yet. Start the conversation with your doctor.")} }
                        } else {
                            {chat_messages().into_iter().map(|message| {
                                let body = message.body.clone().unwrap_or_default();
                                let attachment_url = message.attachment_url.clone();
                                let message_type = message.message_type.clone();
                                let body_display = if message_type == "text" { body.clone() } else { format!("Attachment: {body}") };
                                let own_message = message.sender_id == current_patient_id;
                                rsx! {
                                ChatBubble { body: body_display, own: own_message, attachment_url }
                                }
                            })}
                        }
                        input {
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
                                if chat_sending() { "Sending…" } else { {crate::i18n::tr(&language(), "Send")} }
                            }
                        }
                        if let Some(message) = consultation_error() { div { class: "ml-alert ml-alert--error", "{message}" } }
                    }
                    }
                })}
                if let Some(call) = active_audio_call() {
                    div { class: "ml-call-panel",
                        div { class: "ml-eyebrow", "SECURE AUDIO CONSULTATION" }
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Audio call")} }
                        p { class: "ml-small", "Call status: {audio_call_status()}" }
                        div { class: "ml-call-controls",
                            button {
                                class: "ml-call-control",
                                onclick: move |_| {
                                    let next = !audio_call_muted();
                                    document::eval(&format!("window.medliveAudio?.mute({});", if next { "true" } else { "false" }));
                                    audio_call_muted.set(next);
                                },
                                if audio_call_muted() { {crate::i18n::tr(&language(), "Unmute")} } else { {crate::i18n::tr(&language(), "Mute")} }
                            }
                            button {
                                class: "ml-call-control",
                                onclick: move |_| {
                                    document::eval("window.medliveAudio?.hangup();");
                                    active_audio_call.set(None);
                                    audio_call_status.set("ended".to_string());
                                    audio_call_muted.set(false);
                                }, {crate::i18n::tr(&language(), "End call")}
                            }
                        }
                        if !audio_call_error().is_empty() {
                            div { class: "ml-alert ml-alert--warning", "{audio_call_error()}" }
                        }
                    }
                }
                section { class: "ml-section",
                    h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Wellness data")} }
                    div { class: "ml-note", "Step tracking will use Health Connect on Android and HealthKit on iOS, with explicit permission. It is not connected yet." }
                }
            }
        },
        UserTab::Health => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "PERSONAL HEALTH" }
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Your health records.")} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "Private medical documents stored in your own account.")} }
                }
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
                    input {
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
                                    }
                                } else {
                                    health_error.set(Some("Sign in again to upload medical documents.".to_string()));
                                }
                                health_uploading.set(false);
                            });
                        }
                    }
                    p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Private bucket. PDF, JPEG and PNG only. Maximum 20 MB per file. Do not upload an urgent emergency request or rely on this locker for emergency care.")} }
                    if health_uploading() { p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "Uploading and saving your document…")} } }
                    if let Some(message) = health_notice() { InlineAlert { message, tone: Some("success".to_string()) } }
                    if let Some(message) = health_error() { InlineAlert { message, tone: Some("error".to_string()) } }
                }
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Your health locker")} }
                        span { class: "ml-muted ml-small", "{health_records().len()} documents" }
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
                            let record_type = record.record_type.replace('_', " ");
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
                section { class: "ml-section",
                    div { class: "ml-section-head",
                        h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Prescriptions from your doctors")} }
                        button {
                            class: "ml-section-link",
                            onclick: move |_| {
                                let client = api.read().as_ref().ok().cloned();
                                let active_session = session();
                                let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                if let (Some(client), Some(active_session)) = (client, active_session) {
                                    spawn(async move {
                                        match client.list_patient_prescriptions(&active_session, &doctor_url, &doctor_key).await {
                                            Ok((updated_session, rows)) => {
                                                session.set(Some(updated_session));
                                                patient_prescriptions.set(rows);
                                            }
                                            Err(err) => health_error.set(Some(err.to_string())),
                                        }
                                    });
                                }
                            },
                            "Refresh prescriptions"
                        }
                    }
                    if patient_prescriptions().is_empty() {
                        div { class: "ml-card",
                            p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "No issued prescriptions are available yet.")} }
                        }
                    } else {
                        {patient_prescriptions().into_iter().map(|prescription| {
                            let prescription_id = prescription.id.clone();
                            let diagnosis = prescription.diagnosis.clone().unwrap_or_else(|| "Consultation prescription".to_string());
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
                                p { class: "ml-small ml-muted", "Issued {issued_date}" }
                                if !medicine_lines.is_empty() {
                                    p { class: "ml-small", {crate::i18n::tr(&language(), "Medicines")} }
                                    p { class: "ml-small ml-muted", "{medicine_lines}" }
                                }
                                if !prescription_instructions.is_empty() {
                                    p { class: "ml-small", "Instructions: {prescription_instructions}" }
                                }
                                if !prescription_follow_up.is_empty() {
                                    p { class: "ml-small", "Follow-up: {prescription_follow_up}" }
                                }
                                button {
                                    class: "ml-button ml-button--primary ml-button--block",
                                    onclick: move |_| {
                                        let client = api.read().as_ref().ok().cloned();
                                        let active_session = session();
                                        let doctor_url = option_env!("MEDLIVE_DOCTOR_SUPABASE_URL").unwrap_or("").to_string();
                                        let doctor_key = option_env!("MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY").unwrap_or("").to_string();
                                        let id = prescription_id.clone();
                                        spawn(async move {
                                            if let (Some(client), Some(active_session)) = (client, active_session) {
                                                match client.signed_prescription_url(&active_session, &doctor_url, &doctor_key, &id).await {
                                                    Ok((updated_session, url)) => {
                                                        session.set(Some(updated_session));
                                                        health_document_url.set(Some(url));
                                                    }
                                                    Err(err) => health_error.set(Some(err.to_string())),
                                                }
                                            }
                                        });
                                    }, {crate::i18n::tr(&language(), "Open prescription PDF")}
                                }
                            }
                            }
                        })}
                    }
                }
                if let Some(url) = health_document_url() {
                    div { class: "ml-card ml-list",
                        p { class: "ml-small ml-muted", {crate::i18n::tr(&language(), "This temporary document link expires after five minutes.")} }
                        a { class: "ml-button ml-button--primary ml-button--block", href: "{url}", target: "_blank", rel: "noopener", {crate::i18n::tr(&language(), "Open selected document")} }
                    }
                }
            }
        },
        UserTab::Profile => rsx! {
            section { class: "ml-main",
                div { class: "ml-page-top",
                    div { class: "ml-eyebrow", "ACCOUNT" }
                    h1 { class: "ml-page-heading", {crate::i18n::tr(&language(), "Your profile.")} }
                    p { class: "ml-page-description", {crate::i18n::tr(&language(), "Manage your contact details and account preferences.")} }
                }
                if profile().is_some() {
                    div { class: "ml-card ml-list",
                        div { class: "ml-doctor-row",
                            div { class: "ml-avatar", "{profile_initial}" }
                            div {
                                strong { "{profile_name}" }
                                p { class: "ml-small ml-muted", "{signed_in_email}" }
                            }
                        }
                        div { class: "ml-divider" }
                        div { class: "ml-profile-detail",
                            span { class: "ml-profile-label", {crate::i18n::tr(&language(), "Mobile number")} }
                            strong { "{profile_phone}" }
                        }
                        div { class: "ml-profile-detail",
                            span { class: "ml-profile-label", {crate::i18n::tr(&language(), "Date of birth")} }
                            strong { "{profile_dob}" }
                        }
                        div { class: "ml-profile-detail",
                            span { class: "ml-profile-label", {crate::i18n::tr(&language(), "Locality")} }
                            strong { "{profile_locality}" }
                        }
                        div { class: "ml-profile-detail",
                            span { class: "ml-profile-label", {crate::i18n::tr(&language(), "Saved doctors")} }
                            strong { "{favorite_doctors().len()}" }
                        }
                        button {
                            class: "ml-button ml-button--secondary ml-button--block",
                            onclick: move |_| {
                                if let Some(saved) = profile() {
                                    full_name.set(saved.full_name);
                                    phone.set(saved.phone.unwrap_or_default());
                                    date_of_birth.set(saved.date_of_birth.unwrap_or_default());
                                    locality.set(saved.locality.unwrap_or_default());
                                    is_new_profile.set(false);
                                    error.set(None);
                                    screen.set(Screen::CompleteProfile);
                                }
                            }, {crate::i18n::tr(&language(), "Edit profile")}
                        }
                        button {
                            class: "ml-button ml-button--danger ml-button--block",
                            disabled: is_loading(),
                            onclick: move |_| {
                                let active_session = session();
                                let api_client = api.read().clone();
                                is_loading.set(true);
                                spawn(async move {
                                    if let (Some(active_session), Ok(client)) = (active_session, api_client) {
                                        let _ = client.sign_out(&active_session).await;
                                    }
                                    session.set(None);
                                    profile.set(None);
                                    password.set(String::new());
                                    confirm_password.set(String::new());
                                    consultations.set(Vec::new());
                                    favorite_doctors.set(Vec::new());
                                    health_records.set(Vec::new());
                                    patient_prescriptions.set(Vec::new());
                                    upi_payment_intent.set(None);
                                    upi_payment_utr.set(String::new());
                                    upi_payment_error.set(None);
                                    upi_payment_notice.set(None);
                                    active_audio_call.set(None);
                                    audio_call_status.set("not connected".to_string());
                                    audio_call_error.set(String::new());
                                    audio_call_muted.set(false);
                                    selected_chat_id.set(None);
                                    chat_messages.set(Vec::new());
                                    chat_input.set(String::new());
                                    health_document_url.set(None);
                                    selected.set(UserTab::Home);
                                    error.set(None);
                                    consultation_error.set(None);
                                    health_error.set(None);
                                    notice.set(Some("You have been signed out on this device.".into()));
                                    screen.set(Screen::Welcome);
                                    is_loading.set(false);
                                });
                            }, {crate::i18n::tr(&language(), "Sign out")}
                        }
                    }
                } else {
                    div { class: "ml-card ml-empty", "Your profile has not been loaded yet." }
                }
                div { class: "ml-card ml-list",
                    h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "Settings")} }
                    label { class: "ml-settings-field",
                        span { {crate::i18n::tr(&language(), "Language")} }
                        select {
                            class: "ml-settings-select",
                            value: "{language}",
                            aria_label: {crate::i18n::tr(&language(), "Choose app language")},
                            onchange: move |event| {
                                let next_language = crate::i18n::Language::from_code(&event.value()).code().to_string();
                                language.set(next_language.clone());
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
                            option { value: "en", "English" }
                            option { value: "hi", "हिन्दी" }
                            option { value: "bn", "বাংলা" }
                        }
                    }
                    p { class: "ml-field-help", {crate::i18n::tr(&language(), "Your language preference is saved to your Medlive profile.")} }
                }
                div { class: "ml-card ml-list",
                    h2 { class: "ml-section-title", {crate::i18n::tr(&language(), "About and support")} }
                    div { class: "ml-profile-link-grid",
                        button { class: "ml-profile-link", onclick: move |_| info_page.set(Some("about".to_string())), {crate::i18n::tr(&language(), "About Medlive")} }
                        button { class: "ml-profile-link", onclick: move |_| info_page.set(Some("privacy".to_string())), {crate::i18n::tr(&language(), "Privacy policy")} }
                        button { class: "ml-profile-link", onclick: move |_| info_page.set(Some("terms".to_string())), {crate::i18n::tr(&language(), "Terms and conditions")} }
                        button { class: "ml-profile-link", onclick: move |_| { support_error.set(None); support_notice.set(None); info_page.set(Some("contact".to_string())); }, {crate::i18n::tr(&language(), "Contact us")} }
                    }
                    p { class: "ml-field-help", {crate::i18n::tr(&language(), "Legal pages are pre-release drafts and must be completed before public launch.")} }
                }
            }
        },
    };

    rsx! {
        style { "{styles}" }
        div { class: "ml-app",
            if auth_restoring() {
                section { class: "ml-session-restore",
                    img { class: "ml-session-logo", src: asset!("/assets/medlive-patient-icon.png"), alt: "Medlive" }
                    strong { "Medlive" }
                    p { class: "ml-small ml-muted", "Restoring your secure session…" }
                }
            } else if screen() == Screen::Main {
                header { class: "ml-topbar",
                    div { class: "ml-brand",
                        img { class: "ml-brand-logo", src: asset!("/assets/medlive-patient-icon.png"), alt: "Medlive" }
                        span { "{BRAND_NAME}" }
                    }
                    button {
                        class: "ml-avatar",
                        aria_label: {crate::i18n::tr(&language(), "Open profile")},
                        onclick: move |_| selected.set(UserTab::Profile),
                        "{profile_avatar}"
                    }
                }
                main {
                    if let Some(page_name) = info_page() {
                        if page_name == "contact" {
                            ContactPage {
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
                            }
                        }
                    } else {
                        {main_page}
                    }
                }
                nav { class: "ml-bottom-nav", aria_label: {crate::i18n::tr(&language(), "Main navigation")},
                    button { class: if selected() == UserTab::Home { "ml-nav-item is-active" } else { "ml-nav-item" }, aria_label: "Home", onclick: move |_| selected.set(UserTab::Home), span { class: "ml-nav-icon", "⌂" } span { {crate::i18n::text(&language(), "home")} } }
                    button { class: if selected() == UserTab::Doctors { "ml-nav-item is-active" } else { "ml-nav-item" }, aria_label: "Doctors", onclick: move |_| selected.set(UserTab::Doctors), span { class: "ml-nav-icon", "⌕" } span { {crate::i18n::text(&language(), "doctors")} } }
                    button { class: if selected() == UserTab::Activity { "ml-nav-item is-active" } else { "ml-nav-item" }, aria_label: "Activity", onclick: move |_| selected.set(UserTab::Activity), span { class: "ml-nav-icon", "↗" } span { {crate::i18n::text(&language(), "activity")} } }
                    button { class: if selected() == UserTab::Health { "ml-nav-item is-active" } else { "ml-nav-item" }, aria_label: "Health records", onclick: move |_| selected.set(UserTab::Health), span { class: "ml-nav-icon", "▤" } span { {crate::i18n::text(&language(), "health")} } }
                    button { class: if selected() == UserTab::Profile { "ml-nav-item is-active" } else { "ml-nav-item" }, aria_label: "Profile", onclick: move |_| selected.set(UserTab::Profile), span { class: "ml-nav-icon", "◉" } span { {crate::i18n::text(&language(), "profile")} } }
                }
            } else if let Some(page_name) = info_page() {
                InformationPage {
                    page: page_name,
                    on_back: move |_| info_page.set(None),
                }
            } else {
                {auth_page}
                div { class: "ml-main ml-auth-info-links",
                    div { class: "ml-profile-link-grid",
                        button { class: "ml-profile-link", onclick: move |_| info_page.set(Some("about".to_string())), {crate::i18n::tr(&language(), "About Medlive")} }
                        button { class: "ml-profile-link", onclick: move |_| info_page.set(Some("privacy".to_string())), {crate::i18n::tr(&language(), "Privacy policy")} }
                        button { class: "ml-profile-link", onclick: move |_| info_page.set(Some("terms".to_string())), {crate::i18n::tr(&language(), "Terms and conditions")} }
                    }
                }
            }
        }
    }
}

#[component]
fn AuthBackButton(language: String, on_click: EventHandler<()>) -> Element {
    rsx! {
        button { class: "ml-auth-back", onclick: move |_| on_click.call(()), {crate::i18n::tr(&language, "←  Back")} }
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
