use std::io::{Read, Write};
use std::path::PathBuf;

/// Standalone console entry; never starts a window or chooses the user's last library.
pub fn run_agent_cli() -> i32 {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("thoughtrail-agent --library <existing.idea-vault> [--request <request.json>]\nReads one UTF-8 JSON request from stdin or --request; writes one JSON result to stdout.\nCommands: snapshot, apply (expectedRevision, operations), undo (undoId).\nSee docs/EXTERNAL_AGENT.md for the checked organization protocol.");
        return 0;
    }
    let run = || -> Result<serde_json::Value, String> {
        let mut library = None;
        let mut request_file = None;
        let mut iter = args.iter();
        while let Some(arg) = iter.next() {
            let value = iter.next().ok_or("参数缺少值")?;
            match arg.as_str() {
                "--library" if library.is_none() => library = Some(PathBuf::from(value)),
                "--request" if request_file.is_none() => request_file = Some(PathBuf::from(value)),
                _ => return Err(format!("未知或重复参数：{arg}")),
            }
        }
        let root = library.ok_or("必须用 --library 明确指定现有想法库")?;
        let mut bytes = Vec::new();
        let mut input: Box<dyn Read> = if let Some(file) = request_file {
            Box::new(std::fs::File::open(file).map_err(|e| e.to_string())?)
        } else {
            Box::new(std::io::stdin())
        };
        input
            .by_ref()
            .take(8 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err("整理请求超过 8 MiB".into());
        }
        let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
        let request = serde_json::from_slice(bytes).map_err(|e| format!("请求 JSON 无效：{e}"))?;
        crate::storage::organization::execute(&root, request)
    };
    let (code, result) = match run() {
        Ok(value) => (0, serde_json::json!({"ok":true,"result":value})),
        Err(error) => (1, serde_json::json!({"ok":false,"error":error})),
    };
    let mut out = std::io::stdout().lock();
    if serde_json::to_writer(&mut out, &result).is_err() || writeln!(out).is_err() {
        return 2;
    }
    code
}
