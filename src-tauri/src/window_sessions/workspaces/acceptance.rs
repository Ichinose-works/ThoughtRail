use super::*;

pub(crate) fn check_acceptance_journal(path: &Path) -> Result<(), String> {
    read_journal(path).map(drop)
}

pub(crate) fn reset_acceptance_samples<T>(
    window: &WebviewWindow,
    root: &Path,
    library: &str,
    reset: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    // Checkpoints take the session lock before checking the library binding.
    // Use the same order and keep both across the fixture transaction.
    locked(window.app_handle(), |inner| {
        window
            .state::<LibraryRegistry>()
            .with_only_window_in_library(window.label(), root, || {
                reset_without_trial_inputs(inner, window.label(), library, reset)
            })?
            .ok_or_else(|| "请先关闭同一人工验收库的其他窗口，待保存完成后再复位".into())
    })
}

fn reset_without_trial_inputs<T>(
    inner: &mut Inner,
    label: &str,
    library: &str,
    reset: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let previous = inner.journal.clone();
    let mut changed = false;
    let organizer = &mut inner.journal.organizer;
    let records = inner
        .journal
        .windows
        .values_mut()
        .chain(organizer.parked.values_mut())
        .chain(
            organizer
                .closed
                .values_mut()
                .map(|closed| &mut closed.record),
        )
        .chain(
            organizer
                .layouts
                .values_mut()
                .flat_map(|layout| layout.windows.iter_mut()),
        );
    for record in records.filter(|record| record.library_id == library) {
        for key in ["bodies", "titleDrafts", "sidebarNameDrafts", "temporaryIds"] {
            if let Some(items) = record.payload.get_mut(key).and_then(Value::as_array_mut) {
                changed |= !items.is_empty();
                items.clear();
            }
        }
    }
    if changed {
        if let Err(err) = write_journal(inner) {
            inner.journal = previous;
            return Err(err);
        }
    }
    match reset() {
        Ok(value) => {
            // Reload returns to the new batch home. A checkpoint queued by the
            // previous WebView must not put its old pending input back.
            inner.seeds.retain(|_, record| record.library_id != library);
            inner.organizer.renderer.remove(label);
            for parked in inner.journal.organizer.parked.values().filter(|w| w.library_id == library) {
                guards::release(&parked.id);
            }
            Ok(value)
        }
        Err(err) => {
            if changed {
                inner.journal = previous;
                write_journal(inner)?;
            }
            Err(err)
        }
    }
}

pub(crate) fn retire_acceptance_windows(path: &Path, library: &str) -> Result<(), String> {
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let mut journal = read_journal(path)?;
    let mut removed = HashSet::new();
    let mut retain = |record: &WindowRecord| {
        if record.library_id == library {
            removed.insert(record.id.clone());
            false
        } else {
            true
        }
    };
    journal.windows.retain(|_, record| retain(record));
    let organizer = &mut journal.organizer;
    organizer.parked.retain(|_, record| retain(record));
    organizer.closed.retain(|_, closed| retain(&closed.record));
    organizer.layouts.retain(|_, layout| {
        layout.windows.retain(&mut retain);
        if let Some(pending) = &mut layout.pending {
            pending.retain(|id| layout.windows.iter().any(|window| &window.id == id));
        }
        !layout.windows.is_empty()
    });
    let recent = organizer.recent_tabs.remove(library);
    if removed.is_empty() && recent.is_none() {
        return Ok(());
    }
    organizer.groups.retain(|_, group| {
        let affected = group.members.iter().any(|id| removed.contains(id));
        group.members.retain(|id| !removed.contains(id));
        !affected || !group.members.is_empty()
    });
    if organizer
        .landing
        .as_ref()
        .is_some_and(|id| removed.contains(id))
    {
        organizer.landing = None;
    }
    validate_organizer(organizer)?;
    write_journal(&Inner {
        journal,
        path: path.into(),
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resetting_samples_clears_stale_inputs_only_for_the_fixture_and_only_on_success() {
        let temp = tempfile::tempdir().unwrap();
        let library = Uuid::now_v7().to_string();
        let foreign = Uuid::now_v7().to_string();
        let record = |library_id: &str| WindowRecord {
            id: Uuid::now_v7().to_string(),
            library_id: library_id.into(),
            library_path: temp.path().join(library_id).to_string_lossy().into(),
            payload: json!({"version":1, "bodies":[{"id":"old","body":"上次未落盘的输入"}],
                "sidebarNameDrafts":[{"text":"上次试写"}], "temporaryIds":["old"], "titleDrafts":[{"text":"草稿标题"}]}),
        };
        let (open, parked, recent, layout, other) = (
            record(&library),
            record(&library),
            record(&library),
            record(&library),
            record(&foreign),
        );
        let mut inner = Inner {
            path: temp.path().join("session.json"),
            ..Default::default()
        };
        inner.journal.version = 1;
        inner.journal.windows.insert(open.id.clone(), open.clone());
        inner
            .journal
            .organizer
            .parked
            .insert(parked.id.clone(), parked.clone());
        inner.journal.organizer.closed.insert(
            recent.id.clone(),
            ClosedWindow {
                order: "1".into(),
                record: recent.clone(),
            },
        );
        inner.journal.organizer.layouts.insert(
            "混合布局".into(),
            Layout {
                name: "布局".into(),
                pending: None,
                windows: vec![layout, other.clone()],
            },
        );
        inner.seeds.insert("current".into(), open.clone());
        inner.seeds.insert("other".into(), other.clone());
        inner
            .organizer
            .renderer
            .insert("current".into(), "previous-renderer".into());
        assert!(
            reset_without_trial_inputs(&mut inner, "current", &library, || Err::<(), _>(
                "模拟复位失败".into()
            ))
            .is_err()
        );
        let disk = read_journal(&inner.path).unwrap();
        assert_eq!(disk.windows[&open.id].payload, open.payload);
        assert!(inner.seeds.contains_key("current"));
        reset_without_trial_inputs(&mut inner, "current", &library, || Ok(())).unwrap();
        let disk = read_journal(&inner.path).unwrap();
        for saved in [
            &disk.windows[&open.id],
            &disk.organizer.parked[&parked.id],
            &disk.organizer.closed[&recent.id].record,
            &disk.organizer.layouts["混合布局"].windows[0],
        ] {
            for field in ["bodies", "titleDrafts", "sidebarNameDrafts", "temporaryIds"] {
                assert_eq!(saved.payload[field], json!([]));
            }
        }
        assert_eq!(
            disk.organizer.layouts["混合布局"].windows[1].payload,
            other.payload
        );
        assert_eq!(inner.seeds["other"].payload, other.payload);
        assert!(!inner.seeds.contains_key("current"));
        assert!(!inner.organizer.renderer.contains_key("current"));
    }
}
