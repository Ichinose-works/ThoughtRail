use std::path::PathBuf;

fn run() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1);
    let usage = "用法：thoughtrail-acceptance --prepare|--deliver <人工验收库绝对路径>";
    let deliver = match args
        .next()
        .and_then(|arg| arg.into_string().ok())
        .as_deref()
    {
        Some("--prepare") => false,
        Some("--deliver") => true,
        _ => return Err(usage.into()),
    };
    let path = PathBuf::from(args.next().ok_or(usage)?);
    if args.next().is_some() {
        return Err(usage.into());
    }
    let status = thoughtrail_lib::prepare_manual_acceptance(&path, deliver)?;
    println!(
        "{}",
        serde_json::to_string(&status).map_err(|e| e.to_string())?
    );
    Ok(())
}

fn main() {
    if let Err(message) = run() {
        eprintln!("{message}");
        std::process::exit(1);
    }
}
