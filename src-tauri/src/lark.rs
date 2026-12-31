use super::*;
use chrono::{Duration, Local, NaiveDate, NaiveDateTime};
use collect::{digest, field, list, Batch, Draft};
use std::path::Path;

async fn invoke(args: &[&str], dir: &Path) -> Result<Value> {
    let bin = cli::find("lark-cli")?;
    let mut args = args.to_vec();
    if args[0] != "auth" {
        args.extend(["--as", "user", "--format", "json"])
    }
    for attempt in 0..3 {
        match cli::exec(&bin, &args, dir, "", 90).await {
            Ok(out) => {
                let v: Value =
                    serde_json::from_str(out.trim_start_matches("[identity: user]").trim())
                        .map_err(|_| validation("飞书 CLI 输出格式无效，请检查版本"))?;
                if v["ok"] == false || v["identity"] == "bot" && args[0] != "auth" {
                    return Err(validation("请使用飞书用户身份登录"));
                }
                return Ok(v.get("data").cloned().unwrap_or(v));
            }
            Err(e) if matches!(e.code, "TRANSIENT" | "TIMEOUT") && attempt < 2 => {
                tokio::time::sleep(std::time::Duration::from_secs(attempt + 1)).await
            }
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}
async fn call(args: &[&str]) -> Result<Value> {
    invoke(args, &cli::home()).await
}
#[tauri::command]
pub async fn feishu_auth_status() -> Result<Value> {
    let v = call(&["auth", "status", "--json", "--verify"]).await?;
    let user = &v["identities"]["user"];
    let logged = v["verified"] != false
        && (user["status"] == "active"
            || user["status"] == "valid"
            || user["tokenStatus"] == "valid"
            || v["identity"] == "user" && v["verified"] == true);
    Ok(json!({"logged_in":logged,"identity":"user","user_name":user["userName"]}))
}
pub(super) fn page(v: &Value) -> Result<(&[Value], Option<String>)> {
    let items = if let Some(a) = v.as_array() {
        a
    } else {
        [
            "items", "chats", "messages", "events", "results", "minutes", "tasks",
        ]
        .iter()
        .find_map(|k| v[*k].as_array())
        .ok_or_else(|| validation("飞书列表字段未知，未推进游标"))?
    };
    let token = if v["has_more"] == true {
        Some(field(v, "page_token")?.to_owned())
    } else {
        None
    };
    Ok((items, token))
}
fn pick<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| v[*k].as_str().filter(|s| !s.is_empty()))
}
#[tauri::command]
pub async fn feishu_chat_search(query: String) -> Result<Vec<Value>> {
    let mut token = None;
    let mut out = vec![];
    loop {
        let mut args = vec![
            "im",
            "+chat-list",
            "--types=p2p,group",
            "--page-size",
            "100",
            "--sort",
            "active_time",
        ];
        if let Some(t) = token.as_deref() {
            args.extend(["--page-token", t]);
        }
        let v = call(&args).await?;
        let (items, next) = page(&v)?;
        for c in items {
            let id = field(c, "chat_id")?;
            let name = pick(c, &["name", "chat_name", "user_name"]).unwrap_or(id);
            if name.to_lowercase().contains(&query.to_lowercase()) || id == query {
                out.push(json!({"chat_id":id,"name":name,"type":pick(c,&["chat_mode","type"]).unwrap_or("group")}));
            }
        }
        if next.is_none() || out.len() >= 50 {
            break;
        }
        if token == next {
            return Err(validation("飞书分页游标重复"));
        }
        token = next;
    }
    Ok(out)
}
fn time(v: &Value) -> Option<DateTime<Utc>> {
    let s = if let Some(t) = v.as_str() {
        t.to_owned()
    } else if let Some(t) = v.as_i64() {
        t.to_string()
    } else {
        return time(v.get("timestamp").or(v.get("date"))?);
    };
    if let Ok(n) = s.parse::<i64>() {
        return if n > 1_000_000_000_000 {
            DateTime::from_timestamp_millis(n)
        } else {
            DateTime::from_timestamp(n, 0)
        };
    }
    if let Ok(t) = s.parse() {
        return Some(t);
    }
    let local = NaiveDateTime::parse_from_str(&s, "%Y-%m-%d %H:%M:%S")
        .ok()
        .or_else(|| {
            NaiveDate::parse_from_str(&s, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
        })?;
    Some(local.and_local_timezone(Local).earliest()?.to_utc())
}
pub fn draft(k: &str, item: &Value, chat: Option<&Value>, detail: Value) -> Result<Draft> {
    let (kind, scope) = match k {
        "doc" => ("feishu_doc", "云文档"),
        "task" => ("feishu_task", "飞书任务"),
        "minutes" => ("feishu_calendar", "会议妙记"),
        "calendar" => ("feishu_calendar", "飞书日程"),
        _ => ("feishu_chat", "飞书聊天"),
    };
    let id = pick(
        item,
        &[
            "message_id",
            "event_id",
            "task_guid",
            "guid",
            "minute_token",
            "token",
            "doc_token",
            "obj_token",
            "id",
            "url",
        ],
    )
    .or_else(|| pick(&item["result_meta"], &["token", "url", "doc_token"]))
    .ok_or_else(|| validation("飞书记录缺少 ID"))?;
    if let Some(c) = chat {
        if !id.starts_with("om_") || item["chat_id"].as_str().is_some_and(|x| x != c["chat_id"]) {
            return Err(validation("消息不属于指定的白名单会话"));
        }
    }
    let mut payload = item.clone();
    payload["_meta"] = json!({"identity":"user","source":k,"chat_id":chat.map(|c|&c["chat_id"])});
    if !detail.is_null() {
        payload["_detail"] = detail
    }
    let uid = if chat.is_some() {
        id.into()
    } else {
        format!("{k}:{id}#{}", &digest(&payload)[..24])
    };
    let at = [
        "completed_at",
        "completed_time",
        "edit_time_iso",
        "start_time_iso",
        "create_time_iso",
        "edit_time",
        "update_time",
        "start_time",
        "start",
        "create_time",
        "created_at",
        "timestamp",
        "time",
    ]
    .iter()
    .find_map(|key| time(&item[*key]).or_else(|| time(&item["result_meta"][*key])))
    .ok_or_else(|| validation("无法解析飞书时间，未推进游标"))?;
    let text = pick(
        item,
        &["content", "text", "description", "summary", "title"],
    )
    .map(String::from)
    .unwrap_or_else(|| item.to_string());
    let title = pick(
        item,
        &["title", "summary", "name", "subject", "title_highlighted"],
    )
    .unwrap_or(&text)
    .chars()
    .take(96)
    .collect();
    Ok(Draft {
        kind: kind.into(),
        uid,
        at,
        scope: chat
            .and_then(|c| c["name"].as_str())
            .unwrap_or(scope)
            .into(),
        title,
        text,
        payload,
    })
}
async fn detail(k: &str, item: &Value) -> Result<Value> {
    match k {
        "doc" => {
            let url = pick(item, &["url", "doc_token", "token"])
                .or_else(|| pick(&item["result_meta"], &["url", "token"]))
                .ok_or_else(|| validation("文档缺少链接"))?;
            call(&["docs", "+fetch", "--doc", url, "--detail", "full"]).await
        }
        "minutes" => {
            let id = pick(item, &["token", "minute_token"])
                .ok_or_else(|| validation("妙记缺少 token"))?;
            let temp = tempfile::Builder::new()
                .prefix("tracelog-minutes-")
                .tempdir()?;
            let mut detail = invoke(
                &[
                    "minutes",
                    "+detail",
                    "--minute-tokens",
                    id,
                    "--summary",
                    "--todo",
                    "--transcript",
                ],
                temp.path(),
            )
            .await?;
            let path = temp.path().join("minutes").join(id).join("transcript.txt");
            if path.is_file()
                && path
                    .canonicalize()?
                    .starts_with(temp.path().canonicalize()?)
            {
                detail["transcript"] = json!(std::fs::read_to_string(path)?)
            }
            Ok(detail)
        }
        _ => Ok(Value::Null),
    }
}
async fn stream(
    b: &mut Batch<'_>,
    k: &str,
    chat: Option<&Value>,
    initial: DateTime<Utc>,
) -> Result<()> {
    let key = if let Some(c) = chat {
        field(c, "chat_id")?
    } else {
        k
    };
    let mut start = b.since(key).unwrap_or(initial);
    // Preserve pagination for a fixed time window when a later page fails.
    let mut resume = b.cursors[key]["page_token"].as_str().map(str::to_owned);
    let resume_to = b.cursors[key]["until"]
        .as_str()
        .and_then(|s| s.parse::<DateTime<Utc>>().ok());
    let mut last = b.cursors[key]["last"].clone();
    while start < b.now {
        let until = if resume.is_some() {
            resume_to.unwrap_or(b.now).min(b.now)
        } else if matches!(k, "calendar" | "minutes" | "doc") {
            (start + Duration::days(7)).min(b.now)
        } else {
            b.now
        };
        let from = start.to_rfc3339();
        let to = until.to_rfc3339();
        let mut token = resume.take();
        loop {
            let mut args = match k {
                "calendar" => vec!["calendar", "+agenda", "--start", &from, "--end", &to],
                "minutes" => vec![
                    "minutes",
                    "+search",
                    "--participant-ids",
                    "me",
                    "--start",
                    &from,
                    "--end",
                    &to,
                ],
                "doc" => vec![
                    "drive",
                    "+search",
                    "--query",
                    "",
                    "--doc-types",
                    "docx,wiki",
                    "--edited-since",
                    &from,
                    "--edited-until",
                    &to,
                ],
                "task" => vec!["task", "+get-my-tasks", "--complete=true"],
                _ => vec![
                    "im",
                    "+chat-messages-list",
                    "--chat-id",
                    key,
                    "--start",
                    &from,
                    "--end",
                    &to,
                    "--order",
                    "asc",
                    "--page-size",
                    "50",
                ],
            };
            if let Some(t) = token.as_deref() {
                args.extend(["--page-token", t]);
            }
            let result = call(&args).await?;
            let (items, next) = page(&result)?;
            let mut rows = vec![];
            for item in items {
                let r = draft(k, item, chat, detail(k, item).await?)?;
                if k == "task" && (r.at < start || r.at >= until) {
                    continue;
                }
                if chat.is_some() {
                    last = json!(r.uid);
                    if let Some(replies) = item["thread_replies"].as_array() {
                        for reply in replies {
                            rows.push(draft(k, reply, chat, Value::Null)?)
                        }
                    }
                }
                rows.push(r);
            }
            // Only advance to a fully consumed range. Replay of interrupted pages is idempotent.
            let checkpoint = if next.is_none() { until } else { start };
            b.write(
                key,
                rows,
                json!({"at":checkpoint,"last":last,"page_token":next,"until":until}),
            )
            .await?;
            if next.is_none() {
                break;
            }
            if token == next {
                return Err(validation("飞书分页游标重复"));
            }
            token = next;
        }
        start = until;
    }
    Ok(())
}
pub async fn collect(b: &mut Batch<'_>, cfg: &Value) -> Result<()> {
    if feishu_auth_status().await?["logged_in"] != true {
        return Err(validation("请先在终端完成 lark-cli auth login"));
    }
    let initial = cfg["since"]
        .as_str()
        .and_then(|s| time(&json!(s)))
        .unwrap_or(b.now - Duration::days(30));
    for k in ["calendar", "minutes", "doc", "task"] {
        if cfg[k] == true {
            stream(b, k, None, initial).await?
        }
    }
    if cfg["chatEnabled"] == true {
        for c in list(&cfg["chats"])?.iter().filter(|x| x["enabled"] == true) {
            if !field(c, "chat_id")?.starts_with("oc_") {
                return Err(validation("飞书会话 ID 无效"));
            }
            stream(b, "chat", Some(c), initial).await?;
        }
    }
    Ok(())
}
