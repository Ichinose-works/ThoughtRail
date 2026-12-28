//! Bounded standalone reproduction; only creates fresh synthetic databases.
use rusqlite::Connection;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Barrier,
};
use std::time::Instant;

fn main() {
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target/m22-evidence")
        .join(format!("wal-probe-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    println!("SQLite {}", rusqlite::version());
    let mut failed = false;
    for canonical in [false, true] {
        let file = root.join(if canonical {
            "canonical.sqlite3"
        } else {
            "normal.sqlite3"
        });
        assert!(!file.exists());
        let c = Connection::open(&file).unwrap();
        c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE t(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO t VALUES(1,'synthetic');").unwrap();
        drop(c);
        let file = if canonical {
            std::fs::canonicalize(file).unwrap()
        } else {
            file
        };
        let stop = Arc::new(AtomicBool::new(false));
        let barrier = Arc::new(Barrier::new(12));
        let started = Instant::now();
        std::thread::scope(|scope| {
            let mut jobs = Vec::new();
            for thread in 0..12 {
                let file = &file;
                let barrier = barrier.clone();
                let stop = stop.clone();
                jobs.push(scope.spawn(move || {
                    for round in 0..400 {
                        barrier.wait();
                        if stop.load(Ordering::Relaxed) { break; }
                        let now = Instant::now();
                        let result = (|| -> rusqlite::Result<()> {
                            let c = Connection::open(file)?;
                            c.busy_timeout(std::time::Duration::from_secs(5))?;
                            c.execute_batch("PRAGMA foreign_keys=ON;")?;
                            let _: String = c.query_row("PRAGMA journal_mode", [], |r|r.get(0))?;
                            c.execute_batch("PRAGMA synchronous=FULL;")?;
                            let _: String = c.query_row("SELECT value FROM t WHERE id=1", [], |r|r.get(0))?;
                            Ok(())
                        })();
                        if let Err(e) = result {
                            println!("canonical={canonical} round={round} thread={thread} elapsed={:?} error={e:?}",now.elapsed());
                            stop.store(true, Ordering::Relaxed);
                        }
                        // All workers see the stop flag only at the next shared boundary.
                        barrier.wait();
                        if stop.load(Ordering::Relaxed) { break; }
                    }
                }));
            }
            for job in jobs {
                job.join().unwrap();
            }
        });
        println!(
            "canonical={canonical} failed={} duration={:?}",
            stop.load(Ordering::Relaxed),
            started.elapsed()
        );
        failed |= stop.load(Ordering::Relaxed);
    }
    assert!(!failed, "WAL connection regression; see errors above");
}
