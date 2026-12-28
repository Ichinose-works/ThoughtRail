use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct ShortcutIconState(Mutex<HashMap<String, Vec<Candidate>>>);
#[derive(Clone)]
struct Candidate {
    path: PathBuf,
    digest: Vec<u8>,
    arguments: String,
}
#[derive(Serialize)]
pub struct ShortcutPreview {
    token: String,
    paths: Vec<String>,
    warnings: Vec<String>,
}
#[derive(Serialize)]
pub struct ShortcutResult {
    updated: usize,
    failures: Vec<String>,
}

#[cfg(windows)]
mod platform {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{fs, os::windows::fs::MetadataExt, path::Path};
    use windows::{
        core::{Interface, PCWSTR},
        Win32::{
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
            },
            UI::Shell::{
                FOLDERID_CommonPrograms, FOLDERID_Desktop, FOLDERID_Programs,
                FOLDERID_PublicDesktop, IShellLinkW, SHGetKnownFolderPath, ShellLink,
                KF_FLAG_DEFAULT,
            },
        },
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                CoUninitialize();
            }
        }
    }
    fn apartment() -> Result<Apartment, String> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(|e| e.to_string())?;
        }
        Ok(Apartment)
    }
    fn wide(path: &Path) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }
    fn text(value: &[u16]) -> String {
        String::from_utf16_lossy(
            &value[..value.iter().position(|v| *v == 0).unwrap_or(value.len())],
        )
    }
    fn load(path: &Path) -> Result<IShellLinkW, String> {
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| e.to_string())?;
            link.cast::<IPersistFile>()
                .map_err(|e| e.to_string())?
                .Load(PCWSTR(wide(path).as_ptr()), STGM_READ)
                .map_err(|e| e.to_string())?;
            Ok(link)
        }
    }
    fn target_and_arguments(link: &IShellLinkW) -> Result<(PathBuf, String), String> {
        let mut path = vec![0; 32768];
        let mut args = vec![0; 32768];
        unsafe {
            link.GetPath(&mut path, std::ptr::null_mut(), 0)
                .map_err(|e| e.to_string())?;
            link.GetArguments(&mut args).map_err(|e| e.to_string())?;
        }
        Ok((PathBuf::from(text(&path)), text(&args)))
    }
    fn plain_path(path: &Path) -> bool {
        fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 == 0)
    }
    pub fn roots() -> (Vec<PathBuf>, Vec<String>) {
        let mut roots = Vec::new();
        let mut warnings = Vec::new();
        for id in [
            FOLDERID_Desktop,
            FOLDERID_PublicDesktop,
            FOLDERID_Programs,
            FOLDERID_CommonPrograms,
        ] {
            unsafe {
                match SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None) {
                    Ok(pointer) => {
                        let path = PathBuf::from(pointer.to_string().unwrap_or_default());
                        CoTaskMemFree(Some(pointer.0.cast()));
                        if path.is_dir() {
                            roots.push(path);
                        }
                    }
                    Err(error) => warnings.push(format!("无法读取一个快捷方式目录：{error}")),
                }
            }
        }
        (roots, warnings)
    }
    pub fn scan(
        roots: &[PathBuf],
        executable: &Path,
    ) -> Result<(Vec<Candidate>, Vec<String>), String> {
        let _apartment = apartment()?;
        let target = executable.canonicalize().map_err(|e| e.to_string())?;
        let mut stack: Vec<_> = roots.iter().map(|p| (p.clone(), 0)).collect();
        let mut result = Vec::new();
        let mut warnings = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut count = 0;
        while let Some((directory, depth)) = stack.pop() {
            if depth > 12 || !plain_path(&directory) {
                continue;
            }
            let entries = match fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(e) => {
                    warnings.push(format!("{}：{e}", directory.display()));
                    continue;
                }
            };
            for entry in entries {
                count += 1;
                if count > 20000 {
                    warnings.push("快捷方式目录条目过多，已停止扫描".into());
                    return Ok((result, warnings));
                }
                let entry = match entry {
                    Ok(entry) => entry,
                    Err(e) => {
                        warnings.push(e.to_string());
                        continue;
                    }
                };
                let path = entry.path();
                if !plain_path(&path) {
                    continue;
                }
                if path.is_dir() {
                    stack.push((path, depth + 1));
                    continue;
                }
                if !path
                    .extension()
                    .is_some_and(|v| v.eq_ignore_ascii_case("lnk"))
                {
                    continue;
                }
                let Ok(path) = path.canonicalize() else {
                    continue;
                };
                if !seen.insert(path.clone()) {
                    continue;
                }
                let Ok(link) = load(&path) else {
                    continue;
                };
                let Ok((link_target, arguments)) = target_and_arguments(&link) else {
                    continue;
                };
                if link_target.canonicalize().ok().as_ref() != Some(&target) {
                    continue;
                }
                match fs::read(&path) {
                    Ok(bytes) => result.push(Candidate {
                        path,
                        arguments,
                        digest: Sha256::digest(bytes).to_vec(),
                    }),
                    Err(e) => warnings.push(format!("{}：{e}", path.display())),
                }
            }
        }
        result.sort_by(|a, b| a.path.cmp(&b.path));
        Ok((result, warnings))
    }
    pub fn sync(
        candidates: &[Candidate],
        executable: &Path,
        icon: &Path,
    ) -> Result<ShortcutResult, String> {
        let _apartment = apartment()?;
        let target = executable.canonicalize().map_err(|e| e.to_string())?;
        let mut result = ShortcutResult {
            updated: 0,
            failures: Vec::new(),
        };
        for candidate in candidates {
            let update = || -> Result<(), String> {
                if !plain_path(&candidate.path) {
                    return Err("快捷方式已移动或不再是普通文件".into());
                }
                let bytes = fs::read(&candidate.path).map_err(|e| e.to_string())?;
                if Sha256::digest(bytes).as_slice() != candidate.digest {
                    return Err("快捷方式在确认期间已改变，请重新检查".into());
                }
                let link = load(&candidate.path)?;
                let (actual, arguments) = target_and_arguments(&link)?;
                if actual.canonicalize().ok().as_ref() != Some(&target)
                    || arguments != candidate.arguments
                {
                    return Err("快捷方式不再属于当前安装或参数已改变".into());
                }
                unsafe {
                    link.SetIconLocation(PCWSTR(wide(icon).as_ptr()), 0)
                        .map_err(|e| e.to_string())?;
                    link.cast::<IPersistFile>()
                        .map_err(|e| e.to_string())?
                        .Save(PCWSTR(wide(&candidate.path).as_ptr()), true)
                        .map_err(|e| e.to_string())?;
                }
                Ok(())
            };
            match update() {
                Ok(()) => result.updated += 1,
                Err(e) => result
                    .failures
                    .push(format!("{}：{e}", candidate.path.display())),
            }
        }
        Ok(result)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn only_owned_links_change_and_arguments_survive_native_com_roundtrip() {
            let root = tempfile::tempdir().unwrap();
            let executable = std::env::current_exe().unwrap();
            let other = root.path().join("other.exe");
            fs::write(&other, "test").unwrap();
            let icon = root.path().join("custom.ico");
            fs::write(&icon, "test icon location").unwrap();
            let arguments = "--new-document --mode=quick --library-path \"C:\\测试 库\"";
            let make = |name: &str, target: &Path| {
                let _apartment = apartment().unwrap();
                let path = root.path().join(name);
                unsafe {
                    let link: IShellLinkW =
                        CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
                    link.SetPath(PCWSTR(wide(target).as_ptr())).unwrap();
                    let args: Vec<u16> = arguments.encode_utf16().chain(Some(0)).collect();
                    link.SetArguments(PCWSTR(args.as_ptr())).unwrap();
                    link.cast::<IPersistFile>()
                        .unwrap()
                        .Save(PCWSTR(wide(&path).as_ptr()), true)
                        .unwrap();
                }
                path
            };
            let owned = make("owned.lnk", &executable);
            let unowned = make("other.lnk", &other);
            let original = fs::read(&unowned).unwrap();
            let (candidates, warnings) = scan(&[root.path().to_path_buf()], &executable).unwrap();
            assert!(warnings.is_empty());
            assert_eq!(candidates.len(), 1);
            let result = sync(&candidates, &executable, &icon).unwrap();
            assert_eq!(result.updated, 1);
            assert!(result.failures.is_empty());
            assert_eq!(fs::read(&unowned).unwrap(), original);
            {
                let _apartment = apartment().unwrap();
                let link = load(&owned).unwrap();
                assert_eq!(target_and_arguments(&link).unwrap().1, arguments);
                let mut buffer = vec![0; 32768];
                let mut index = 0;
                unsafe {
                    link.GetIconLocation(&mut buffer, &mut index).unwrap();
                }
                assert_eq!(PathBuf::from(text(&buffer)), icon);
            }
            let result = sync(&candidates, &executable, &icon).unwrap();
            assert_eq!(result.updated, 0);
            assert_eq!(result.failures.len(), 1);
        }
    }
}

#[tauri::command]
pub async fn preview_shortcut_icons(app: AppHandle) -> Result<ShortcutPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            let (roots, mut warnings) = platform::roots();
            let (candidates, scan_warnings) =
                platform::scan(&roots, &std::env::current_exe().map_err(|e| e.to_string())?)?;
            warnings.extend(scan_warnings);
            let paths = candidates
                .iter()
                .map(|c| c.path.display().to_string())
                .collect();
            let token = uuid::Uuid::now_v7().to_string();
            let state = app.state::<ShortcutIconState>();
            let mut pending = state.0.lock().map_err(|_| "快捷方式检查正忙")?;
            // A second preview replaces stale confirmation, and cannot expand an earlier target set.
            pending.clear();
            pending.insert(token.clone(), candidates);
            Ok(ShortcutPreview {
                token,
                paths,
                warnings,
            })
        }
        #[cfg(not(windows))]
        {
            let _ = app;
            Err("当前系统不支持 Windows 快捷方式图标同步".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn sync_shortcut_icons(app: AppHandle, token: String) -> Result<ShortcutResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            let state = app.state::<ShortcutIconState>();
            let candidates = state
                .0
                .lock()
                .map_err(|_| "快捷方式检查正忙")?
                .remove(&token)
                .ok_or("确认已失效，请重新检查快捷方式")?;
            platform::sync(
                &candidates,
                &std::env::current_exe().map_err(|e| e.to_string())?,
                &crate::app_icon::shortcut_icon_path(&app)?,
            )
        }
        #[cfg(not(windows))]
        {
            let _ = (app, token);
            Err("当前系统不支持 Windows 快捷方式图标同步".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
