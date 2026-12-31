use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgPool;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

mod cli;
mod collect;
mod db;
mod lark;
mod synth;
#[cfg(test)]
mod tests;
mod widget;
use db::pool;

#[derive(Debug, Serialize, Clone)]
struct Failure {
    code: &'static str,
    message: String,
}
type Result<T> = std::result::Result<T, Failure>;
fn error(code: &'static str, message: &str) -> Failure {
    Failure {
        code,
        message: message.into(),
    }
}
fn validation(message: &str) -> Failure {
    error("VALIDATION", message)
}
impl From<sqlx::Error> for Failure {
    fn from(e: sqlx::Error) -> Self {
        match e {
            sqlx::Error::RowNotFound => error("NOT_FOUND", "来源已不可用"),
            sqlx::Error::Database(ref d)
                if matches!(d.code().as_deref(), Some("28P01" | "28000" | "42501")) =>
            {
                error("DB_AUTH", "数据库认证或权限不足")
            }
            sqlx::Error::Database(_) => {
                error("DB_QUERY", "数据库操作失败，请检查表结构、权限和输入")
            }
            _ => error(
                "DB_UNREACHABLE",
                "无法连接 PostgreSQL，请检查网络、TLS 和连接串",
            ),
        }
    }
}
impl From<std::io::Error> for Failure {
    fn from(e: std::io::Error) -> Self {
        validation(&format!(
            "无法读写文件或执行命令，请检查路径和权限（{}）",
            e.kind()
        ))
    }
}
fn changed(app: &AppHandle, id: Uuid) {
    let _ = app.emit("todos:changed", json!({"ids":[id]}));
}
#[tauri::command]
async fn todo_add(app: AppHandle, t: db::NewTodo) -> Result<Value> {
    let id = t.id;
    let item = db::add(&pool(&app).await?, t).await?;
    changed(&app, id);
    Ok(item)
}
#[tauri::command]
async fn todo_toggle(app: AppHandle, id: Uuid, status: String) -> Result<Value> {
    if !matches!(status.as_str(), "todo" | "done") {
        return Err(validation("待办状态无效"));
    }
    let item = db::change(&pool(&app).await?, id, Some(status), None).await?;
    changed(&app, id);
    Ok(item)
}
#[tauri::command]
async fn todo_set_notes(app: AppHandle, id: Uuid, notes: String) -> Result<Value> {
    let item = db::change(&pool(&app).await?, id, None, Some(notes)).await?;
    changed(&app, id);
    Ok(item)
}
#[tauri::command]
async fn todo_remove(app: AppHandle, id: Uuid) -> Result<()> {
    sqlx::query("DELETE FROM todos WHERE id=$1")
        .bind(id)
        .execute(&pool(&app).await?)
        .await?;
    changed(&app, id);
    Ok(())
}

#[derive(Default)]
struct Jobs(Mutex<HashMap<String, (Uuid, CancellationToken)>>);
fn cancel(app: AppHandle, id: Uuid, synth: bool) -> Result<()> {
    for (k, (job, token)) in app.state::<Jobs>().0.lock().unwrap().iter() {
        if *job == id && (k == "synth") == synth {
            token.cancel()
        }
    }
    Ok(())
}
#[tauri::command(rename_all = "snake_case")]
fn collector_cancel(app: AppHandle, job_id: Uuid) -> Result<()> {
    cancel(app, job_id, false)
}
#[tauri::command(rename_all = "snake_case")]
fn synth_cancel(app: AppHandle, job_id: Uuid) -> Result<()> {
    cancel(app, job_id, true)
}
#[tauri::command]
async fn collector_run(app: AppHandle, source: String) -> Result<Value> {
    if !matches!(source.as_str(), "local_dir" | "feishu" | "ai") {
        return Err(validation("来源无效"));
    }
    start(app, source, None).await
}
#[tauri::command]
async fn synth_start(app: AppHandle, o: synth::Options) -> Result<Value> {
    start(app, "synth".into(), Some(o)).await
}
async fn start(app: AppHandle, source: String, options: Option<synth::Options>) -> Result<Value> {
    let id = Uuid::new_v4();
    let token = CancellationToken::new();
    let p = {
        let db = app.state::<db::Database>();
        let guard = db.0.lock().await;
        let p = guard
            .clone()
            .ok_or_else(|| error("DB_UNREACHABLE", "请连接云端库"))?;
        let state = app.state::<Jobs>();
        let mut jobs = state.0.lock().unwrap();
        if jobs.contains_key(&source) {
            return Err(error("COLLECTOR_BUSY", "任务已在运行"));
        }
        jobs.insert(source.clone(), (id, token.clone()));
        p
    };
    tauri::async_runtime::spawn(async move {
        let name = if options.is_some() {
            "synth:done"
        } else {
            "collector:done"
        };
        let log = |line: String| {
            let _ = app.emit("synth:log", json!({"job_id":id,"line":line}));
        };
        let progress = |phase: &str, done: usize| {
            let _=app.emit("collector:progress",json!({"job_id":id,"source":source,"phase":phase,"done":done,"message":format!("{phase} · {done}")}));
        };
        let work = async {
            if let Some(o) = options {
                synth::run(&p, o, log).await
            } else {
                collect::run(&p, &source, progress).await
            }
        };
        let result = tokio::select! {biased; r=work=>r,_=token.cancelled()=>Err(error("CANCELLED","任务已取消"))};
        let mut msg = result.unwrap_or_else(|e| json!({"error":e,"inserted":0,"skipped":0}));
        msg["job_id"] = json!(id);
        msg["source"] = json!(source);
        app.state::<Jobs>().0.lock().unwrap().remove(&source);
        if name == "collector:done" {
            let _ = app.emit("events:changed", json!({"inserted":msg["inserted"]}));
        }
        let _ = app.emit(name, msg);
    });
    Ok(json!({"job_id":id}))
}

static SHORTCUT: AtomicBool = AtomicBool::new(false);
#[tauri::command]
fn open_widget(app: AppHandle) -> Result<()> {
    let w = app
        .get_webview_window("widget")
        .ok_or_else(|| validation("待办窗口不可用"))?;
    w.show()
        .and_then(|_| w.set_focus())
        .map_err(|_| validation("无法显示待办窗口"))
}
fn toggle_widget(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("widget") {
        if w.is_visible().unwrap_or(false) && !widget::pinned() {
            let _ = w.hide();
        } else {
            let _ = open_widget(app.clone());
        }
    }
}
#[tauri::command]
fn open_center(app: AppHandle, view: Option<String>) -> Result<()> {
    let w = app
        .get_webview_window("center")
        .ok_or_else(|| validation("工作中心不可用"))?;
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    if let Some(v) = view {
        let _ = w.emit("center:view", v);
    }
    Ok(())
}
#[tauri::command]
fn startup(app: AppHandle, enabled: Option<bool>) -> Result<Value> {
    let manager = app.autolaunch();
    let failure = |_| validation("无法修改登录项，请检查 macOS 系统设置");
    if let Some(b) = enabled {
        if b {
            manager.enable()
        } else {
            manager.disable()
        }
        .map_err(failure)?;
    }
    Ok(
        json!({"enabled":manager.is_enabled().map_err(failure)?,"shortcut":SHORTCUT.load(Ordering::Relaxed)}),
    )
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .manage(db::Database::default())
        .manage(Jobs::default())
        .setup(|app| {
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("留痕 · 待办 ⌥Space")
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_widget(tray.app_handle())
                    }
                })
                .build(app)?;
            SHORTCUT.store(
                app.global_shortcut()
                    .on_shortcut("Alt+Space", |app, _, e| {
                        if e.state == ShortcutState::Pressed {
                            toggle_widget(app)
                        }
                    })
                    .is_ok(),
                Ordering::Relaxed,
            );
            widget::initialize(app.handle()).map_err(|e| std::io::Error::other(e.message))?;
            Ok(())
        })
        .on_window_event(|w, e| match e {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = w.hide();
            }
            WindowEvent::Focused(false) if w.label() == "widget" && !widget::pinned() => {
                let _ = w.hide();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            db::db_get_status,
            db::db_set_dsn,
            db::db_test,
            cli::cli_detect,
            db::todo_list,
            todo_add,
            todo_toggle,
            todo_remove,
            todo_set_notes,
            db::stats_today,
            db::timeline_query,
            db::timeline_scopes,
            db::event_get,
            db::citations_resolve,
            db::report_get,
            db::report_list,
            collect::collectors_get,
            collect::collectors_set,
            collector_run,
            collector_cancel,
            lark::feishu_auth_status,
            lark::feishu_chat_search,
            synth_start,
            synth_cancel,
            open_center,
            open_widget,
            widget::set_pinned,
            widget::hide_widget,
            widget::widget_preferences,
            startup
        ])
        .build(tauri::generate_context!())
        .expect("TraceLog 启动失败")
        .run(|app, event| match event {
            tauri::RunEvent::Reopen { .. } => {
                let _ = open_center(app.clone(), None);
            }
            tauri::RunEvent::ExitRequested { api, .. } => {
                let state = app.state::<Jobs>();
                let jobs = state.0.lock().unwrap();
                if !jobs.is_empty() {
                    api.prevent_exit();
                    for (_, token) in jobs.values() {
                        token.cancel()
                    }
                    let a = app.clone();
                    tauri::async_runtime::spawn(async move {
                        while !a.state::<Jobs>().0.lock().unwrap().is_empty() {
                            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                        }
                        a.exit(0);
                    });
                }
            }
            _ => {}
        });
}
