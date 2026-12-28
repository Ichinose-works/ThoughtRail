use serde::{Deserialize, Serialize};

const API_KEY_MAX_BYTES: usize = 2_048;
const CLOUD_PROVIDERS: [&str; 3] = ["openai", "gemini", "claude"];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCredentialInput {
    provider: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCloudCredentialInput {
    provider: String,
    api_key: String,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudCredentialStatus {
    provider: String,
    configured: bool,
}

pub(crate) fn validate_cloud_provider(value: &str) -> Result<&str, String> {
    let provider = value.trim().to_ascii_lowercase();
    CLOUD_PROVIDERS
        .into_iter()
        .find(|candidate| *candidate == provider)
        .ok_or_else(|| "不支持的云端 AI 提供器".to_string())
}

fn validate_api_key(value: &str) -> Result<String, String> {
    let api_key = value.trim();
    if api_key.is_empty() {
        return Err("API 密钥不能为空".to_string());
    }
    if api_key.len() > API_KEY_MAX_BYTES {
        return Err(format!("API 密钥不能超过 {API_KEY_MAX_BYTES} 字节"));
    }
    if api_key.chars().any(char::is_control) || api_key.chars().any(char::is_whitespace) {
        return Err("API 密钥不能包含空格、换行或控制字符".to_string());
    }
    Ok(api_key.to_string())
}

fn credential_target(provider: &str) -> String {
    format!("ThoughtRail/AI/{provider}")
}

#[cfg(windows)]
fn wide_null(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

#[cfg(windows)]
fn windows_error(operation: &str) -> String {
    format!("{operation}失败：{}", std::io::Error::last_os_error())
}

#[cfg(windows)]
fn credential_exists(provider: &str) -> Result<bool, String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::{CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC},
    };

    let target = wide_null(&credential_target(provider));
    let mut credential: *mut CREDENTIALW = null_mut();
    let success = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) };
    if success != 0 {
        if credential.is_null() {
            return Err("Windows 凭据读取返回了空指针".to_string());
        }
        unsafe { CredFree(credential.cast()) };
        return Ok(true);
    }
    let code = unsafe { GetLastError() };
    if code == ERROR_NOT_FOUND {
        Ok(false)
    } else {
        Err(windows_error("读取 Windows 凭据状态"))
    }
}

#[cfg(windows)]
fn write_credential(provider: &str, api_key: &str) -> Result<(), String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Security::Credentials::{
        CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    let mut target = wide_null(&credential_target(provider));
    let mut username = wide_null("ThoughtRail");
    let mut secret = api_key.as_bytes().to_vec();
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        CredentialBlobSize: u32::try_from(secret.len())
            .map_err(|_| "API 密钥长度超出 Windows 凭据限制".to_string())?,
        CredentialBlob: secret.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        UserName: username.as_mut_ptr(),
        Comment: null_mut(),
        Attributes: null_mut(),
        TargetAlias: null_mut(),
        ..CREDENTIALW::default()
    };
    let success = unsafe { CredWriteW(&credential, 0) };
    let result = if success == 0 {
        Err(windows_error("写入 Windows 凭据"))
    } else {
        Ok(())
    };
    secret.fill(0);
    result
}

#[cfg(windows)]
fn read_credential(provider: &str) -> Result<String, String> {
    use std::{ptr::null_mut, slice};
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::{CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC},
    };

    let target = wide_null(&credential_target(provider));
    let mut credential: *mut CREDENTIALW = null_mut();
    let success = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) };
    if success == 0 {
        let code = unsafe { GetLastError() };
        return Err(if code == ERROR_NOT_FOUND {
            format!("尚未保存 {} API 密钥", provider_label(provider))
        } else {
            windows_error("读取 Windows 凭据")
        });
    }
    if credential.is_null() {
        return Err("Windows 凭据读取返回了空指针".to_string());
    }
    let result = unsafe {
        let stored = &*credential;
        if stored.CredentialBlobSize == 0 || stored.CredentialBlob.is_null() {
            Err("Windows 凭据内容为空".to_string())
        } else {
            let bytes = slice::from_raw_parts(
                stored.CredentialBlob,
                usize::try_from(stored.CredentialBlobSize).unwrap_or_default(),
            );
            String::from_utf8(bytes.to_vec()).map_err(|_| "Windows 凭据内容格式无效".to_string())
        }
    };
    unsafe { CredFree(credential.cast()) };
    result.and_then(|value| validate_api_key(&value))
}

#[cfg(windows)]
fn delete_credential(provider: &str) -> Result<(), String> {
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC},
    };

    let target = wide_null(&credential_target(provider));
    let success = unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
    if success != 0 {
        return Ok(());
    }
    let code = unsafe { GetLastError() };
    if code == ERROR_NOT_FOUND {
        Ok(())
    } else {
        Err(windows_error("删除 Windows 凭据"))
    }
}

#[cfg(not(windows))]
fn credential_exists(_provider: &str) -> Result<bool, String> {
    Err("云端 API 密钥存储当前仅支持 Windows".to_string())
}

#[cfg(not(windows))]
fn write_credential(_provider: &str, _api_key: &str) -> Result<(), String> {
    Err("云端 API 密钥存储当前仅支持 Windows".to_string())
}

#[cfg(not(windows))]
fn read_credential(_provider: &str) -> Result<String, String> {
    Err("云端 API 密钥存储当前仅支持 Windows".to_string())
}

#[cfg(not(windows))]
fn delete_credential(_provider: &str) -> Result<(), String> {
    Err("云端 API 密钥存储当前仅支持 Windows".to_string())
}

pub(crate) fn provider_label(provider: &str) -> &'static str {
    match provider {
        "openai" => "OpenAI",
        "gemini" => "Google",
        "claude" => "Anthropic",
        _ => "云端 AI",
    }
}

pub(crate) fn load_cloud_api_key(provider: &str) -> Result<String, String> {
    let provider = validate_cloud_provider(provider)?;
    read_credential(provider)
}

// Every new window asks for these at startup; keep the credential reads off the
// native event loop that creates and closes windows.
#[tauri::command]
pub async fn list_cloud_ai_credential_statuses() -> Result<Vec<CloudCredentialStatus>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        CLOUD_PROVIDERS
            .into_iter()
            .map(|provider| {
                Ok(CloudCredentialStatus {
                    provider: provider.to_string(),
                    configured: credential_exists(provider)?,
                })
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn save_cloud_ai_credential(
    input: SaveCloudCredentialInput,
) -> Result<CloudCredentialStatus, String> {
    let provider = validate_cloud_provider(&input.provider)?;
    let api_key = validate_api_key(&input.api_key)?;
    write_credential(provider, &api_key)?;
    Ok(CloudCredentialStatus {
        provider: provider.to_string(),
        configured: true,
    })
}

#[tauri::command]
pub fn delete_cloud_ai_credential(
    input: CloudCredentialInput,
) -> Result<CloudCredentialStatus, String> {
    let provider = validate_cloud_provider(&input.provider)?;
    delete_credential(provider)?;
    Ok(CloudCredentialStatus {
        provider: provider.to_string(),
        configured: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_supported_cloud_providers() {
        assert_eq!(validate_cloud_provider(" OpenAI ").unwrap(), "openai");
        assert_eq!(validate_cloud_provider("GEMINI").unwrap(), "gemini");
        assert!(validate_cloud_provider("ollama").is_err());
        assert!(validate_cloud_provider("unknown").is_err());
    }

    #[test]
    fn validates_api_keys_without_provider_specific_assumptions() {
        assert_eq!(validate_api_key("  sk-example  ").unwrap(), "sk-example");
        assert!(validate_api_key("").is_err());
        assert!(validate_api_key("key with spaces").is_err());
        assert!(validate_api_key(&"k".repeat(API_KEY_MAX_BYTES + 1)).is_err());
    }
}
