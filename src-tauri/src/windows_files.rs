use std::path::Path;

#[cfg(windows)]
fn shell_path(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let value: Vec<u16> = path.as_os_str().encode_wide().collect();
    // Paths captured by WebView may use the Win32 verbatim prefix. Shell file-drop
    // consumers reject that namespace even when ordinary file APIs can read it.
    let prefix: Vec<u16> = "\\\\?\\".encode_utf16().collect();
    let unc: Vec<u16> = "\\\\?\\UNC\\".encode_utf16().collect();
    if value.starts_with(&unc) {
        return "\\\\"
            .encode_utf16()
            .chain(value[unc.len()..].iter().copied())
            .collect();
    }
    if value.starts_with(&prefix) && value.get(5) == Some(&(b':' as u16)) {
        return value[prefix.len()..].to_vec();
    }
    value
}

#[cfg(windows)]
pub fn copy_file(path: &Path, owner: usize) -> Result<(), String> {
    use windows_sys::Win32::{
        Foundation::{GlobalFree, HGLOBAL},
        System::{
            DataExchange::{
                CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW,
                SetClipboardData,
            },
            Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT},
        },
        UI::Shell::DROPFILES,
    };
    struct Buffer(HGLOBAL);
    impl Drop for Buffer {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    GlobalFree(self.0);
                }
            }
        }
    }
    impl Buffer {
        fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
            let buffer = Self(unsafe { GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len()) });
            if buffer.0.is_null() {
                return Err("无法分配剪贴板数据".into());
            }
            let pointer = unsafe { GlobalLock(buffer.0) };
            if pointer.is_null() {
                return Err("无法锁定剪贴板数据".into());
            }
            unsafe {
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), pointer.cast(), bytes.len());
                GlobalUnlock(buffer.0);
            }
            Ok(buffer)
        }
        fn transfer(&mut self, format: u32) -> Result<(), String> {
            if unsafe { SetClipboardData(format, self.0) }.is_null() {
                return Err("Windows 未能接收文件剪贴板数据".into());
            }
            self.0 = std::ptr::null_mut(); // Successful SetClipboardData transfers ownership to Windows.
            Ok(())
        }
    }
    let names: Vec<u16> = shell_path(path).into_iter().chain([0, 0]).collect();
    let header = std::mem::size_of::<DROPFILES>();
    let mut bytes = vec![0_u8; header];
    bytes[0..4].copy_from_slice(&(header as u32).to_le_bytes());
    bytes[16..20].copy_from_slice(&1_u32.to_le_bytes()); // fWide; UTF-16 double-terminated filename list.
    bytes.extend(names.iter().flat_map(|value| value.to_le_bytes()));
    let mut files = Buffer::from_bytes(&bytes)?;
    let mut effect = Buffer::from_bytes(&1_u32.to_le_bytes())?;
    let format_name: Vec<u16> = "Preferred DropEffect".encode_utf16().chain([0]).collect();
    let effect_format = unsafe { RegisterClipboardFormatW(format_name.as_ptr()) };
    if effect_format == 0 {
        return Err("无法注册文件复制格式".into());
    }
    if unsafe { OpenClipboard(owner as _) } == 0 {
        return Err("剪贴板正在被其他程序使用，请重试".into());
    }
    struct Clipboard;
    impl Drop for Clipboard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }
    let _clipboard = Clipboard;
    if unsafe { EmptyClipboard() } == 0 {
        return Err("无法准备剪贴板".into());
    }
    files.transfer(15)?; // CF_HDROP is the predefined Shell file-object format.
    effect.transfer(effect_format)?; // DROPEFFECT_COPY, never cut/move.
    Ok(())
}

#[cfg(not(windows))]
pub fn copy_file(_path: &Path, _owner: usize) -> Result<(), String> {
    Err("文件对象复制目前仅支持 Windows".into())
}

pub fn reveal_file(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::{
            core::PCWSTR,
            Win32::{
                System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
                UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems},
            },
        };
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(|e| format!("无法初始化资源管理器定位：{e}"))?;
            struct Apartment;
            impl Drop for Apartment {
                fn drop(&mut self) {
                    unsafe {
                        CoUninitialize();
                    }
                }
            }
            let _apartment = Apartment;
            let path: Vec<u16> = shell_path(path).into_iter().chain(Some(0)).collect();
            let item = ILCreateFromPathW(PCWSTR(path.as_ptr()));
            if item.is_null() {
                return Err("Windows 无法识别原文件位置".into());
            }
            let result = SHOpenFolderAndSelectItems(item, None, 0)
                .map_err(|error| format!("无法定位源文件：{error}"));
            ILFree(Some(item));
            result
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("资源管理器定位目前仅支持 Windows".into())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn shell_file_paths_support_verbatim_drive_unc_and_unicode_without_changing_names() {
        for (input, expected) in [
            (r"\\?\C:\测试 空格\原件.txt", r"C:\测试 空格\原件.txt"),
            (r"\\?\UNC\server\share\测试.txt", r"\\server\share\测试.txt"),
            (r"F:\原件.txt", r"F:\原件.txt"),
        ] {
            assert_eq!(
                String::from_utf16(&shell_path(Path::new(input))).unwrap(),
                expected
            );
        }
    }
}
