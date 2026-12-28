use super::AiCancellation;
use rusqlite::Connection;
use std::{
    future::{poll_fn, Future},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock, RwLockWriteGuard, Weak},
    task::Poll,
};

static PRIVACY_GATE: RwLock<()> = RwLock::new(());
static ACTIVE_REQUESTS: Mutex<Vec<Weak<Flight>>> = Mutex::new(Vec::new());

struct Flight {
    root: PathBuf,
    ids: Vec<String>,
    cancellation: Arc<AiCancellation>,
}

pub(crate) struct ScopedResponse {
    pub(crate) response: reqwest::Response,
    _flight: Arc<Flight>,
}

impl std::fmt::Debug for ScopedResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.response.fmt(f)
    }
}

pub(crate) fn privacy_change_guard() -> Result<RwLockWriteGuard<'static, ()>, String> {
    PRIVACY_GATE
        .write()
        .map_err(|_| "文档发送保护暂不可用".into())
}

pub(crate) fn cancel_document_requests(root: &Path, id: &str) {
    let mut active = ACTIVE_REQUESTS
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    active.retain(|request| {
        let Some(flight) = request.upgrade() else {
            return false;
        };
        if flight.root == root && flight.ids.iter().any(|item| item == id) {
            flight.cancellation.cancel();
        }
        true
    });
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum RequestPhase {
    BeforeSend,
    BeforeReturn,
}

pub(crate) struct RequestScope<'a> {
    pub(crate) root: &'a Path,
    pub(crate) ids: Vec<&'a str>,
    verify: Box<dyn Fn(&Connection, RequestPhase) -> Result<(), String> + Send + Sync + 'a>,
}

impl<'a> RequestScope<'a> {
    pub(crate) fn new(
        root: &'a Path,
        ids: Vec<&'a str>,
        verify: impl Fn(&Connection, RequestPhase) -> Result<(), String> + Send + Sync + 'a,
    ) -> Self {
        Self {
            root,
            ids,
            verify: Box::new(verify),
        }
    }

    pub(crate) fn check(&self, phase: RequestPhase) -> Result<(), String> {
        let connection = crate::storage::open_database(self.root)?;
        (self.verify)(&connection, phase)
    }

    pub(crate) fn with_references<'b>(
        &'b self,
        state: &'b super::reference_text::ReferenceVisibility,
    ) -> RequestScope<'b> {
        let mut watched = self.ids.clone();
        watched.extend(state.public_sources());
        watched.sort_unstable();
        watched.dedup();
        RequestScope::new(self.root, watched, move |db, phase| {
            (self.verify)(db, phase)?;
            state.verify(db)
        })
    }

    fn track(&self, cancellation: &Arc<AiCancellation>) -> Result<Arc<Flight>, String> {
        let flight = Arc::new(Flight {
            root: self.root.to_path_buf(),
            ids: self.ids.iter().map(|id| (*id).to_owned()).collect(),
            cancellation: Arc::clone(cancellation),
        });
        let mut active = ACTIVE_REQUESTS.lock().map_err(|_| "文档发送保护暂不可用")?;
        active.retain(|entry| entry.strong_count() > 0);
        active.push(Arc::downgrade(&flight));
        Ok(flight)
    }
}

// Hold the visibility gate through the first HTTP poll only. A deposit either
// commits before this check or cancels an already-started request after commit.
pub(crate) async fn send_scoped(
    request: reqwest::RequestBuilder,
    scope: &RequestScope<'_>,
    cancellation: &Arc<AiCancellation>,
    error_message: impl Fn(reqwest::Error) -> String,
) -> Result<ScopedResponse, String> {
    let flight = scope.track(cancellation)?;
    let mut request = Some(request);
    let mut sent = None;
    let sending = poll_fn(|cx| {
        if let Some(request) = request.take() {
            let _visibility = PRIVACY_GATE.read().map_err(|_| "文档发送保护暂不可用")?;
            scope.check(RequestPhase::BeforeSend)?;
            if cancellation.is_cancelled() {
                return Poll::Ready(Err("AI 任务已取消".into()));
            }
            return sent
                .insert(Box::pin(request.send()))
                .as_mut()
                .poll(cx)
                .map(|response| response.map_err(&error_message));
        }
        sent.as_mut()
            .expect("request was started")
            .as_mut()
            .poll(cx)
            .map(|response| response.map_err(&error_message))
    });
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => Err("AI 任务已取消".into()),
        result = sending => result.map(|response| ScopedResponse { response, _flight: flight }),
    }
}
