use super::*;
use chrono::{Local, Timelike};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};
use std::{
    str::FromStr,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

use sqlx::migrate::{Migration, MigrationType, Migrator};
static MIGRATIONS: std::sync::LazyLock<Migrator> = std::sync::LazyLock::new(|| Migrator {
    migrations: vec![Migration::new(
        1,
        "init".into(),
        MigrationType::Simple,
        include_str!("../migrations/0001_init.sql").into(),
        false,
    )]
    .into(),
    ..Migrator::DEFAULT
});
#[derive(Default)]
pub struct Database(pub Mutex<Option<PgPool>>);

fn entry() -> Result<keyring::Entry> {
    keyring::Entry::new("app.tracelog.desktop", "postgresql")
        .map_err(|_| error("DB_AUTH", "无法打开 macOS 钥匙串"))
}
fn options(dsn: &str) -> Result<PgConnectOptions> {
    let invalid = || validation("请填写含主机名的 PostgreSQL URL，禁止明文连接");
    let u = url::Url::parse(dsn).map_err(|_| invalid())?;
    if !matches!(u.scheme(), "postgres" | "postgresql")
        || u.host_str().is_none()
        || u.query_pairs().any(|(k, v)| {
            !matches!(
                (k.as_ref(), v.as_ref()),
                ("sslmode", "require" | "verify-ca" | "verify-full")
                    | ("sslrootcert", _)
                    | ("application_name", _)
            )
        })
    {
        return Err(invalid());
    }
    let opts = PgConnectOptions::from_str(dsn).map_err(|_| invalid())?;
    let mode = match opts.get_ssl_mode() {
        PgSslMode::VerifyFull => PgSslMode::VerifyFull,
        PgSslMode::VerifyCa => PgSslMode::VerifyCa,
        _ => PgSslMode::Require,
    };
    Ok(opts.ssl_mode(mode))
}
pub async fn connect(dsn: &str) -> Result<PgPool> {
    let p = PgPoolOptions::new()
        .max_connections(6)
        .acquire_timeout(Duration::from_secs(10))
        .connect_with(options(dsn)?)
        .await?;
    let version: i32 = sqlx::query_scalar("SELECT current_setting('server_version_num')::int")
        .fetch_one(&p)
        .await?;
    if version < 150000 {
        return Err(error("DB_SCHEMA_OUTDATED", "需要 PostgreSQL 15 或更高版本"));
    }
    check_version(&p).await?;
    MIGRATIONS.run(&p).await.map_err(|_| {
        error(
            "DB_SCHEMA_OUTDATED",
            "迁移失败，请检查库版本及建表、pg_trgm 权限",
        )
    })?;
    Ok(p)
}
async fn check_version(p: &PgPool) -> Result<()> {
    if sqlx::query_scalar::<_, bool>("SELECT to_regclass('_sqlx_migrations') IS NOT NULL")
        .fetch_one(p)
        .await?
    {
        let ver: i64 = sqlx::query_scalar("SELECT coalesce(max(version),0) FROM _sqlx_migrations")
            .fetch_one(p)
            .await?;
        if ver > MIGRATIONS.iter().last().unwrap().version {
            return Err(error(
                "DB_SCHEMA_OUTDATED",
                "云端库版本更高，请先升级 TraceLog",
            ));
        }
    }
    Ok(())
}
pub async fn pool(app: &AppHandle) -> Result<PgPool> {
    let db = app.state::<Database>();
    let current = db.0.lock().await.clone();
    current.ok_or_else(|| error("DB_UNREACHABLE", "请先连接云端库"))
}
fn status(start: Instant) -> Value {
    json!({"saved":true,"connected":true,"schema_version":MIGRATIONS.iter().last().unwrap().version,"latency_ms":start.elapsed().as_millis()})
}
#[tauri::command]
pub async fn db_get_status(app: AppHandle) -> Result<Value> {
    let db = app.state::<Database>();
    let mut slot = db.0.lock().await;
    let start = Instant::now();
    if let Some(p) = slot.as_ref() {
        if let Err(e) = check_version(p).await {
            *slot = None;
            let _ = app.emit(
                "db:status",
                json!({"connected":false,"saved":true,"error":e.message}),
            );
            return Err(e);
        }
        return Ok(status(start));
    }
    let dsn = match entry()?.get_password() {
        Ok(s) => s,
        Err(keyring::Error::NoEntry) => return Ok(json!({"saved":false,"connected":false})),
        Err(_) => return Err(error("DB_AUTH", "请允许读取 macOS 钥匙串")),
    };
    match connect(&dsn).await {
        Ok(p) => {
            *slot = Some(p);
            let s = status(start);
            let _ = app.emit("db:status", &s);
            Ok(s)
        }
        Err(e) => Ok(json!({"connected":false,"saved":true,"error":e.message})),
    }
}
#[tauri::command]
pub async fn db_set_dsn(app: AppHandle, dsn: String) -> Result<()> {
    let db = app.state::<Database>();
    let mut slot = db.0.lock().await;
    if !app.state::<Jobs>().0.lock().unwrap().is_empty() {
        return Err(validation("请先结束正在运行的任务"));
    }
    let start = Instant::now();
    let p = connect(dsn.trim()).await?;
    entry()?
        .set_password(dsn.trim())
        .map_err(|_| error("DB_AUTH", "保存到 macOS 钥匙串失败"))?;
    *slot = Some(p);
    let _ = app.emit("db:status", status(start));
    Ok(())
}
pub async fn checks(p: &PgPool) -> Result<Value> {
    let (tls,tables,idx,trgm,vector):(Option<String>,bool,bool,bool,bool)=sqlx::query_as(
        "SELECT (SELECT version FROM pg_stat_ssl WHERE pid=pg_backend_pid()),
          (SELECT bool_and(to_regclass(n) IS NOT NULL) FROM unnest(ARRAY['todos','raw_events','collector_configs','ai_reports','report_citations']) n),
          EXISTS(SELECT 1 FROM pg_indexes WHERE tablename='raw_events' AND indexdef LIKE '%gin (raw_payload%'),
          EXISTS(SELECT 1 FROM pg_extension WHERE extname='pg_trgm'),
          EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector')").fetch_one(p).await?;
    Ok(json!([
        {"label":"TCP / TLS 握手","ok":tls.is_some(),"detail":tls.unwrap_or_default()},
        {"label":"核心表","ok":tables,"detail":"待办、原始事件、配置、报告、引用"},
        {"label":"JSONB GIN 索引","ok":idx,"detail":"raw_payload"},
        {"label":"pg_trgm","ok":trgm,"detail":"标题和正文检索"},
        {"label":"pgvector（可选）","ok":vector,"detail":if vector{"已启用"}else{"未安装，不影响使用"}}
    ]))
}
#[tauri::command]
pub async fn db_test(app: AppHandle) -> Result<Value> {
    let s = db_get_status(app.clone()).await?;
    if s["connected"] != true {
        return Err(error(
            "DB_UNREACHABLE",
            s["error"].as_str().unwrap_or("请先保存连接串"),
        ));
    }
    checks(&pool(&app).await?).await
}

#[derive(Deserialize)]
pub struct NewTodo {
    pub id: Uuid,
    pub title: String,
    pub priority: i16,
    pub tags: Vec<String>,
}
pub async fn add(p: &PgPool, t: NewTodo) -> Result<Value> {
    if t.title.trim().is_empty() || !(1..=3).contains(&t.priority) {
        return Err(validation("请填写待办标题和有效优先级"));
    }
    sqlx::query("INSERT INTO todos(id,title,status,priority,tags) VALUES($1,$2,'todo',$3,$4) ON CONFLICT DO NOTHING").bind(t.id).bind(t.title.trim()).bind(t.priority).bind(t.tags).execute(p).await?;
    Ok(
        sqlx::query_scalar("SELECT to_jsonb(t) FROM todos t WHERE id=$1")
            .bind(t.id)
            .fetch_one(p)
            .await?,
    )
}
pub async fn change(
    p: &PgPool,
    id: Uuid,
    status: Option<String>,
    notes: Option<String>,
) -> Result<Value> {
    Ok(sqlx::query_scalar("UPDATE todos t SET status=coalesce($2,status),notes=coalesce($3,notes),
       completed_at=CASE WHEN $2='done' THEN coalesce(completed_at,now()) WHEN $2='todo' THEN NULL ELSE completed_at END,updated_at=now()
       WHERE id=$1 RETURNING to_jsonb(t)").bind(id).bind(status).bind(notes).fetch_one(p).await?)
}
#[tauri::command]
pub async fn todo_list(app: AppHandle, status: Option<String>) -> Result<Vec<Value>> {
    Ok(sqlx::query_scalar("SELECT to_jsonb(t)-'updated_at' FROM todos t WHERE $1::text IS NULL OR status=$1 ORDER BY created_at DESC").bind(status).fetch_all(&pool(&app).await?).await?)
}
#[tauri::command]
pub async fn stats_today(app: AppHandle) -> Result<Value> {
    let now = Local::now();
    let start = now
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_local_timezone(Local)
        .earliest()
        .unwrap_or(now.with_hour(0).unwrap_or(now));
    Ok(sqlx::query_scalar("SELECT jsonb_build_object('collected_today',count(*) FILTER(WHERE collected_at>=$1),'total',count(*)) FROM raw_events").bind(start).fetch_one(&pool(&app).await?).await?)
}
#[derive(Deserialize)]
pub struct Query {
    tab: String,
    scope: Option<String>,
    q: Option<String>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    cursor: Option<String>,
    limit: Option<i64>,
}
pub fn pattern(s: Option<&str>) -> Option<String> {
    s.filter(|s| !s.is_empty()).map(|v| {
        v.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    })
}
pub async fn timeline(p: &PgPool, q: Query) -> Result<Value> {
    if !matches!(q.tab.as_str(), "all" | "todo" | "local" | "feishu" | "ai") {
        return Err(validation("未知来源"));
    }
    let limit = q.limit.unwrap_or(60).clamp(1, 150);
    let (at, id): (Option<DateTime<Utc>>, Option<Uuid>) = match q.cursor {
        Some(s) => {
            let (at, id): (DateTime<Utc>, Uuid) =
                serde_json::from_str(&s).map_err(|_| validation("分页游标无效"))?;
            (Some(at), Some(id))
        }
        None => (None, None),
    };
    let mut items: Vec<Value> = sqlx::query_scalar(include_str!("timeline.sql"))
        .bind(q.tab)
        .bind(q.scope.filter(|s| !s.is_empty()))
        .bind(pattern(q.q.as_deref()))
        .bind(q.from)
        .bind(q.to)
        .bind(at)
        .bind(id)
        .bind(limit + 1)
        .fetch_all(p)
        .await?;
    let next = if items.len() > limit as usize {
        items.pop();
        let last = items.last().unwrap();
        Some(json!([last["at"], last["id"]]).to_string())
    } else {
        None
    };
    Ok(json!({"items":items,"next_cursor":next}))
}
#[tauri::command]
pub async fn timeline_query(app: AppHandle, q: Query) -> Result<Value> {
    timeline(&pool(&app).await?, q).await
}
#[tauri::command]
pub async fn timeline_scopes(app: AppHandle) -> Result<Vec<String>> {
    Ok(
        sqlx::query_scalar("SELECT DISTINCT scope_name FROM raw_events ORDER BY 1")
            .fetch_all(&pool(&app).await?)
            .await?,
    )
}
#[tauri::command]
pub async fn event_get(app: AppHandle, id: Uuid) -> Result<Value> {
    Ok(
        sqlx::query_scalar("SELECT to_jsonb(e) FROM raw_events e WHERE id=$1")
            .bind(id)
            .fetch_one(&pool(&app).await?)
            .await?,
    )
}
#[derive(Deserialize)]
pub struct Citation {
    kind: String,
    id: Uuid,
}
pub async fn resolve(p: &PgPool, refs: Vec<Citation>) -> Result<Value> {
    let ids = |kind: &str| {
        refs.iter()
            .filter(|r| r.kind == kind)
            .map(|r| r.id)
            .collect::<Vec<_>>()
    };
    let todos: Vec<Value> = sqlx::query_scalar("SELECT to_jsonb(t) FROM todos t WHERE id=ANY($1)")
        .bind(ids("todo"))
        .fetch_all(p)
        .await?;
    let events:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'title',title,'source_type',source_type) FROM raw_events WHERE id=ANY($1)").bind(ids("event")).fetch_all(p).await?;
    Ok(json!({"todos":todos,"events":events}))
}
#[tauri::command]
pub async fn citations_resolve(app: AppHandle, refs: Vec<Citation>) -> Result<Value> {
    resolve(&pool(&app).await?, refs).await
}
#[tauri::command]
pub async fn report_list(app: AppHandle) -> Result<Vec<Value>> {
    Ok(sqlx::query_scalar("SELECT to_jsonb(m) FROM (SELECT id,range_from,range_to,template,engine,created_at FROM ai_reports ORDER BY created_at DESC) m").fetch_all(&pool(&app).await?).await?)
}
#[tauri::command]
pub async fn report_get(app: AppHandle, id: Uuid) -> Result<Value> {
    Ok(sqlx::query_scalar("SELECT content || jsonb_build_object('id',id,'range_from',range_from,'range_to',range_to,'template',template,'engine',engine,'created_at',created_at) FROM ai_reports WHERE id=$1").bind(id).fetch_one(&pool(&app).await?).await?)
}
