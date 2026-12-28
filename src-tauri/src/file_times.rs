use std::fs::Metadata;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub(crate) struct SourceFileTimes {
    pub created_at: i64,
    pub modified_at: i64,
    pub creation_time_preserved: bool,
    pub modification_time_preserved: bool,
    pub message: Option<String>,
}

#[derive(Debug)]
pub(crate) struct AppliedFileTimes {
    pub creation_time_preserved: bool,
    pub modification_time_preserved: bool,
    pub message: Option<String>,
}

fn system_time_to_unix_millis(value: SystemTime) -> Result<i64, String> {
    match value.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_millis())
            .map_err(|_| "时间超出 ThoughtRail 支持范围".to_string()),
        Err(error) => {
            let millis = i64::try_from(error.duration().as_millis())
                .map_err(|_| "时间超出 ThoughtRail 支持范围".to_string())?;
            Ok(-millis)
        }
    }
}

fn resolve_source_time(
    label: &str,
    value: std::io::Result<SystemTime>,
    fallback: i64,
) -> (i64, bool, Option<String>) {
    match value {
        Ok(value) => match system_time_to_unix_millis(value) {
            Ok(value) => (value, true, None),
            Err(error) => (
                fallback,
                false,
                Some(format!("{label}无效，已使用导入时间：{error}")),
            ),
        },
        Err(error) => (
            fallback,
            false,
            Some(format!("无法读取{label}，已使用导入时间：{error}")),
        ),
    }
}

pub(crate) fn source_file_times(metadata: &Metadata, fallback: i64) -> SourceFileTimes {
    let (created_at, creation_time_preserved, creation_warning) =
        resolve_source_time("创建时间", metadata.created(), fallback);
    let (modified_at, modification_time_preserved, modification_warning) =
        resolve_source_time("修改时间", metadata.modified(), fallback);
    let warnings: Vec<_> = [creation_warning, modification_warning]
        .into_iter()
        .flatten()
        .collect();
    SourceFileTimes {
        created_at,
        modified_at,
        creation_time_preserved,
        modification_time_preserved,
        message: (!warnings.is_empty()).then(|| warnings.join("；")),
    }
}

#[cfg(windows)]
fn unix_millis_to_filetime(value: i64) -> Result<windows_sys::Win32::Foundation::FILETIME, String> {
    use windows_sys::Win32::Foundation::FILETIME;

    const WINDOWS_EPOCH_OFFSET_MILLIS: i128 = 11_644_473_600_000;
    let ticks = (i128::from(value) + WINDOWS_EPOCH_OFFSET_MILLIS)
        .checked_mul(10_000)
        .and_then(|ticks| u64::try_from(ticks).ok())
        .ok_or_else(|| "时间超出 Windows 文件系统支持范围".to_string())?;
    Ok(FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    })
}

#[cfg(windows)]
pub(crate) fn apply_file_times(path: &Path, created_at: i64, modified_at: i64) -> AppliedFileTimes {
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::ptr::null;
    use windows_sys::Win32::Storage::FileSystem::{
        SetFileTime, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_WRITE_ATTRIBUTES,
    };

    let file = match OpenOptions::new()
        .write(true)
        .access_mode(FILE_WRITE_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(path)
    {
        Ok(file) => file,
        Err(error) => {
            return AppliedFileTimes {
                creation_time_preserved: false,
                modification_time_preserved: false,
                message: Some(format!(
                    "创建时间与修改时间均未保留：无法打开文件写入时间属性：{error}"
                )),
            };
        }
    };

    let creation_result = unix_millis_to_filetime(created_at).and_then(|value| {
        let applied = unsafe { SetFileTime(file.as_raw_handle(), &value, null(), null()) };
        (applied != 0)
            .then_some(())
            .ok_or_else(|| std::io::Error::last_os_error().to_string())
    });
    let modification_result = unix_millis_to_filetime(modified_at).and_then(|value| {
        let applied = unsafe { SetFileTime(file.as_raw_handle(), null(), null(), &value) };
        (applied != 0)
            .then_some(())
            .ok_or_else(|| std::io::Error::last_os_error().to_string())
    });
    let mut warnings = Vec::new();
    if let Err(error) = &creation_result {
        warnings.push(format!("创建时间未保留：{error}"));
    }
    if let Err(error) = &modification_result {
        warnings.push(format!("修改时间未保留：{error}"));
    }
    AppliedFileTimes {
        creation_time_preserved: creation_result.is_ok(),
        modification_time_preserved: modification_result.is_ok(),
        message: (!warnings.is_empty()).then(|| warnings.join("；")),
    }
}

#[cfg(not(windows))]
fn unix_millis_to_system_time(value: i64) -> Option<SystemTime> {
    use std::time::Duration;

    if value >= 0 {
        UNIX_EPOCH.checked_add(Duration::from_millis(value as u64))
    } else {
        UNIX_EPOCH.checked_sub(Duration::from_millis(value.unsigned_abs()))
    }
}

#[cfg(not(windows))]
pub(crate) fn apply_file_times(
    path: &Path,
    _created_at: i64,
    modified_at: i64,
) -> AppliedFileTimes {
    let modification_result = unix_millis_to_system_time(modified_at)
        .ok_or_else(|| "时间超出文件系统支持范围".to_string())
        .and_then(|modified| {
            let file = std::fs::OpenOptions::new()
                .write(true)
                .open(path)
                .map_err(|error| error.to_string())?;
            file.set_times(std::fs::FileTimes::new().set_modified(modified))
                .map_err(|error| error.to_string())
        });
    let mut warnings = vec!["当前系统不支持保留文件创建时间".to_string()];
    if let Err(error) = &modification_result {
        warnings.push(format!("修改时间未保留：{error}"));
    }
    AppliedFileTimes {
        creation_time_preserved: false,
        modification_time_preserved: modification_result.is_ok(),
        message: Some(warnings.join("；")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn converts_system_times_on_both_sides_of_the_unix_epoch() {
        assert_eq!(
            system_time_to_unix_millis(UNIX_EPOCH + Duration::from_millis(12_345)).unwrap(),
            12_345
        );
        assert_eq!(
            system_time_to_unix_millis(UNIX_EPOCH - Duration::from_millis(42)).unwrap(),
            -42
        );
    }

    #[test]
    fn falls_back_per_field_and_keeps_the_reason() {
        let (value, preserved, message) = resolve_source_time(
            "创建时间",
            Err(std::io::Error::new(
                std::io::ErrorKind::Unsupported,
                "test filesystem",
            )),
            123_456,
        );
        assert_eq!(value, 123_456);
        assert!(!preserved);
        assert!(message.unwrap().contains("已使用导入时间"));
    }

    #[cfg(windows)]
    #[test]
    fn converts_unix_millis_to_windows_filetime_ticks() {
        let filetime = unix_millis_to_filetime(0).unwrap();
        let ticks = (u64::from(filetime.dwHighDateTime) << 32) | u64::from(filetime.dwLowDateTime);
        assert_eq!(ticks, 116_444_736_000_000_000);
    }
}
