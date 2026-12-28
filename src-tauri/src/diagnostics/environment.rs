//! The environment summary of a report: versions and coarse tiers, nothing that identifies the machine.
use serde_json::{json, Value};
use tauri::WebviewWindow;

pub(super) fn tier(value: u64, bounds: &[(u64, &'static str)], last: &'static str) -> &'static str {
    bounds
        .iter()
        .find(|(limit, _)| value < *limit)
        .map_or(last, |(_, label)| label)
}

pub(super) fn library_tier(documents: u64) -> &'static str {
    tier(
        documents,
        &[
            (100, "<100"),
            (1000, "100-1000"),
            (5000, "1000-5000"),
            (20000, "5000-20000"),
        ],
        ">=20000",
    )
}

pub(super) fn memory_tier(bytes: u64) -> &'static str {
    const GIB: u64 = 1024 * 1024 * 1024;
    // Installed memory reports a little under its nominal size.
    tier(
        bytes + GIB / 2,
        &[
            (4 * GIB, "<4GB"),
            (8 * GIB, "4-8GB"),
            (16 * GIB, "8-16GB"),
            (32 * GIB, "16-32GB"),
        ],
        ">=32GB",
    )
}

#[cfg(windows)]
fn registry_text(name: &str) -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
    let key: Vec<u16> = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\0"
        .encode_utf16()
        .collect();
    let value: Vec<u16> = format!("{name}\0").encode_utf16().collect();
    let mut buffer = [0u16; 128];
    let mut size = (buffer.len() * 2) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != 0 {
        return None;
    }
    let length = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
    Some(String::from_utf16_lossy(&buffer[..length]))
}

#[cfg(windows)]
fn registry_number(name: &str) -> Option<u32> {
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD,
    };
    let key: Vec<u16> = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\0"
        .encode_utf16()
        .collect();
    let value: Vec<u16> = format!("{name}\0").encode_utf16().collect();
    let mut data = 0u32;
    let mut size = 4u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut data as *mut u32).cast(),
            &mut size,
        )
    };
    (status == 0).then_some(data)
}

/// For example "Windows 11 24H2 (26100.4061)"; the product name in the registry still says 10 on 11.
#[cfg(windows)]
fn windows_version() -> Value {
    let build = registry_text("CurrentBuildNumber").and_then(|b| b.parse::<u32>().ok());
    let release = registry_text("DisplayVersion").or_else(|| registry_text("ReleaseId"));
    let update = registry_number("UBR");
    let Some(build) = build else {
        return Value::Null;
    };
    let family = if build >= 22000 {
        "Windows 11"
    } else {
        "Windows 10"
    };
    let number = update.map_or(build.to_string(), |u| format!("{build}.{u}"));
    json!(match release {
        Some(release) => format!("{family} {release} ({number})"),
        None => format!("{family} ({number})"),
    })
}
#[cfg(not(windows))]
fn windows_version() -> Value {
    Value::Null
}

#[cfg(windows)]
fn memory() -> Value {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        return Value::Null;
    }
    json!(memory_tier(status.ullTotalPhys))
}
#[cfg(not(windows))]
fn memory() -> Value {
    Value::Null
}

pub(super) fn summary(window: &WebviewWindow, documents: Option<u64>) -> Value {
    let scales: Vec<f64> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| (m.scale_factor() * 100.0).round() / 100.0)
        .collect();
    json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "commit": option_env!("THOUGHTRAIL_COMMIT"),
        "build": if cfg!(debug_assertions) { "development" } else { "release" },
        "os": windows_version(),
        "webView2": tauri::webview_version().ok(),
        "cpuCores": std::thread::available_parallelism().map(|n| n.get()).ok(),
        "memory": memory(),
        "displays": scales.len(),
        "displayScales": scales,
        "openWindows": super::open_windows(),
        "libraryDocuments": documents.map(library_tier),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tiers_are_coarse() {
        assert_eq!(library_tier(0), "<100");
        assert_eq!(library_tier(1200), "1000-5000");
        assert_eq!(library_tier(50000), ">=20000");
        const GIB: u64 = 1024 * 1024 * 1024;
        assert_eq!(memory_tier(16 * GIB - 300 * 1024 * 1024), "16-32GB");
        assert_eq!(memory_tier(7 * GIB), "4-8GB");
    }
}
