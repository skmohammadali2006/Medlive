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
}

#[cfg(target_os = "android")]
#[manganis::ffi("src/android")]
extern "Kotlin" {
    pub type GeolocationPlugin;
    pub fn getCurrentPositionJson(this: &GeolocationPlugin, optionsJson: String) -> String;
    pub fn checkPermissionsJson(this: &GeolocationPlugin) -> String;
    pub fn requestPermissionsJson(this: &GeolocationPlugin, permissionsJson: String) -> String;
    pub fn readStoredSessionJson(this: &GeolocationPlugin) -> String;
    pub fn saveStoredSessionJson(this: &GeolocationPlugin, sessionJson: String) -> i32;
    pub fn clearStoredSession(this: &GeolocationPlugin) -> i32;
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub struct GeolocationPlugin;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
impl GeolocationPlugin {
    fn new() -> Result<Self> { Err(LocationError::UnsupportedPlatform) }
    fn check_permissions_json(&self) -> Result<String> { Err(LocationError::UnsupportedPlatform) }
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
}
