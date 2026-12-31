// The widget is a top-level window, never a child or sheet of the center.
use super::*;
use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior as Behavior};
use objc2_foundation::{MainThreadMarker, NSString, NSUserDefaults};

#[derive(Clone, Copy, Serialize, PartialEq, Debug)]
pub struct Preferences {
    pinned: bool,
    top: bool,
}

fn preference(key: &str) -> bool {
    let defaults = NSUserDefaults::standardUserDefaults();
    let key = NSString::from_str(key);
    defaults.objectForKey(&key).is_none() || defaults.boolForKey(&key)
}

#[tauri::command]
pub fn widget_preferences() -> Preferences {
    Preferences {
        pinned: preference("TraceLogWidgetPinned"),
        top: preference("TraceLogWidgetTop"),
    }
}

pub fn pinned() -> bool {
    preference("TraceLogWidgetPinned")
}

impl Preferences {
    fn update(self, pinned: Option<bool>, top: Option<bool>, solo: bool) -> Self {
        Self {
            pinned: solo || pinned.unwrap_or(self.pinned),
            top: top.unwrap_or(self.top),
        }
    }

    fn save(self) {
        let defaults = NSUserDefaults::standardUserDefaults();
        defaults.setBool_forKey(self.pinned, &NSString::from_str("TraceLogWidgetPinned"));
        defaults.setBool_forKey(self.top, &NSString::from_str("TraceLogWidgetTop"));
    }
}

fn apply(app: &AppHandle, prefs: Preferences, initial: bool) -> Result<()> {
    let _main = MainThreadMarker::new().ok_or_else(|| validation("窗口操作需要主线程"))?;
    let w = app
        .get_webview_window("widget")
        .ok_or_else(|| validation("待办窗口不可用"))?;
    let raw = w.ns_window().map_err(|_| validation("无法获取待办窗口"))?;
    // Safety: this is the live NSWindow owned by w, borrowed only on the AppKit main thread.
    let window =
        unsafe { raw.cast::<NSWindow>().as_ref() }.ok_or_else(|| validation("待办窗口已关闭"))?;
    if initial {
        let frame_name = NSString::from_str("TraceLogDesktopWidget");
        if !window.setFrameUsingName_force(&frame_name, true) {
            if let Ok(Some(m)) = w.primary_monitor() {
                let area = m.work_area();
                let scale = m.scale_factor();
                let x = area.position.x + (area.size.width as i32 - (380.0 * scale) as i32).max(0);
                let y = area.position.y + (16.0 * scale) as i32;
                let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
            }
        }
        // AppKit remembers the dragged position and adjusts it after display changes.
        let _ = window.setFrameAutosaveName(&frame_name);
    }
    w.set_always_on_top(prefs.pinned && prefs.top)
        .map_err(|_| validation("无法切换置顶"))?;
    window.setHidesOnDeactivate(false);
    window.setCanHide(!prefs.pinned);
    window.setCollectionBehavior(if prefs.pinned {
        Behavior::CanJoinAllSpaces | Behavior::Stationary | Behavior::IgnoresCycle
    } else {
        Behavior::empty()
    });
    Ok(())
}

pub fn initialize(app: &AppHandle) -> Result<()> {
    let prefs = widget_preferences();
    apply(app, prefs, true)?;
    if prefs.pinned {
        open_widget(app.clone())
    } else {
        open_center(app.clone(), None)
    }
}

#[tauri::command]
pub async fn set_pinned(
    app: AppHandle,
    pinned: Option<bool>,
    top: Option<bool>,
    solo: Option<bool>,
) -> Result<()> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            let solo = solo.unwrap_or(false);
            let prefs = widget_preferences().update(pinned, top, solo);
            apply(&handle, prefs, false)?;
            prefs.save();
            let _ = handle.emit("widget:preferences", prefs);
            if solo {
                open_widget(handle.clone())?;
                if let Some(center) = handle.get_webview_window("center") {
                    center.hide().map_err(|_| validation("无法收起工作中心"))?;
                }
            }
            Ok(())
        })();
        let _ = sender.send(result);
    })
    .map_err(|_| validation("无法更新待办窗口"))?;
    receiver.await.map_err(|_| validation("待办窗口已关闭"))?
}

#[tauri::command]
pub fn hide_widget(app: AppHandle) -> Result<()> {
    if let Some(w) = app.get_webview_window("widget") {
        w.hide().map_err(|_| validation("无法隐藏待办窗口"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pin_and_top_are_independent() {
        let initial = Preferences {
            pinned: false,
            top: false,
        };
        let solo = initial.update(None, None, true);
        assert_eq!(
            solo,
            Preferences {
                pinned: true,
                top: false
            }
        );
        let floating = solo.update(None, Some(true), false);
        assert!(floating.pinned && floating.top);
        let menu = floating.update(Some(false), None, false);
        assert!(!menu.pinned && menu.top);
        assert_eq!(menu.update(Some(true), None, false), floating);
    }
}
