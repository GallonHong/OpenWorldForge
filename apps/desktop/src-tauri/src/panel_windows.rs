//! Native monitor recovery for the main editor's blank, same-origin panels.
//! No URL, script, file path or arbitrary target window is accepted.
use serde::{Deserialize, Serialize};
use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewWindow, Window, WindowEvent};

fn is_panel(label: &str) -> bool {
    label
        .strip_prefix("main-created-")
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
pub struct Bounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn title_visible(bounds: Bounds, area: Bounds) -> bool {
    let left = i64::from(bounds.x).max(i64::from(area.x));
    let right = (i64::from(bounds.x) + i64::from(bounds.width))
        .min(i64::from(area.x) + i64::from(area.width));
    let y = i64::from(bounds.y) + 16;
    right - left >= 96 && y >= i64::from(area.y) && y < i64::from(area.y) + i64::from(area.height)
}

fn recover(bounds: Bounds, monitors: &[Bounds]) -> Option<Bounds> {
    let overlap = |m: &&Bounds| {
        let w = (bounds
            .x
            .saturating_add_unsigned(bounds.width)
            .min(m.x.saturating_add_unsigned(m.width))
            .saturating_sub(bounds.x.max(m.x)))
        .max(0);
        let h = (bounds
            .y
            .saturating_add_unsigned(bounds.height)
            .min(m.y.saturating_add_unsigned(m.height))
            .saturating_sub(bounds.y.max(m.y)))
        .max(0);
        i64::from(w) * i64::from(h)
    };
    let monitor = monitors.iter().max_by_key(overlap)?;
    let area = if overlap(&monitor) > 0 {
        monitor
    } else {
        monitors.first()?
    };
    let width = bounds.width.clamp(320, 8192).min(area.width);
    let height = bounds.height.clamp(240, 8192).min(area.height);
    Some(Bounds {
        x: bounds
            .x
            .clamp(area.x, area.x.saturating_add_unsigned(area.width - width)),
        y: bounds
            .y
            .clamp(area.y, area.y.saturating_add_unsigned(area.height - height)),
        width,
        height,
    })
}

#[tauri::command]
pub async fn workspace_panel_bounds(
    window: WebviewWindow,
    label: String,
    restore: Option<Bounds>,
) -> Result<Bounds, String> {
    if window.label() != "main" || !is_panel(&label) {
        return Err("只有主窗口能定位工具面板".into());
    }
    let panel = window.get_webview_window(&label).ok_or("工具窗口已关闭")?;
    let pos = panel.outer_position().map_err(|_| "无法读取工具窗口位置")?;
    let outer = panel.outer_size().map_err(|_| "无法读取工具窗口尺寸")?;
    let current = Bounds {
        x: pos.x,
        y: pos.y,
        width: outer.width,
        height: outer.height,
    };
    if panel.is_minimized().unwrap_or(false) || panel.is_maximized().unwrap_or(false) {
        return Err("窗口暂不需要调整".into());
    }
    let mut monitors = window.available_monitors().map_err(|_| "无法读取显示器")?;
    let anchor = window.current_monitor().ok().flatten();
    monitors.sort_by_key(|m| anchor.as_ref().is_none_or(|a| a.position() != m.position()));
    let areas = monitors
        .iter()
        .map(|m| {
            let r = m.work_area();
            Bounds {
                x: r.position.x,
                y: r.position.y,
                width: r.size.width,
                height: r.size.height,
            }
        })
        .collect::<Vec<_>>();
    // Don't drag a window back to one screen while the user is moving or
    // intentionally spanning monitors. Only intervene if its title is lost.
    if restore.is_none() && areas.iter().any(|m| title_visible(current, *m)) {
        return Ok(current);
    }
    let result = recover(restore.unwrap_or(current), &areas).ok_or("没有可用的显示器")?;
    if (result.width, result.height) != (outer.width, outer.height) {
        let inner = panel.inner_size().map_err(|_| "无法读取工具面板尺寸")?;
        panel
            .set_size(PhysicalSize::new(
                result
                    .width
                    .saturating_sub(outer.width.saturating_sub(inner.width))
                    .max(1),
                result
                    .height
                    .saturating_sub(outer.height.saturating_sub(inner.height))
                    .max(1),
            ))
            .map_err(|_| "无法调整窗口尺寸")?;
    }
    if (pos.x, pos.y) != (result.x, result.y) {
        panel
            .set_position(PhysicalPosition::new(result.x, result.y))
            .map_err(|_| "无法恢复窗口位置")?;
    }
    Ok(result)
}

pub fn lifecycle(window: &Window, event: &WindowEvent) {
    // Destroyed, not CloseRequested. Unsaved work may veto the main close.
    if window.label() == "main" && matches!(event, WindowEvent::Destroyed) {
        for (label, panel) in window.webview_windows() {
            if is_panel(&label) {
                let _ = panel.destroy();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clips_saved_panels_to_current_work_areas() {
        let primary = Bounds {
            x: 0,
            y: 0,
            width: 1600,
            height: 900,
        };
        let left = Bounds {
            x: -1280,
            y: 0,
            width: 1280,
            height: 768,
        };
        let saved = Bounds {
            x: -1200,
            y: 20,
            width: 900,
            height: 700,
        };
        assert_eq!(recover(saved, &[primary, left]), Some(saved));
        assert!(title_visible(saved, left));
        assert!(!title_visible(saved, primary));
        assert!(title_visible(Bounds { x: -370, ..saved }, primary));
        assert!(!title_visible(
            Bounds {
                x: 0,
                y: -500,
                ..saved
            },
            primary
        ));
        assert_eq!(recover(saved, &[primary]), Some(Bounds { x: 0, ..saved }));
        let bad = Bounds {
            x: i32::MIN,
            y: i32::MAX,
            width: u32::MAX,
            height: 0,
        };
        assert_eq!(
            recover(bad, &[primary]),
            Some(Bounds {
                x: 0,
                y: 660,
                width: 1600,
                height: 240
            })
        );
        assert_eq!(recover(saved, &[]), None);
        assert!(is_panel("main-created-0"));
        for bad in [
            "main",
            "main-created-",
            "main-created-1x",
            "other-created-0",
        ] {
            assert!(!is_panel(bad));
        }
    }
}
