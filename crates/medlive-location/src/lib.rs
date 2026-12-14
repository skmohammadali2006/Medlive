//! One-shot native geolocation for the Medlive Android and iOS applications.
//! This module requests permission only when the user explicitly starts a location action.

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum PermissionState {
    #[default]
    Prompt,
    PromptWithRationale,
    Granted,
    Denied,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionStatus {
    pub location: PermissionState,
    pub coarse_location: PermissionState,
}

/// Native physical activity permission + today's hardware step count snapshot.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStepSnapshot {
    pub available: bool,
    pub permission: PermissionState,
    pub today_steps: i64,
    pub hardware_total: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PositionOptions {
    pub enable_high_accuracy: bool,
    pub timeout: u32,
    pub maximum_age: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Coordinates {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy: f64,
    pub altitude_accuracy: Option<f64>,
    pub altitude: Option<f64>,
    pub speed: Option<f64>,
    pub heading: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub timestamp: u64,
    pub coords: Coordinates,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionType {
    Location,
    CoarseLocation,
}

pub type Result<T> = std::result::Result<T, LocationError>;

#[derive(Debug, Error)]
pub enum LocationError {
    #[error("Location JSON could not be parsed.")]
    Json(#[from] serde_json::Error),
    #[error("The location permission was denied.")]
    PermissionDenied,
    #[error("Location is unavailable: {0}")]
    LocationUnavailable(String),
    #[error("Native location is not supported on this platform.")]
    UnsupportedPlatform,
    #[error("Native location bridge failed: {0}")]
    Bridge(String),
}

// `manganis::ffi` wraps Android (`extern "Kotlin"`) errors in `String` and
// iOS/macOS (`extern "Swift"`) errors in `&'static str`.
impl From<String> for LocationError {
    fn from(message: String) -> Self {
        Self::Bridge(message)
    }
}

impl From<&'static str> for LocationError {
    fn from(message: &'static str) -> Self {
        Self::Bridge(message.to_string())
    }
}

pub struct Geolocation {
    plugin: Option<GeolocationPlugin>,
}

impl Geolocation {
    pub fn new() -> Self {
        Self { plugin: None }
    }

    fn get_plugin(&mut self) -> Result<&GeolocationPlugin> {
        if self.plugin.is_none() {
            self.plugin = Some(GeolocationPlugin::new()?);
        }
        self.plugin.as_ref().ok_or(LocationError::UnsupportedPlatform)
    }

    pub fn check_permissions(&mut self) -> Result<PermissionStatus> {
        let plugin = self.get_plugin()?;
        let raw = checkPermissionsJson(plugin)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn request_permissions(&mut self) -> Result<PermissionStatus> {
        let plugin = self.get_plugin()?;
        let raw = requestPermissionsJson(plugin, "null".to_string())?;
        let status: PermissionStatus = serde_json::from_str(&raw)?;
        Ok(status)
    }

    pub fn get_current_position_with_permission_request(
        &mut self,
        options: PositionOptions,
    ) -> Result<Position> {
        let current = self.check_permissions()?;
        let is_granted = current.location == PermissionState::Granted
            || current.coarse_location == PermissionState::Granted;
        if !is_granted {
            let requested = self.request_permissions()?;
            let is_granted_after_request = requested.location == PermissionState::Granted
                || requested.coarse_location == PermissionState::Granted;
            if !is_granted_after_request {
                // iOS permission callbacks are asynchronous. Return to the UI and
                // let the user tap again after responding to the system prompt.
                return Err(LocationError::PermissionDenied);
            }
        }
        self.get_current_position(options)
    }
    /// Runs the synchronous native bridge on a dedicated worker thread so
    /// mobile UI executors never wait for GPS callbacks or permission handling.
    pub async fn get_current_position_with_permission_request_async(
        options: PositionOptions,
    ) -> Result<Position> {
        let (sender, receiver) = futures_channel::oneshot::channel();
        std::thread::Builder::new()
            .name("medlive-location".to_string())
            .spawn(move || {
                let mut geolocation = Geolocation::new();
                let result = geolocation.get_current_position_with_permission_request(options);
                let _ = sender.send(result);
            })
            .map_err(|error| LocationError::Bridge(format!("Unable to start location worker: {error}")))?;

        receiver
            .await
            .map_err(|_| LocationError::Bridge("The location worker stopped unexpectedly.".to_string()))?
    }


    pub fn get_current_position(&mut self, options: PositionOptions) -> Result<Position> {
        let current = self.check_permissions()?;
        if current.location != PermissionState::Granted
            && current.coarse_location != PermissionState::Granted
        {
            return Err(LocationError::PermissionDenied);
        }
        let options_json = serde_json::to_string(&options)?;
        let plugin = self.get_plugin()?;
        let raw = getCurrentPositionJson(plugin, options_json)?;
        let value: serde_json::Value = serde_json::from_str(&raw)?;
        if let Some(message) = value.get("error").and_then(serde_json::Value::as_str) {
            return Err(LocationError::LocationUnavailable(message.to_string()));
        }
        let position: Position = serde_json::from_value(value)?;
        if !position.coords.latitude.is_finite()
            || !position.coords.longitude.is_finite()
            || !position.coords.accuracy.is_finite()
            || !(-90.0..=90.0).contains(&position.coords.latitude)
            || !(-180.0..=180.0).contains(&position.coords.longitude)
        {
            return Err(LocationError::LocationUnavailable("The device returned invalid coordinates.".into()));
        }
        Ok(position)
    }

    /// Reads current GPS position without triggering a system permission popup if permission isn't granted yet.
    pub async fn get_current_position_silent_async(options: PositionOptions) -> Result<Position> {
        let (sender, receiver) = futures_channel::oneshot::channel();
        std::thread::Builder::new()
            .name("medlive-silent-location".to_string())
            .spawn(move || {
                let mut geolocation = Geolocation::new();
                let result = geolocation.get_current_position(options);
                let _ = sender.send(result);
            })
            .map_err(|error| LocationError::Bridge(format!("Unable to start location worker: {error}")))?;

        receiver
            .await
            .map_err(|_| LocationError::Bridge("The location worker stopped unexpectedly.".to_string()))?
    }
}


/// Secure per-device storage for Supabase refresh sessions.
/// Android encrypts the payload with an Android Keystore AES-GCM key.
/// iOS stores the payload in Keychain with device-only accessibility.
pub struct SecureSessionStore {
    plugin: Option<GeolocationPlugin>,
}

impl SecureSessionStore {
    pub fn new() -> Self { Self { plugin: None } }

    fn get_plugin(&mut self) -> Result<&GeolocationPlugin> {
        if self.plugin.is_none() {
            self.plugin = Some(GeolocationPlugin::new()?);
        }
        self.plugin.as_ref().ok_or(LocationError::UnsupportedPlatform)
    }

    pub fn load(&mut self) -> Result<Option<String>> {
        let raw = readStoredSessionJson(self.get_plugin()?)?;
        if raw.trim().is_empty() { Ok(None) } else { Ok(Some(raw)) }
    }

    pub fn save(&mut self, session_json: &str) -> Result<()> {
        if session_json.is_empty() || session_json.len() > 64 * 1024 {
            return Err(LocationError::Bridge("The session payload is invalid.".into()));
        }
        if saveStoredSessionJson(self.get_plugin()?, session_json.to_string())? != 1 {
            return Err(LocationError::Bridge("The secure session could not be saved.".into()));
        }
        Ok(())
    }

    pub fn clear(&mut self) -> Result<()> {
        if clearStoredSession(self.get_plugin()?)? != 1 {
            return Err(LocationError::Bridge("The secure session could not be cleared.".into()));
        }
        Ok(())
    }

    /// Read the secure session on a worker thread so JNI and Android Keystore
    /// work never runs inside the first UI render/effect.
    pub async fn load_async() -> Result<Option<String>> {
        run_secure_session_task(|| {
            let mut store = Self::new();
            store.load()
        }).await
    }

    /// Persist session data away from the WebView/UI thread.
    pub async fn save_async(session_json: String) -> Result<()> {
        run_secure_session_task(move || {
            let mut store = Self::new();
            store.save(&session_json)
        }).await
    }

    /// Clear session data away from the WebView/UI thread.
    pub async fn clear_async() -> Result<()> {
        run_secure_session_task(|| {
            let mut store = Self::new();
            store.clear()
        }).await
    }
}

async fn run_secure_session_task<T>(
    operation: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T>
where
    T: Send + 'static,
{
    let (sender, receiver) = futures_channel::oneshot::channel();
    std::thread::Builder::new()
        .name("medlive-secure-session".to_string())
        .spawn(move || {
            let _ = sender.send(operation());
        })
        .map_err(|error| LocationError::Bridge(format!(
            "Unable to start secure session worker: {error}"
        )))?;

    receiver
        .await
        .map_err(|_| LocationError::Bridge(
            "The secure session worker stopped unexpectedly.".to_string()
        ))?
}

impl Default for SecureSessionStore {
    fn default() -> Self { Self::new() }
}

impl Default for Geolocation {
    fn default() -> Self { Self::new() }
}

// Manganis turns native bridge failures into Rust Results, so each call site
// must propagate errors with ?. Integer status codes avoid JNI Boolean ABI issues
// and keep the Kotlin, Swift and Rust declarations identical.
#[cfg(target_os = "ios")]
#[manganis::ffi("src/ios/plugin")]
extern "Swift" {
    pub type GeolocationPlugin;
    pub fn getCurrentPositionJson(this: &GeolocationPlugin, optionsJson: String) -> String;
    pub fn checkPermissionsJson(this: &GeolocationPlugin) -> String;
    pub fn requestPermissionsJson(this: &GeolocationPlugin, permissionsJson: String) -> String;
    pub fn readStoredSessionJson(this: &GeolocationPlugin) -> String;
    pub fn saveStoredSessionJson(this: &GeolocationPlugin, sessionJson: String) -> i32;
    pub fn clearStoredSession(this: &GeolocationPlugin) -> i32;
    pub fn openDocument(this: &GeolocationPlugin, documentUrl: String) -> i32;
    pub fn clearDocumentCache(this: &GeolocationPlugin) -> i32;
}

#[cfg(target_os = "android")]
#[allow(dead_code, unused_imports)]
mod android_plugin_manifest {
    // Keep the Manganis FFI metadata declaration so `dx` bundles
    // `crates/medlive-location/src/android` into Android APKs. Runtime JNI calls go
    // through `android_bridge` below so worker threads resolve classes via the Activity's
    // ClassLoader and always clear pending exceptions before detaching under CheckJNI.
    #[manganis::ffi("src/android")]
    extern "Kotlin" {
        pub type GeolocationPlugin;
    }
}

#[cfg(target_os = "android")]
mod android_bridge {
    use std::sync::OnceLock;

    use manganis::jni::JNIEnv;
    use manganis::jni::objects::{GlobalRef, JObject, JString, JValue, JValueOwned};

    const PLUGIN_CLASS_NAME: &str = "com.medlive.location.GeolocationPlugin";
    static PLUGIN_CLASS: OnceLock<GlobalRef> = OnceLock::new();

    struct PendingExceptionGuard<'a, 'local> {
        env: &'a mut JNIEnv<'local>,
    }

    impl Drop for PendingExceptionGuard<'_, '_> {
        fn drop(&mut self) {
            if self.env.exception_check().unwrap_or(false) {
                let _ = self.env.exception_clear();
            }
        }
    }

    /// Handle to a `com.medlive.location.GeolocationPlugin` JVM instance.
    pub struct GeolocationPlugin(super::android_plugin_manifest::GeolocationPlugin);

    impl GeolocationPlugin {
        /// Instantiate the Android plugin using the Activity's ClassLoader so native
        /// worker threads do not fall back to the JVM BootClassLoader.
        pub fn new() -> std::result::Result<Self, String> {
            with_cleared_activity(|env, activity| {
                let class_ref = load_plugin_class(env, activity)?;
                let instance = env
                    .new_object(
                        class_ref,
                        "(Landroid/app/Activity;)V",
                        &[JValue::Object(activity)],
                    )
                    .map_err(|error| format!("Failed to create {PLUGIN_CLASS_NAME}: {error:?}"))?;
                if instance.is_null() {
                    return Err(format!("{PLUGIN_CLASS_NAME} constructor returned null."));
                }
                let global = env
                    .new_global_ref(&instance)
                    .map_err(|error| format!("Failed to retain plugin instance: {error:?}"))?;
                Ok(Self(
                    super::android_plugin_manifest::GeolocationPlugin::from_global_ref(global),
                ))
            })
        }
    }

    fn with_cleared_activity<T>(
        operation: impl FnOnce(&mut JNIEnv<'_>, &JObject<'_>) -> std::result::Result<T, String>,
    ) -> std::result::Result<T, String> {
        let result = manganis::android::with_activity(|env, activity| {
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_clear();
            }
            let mut guard = PendingExceptionGuard { env };
            if activity.is_null() {
                return Some(Err("Android activity reference is unavailable.".to_string()));
            }
            Some(operation(&mut *guard.env, activity))
        });

        match result {
            Some(inner) => inner,
            None => Err("Failed to acquire Android JNI environment or activity.".to_string()),
        }
    }

    fn load_plugin_class(
        env: &mut JNIEnv<'_>,
        activity: &JObject<'_>,
    ) -> std::result::Result<&'static GlobalRef, String> {
        if let Some(cached) = PLUGIN_CLASS.get() {
            return Ok(cached);
        }

        let class_loader = env
            .call_method(activity, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
            .and_then(|value| value.l())
            .map_err(|error| format!("Failed to get Activity ClassLoader: {error:?}"))?;
        if class_loader.is_null() {
            return Err("Activity ClassLoader was null.".to_string());
        }

        let class_name = env
            .new_string(PLUGIN_CLASS_NAME)
            .map_err(|error| format!("Failed to allocate plugin class name: {error:?}"))?;
        let class_obj = env
            .call_method(
                &class_loader,
                "loadClass",
                "(Ljava/lang/String;)Ljava/lang/Class;",
                &[JValue::Object(&class_name)],
            )
            .and_then(|value| value.l())
            .map_err(|error| format!("Failed to load {PLUGIN_CLASS_NAME}: {error:?}"))?;
        if class_obj.is_null() {
            return Err(format!("ClassLoader returned null for {PLUGIN_CLASS_NAME}."));
        }

        let global = env
            .new_global_ref(&class_obj)
            .map_err(|error| format!("Failed to retain plugin class: {error:?}"))?;
        match PLUGIN_CLASS.set(global) {
            Ok(()) => PLUGIN_CLASS
                .get()
                .ok_or_else(|| "Failed to store cached plugin class.".to_string()),
            Err(duplicate) => {
                drop(duplicate);
                PLUGIN_CLASS
                    .get()
                    .ok_or_else(|| "Failed to read cached plugin class.".to_string())
            }
        }
    }

    fn call_plugin_raw<'local>(
        env: &mut JNIEnv<'local>,
        plugin: &GeolocationPlugin,
        method_name: &str,
        sig: &str,
        arg: Option<&str>,
    ) -> std::result::Result<JValueOwned<'local>, String> {
        match arg {
            Some(input) => {
                let jarg = env
                    .new_string(input)
                    .map_err(|error| format!("Failed to create JNI argument: {error:?}"))?;
                env.call_method(
                    plugin.0.as_obj(),
                    method_name,
                    sig,
                    &[JValue::Object(&jarg)],
                )
            }
            None => env.call_method(plugin.0.as_obj(), method_name, sig, &[]),
        }
        .map_err(|error| format!("JNI call to {method_name} failed: {error:?}"))
    }

    fn call_string_method(
        plugin: &GeolocationPlugin,
        method_name: &str,
        arg: Option<&str>,
    ) -> std::result::Result<String, String> {
        let sig = if arg.is_some() {
            "(Ljava/lang/String;)Ljava/lang/String;"
        } else {
            "()Ljava/lang/String;"
        };
        with_cleared_activity(|env, _| {
            let value = call_plugin_raw(env, plugin, method_name, sig, arg)?;
            let obj = value
                .l()
                .map_err(|error| format!("Invalid object return from {method_name}: {error:?}"))?;
            if obj.is_null() {
                return Ok(String::new());
            }
            let jstr = JString::from(obj);
            let text: String = env
                .get_string(&jstr)
                .map_err(|error| format!("Failed to read string from {method_name}: {error:?}"))?
                .into();
            Ok(text)
        })
    }

    fn call_i32_method(
        plugin: &GeolocationPlugin,
        method_name: &str,
        arg: Option<&str>,
    ) -> std::result::Result<i32, String> {
        let sig = if arg.is_some() {
            "(Ljava/lang/String;)I"
        } else {
            "()I"
        };
        with_cleared_activity(|env, _| {
            call_plugin_raw(env, plugin, method_name, sig, arg)?
                .i()
                .map_err(|error| format!("Invalid integer return from {method_name}: {error:?}"))
        })
    }

    #[allow(non_snake_case)]
    pub(super) fn getCurrentPositionJson(
        plugin: &GeolocationPlugin,
        options_json: String,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "getCurrentPositionJson", Some(&options_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn checkPermissionsJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "checkPermissionsJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn requestPermissionsJson(
        plugin: &GeolocationPlugin,
        permissions_json: String,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "requestPermissionsJson", Some(&permissions_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn readStoredSessionJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "readStoredSessionJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn saveStoredSessionJson(
        plugin: &GeolocationPlugin,
        session_json: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "saveStoredSessionJson", Some(&session_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn clearStoredSession(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "clearStoredSession", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn openDialer(
        plugin: &GeolocationPlugin,
        phone_number: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "openDialer", Some(&phone_number))
    }

    #[allow(non_snake_case)]
    pub(super) fn openEmail(
        plugin: &GeolocationPlugin,
        email_address: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "openEmail", Some(&email_address))
    }

    #[allow(non_snake_case)]
    pub(super) fn openDocument(
        plugin: &GeolocationPlugin,
        document_url: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "openDocument", Some(&document_url))
    }

    #[allow(non_snake_case)]
    pub(super) fn clearDocumentCache(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "clearDocumentCache", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn installBackHandler(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "installBackHandler", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn moveTaskToBack(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "moveTaskToBack", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn pickFileJson(
        plugin: &GeolocationPlugin,
        options_json: String,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "pickFileJson", Some(&options_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn detectCurrentLocalityJson(
        plugin: &GeolocationPlugin,
        options_json: String,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "detectCurrentLocalityJson", Some(&options_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn checkActivityPermissionJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "checkActivityPermissionJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn requestActivityPermissionJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "requestActivityPermissionJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn readDeviceTodayStepsJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "readDeviceTodayStepsJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn checkNotificationPermissionJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "checkNotificationPermissionJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn requestNotificationPermissionJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "requestNotificationPermissionJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn initFcmAndGetTokenJson(
        plugin: &GeolocationPlugin,
        firebase_config_json: String,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "initFcmAndGetTokenJson", Some(&firebase_config_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn consumePendingPushIntentJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "consumePendingPushIntentJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn getWalkReminderSettingsJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "getWalkReminderSettingsJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn scheduleWalkReminderJson(
        plugin: &GeolocationPlugin,
        config_json: String,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "scheduleWalkReminderJson", Some(&config_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn showLocalNotificationJson(
        plugin: &GeolocationPlugin,
        payload_json: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "showLocalNotificationJson", Some(&payload_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn checkMicrophonePermissionJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "checkMicrophonePermissionJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn requestMicrophonePermissionJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<String, String> {
        call_string_method(plugin, "requestMicrophonePermissionJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn startNativeCallRingtoneJson(
        plugin: &GeolocationPlugin,
        payload_json: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "startNativeCallRingtoneJson", Some(&payload_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn stopNativeCallRingtoneJson(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "stopNativeCallRingtoneJson", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn setAudioCommunicationModeJson(
        plugin: &GeolocationPlugin,
        config_json: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "setAudioCommunicationModeJson", Some(&config_json))
    }

    #[allow(non_snake_case)]
    pub(super) fn hasCompletedOnboarding(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "hasCompletedOnboarding", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn markCompletedOnboarding(
        plugin: &GeolocationPlugin,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "markCompletedOnboarding", None)
    }

    #[allow(non_snake_case)]
    pub(super) fn claimUnseenNotificationId(
        plugin: &GeolocationPlugin,
        notification_id: String,
    ) -> std::result::Result<i32, String> {
        call_i32_method(plugin, "claimUnseenNotificationId", Some(&notification_id))
    }
}

fn coordinates_are_valid(latitude: f64, longitude: f64) -> bool {
    latitude.is_finite()
        && (-90.0..=90.0).contains(&latitude)
        && longitude.is_finite()
        && (-180.0..=180.0).contains(&longitude)
}

/// Live GPS position with human-readable locality label.
#[derive(Debug, Clone)]
pub struct DetectedLocality {
    pub latitude: f64,
    pub longitude: f64,
    pub label: String,
}

/// Detects current device GPS coordinates and resolves a clean neighbourhood/city label.
pub async fn detect_current_locality_async(options: PositionOptions) -> Result<DetectedLocality> {
    #[cfg(target_os = "android")]
    {
        let options_json = serde_json::to_string(&options)?;
        let (sender, receiver) = futures_channel::oneshot::channel();
        std::thread::Builder::new()
            .name("medlive-locality".to_string())
            .spawn(move || {
                let res = (|| -> Result<DetectedLocality> {
                    let mut geo = Geolocation::new();
                    let current = geo.check_permissions()?;
                    let granted = current.location == PermissionState::Granted
                        || current.coarse_location == PermissionState::Granted;
                    if !granted {
                        let req = geo.request_permissions()?;
                        if req.location != PermissionState::Granted
                            && req.coarse_location != PermissionState::Granted
                        {
                            return Err(LocationError::PermissionDenied);
                        }
                    }
                    let plugin = geo.get_plugin()?;
                    let raw = android_bridge::detectCurrentLocalityJson(plugin, options_json)?;
                    let val: serde_json::Value = serde_json::from_str(&raw)?;
                    if let Some(msg) = val.get("error").and_then(serde_json::Value::as_str) {
                        return Err(LocationError::LocationUnavailable(msg.to_string()));
                    }
                    let lat = val.get("latitude").and_then(serde_json::Value::as_f64).ok_or_else(|| LocationError::LocationUnavailable("Missing latitude.".into()))?;
                    let lng = val.get("longitude").and_then(serde_json::Value::as_f64).ok_or_else(|| LocationError::LocationUnavailable("Missing longitude.".into()))?;
                    if !coordinates_are_valid(lat, lng) {
                        return Err(LocationError::LocationUnavailable("GPS returned invalid latitude or longitude.".into()));
                    }
                    let label = val.get("label").and_then(serde_json::Value::as_str).unwrap_or("Live GPS").to_string();
                    Ok(DetectedLocality {
                        latitude: lat,
                        longitude: lng,
                        label,
                    })
                })();
                let _ = sender.send(res);
            })
            .map_err(|e| LocationError::Bridge(format!("Unable to start location worker: {e}")))?;

        receiver
            .await
            .map_err(|_| LocationError::Bridge("Location detection interrupted.".into()))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let pos = Geolocation::get_current_position_with_permission_request_async(options).await?;
        if !coordinates_are_valid(pos.coords.latitude, pos.coords.longitude) {
            return Err(LocationError::LocationUnavailable("GPS returned invalid latitude or longitude.".into()));
        }
        let label = format!("{:.4}, {:.4}", pos.coords.latitude, pos.coords.longitude);
        Ok(DetectedLocality {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            label,
        })
    }
}

/// Result returned from the native Android document picker bridge.
#[derive(Debug, Clone)]
pub struct PickedFile {
    pub name: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

/// Returns true on Android where native SAF document picking bypasses broken WebView `<input type="file">`.
pub fn is_native_file_picker_available() -> bool {
    cfg!(target_os = "android")
}

#[cfg(any(target_os = "android", test))]
fn decode_base64_clean(input: &str) -> std::result::Result<Vec<u8>, LocationError> {
    fn decode_char(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let bytes: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if !bytes.len().is_multiple_of(4) {
        return Err(LocationError::Bridge("Invalid base64 payload from file picker.".into()));
    }

    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.as_chunks::<4>().0 {
        let a = decode_char(chunk[0]).ok_or_else(|| LocationError::Bridge("Corrupt base64 data.".into()))?;
        let b = decode_char(chunk[1]).ok_or_else(|| LocationError::Bridge("Corrupt base64 data.".into()))?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = decode_char(chunk[2]).ok_or_else(|| LocationError::Bridge("Corrupt base64 data.".into()))?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = decode_char(chunk[3]).ok_or_else(|| LocationError::Bridge("Corrupt base64 data.".into()))?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

/// Launches the native Android document picker (`ACTION_OPEN_DOCUMENT`) off the UI thread.
/// Returns `Ok(None)` when the user cancels selection.
pub async fn pick_file_async(accept_mime_types: &[&str], max_bytes: usize) -> Result<Option<PickedFile>> {
    #[cfg(target_os = "android")]
    {
        let accept_csv = accept_mime_types.join(",");
        let payload = serde_json::json!({
            "acceptCsv": accept_csv,
            "maxBytes": max_bytes,
        })
        .to_string();
        let (sender, receiver) = futures_channel::oneshot::channel();
        std::thread::Builder::new()
            .name("medlive-file-picker".to_string())
            .spawn(move || {
                let res = (|| -> Result<Option<PickedFile>> {
                    let plugin = GeolocationPlugin::new()?;
                    let raw = android_bridge::pickFileJson(&plugin, payload)?;
                    let val: serde_json::Value = serde_json::from_str(&raw)?;
                    if val.get("cancelled").and_then(serde_json::Value::as_bool) == Some(true) {
                        return Ok(None);
                    }
                    if let Some(msg) = val.get("error").and_then(serde_json::Value::as_str) {
                        return Err(LocationError::Bridge(msg.to_string()));
                    }
                    let name = val
                        .get("name")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("document")
                        .to_string();
                    let mime_type = val
                        .get("mimeType")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("application/octet-stream")
                        .to_string();
                    let b64 = val
                        .get("base64")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("");
                    let bytes = decode_base64_clean(b64)?;
                    if bytes.is_empty() || bytes.len() > max_bytes {
                        let mb = max_bytes / (1024 * 1024);
                        return Err(LocationError::Bridge(format!("Files must be smaller than {mb} MB.")));
                    }
                    Ok(Some(PickedFile { name, mime_type, bytes }))
                })();
                let _ = sender.send(res);
            })
            .map_err(|err| LocationError::Bridge(format!("Unable to open file picker: {err}")))?;

        receiver
            .await
            .map_err(|_| LocationError::Bridge("File selection interrupted.".to_string()))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (accept_mime_types, max_bytes);
        Err(LocationError::UnsupportedPlatform)
    }
}

/// Launches the native Android phone dialer pre-filled with `phone`.
/// Returns `true` when handled natively (Android), `false` otherwise so
/// standard `tel:` links continue working on web/desktop.
pub fn open_dialer(phone: &str) -> bool {
    #[cfg(target_os = "android")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(android_bridge::openDialer(&plugin, phone.to_string()), Ok(1));
        }
        false
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = phone;
        false
    }
}

/// Open the device's default email app addressed to `email`. Returns `true` when launched natively.
pub fn open_email(email: &str) -> bool {
    #[cfg(target_os = "android")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(android_bridge::openEmail(&plugin, email.to_string()), Ok(1));
        }
        false
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = email;
        false
    }
}

/// Open an HTTPS document in a native document/browser handler where available.
/// Decrypted data: URLs remain in the app WebView fallback on iOS and use FileProvider on Android.
pub fn open_document(url: &str) -> bool {
    #[cfg(target_os = "android")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(android_bridge::openDocument(&plugin, url.to_string()), Ok(1));
        }
        false
    }
    #[cfg(target_os = "ios")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(openDocument(&plugin, url.to_string()), Ok(1));
        }
        false
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = url;
        false
    }
}

/// Remove decrypted document copies from the app cache during sign-out.
pub fn clear_document_cache() -> bool {
    #[cfg(target_os = "android")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(android_bridge::clearDocumentCache(&plugin), Ok(1));
        }
        false
    }
    #[cfg(target_os = "ios")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(clearDocumentCache(&plugin), Ok(1));
        }
        false
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        true
    }
}

/// Installs the Android hardware/gesture back-button interceptor so pressing
/// Back dispatches a `medlive-back` DOM event instead of closing the app.
pub fn install_back_handler() -> bool {
    #[cfg(target_os = "android")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(android_bridge::installBackHandler(&plugin), Ok(1));
        }
        false
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

/// Moves the Android task to the background when the user presses Back on a root screen.
pub fn move_task_to_back() -> bool {
    #[cfg(target_os = "android")]
    {
        if let Ok(plugin) = GeolocationPlugin::new() {
            return matches!(android_bridge::moveTaskToBack(&plugin), Ok(1));
        }
        false
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

#[cfg(any(target_os = "android", test))]
fn parse_device_step_snapshot(raw: &str) -> Result<DeviceStepSnapshot> {
    Ok(serde_json::from_str::<DeviceStepSnapshot>(raw)?)
}

#[cfg(target_os = "android")]
async fn run_step_bridge_async<F>(op: F) -> Result<DeviceStepSnapshot>
where
    F: FnOnce(&GeolocationPlugin) -> std::result::Result<String, String> + Send + 'static,
{
    let (sender, receiver) = futures_channel::oneshot::channel();
    std::thread::Builder::new()
        .name("medlive-steps".to_string())
        .spawn(move || {
            let res = (|| -> Result<DeviceStepSnapshot> {
                let plugin = GeolocationPlugin::new()?;
                let raw = op(&plugin).map_err(LocationError::Bridge)?;
                parse_device_step_snapshot(&raw)
            })();
            let _ = sender.send(res);
        })
        .map_err(|err| LocationError::Bridge(format!("Unable to read step sensor: {err}")))?;

    receiver
        .await
        .map_err(|_| LocationError::Bridge("Step sensor request interrupted.".to_string()))?
}

/// Checks Android `ACTIVITY_RECOGNITION` permission and step counter sensor availability.
pub async fn check_activity_permission_async() -> Result<DeviceStepSnapshot> {
    #[cfg(target_os = "android")]
    {
        run_step_bridge_async(|plugin| android_bridge::checkActivityPermissionJson(plugin)).await
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(DeviceStepSnapshot::default())
    }
}

/// Requests Android `ACTIVITY_RECOGNITION` permission without blocking the UI thread.
pub async fn request_activity_permission_async() -> Result<DeviceStepSnapshot> {
    #[cfg(target_os = "android")]
    {
        run_step_bridge_async(|plugin| android_bridge::requestActivityPermissionJson(plugin)).await
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(DeviceStepSnapshot::default())
    }
}

/// Reads today's step count from the Android hardware `TYPE_STEP_COUNTER` sensor.
pub async fn read_device_today_steps_async() -> Result<DeviceStepSnapshot> {
    #[cfg(target_os = "android")]
    {
        run_step_bridge_async(|plugin| android_bridge::readDeviceTodayStepsJson(plugin)).await
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(DeviceStepSnapshot::default())
    }
}

/// Checks whether Android notification delivery (`POST_NOTIFICATIONS`) is granted.
pub async fn check_notification_permission_async() -> bool {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-notif-check".to_string())
            .spawn(move || {
                let granted = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::checkNotificationPermissionJson(&p).ok())
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                    .and_then(|v| v.get("granted").and_then(serde_json::Value::as_bool))
                    .unwrap_or(false);
                let _ = sender.send(granted);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

/// Requests Android `POST_NOTIFICATIONS` runtime permission on Android 13+ (no-op on older versions).
pub async fn request_notification_permission_async() -> bool {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-notif-req".to_string())
            .spawn(move || {
                let granted = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::requestNotificationPermissionJson(&p).ok())
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                    .and_then(|v| v.get("granted").and_then(serde_json::Value::as_bool))
                    .unwrap_or(false);
                let _ = sender.send(granted);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

/// Initializes Firebase Messaging with build/runtime options and returns the FCM device token (`Ok(None)` if unconfigured).
pub async fn init_fcm_and_get_token_async(
    project_id: &str,
    api_key: &str,
    application_id: &str,
    messaging_sender_id: &str,
) -> Result<Option<String>> {
    #[cfg(target_os = "android")]
    {
        let cfg = serde_json::json!({
            "projectId": project_id,
            "apiKey": api_key,
            "applicationId": application_id,
            "messagingSenderId": messaging_sender_id,
        })
        .to_string();
        let (sender, receiver) = futures_channel::oneshot::channel();
        std::thread::Builder::new()
            .name("medlive-fcm-init".to_string())
            .spawn(move || {
                let res = (|| -> Result<Option<String>> {
                    let plugin = GeolocationPlugin::new()?;
                    let raw = android_bridge::initFcmAndGetTokenJson(&plugin, cfg)?;
                    let val: serde_json::Value = serde_json::from_str(&raw)?;
                    let token = val
                        .get("token")
                        .and_then(serde_json::Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    if token.is_none() {
                        if let Some(err) = val.get("error").and_then(serde_json::Value::as_str) {
                            return Err(LocationError::Bridge(err.to_string()));
                        }
                    }
                    Ok(token)
                })();
                let _ = sender.send(res);
            })
            .map_err(|err| LocationError::Bridge(format!("Unable to initialize push notifications: {err}")))?;

        receiver
            .await
            .map_err(|_| LocationError::Bridge("FCM initialization interrupted.".to_string()))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (project_id, api_key, application_id, messaging_sender_id);
        Ok(None)
    }
}

/// Parsed push event delivered via native FCM background service or foreground JS bridge.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct PushNotificationEvent {
    #[serde(default)]
    pub notification_type: String,
    #[serde(default)]
    pub consultation_id: String,
    #[serde(default)]
    pub call_session_id: String,
    #[serde(default)]
    pub room_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub fcm_token: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub deep_link: String,
    #[serde(default)]
    pub tapped: bool,
}

/// Persisted daily Walk & Earn local reminder schedule settings.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct WalkReminderSettings {
    pub enabled: bool,
    pub hour: i32,
    pub minute: i32,
}

impl Default for WalkReminderSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            hour: 8,
            minute: 0,
        }
    }
}

/// Reads the current daily Walk & Earn reminder schedule from Android preferences.
pub async fn get_walk_reminder_settings_async() -> WalkReminderSettings {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-walk-rem-get".to_string())
            .spawn(move || {
                let settings = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::getWalkReminderSettingsJson(&p).ok())
                    .and_then(|raw| serde_json::from_str::<WalkReminderSettings>(&raw).ok())
                    .unwrap_or_default();
                let _ = sender.send(settings);
            })
            .is_err()
        {
            return WalkReminderSettings::default();
        }
        receiver.await.unwrap_or_default()
    }
    #[cfg(not(target_os = "android"))]
    {
        WalkReminderSettings::default()
    }
}

/// Enables, disables, or reschedules five daily Walk & Earn reminders in Indian Standard Time.
pub async fn schedule_walk_reminder_async(
    enabled: bool,
    hour: i32,
    minute: i32,
    daily_goal: i32,
) -> WalkReminderSettings {
    #[cfg(target_os = "android")]
    {
        let cfg = serde_json::json!({
            "enabled": enabled,
            "hour": hour,
            "minute": minute,
            "dailyGoal": daily_goal,
        })
        .to_string();
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-walk-rem-set".to_string())
            .spawn(move || {
                let settings = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::scheduleWalkReminderJson(&p, cfg).ok())
                    .and_then(|raw| serde_json::from_str::<WalkReminderSettings>(&raw).ok())
                    .unwrap_or(WalkReminderSettings { enabled, hour, minute });
                let _ = sender.send(settings);
            })
            .is_err()
        {
            return WalkReminderSettings { enabled, hour, minute };
        }
        receiver.await.unwrap_or(WalkReminderSettings { enabled, hour, minute })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = daily_goal;
        WalkReminderSettings { enabled, hour, minute }
    }
}

static ONBOARDING_COMPLETED_FALLBACK: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Returns whether this app installation has completed or skipped first-time onboarding.
pub async fn has_completed_onboarding_async() -> bool {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-onboard-get".to_string())
            .spawn(move || {
                let done = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::hasCompletedOnboarding(&p).ok())
                    == Some(1);
                let _ = sender.send(done);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        ONBOARDING_COMPLETED_FALLBACK.load(std::sync::atomic::Ordering::Relaxed)
    }
}

/// Persists completion of the 3-slide first-time onboarding flow on this device.
pub async fn mark_completed_onboarding_async() -> bool {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-onboard-set".to_string())
            .spawn(move || {
                let ok = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::markCompletedOnboarding(&p).ok())
                    == Some(1);
                let _ = sender.send(ok);
            })
            .is_ok()
        {
            return receiver.await.unwrap_or(false);
        }
        false
    }
    #[cfg(not(target_os = "android"))]
    {
        ONBOARDING_COMPLETED_FALLBACK.store(true, std::sync::atomic::Ordering::Relaxed);
        true
    }
}

#[cfg(not(target_os = "android"))]
static SEEN_NOTIF_IDS_FALLBACK: std::sync::OnceLock<std::sync::Mutex<Vec<String>>> =
    std::sync::OnceLock::new();

/// Claims a notification/campaign ID once persistently so dual-delivery push + poll never duplicate alerts.
pub async fn claim_unseen_notification_id_async(notification_id: &str) -> bool {
    let clean = notification_id.trim().to_string();
    if clean.is_empty() {
        return false;
    }
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-claim-notif".to_string())
            .spawn(move || {
                let claimed = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::claimUnseenNotificationId(&p, clean).ok())
                    == Some(1);
                let _ = sender.send(claimed);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        let store = SEEN_NOTIF_IDS_FALLBACK.get_or_init(|| std::sync::Mutex::new(Vec::new()));
        let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
        if guard.iter().any(|existing| existing == &clean) {
            return false;
        }
        guard.insert(0, clean);
        guard.truncate(120);
        true
    }
}

/// Displays a local Android notification with optional urgent ringtone override.
pub async fn show_local_notification_with_priority_async(
    notification_type: &str,
    title: &str,
    body: &str,
    deep_link: &str,
    urgent: bool,
) -> bool {
    #[cfg(target_os = "android")]
    {
        let payload = serde_json::json!({
            "notificationType": notification_type,
            "title": title,
            "body": body,
            "deepLink": deep_link,
            "urgent": urgent,
        })
        .to_string();
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-local-notif".to_string())
            .spawn(move || {
                let ok = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::showLocalNotificationJson(&p, payload).ok())
                    == Some(1);
                let _ = sender.send(ok);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (notification_type, title, body, deep_link, urgent);
        false
    }
}

/// Displays a local Android notification (e.g., Walk & Earn milestone or payout confirmation).
pub async fn show_local_notification_async(
    notification_type: &str,
    title: &str,
    body: &str,
    deep_link: &str,
) -> bool {
    show_local_notification_with_priority_async(notification_type, title, body, deep_link, false).await
}

/// Checks whether Android `RECORD_AUDIO` runtime permission is granted.
pub async fn check_microphone_permission_async() -> bool {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-mic-check".to_string())
            .spawn(move || {
                let granted = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::checkMicrophonePermissionJson(&p).ok())
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                    .and_then(|v| v.get("granted").and_then(serde_json::Value::as_bool))
                    .unwrap_or(false);
                let _ = sender.send(granted);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        true
    }
}

/// Requests Android `RECORD_AUDIO` runtime permission if not yet granted.
pub async fn request_microphone_permission_async() -> bool {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-mic-req".to_string())
            .spawn(move || {
                let granted = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::requestMicrophonePermissionJson(&p).ok())
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                    .and_then(|v| v.get("granted").and_then(serde_json::Value::as_bool))
                    .unwrap_or(false);
                let _ = sender.send(granted);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        true
    }
}

/// Plays the native Android ringtone and vibration (plus optional urgent call alert) bypassing WebView autoplay limits.
pub async fn start_native_call_ringtone_async(
    ring_key: &str,
    notification_type: &str,
    title: &str,
    body: &str,
    consultation_id: &str,
) -> bool {
    #[cfg(target_os = "android")]
    {
        let payload = serde_json::json!({
            "key": ring_key,
            "notificationType": notification_type,
            "title": title,
            "body": body,
            "consultationId": consultation_id,
        })
        .to_string();
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-ring-start".to_string())
            .spawn(move || {
                let ok = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::startNativeCallRingtoneJson(&p, payload).ok())
                    == Some(1);
                let _ = sender.send(ok);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (ring_key, notification_type, title, body, consultation_id);
        false
    }
}

/// Stops any active native Android ringtone and vibration immediately.
pub async fn stop_native_call_ringtone_async() -> bool {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-ring-stop".to_string())
            .spawn(move || {
                let ok = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::stopNativeCallRingtoneJson(&p).ok())
                    == Some(1);
                let _ = sender.send(ok);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        false
    }
}

/// Configures Android audio routing for voice communication (`MODE_IN_COMMUNICATION`) during WebRTC calls.
pub async fn set_audio_communication_mode_async(in_call: bool, speaker_on: bool) -> bool {
    #[cfg(target_os = "android")]
    {
        let cfg = serde_json::json!({
            "inCall": in_call,
            "speakerOn": speaker_on,
        })
        .to_string();
        let (sender, receiver) = futures_channel::oneshot::channel();
        if std::thread::Builder::new()
            .name("medlive-audio-mode".to_string())
            .spawn(move || {
                let ok = GeolocationPlugin::new()
                    .ok()
                    .and_then(|p| android_bridge::setAudioCommunicationModeJson(&p, cfg).ok())
                    == Some(1);
                let _ = sender.send(ok);
            })
            .is_err()
        {
            return false;
        }
        receiver.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (in_call, speaker_on);
        false
    }
}

/// Parses a JSON payload emitted by `MedliveFirebaseMessagingService` or `consume_pending_push_intent`.
pub fn parse_push_event(raw: &str) -> Option<PushNotificationEvent> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str::<PushNotificationEvent>(trimmed).ok()
}

/// Consumes any pending notification payload saved when the user tapped a notification to launch the app.
pub fn consume_pending_push_intent() -> Option<String> {
    #[cfg(target_os = "android")]
    {
        let plugin = GeolocationPlugin::new().ok()?;
        let raw = android_bridge::consumePendingPushIntentJson(&plugin).ok()?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        None
    }
}

#[cfg(target_os = "android")]
pub use android_bridge::GeolocationPlugin;

#[cfg(target_os = "android")]
use android_bridge::{
    checkPermissionsJson, clearStoredSession, getCurrentPositionJson, readStoredSessionJson,
    requestPermissionsJson, saveStoredSessionJson,
};

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub struct GeolocationPlugin;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
impl GeolocationPlugin {
    fn new() -> Result<Self> { Err(LocationError::UnsupportedPlatform) }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[allow(non_snake_case)]
fn checkPermissionsJson(_: &GeolocationPlugin) -> Result<String> {
    Err(LocationError::UnsupportedPlatform)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[allow(non_snake_case)]
fn requestPermissionsJson(_: &GeolocationPlugin, _: String) -> Result<String> {
    Err(LocationError::UnsupportedPlatform)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[allow(non_snake_case)]
fn getCurrentPositionJson(_: &GeolocationPlugin, _: String) -> Result<String> {
    Err(LocationError::UnsupportedPlatform)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[allow(non_snake_case)]
fn readStoredSessionJson(_: &GeolocationPlugin) -> Result<String> {
    Err(LocationError::UnsupportedPlatform)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[allow(non_snake_case)]
fn saveStoredSessionJson(_: &GeolocationPlugin, _: String) -> Result<i32> {
    Err(LocationError::UnsupportedPlatform)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[allow(non_snake_case)]
fn clearStoredSession(_: &GeolocationPlugin) -> Result<i32> {
    Err(LocationError::UnsupportedPlatform)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locality_coordinates_reject_non_finite_and_out_of_range_values() {
        assert!(coordinates_are_valid(0.0, 0.0));
        assert!(coordinates_are_valid(90.0, 180.0));
        assert!(coordinates_are_valid(-90.0, -180.0));
        assert!(!coordinates_are_valid(90.0001, 0.0));
        assert!(!coordinates_are_valid(0.0, -180.0001));
        assert!(!coordinates_are_valid(f64::NAN, 0.0));
        assert!(!coordinates_are_valid(0.0, f64::INFINITY));
    }

    #[test]
    fn converts_android_bridge_error_string() {
        let err: LocationError = "Failed to get JNI environment".to_string().into();
        match err {
            LocationError::Bridge(message) => {
                assert_eq!(message, "Failed to get JNI environment");
            }
            other => panic!("unexpected location error variant: {other:?}"),
        }
    }

    #[test]
    fn converts_ios_bridge_error_str() {
        let err: LocationError = "Swift framework not found".into();
        match err {
            LocationError::Bridge(message) => {
                assert_eq!(message, "Swift framework not found");
            }
            other => panic!("unexpected location error variant: {other:?}"),
        }
    }

    #[test]
    fn decodes_base64_file_payload() {
        assert_eq!(decode_base64_clean("SGVsbG8=").unwrap(), b"Hello");
        assert_eq!(decode_base64_clean("TWVkbGl2ZQ==").unwrap(), b"Medlive");
        assert!(decode_base64_clean("bad").is_err());
    }

    #[test]
    fn parses_device_step_snapshot_json() {
        let snap = parse_device_step_snapshot(
            r#"{"available":true,"permission":"granted","todaySteps":3450,"hardwareTotal":182340}"#,
        )
        .unwrap();
        assert!(snap.available);
        assert_eq!(snap.permission, PermissionState::Granted);
        assert_eq!(snap.today_steps, 3450);
        assert_eq!(snap.hardware_total, 182340);
    }

    #[test]
    fn parses_fcm_push_event_payloads() {
        let live = parse_push_event(
            r#"{"notification_type":"incoming_offer","consultation_id":"abc-123","title":"Incoming","body":"Patient waiting"}"#,
        )
        .unwrap();
        assert_eq!(live.notification_type, "incoming_offer");
        assert_eq!(live.consultation_id, "abc-123");
        assert!(!live.tapped);

        let tapped = parse_push_event(
            r#"{"notification_type":"incoming_call","consultation_id":"abc-456","call_session_id":"c-1","tapped":true}"#,
        )
        .unwrap();
        assert_eq!(tapped.notification_type, "incoming_call");
        assert_eq!(tapped.call_session_id, "c-1");
        assert!(tapped.tapped);

        assert!(parse_push_event("   ").is_none());
    }
}
