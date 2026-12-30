use super::*;
use rusqlite::OptionalExtension;
use std::path::{Path, PathBuf};

struct Grant {
    id: String,
    token: String,
    window: String,
    root: PathBuf,
    source: AiDocumentSource,
    hash: String,
    provider: AiProvider,
    model: String,
    endpoint: String,
    created: Instant,
}

static GRANTS: Mutex<Vec<Grant>> = Mutex::new(Vec::new());
const CONFIRMATION_LIFETIME: Duration = Duration::from_secs(300);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateTitlePreview {
    grant_id: String,
    provider: String,
    model: String,
    endpoint: String,
    characters: usize,
    truncated: bool,
}

fn private_body(db: &rusqlite::Connection, id: &str) -> Result<(String, String), String> {
    let (body, hash): (String, String) = db.query_row(
        "SELECT d.body,d.content_hash FROM private_documents p
        JOIN documents d ON d.id=p.document_id WHERE d.id=?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or("请在私密面板重新选择文档")?;
    Ok((crate::storage::side_drafts::passages::visible(db, id, body)?, hash))
}

fn grant_target(provider: AiProvider, base_url: &str) -> Result<String, String> {
    Ok(match provider {
        AiProvider::Ollama => normalize_base_url(base_url)?,
        AiProvider::OpenAi => "https://api.openai.com".into(),
        AiProvider::Gemini => "https://generativelanguage.googleapis.com".into(),
        AiProvider::Claude => "https://api.anthropic.com".into(),
    })
}

#[tauri::command]
pub fn prepare_private_title(
    window: WebviewWindow,
    token: String,
    library_id: String,
    document_id: String,
    provider: String,
    model: String,
    base_url: String,
) -> Result<PrivateTitlePreview, String> {
    let root = crate::privacy::check_session(&window, &token)?;
    if bound_library_id(&window)? != library_id {
        return Err("请在当前想法库重新选择文档".into());
    }
    let provider = AiProvider::parse(&provider)?;
    let model = validate_model_name(&model)?;
    let endpoint = grant_target(provider, &base_url)?;
    let db = crate::storage::open_database(&root)?;
    let (body, hash) = private_body(&db, &document_id)?;
    if body.trim().is_empty() {
        return Err("请先保存需要拟题的正文".into());
    }
    let characters = body.chars().count();
    let grant = Grant {
        id: Uuid::now_v7().to_string(),
        token,
        window: window.label().to_owned(),
        root,
        source: AiDocumentSource {
            library_id,
            document_id,
        },
        hash,
        provider,
        model: model.clone(),
        endpoint: endpoint.clone(),
        created: Instant::now(),
    };
    let receipt = PrivateTitlePreview {
        grant_id: grant.id.clone(),
        provider: provider.label().into(),
        model,
        endpoint,
        characters,
        truncated: characters > TITLE_INPUT_CHARACTER_LIMIT,
    };
    let mut grants = GRANTS.lock().map_err(|_| "单次确认暂不可用")?;
    grants
        .retain(|old| old.window != grant.window && old.created.elapsed() <= CONFIRMATION_LIFETIME);
    grants.push(grant);
    Ok(receipt)
}

fn take_grant(
    grants: &mut Vec<Grant>,
    id: &str,
    window: &str,
    token: &str,
    root: &Path,
) -> Result<Grant, String> {
    grants.retain(|entry| entry.created.elapsed() <= CONFIRMATION_LIFETIME);
    let index = grants
        .iter()
        .position(|entry| {
            entry.id == id && entry.window == window && entry.token == token && entry.root == root
        })
        .ok_or("这次确认已失效，请重新查看发送范围")?;
    Ok(grants.swap_remove(index))
}

#[tauri::command]
pub async fn confirm_private_title(
    window: WebviewWindow,
    token: String,
    grant_id: String,
    tasks: State<'_, AiTaskRegistry>,
) -> Result<TitleCandidate, String> {
    let root = crate::privacy::check_session(&window, &token)?;
    let grant = {
        let mut grants = GRANTS.lock().map_err(|_| "单次确认暂不可用")?;
        take_grant(&mut grants, &grant_id, window.label(), &token, &root)?
    };
    send_confirmed_grant(grant, &tasks, || {
        crate::privacy::check_session(&window, &token)
    })
    .await
}

async fn send_confirmed_grant(
    grant: Grant,
    tasks: &AiTaskRegistry,
    session_root: impl Fn() -> Result<PathBuf, String> + Send + Sync,
) -> Result<TitleCandidate, String> {
    let root = grant.root;
    let (body, hash) = {
        let connection = crate::storage::open_database(&root)?;
        private_body(&connection, &grant.source.document_id)?
    };
    if hash != grant.hash {
        return Err("正文已修改，请重新查看发送范围".into());
    }
    let input = GenerateTitleInput {
        source: grant.source,
        task_id: grant.id,
        proposal_library: None,
        queue_attempt: None,
        provider: grant.provider.as_str().into(),
        base_url: grant.endpoint,
        model: grant.model,
        body,
        controls: GenerationControlsInput::default(),
        core_version: TITLE_PROMPT_CORE_VERSION.into(),
        task_instruction: String::new(),
    };
    let scope = RequestScope::new(&root, vec![&input.source.document_id], |db, _| {
        if session_root()? != root {
            return Err("私密会话已关闭".into());
        }
        let valid: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM private_documents p JOIN documents d
            ON d.id=p.document_id WHERE d.id=?1 AND d.content_hash=?2)",
                rusqlite::params![input.source.document_id, hash],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !valid {
            return Err("文档已变动，请重新查看发送范围".into());
        }
        Ok(())
    });
    run_title(&input, tasks, &scope, true).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, Read, Write};

    #[tokio::test]
    async fn private_manual_title_binds_one_use_to_target_window_body_and_live_session() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let document =
            crate::storage::create_document_at(root, "synthetic-one-authorized").unwrap();
        crate::storage::create_document_at(root, "synthetic-never-authorized").unwrap();
        let db = crate::storage::open_database(root).unwrap();
        db.execute(
            "INSERT INTO private_documents VALUES (?1,1)",
            [&document.id],
        )
        .unwrap();
        let (_, hash) = private_body(&db, &document.id).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let grant = || Grant {
            id: Uuid::now_v7().to_string(),
            token: "session".into(),
            window: "one".into(),
            root: root.to_owned(),
            source: AiDocumentSource {
                library_id: "test".into(),
                document_id: document.id.clone(),
            },
            hash: hash.clone(),
            provider: AiProvider::Ollama,
            model: "agreed-model".into(),
            endpoint: endpoint.clone(),
            created: Instant::now(),
        };
        let tasks = AiTaskRegistry::default();
        let mut stale = grant();
        stale.hash = "outdated".into();
        assert!(send_confirmed_grant(stale, &tasks, || Ok(root.to_owned()))
            .await
            .is_err());
        assert!(
            send_confirmed_grant(grant(), &tasks, || Err("locked".into()))
                .await
                .is_err()
        );
        listener.set_nonblocking(true).unwrap();
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        listener.set_nonblocking(false).unwrap();
        let mut grants = vec![grant()];
        let grant_id = grants[0].id.clone();
        assert!(take_grant(&mut grants, &grant_id, "two", "session", root).is_err());
        assert!(take_grant(&mut grants, &grant_id, "one", "closed", root).is_err());
        let consent = take_grant(&mut grants, &grant_id, "one", "session", root).unwrap();
        assert!(take_grant(&mut grants, &grant_id, "one", "session", root).is_err());

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = std::io::BufReader::new(&stream);
            let mut headers = Vec::new();
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                headers.push(line.to_lowercase());
            }
            let length = headers
                .iter()
                .find_map(|h| h.strip_prefix("content-length:"))
                .unwrap()
                .trim()
                .parse::<usize>()
                .unwrap();
            let mut wire = vec![0; length];
            reader.read_exact(&mut wire).unwrap();
            let message: Value = serde_json::from_slice(&wire).unwrap();
            assert_eq!(message["model"], "agreed-model");
            let prompt = message["prompt"].as_str().unwrap();
            assert!(prompt.contains("synthetic-one-authorized"));
            assert!(!prompt.contains("synthetic-never-authorized"));
            let response=json!({"response":json!({"title":"合成标题","reason":"测试","confidence":1.0}).to_string()}).to_string();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response.len(),
                response
            )
            .unwrap();
        });
        let result = send_confirmed_grant(consent, &tasks, || Ok(root.to_owned()))
            .await
            .unwrap();
        server.join().unwrap();
        assert_eq!(result.title, "合成标题");
        assert_eq!(
            db.query_row("SELECT count(*) FROM ai_jobs", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
