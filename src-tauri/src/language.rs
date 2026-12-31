//! The interface language, for text the desktop side shows or writes by itself.
//! Problems are still returned in Chinese; `src/i18n/native.ts` translates them for display.

use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

/// Names of the default library folder. A library made in one language stays the default in the other.
pub(crate) const DEFAULT_LIBRARY: [&str; 2] = ["默认想法库", "My Library"];
/// Names of the folder for finished drafts, which is an ordinary folder in every other way.
pub(crate) const RESOLVED_FOLDER: [&str; 2] = ["已解决", "Resolved"];
/// How paths from outside call the documents that are in no folder.
pub(crate) const UNSORTED: [&str; 2] = ["未整理", "Unsorted"];

/// Used until the first window reports the chosen language.
pub fn follow_system() {
    // The low ten bits hold the primary language, and 4 is Chinese.
    #[cfg(windows)]
    ENGLISH.store(
        unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() } & 0x3ff != 4,
        Ordering::Relaxed,
    );
}

#[tauri::command]
pub fn set_interface_language(language: String) {
    ENGLISH.store(language == "en", Ordering::Relaxed);
}

pub(crate) fn pick<T>(chinese: T, english: T) -> T {
    if ENGLISH.load(Ordering::Relaxed) {
        english
    } else {
        chinese
    }
}

pub(crate) fn name(names: [&'static str; 2]) -> &'static str {
    pick(names[0], names[1])
}

/// Libraries call a draft nobody named `无标题 3` whatever the interface language is.
pub(crate) fn shown_title(title: &str) -> String {
    match title.strip_prefix("无标题 ") {
        Some(number) if !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()) => {
            format!("{} {number}", pick("无标题", "Untitled"))
        }
        _ => title.to_string(),
    }
}
