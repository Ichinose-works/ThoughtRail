fn main() {
    // The commit goes into diagnostic reports; a source tree without Git simply leaves it out.
    println!("cargo:rerun-if-changed=../.git/HEAD");
    println!("cargo:rerun-if-changed=../.git/refs/heads");
    if let Ok(output) = std::process::Command::new("git")
        .args(["rev-parse", "--short=10", "HEAD"])
        .output()
    {
        let commit = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if output.status.success()
            && commit.chars().all(|c| c.is_ascii_hexdigit())
            && !commit.is_empty()
        {
            println!("cargo:rustc-env=THOUGHTRAIL_COMMIT={commit}");
        }
    }
    tauri_build::build()
}
