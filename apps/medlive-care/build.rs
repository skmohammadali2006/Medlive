use std::path::Path;

const CLIENT_CONFIG_KEYS: &[&str] = &[
    "MEDLIVE_DOCTOR_SUPABASE_URL",
    "MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY",
    "MEDLIVE_KEY_BROKER_URL",
    "MEDLIVE_FIREBASE_PROJECT_ID",
    "MEDLIVE_FIREBASE_API_KEY",
    "MEDLIVE_FIREBASE_MESSAGING_SENDER_ID",
    "MEDLIVE_DOCTOR_FIREBASE_APP_ID",
];

fn main() {
    for key in CLIENT_CONFIG_KEYS {
        println!("cargo:rerun-if-env-changed={key}");
    }

    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("Cargo provides CARGO_MANIFEST_DIR");
    let workspace_env = Path::new(&manifest_dir).join("../../.env");
    println!("cargo:rerun-if-changed={}", workspace_env.display());
    let _ = dotenvy::from_path(&workspace_env);

    // Only public client configuration is embedded. Never pass service-role keys here.
    for key in CLIENT_CONFIG_KEYS {
        if let Ok(value) = std::env::var(key) {
            println!("cargo:rustc-env={key}={value}");
        }
    }
}
