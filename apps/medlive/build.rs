use std::path::Path;

fn main() {
    println!("cargo:rerun-if-env-changed=MEDLIVE_SUPABASE_URL");
    println!("cargo:rerun-if-env-changed=MEDLIVE_SUPABASE_PUBLISHABLE_KEY");
    println!("cargo:rerun-if-env-changed=MEDLIVE_DOCTOR_SUPABASE_URL");
    println!("cargo:rerun-if-env-changed=MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY");
    println!("cargo:rerun-if-env-changed=MEDLIVE_KEY_BROKER_URL");

    // The .env file lives at the workspace root, not inside apps/medlive.
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR")
        .expect("Cargo provides CARGO_MANIFEST_DIR");
    let workspace_env = Path::new(&manifest_dir).join("../../.env");
    println!("cargo:rerun-if-changed={}", workspace_env.display());
    let _ = dotenvy::from_path(&workspace_env);

    // Values are public Supabase client configuration. Never add a service
    // role or secret key to this build configuration.
    for key in ["MEDLIVE_SUPABASE_URL", "MEDLIVE_SUPABASE_PUBLISHABLE_KEY", "MEDLIVE_DOCTOR_SUPABASE_URL", "MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY", "MEDLIVE_KEY_BROKER_URL"] {
        if let Ok(value) = std::env::var(key) {
            println!("cargo:rustc-env={key}={value}");
        }
    }
}
