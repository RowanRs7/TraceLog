use super::*;
use sha2::{Digest, Sha256};
use std::path::Path;
use tokio::fs;
use walkdir::WalkDir;

pub struct Draft {
    pub kind: String,
    pub uid: String,
    pub at: DateTime<Utc>,
    pub scope: String,
    pub title: String,
    pub text: String,
    pub payload: Value,
}
pub fn digest(v: &Value) -> String {
    format!("{:x}", Sha256::digest(v.to_string()))
}
fn host() -> String {
    let mut buf = [0u8; 256];
    unsafe {
        libc::gethostname(buf.as_mut_ptr().cast(), buf.len());
    }
    String::from_utf8_lossy(&buf)
        .trim_end_matches('\0')
        .to_owned()
}
fn defaults() -> Value {
    json!({"dirs":[],"feishu":{"calendar":false,"minutes":false,"doc":false,"base":false,"task":false,"chatEnabled":false,"chats":[]},
 "ai":[{"key":"codex","name":"Codex","path":"~/.codex/sessions","enabled":false},
 {"key":"agy","name":"Antigravity","path":"~/.gemini/antigravity/brain","enabled":false},
 {"key":"claude","name":"Claude Code","path":"~/.claude/projects","enabled":false}]})
}
async fn load(p: &PgPool) -> Result<(Value, Value)> {
    Ok(sqlx::query_as(
        "SELECT config,cursor_state FROM collector_configs WHERE host=$1 AND collector='settings'",
    )
    .bind(host())
    .fetch_optional(p)
    .await?
    .unwrap_or_else(|| (defaults(), json!({}))))
}
pub fn list(v: &Value) -> Result<&Vec<Value>> {
    v.as_array().ok_or_else(|| validation("列表格式不正确"))
}
pub fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| validation(&format!("缺少字段 {k}")))
}
#[tauri::command]
pub async fn collectors_get(app: AppHandle) -> Result<Value> {
    let (mut cfg, cursors) = load(&pool(&app).await?).await?;
    for row in cfg["dirs"]
        .as_array_mut()
        .ok_or_else(|| validation("目录配置格式错误"))?
    {
        let path = field(row, "path")?;
        let stamp = ["git", "files"]
            .iter()
            .filter_map(|k| cursors[format!("{k}:{path}")]["at"].as_str())
            .max()
            .unwrap_or("尚未扫描");
        row["cursor"] = json!(stamp);
    }
    for row in cfg["ai"]
        .as_array_mut()
        .ok_or_else(|| validation("AI 配置格式错误"))?
    {
        let c = &cursors[field(row, "key")?];
        row["sessions"] = json!(c["sessions"].as_u64().unwrap_or(0));
        row["cursor"] = json!(c["at"].as_str().unwrap_or("尚未扫描"));
    }
    for row in cfg["feishu"]["chats"]
        .as_array_mut()
        .ok_or_else(|| validation("飞书配置格式错误"))?
    {
        row["cursor"] = json!(cursors[field(row, "chat_id")?]["last"]
            .as_str()
            .unwrap_or("—"));
    }
    Ok(cfg)
}
pub async fn save(p: &PgPool, s: Value) -> Result<()> {
    for d in list(&s["dirs"])? {
        if !Path::new(field(d, "path")?).is_absolute() {
            return Err(validation("请使用目录绝对路径"));
        }
    }
    for c in list(&s["feishu"]["chats"])? {
        if !field(c, "chat_id")?.starts_with("oc_") {
            return Err(validation("请选择有效的飞书会话"));
        }
        field(c, "name")?;
    }
    for a in list(&s["ai"])? {
        if !matches!(field(a, "key")?, "codex" | "agy" | "claude") {
            return Err(validation("未知 AI 来源"));
        }
    }
    sqlx::query("INSERT INTO collector_configs(host,collector,config) VALUES($1,'settings',$2) ON CONFLICT(host,collector) DO UPDATE SET config=excluded.config").bind(host()).bind(s).execute(p).await?;
    Ok(())
}
#[tauri::command]
pub async fn collectors_set(app: AppHandle, s: Value) -> Result<()> {
    save(&pool(&app).await?, s).await
}

pub struct Batch<'a> {
    pub p: &'a PgPool,
    pub cursors: Value,
    pub now: DateTime<Utc>,
    pub inserted: usize,
    pub skipped: usize,
    pub progress: &'a (dyn Fn(&str, usize) + Sync),
}
impl Batch<'_> {
    pub fn since(&self, key: &str) -> Option<DateTime<Utc>> {
        self.cursors[key]["at"].as_str()?.parse().ok()
    }
    // A checkpoint and all the records it covers commit together.
    pub async fn write(&mut self, key: &str, rows: Vec<Draft>, mut cursor: Value) -> Result<()> {
        let mut tx = self.p.begin().await?;
        let mut added = 0;
        let n = rows.len();
        for (i, r) in rows.into_iter().enumerate() {
            let hash = format!("sha256:{}", digest(&r.payload));
            added+=sqlx::query("INSERT INTO raw_events(source_type,source_uid,occurred_at,scope_name,title,content_text,content_hash,raw_payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(source_type,source_uid) DO NOTHING")
        .bind(r.kind).bind(r.uid).bind(r.at).bind(r.scope).bind(r.title).bind(r.text).bind(hash).bind(r.payload).execute(&mut *tx).await?.rows_affected() as usize;
            if i % 25 == 0 {
                (self.progress)("正在写入", self.inserted + i)
            }
        }
        if !cursor.is_null() {
            if cursor["at"].is_null() {
                cursor["at"] = json!(self.now)
            }
            sqlx::query("UPDATE collector_configs SET cursor_state=cursor_state || jsonb_build_object($2::text,$3::jsonb),last_run_at=now(),last_status='ok' WHERE host=$1 AND collector='settings'")
    .bind(host()).bind(key).bind(&cursor).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        self.inserted += added;
        self.skipped += n - added;
        if !cursor.is_null() {
            self.cursors[key] = cursor;
        }
        (self.progress)("已写入", self.inserted);
        Ok(())
    }
}
pub async fn run(p: &PgPool, source: &str, progress: impl Fn(&str, usize) + Sync) -> Result<Value> {
    let (cfg, cursors) = load(p).await?;
    let mut b = Batch {
        p,
        cursors,
        now: Utc::now(),
        inserted: 0,
        skipped: 0,
        progress: &progress,
    };
    progress("正在读取", 0);
    match source {
        "local_dir" => {
            for dir in list(&cfg["dirs"])?.iter().filter(|x| x["enabled"] == true) {
                let path = Path::new(field(dir, "path")?);
                if !path.is_absolute() || !path.is_dir() || path.is_symlink() {
                    return Err(validation("目录不可访问或为符号链接"));
                }
                for k in ["git", "files"] {
                    if dir[k] != true {
                        continue;
                    }
                    let key = format!("{k}:{}", path.display());
                    let since = b.since(&key);
                    let rows = if k == "git" {
                        if !path.join(".git").exists() {
                            continue;
                        }
                        git(path, since).await?
                    } else {
                        scan_files(path, None, since, Some(&mut b)).await?.0
                    };
                    b.write(&key, rows, json!({})).await?;
                }
            }
        }
        "ai" => {
            for a in list(&cfg["ai"])?.iter().filter(|x| x["enabled"] == true) {
                let k = field(a, "key")?;
                let defs = defaults();
                let d = list(&defs["ai"])?
                    .iter()
                    .find(|x| x["key"] == k)
                    .ok_or_else(|| validation("未知 AI 来源"))?;
                let root = cli::home().join(&field(d, "path")?[2..]);
                let (rows, n) = scan_files(&root, Some(k), b.since(k), Some(&mut b)).await?;
                b.write(k, rows, json!({"sessions":n})).await?;
            }
        }
        "feishu" => lark::collect(&mut b, &cfg["feishu"]).await?,
        _ => return Err(validation("未知来源")),
    }
    Ok(json!({"inserted":b.inserted,"skipped":b.skipped}))
}
fn name(p: &Path) -> String {
    p.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
pub async fn git(path: &Path, since: Option<DateTime<Utc>>) -> Result<Vec<Draft>> {
    let bin = cli::find("git")?;
    let mut args = vec![
        "-c",
        "core.quotePath=false",
        "log",
        "--all",
        "--numstat",
        "--source",
        "--no-ext-diff",
        "--no-textconv",
        "--pretty=format:%x1e%H%x1f%cI%x1f%an <%ae>%x1f%S%x1f%B%x1f",
    ];
    let after;
    if let Some(t) = since {
        after = format!("--since={}", t.timestamp() - 1);
        args.push(&after)
    }
    let out = cli::exec(&bin, &args, path, "", 120).await?;
    let mut rows = vec![];
    for record in out.split('\x1e').skip(1) {
        let f: Vec<_> = record.splitn(6, '\x1f').collect();
        if f.len() != 6 {
            return Err(validation("无法读取 Git 提交"));
        }
        let mut files = vec![];
        let (mut plus, mut minus) = (0u64, 0u64);
        for line in f[5].lines() {
            let mut cols = line.splitn(3, '\t');
            if let (Some(a), Some(d), Some(file)) = (cols.next(), cols.next(), cols.next()) {
                plus += a.parse().unwrap_or(0u64);
                minus += d.parse().unwrap_or(0u64);
                files.push(file);
            }
        }
        rows.push(Draft{kind:"local_git".into(),uid:f[0].into(),at:f[1].parse().map_err(|_|validation("提交时间无效"))?,scope:name(path),
     title:f[4].lines().next().unwrap_or(f[0]).into(),text:f[4].into(),payload:json!({"hash":f[0],"author":f[2],"branch":f[3],"message":f[4],"files":files,"files_changed":files.len(),"insertions":plus,"deletions":minus,"numstat":f[5]})});
    }
    Ok(rows)
}
pub async fn scan_files(
    root: &Path,
    ai: Option<&str>,
    since: Option<DateTime<Utc>>,
    mut batch: Option<&mut Batch<'_>>,
) -> Result<(Vec<Draft>, usize)> {
    let mut buffered_bytes = 0u64;
    let mut rows = vec![];
    let mut count = 0;
    for entry in WalkDir::new(root)
        .follow_root_links(false)
        .into_iter()
        .filter_entry(|e| e.file_name() != ".git")
    {
        tokio::task::yield_now().await;
        let e = entry.map_err(|_| validation("无法遍历目录，请检查本机目录和访问权限"))?;
        if !e.file_type().is_file() {
            continue;
        }
        let path = e.path();
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if let Some(k) = ai {
            if ext != "jsonl"
                || (k == "agy" && !path.ends_with(".system_generated/logs/transcript.jsonl"))
            {
                continue;
            }
        } else if !matches!(ext.as_str(), "md" | "txt" | "docx" | "xlsx" | "pdf" | "sql") {
            continue;
        }
        count += 1;
        let meta = fs::metadata(path).await?;
        let at: DateTime<Utc> = meta.modified()?.into();
        if since.is_some_and(|t| at < t) {
            continue;
        }
        // Flush large scans without advancing the watermark. An interrupted scan
        // can safely re-read committed batches via the unique event constraint.
        if let Some(b) = batch.as_deref_mut() {
            if !rows.is_empty()
                && (rows.len() >= 100 || buffered_bytes + meta.len() > 8 * 1024 * 1024)
            {
                b.write("", std::mem::take(&mut rows), Value::Null).await?;
                buffered_bytes = 0;
            }
        }
        buffered_bytes += meta.len();
        if let Some(k) = ai {
            let data = fs::read_to_string(path).await?;
            if data.trim().is_empty() {
                continue;
            }
            let lines = data
                .lines()
                .filter(|s| !s.trim().is_empty())
                .map(serde_json::from_str::<Value>)
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(|_| validation("会话 JSONL 不完整，请稍后重试，游标未推进"))?;
            let first = &lines[0];
            let id = if k == "agy" {
                name(path.ancestors().nth(3).unwrap_or(root))
            } else {
                first["payload"]["id"]
                    .as_str()
                    .or(first["sessionId"].as_str())
                    .unwrap_or_else(|| path.file_stem().unwrap().to_str().unwrap_or("unknown"))
                    .to_owned()
            };
            let scope = first["payload"]["cwd"]
                .as_str()
                .or(first["cwd"].as_str())
                .map(|s| name(Path::new(s)))
                .unwrap_or_else(|| k.into());
            let turns = lines
                .iter()
                .filter(|l| {
                    l["type"] == "user"
                        || l["payload"]["type"] == "user_message"
                        || l["role"] == "user"
                        || l["type"] == "USER_INPUT"
                })
                .count();
            let text = lines
                .iter()
                .filter_map(|l| {
                    l["payload"]["message"]
                        .as_str()
                        .or(l["message"]["content"].as_str())
                        .or(l["content"].as_str())
                })
                .collect::<Vec<_>>()
                .join("\n");
            let mut payload = json!({"session_id":id,"turns":turns,"path":path});
            payload["records"] = Value::Array(lines);
            let version = digest(&payload["records"]);
            rows.push(Draft {
                kind: format!("ai_{k}"),
                uid: format!("{id}#turn{turns}-{}", &version[..16]),
                at,
                scope,
                title: format!(
                    "{k} · {} 轮 · {}",
                    turns,
                    text.chars().take(60).collect::<String>()
                ),
                text,
                payload,
            });
        } else {
            let text = if matches!(ext.as_str(), "md" | "txt") {
                fs::read_to_string(path).await?
            } else {
                String::new()
            };
            rows.push(Draft {
                kind: "local_file".into(),
                uid: format!("{}@{}", path.display(), at.to_rfc3339()),
                at,
                scope: name(root),
                title: name(path),
                payload: json!({"path":path,"size_bytes":meta.len(),"mtime":at,"text":text}),
                text,
            });
        }
    }
    Ok((rows, count))
}
