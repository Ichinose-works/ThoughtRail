//! Local display metadata only; no library access or font-file import.
use std::sync::OnceLock;

#[tauri::command]
pub(crate) async fn list_local_font_families() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        static FAMILIES: OnceLock<Result<Vec<String>, String>> = OnceLock::new();
        FAMILIES.get_or_init(enumerate_families).clone()
    })
    .await
    .map_err(|error| format!("无法读取本机字体：{error}"))?
}

#[cfg(windows)]
fn enumerate_families() -> Result<Vec<String>, String> {
    use std::collections::BTreeMap;
    use windows::core::{w, BOOL, PCWSTR};
    use windows::Win32::Globalization::GetUserDefaultLocaleName;
    use windows::Win32::Graphics::DirectWrite::{
        DWriteCreateFactory, IDWriteFactory6, DWRITE_FACTORY_TYPE_SHARED,
        DWRITE_FONT_FAMILY_MODEL_TYPOGRAPHIC,
    };
    // All COM objects stay on this blocking thread and release by RAII.
    // Font-author typographic names group weights; no name-suffix guessing.
    let read = || -> windows::core::Result<Vec<String>> {
        unsafe {
            let factory: IDWriteFactory6 = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
            let collection =
                factory.GetSystemFontCollection(false, DWRITE_FONT_FAMILY_MODEL_TYPOGRAPHIC)?;
            let mut locale = [0u16; 85];
            GetUserDefaultLocaleName(&mut locale);
            let mut families = BTreeMap::<String, String>::new();
            for family in 0..collection.GetFontFamilyCount() {
                let names = collection.GetFontFamily(family)?.GetFamilyNames()?;
                let mut index = 0;
                let mut exists = BOOL::default();
                names.FindLocaleName(PCWSTR(locale.as_ptr()), &mut index, &mut exists)?;
                if !exists.as_bool() {
                    names.FindLocaleName(w!("en-us"), &mut index, &mut exists)?;
                }
                if !exists.as_bool() {
                    index = 0;
                }
                let length = names.GetStringLength(index)? as usize;
                if length == 0 || length > 1024 {
                    continue;
                }
                let mut buffer = vec![0u16; length + 1];
                names.GetString(index, &mut buffer)?;
                if let Ok(name) = String::from_utf16(&buffer[..length]) {
                    let name = name.trim();
                    if !name.is_empty() && !name.chars().any(char::is_control) {
                        families
                            .entry(name.to_lowercase())
                            .or_insert_with(|| name.to_string());
                    }
                }
            }
            Ok(families.into_values().collect())
        }
    };
    let families = read().map_err(|error| format!("无法读取本机排版字体族：{error}"))?;
    if families.is_empty() {
        return Err("系统未返回字体列表；仍可手动填写字体名称。".into());
    }
    Ok(families)
}

#[cfg(not(windows))]
fn enumerate_families() -> Result<Vec<String>, String> {
    Err("当前平台暂不提供本机字体列表；可继续手动填写字体名称。".into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn reads_real_windows_families_and_returns_the_cached_list() {
        let families = list_local_font_families().await.unwrap();
        println!("Windows local font families: {}", families.len());
        println!(
            "Native grouping sample: {:?}",
            families
                .iter()
                .filter(|name| name.contains("俊黑") || name.contains("JunHei"))
                .collect::<Vec<_>>()
        );
        assert!(!families.is_empty());
        assert!(families.iter().all(|name| !name.starts_with('@')));
        let normalized: std::collections::HashSet<_> =
            families.iter().map(|name| name.to_lowercase()).collect();
        assert_eq!(normalized.len(), families.len());
        assert_eq!(families, list_local_font_families().await.unwrap());
    }
}
