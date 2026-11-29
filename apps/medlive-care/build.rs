use std::path::Path;

fn main() {
    for key in ["MEDLIVE_DOCTOR_SUPABASE_URL", "MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY"] {
        println!("cargo:rerun-if-env-changed={key}");
    }

    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("Cargo provides CARGO_MANIFEST_DIR");
    let workspace_env = Path::new(&manifest_dir).join("../../.env");
    println!("cargo:rerun-if-changed={}", workspace_env.display());
    let _ = dotenvy::from_path(&workspace_env);

    for key in ["MEDLIVE_DOCTOR_SUPABASE_URL", "MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY"] {
        if let Ok(value) = std::env::var(key) {
            println!("cargo:rustc-env={key}={value}");
        }
    }
}
