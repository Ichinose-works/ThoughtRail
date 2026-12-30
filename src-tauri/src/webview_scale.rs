//! Keeps the page at its window's scale after the displays change while the window is minimized.
//!
//! Windows parks a minimized window far to the top left. If the monitor nearest to that spot changes
//! and has another scale, WebView2 lays the page out for that monitor and then stops passing on new
//! sizes and scales, even once the window is back. Moving the scale a hair away and back makes the
//! page follow again: https://github.com/MicrosoftEdge/WebView2Feedback/issues/5834
use std::cell::Cell;

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller3;
use windows::core::Interface;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            IsIconic, SIZE_MINIMIZED, SPI_SETWORKAREA, WM_DISPLAYCHANGE, WM_NCDESTROY,
            WM_SETTINGCHANGE, WM_SIZE,
        },
    },
};

const SUBCLASS_ID: usize = 0x5452_5343;

struct PageScale {
    controller: ICoreWebView2Controller3,
    displays_changed: Cell<bool>,
}

fn refresh(controller: &ICoreWebView2Controller3) {
    let mut scale = 0.0;
    unsafe {
        if controller.RasterizationScale(&mut scale).is_ok() {
            let _ = controller.SetRasterizationScale(scale + 1e-5);
            let _ = controller.SetRasterizationScale(scale);
        }
    }
}

pub(crate) fn install(window: &tauri::WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as usize;
    // Runs on the thread that owns the window, as subclassing requires.
    let _ = window.with_webview(move |webview| {
        let Ok(controller) = webview.controller().cast() else {
            return;
        };
        let state = Box::into_raw(Box::new(PageScale {
            controller,
            displays_changed: Cell::new(false),
        }));
        unsafe {
            if SetWindowSubclass(hwnd as HWND, Some(window_proc), SUBCLASS_ID, state as usize) == 0
            {
                drop(Box::from_raw(state));
            }
        }
    });
}

unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    state: usize,
) -> LRESULT {
    let state = state as *mut PageScale;
    let mut restored = None;
    match message {
        WM_DISPLAYCHANGE if IsIconic(hwnd) != 0 => (*state).displays_changed.set(true),
        // Moving or resizing the taskbar also counts as a display change for WebView2.
        WM_SETTINGCHANGE if wparam == SPI_SETWORKAREA as usize && IsIconic(hwnd) != 0 => {
            (*state).displays_changed.set(true)
        }
        WM_SIZE
            if wparam != SIZE_MINIMIZED as usize && (*state).displays_changed.replace(false) =>
        {
            restored = Some((*state).controller.clone())
        }
        WM_NCDESTROY => {
            RemoveWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID);
            drop(Box::from_raw(state));
        }
        _ => {}
    }
    // The window can be destroyed in here, so `state` is not used afterwards.
    let result = DefSubclassProc(hwnd, message, wparam, lparam);
    // By now the page's bounds match the restored window.
    if let Some(controller) = restored {
        refresh(&controller);
    }
    result
}
