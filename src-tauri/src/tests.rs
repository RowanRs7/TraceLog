use super::*;
use chrono::Duration;
use std::{fs, os::unix::fs::PermissionsExt, process::Command};
#[tokio::test]
async fn sessions() {
    for k in ["codex", "agy", "claude"] {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join(if k == "agy" {
            "sample/.system_generated/logs/transcript.jsonl"
        } else {
            "sample.jsonl"
        });
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let line = match k {
            "codex" => r#"{"payload":{"id":"sample","type":"user_message","message":"test"}}"#,
            "agy" => r#"{"role":"user","content":"test"}"#,
            _ => r#"{"type":"user","sessionId":"sample","message":{"content":"test"}}"#,
        };
        for n in 1..=2 {
            fs::write(&file, format!("{line}\n").repeat(n)).unwrap();
            let (v, count) = collect::scan_files(tmp.path(), Some(k), None, None)
                .await
                .unwrap();
            assert_eq!(count, 1);
            assert!(v[0].uid.starts_with(&format!("sample#turn{n}-")));
            assert_eq!(v[0].payload["records"].as_array().unwrap().len(), n);
        }
    }
}
#[test]
fn lark_samples() {
    for (k, v) in [
        (
            "doc",
            json!({"token":"docx","edit_time":"1734508800","title":"doc"}),
        ),
        (
            "task",
            json!({"guid":"abc","completed_at":"1734508800000","summary":"done"}),
        ),
        (
            "calendar",
            json!({"event_id":"abc","start_time":{"timestamp":"1734508800"}}),
        ),
        (
            "minutes",
            json!({"token":"abc","create_time":"2024-12-18T08:00:00Z"}),
        ),
    ] {
        let r = lark::draft(k, &v, None, Value::Null).unwrap();
        assert_eq!(r.at.timestamp(), 1734508800);
        assert_eq!(r.payload["_meta"]["identity"], "user");
    }
    assert!(lark::draft("task", &json!({}), None, Value::Null).is_err());
}
#[tokio::test]
async fn git_fixture() {
    let d = tempfile::tempdir().unwrap();
    fs::write(d.path().join("样例.md"), "first\n").unwrap();
    for args in [
        &["init", "-q"][..],
        &["add", "."],
        &[
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.org",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        ],
    ] {
        assert!(Command::new("git")
            .args(args)
            .current_dir(d.path())
            .status()
            .unwrap()
            .success());
    }
    let r = collect::git(d.path(), None).await.unwrap();
    assert_eq!(r[0].payload["files"][0], "样例.md");
    assert_eq!(r[0].payload["insertions"], 1);
}
#[tokio::test]
#[ignore = "Run with scripts/test-postgres.sh against a disposable TLS instance"]
async fn postgres() -> Result<()> {
    let dsn = std::env::var("TRACELOG_TEST_URL").unwrap();
    assert!(dsn.starts_with("postgresql://trace:") && dsn.contains("@127.0.0.1:"));
    assert!(db::connect(&dsn.replace("require", "disable"))
        .await
        .is_err());
    let p = db::connect(&dsn).await?;
    for c in &db::checks(&p).await?.as_array().unwrap()[..4] {
        assert_eq!(c["ok"], true, "{c}")
    }
    let id = Uuid::new_v4();
    for _ in 0..2 {
        db::add(
            &p,
            db::NewTodo {
                id,
                title: "fixture".into(),
                priority: 1,
                tags: vec!["tag".into()],
            },
        )
        .await?;
        db::change(&p, id, Some("done".into()), Some("note".into())).await?;
    }
    let d = tempfile::tempdir()?;
    fs::write(d.path().join("note.md"), "keyword")?;
    collect::save(&p,json!({"dirs":[{"enabled":true,"path":d.path(),"files":true}],"ai":[],"feishu":{"chats":[]}})).await?;
    assert_eq!(
        collect::run(&p, "local_dir", |_, _| {}).await?["inserted"],
        1
    );
    assert_eq!(
        collect::run(&p, "local_dir", |_, _| {}).await?["inserted"],
        0
    );
    let mut b = collect::Batch {
        p: &p,
        cursors: json!({}),
        now: Utc::now(),
        inserted: 0,
        skipped: 0,
        progress: &|_, _| {},
    };
    let chat = json!({"name":"sample","chat_id":"oc_x"});
    for _ in 0..2 {
        let rows=(0..3).map(|i|lark::draft("chat",&json!({"message_id":format!("om_{i}"),"content":"ok","create_time":1734508800+i}),Some(&chat),Value::Null)).collect::<Result<Vec<_>>>()?;
        b.write("oc_x", rows, json!({})).await?;
    }
    assert_eq!((b.inserted, b.skipped), (3, 3));
    for query in [
        "UPDATE raw_events SET title='x'",
        "DELETE FROM raw_events",
        "TRUNCATE raw_events",
    ] {
        assert!(sqlx::query(query).execute(&p).await.is_err())
    }
    let mut cursor = Value::Null;
    let mut items = vec![];
    loop {
        let q = serde_json::from_value(json!({"tab":"all","limit":1,"cursor":cursor})).unwrap();
        let page = db::timeline(&p, q).await?;
        items.extend(page["items"].as_array().unwrap().clone());
        cursor = page["next_cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(items.len(), 3);
    assert_eq!(items[2]["group"]["count"], 3);
    assert!(!json!(items).to_string().contains("raw_payload"));
    let q = serde_json::from_value(json!({"tab":"local","q":"keyword"})).unwrap();
    let event = db::timeline(&p, q).await?["items"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let bin = d.path().join("fake-cli");
    let marker = d.path().join("path");
    let fake = |body: &str| {
        fs::write(&bin,format!("#!/bin/sh\nset -eu\npwd > '{}'\ntest -f manifest.json && test -f todos.jsonl && test -f report.schema.json || exit 2\ntest -z \"${{TRACELOG_TEST_URL-}}\" || exit 3\ncat >/dev/null\n{body}\n",marker.display())).unwrap();
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
    };
    let cleaned =
        || assert!(!std::path::Path::new(fs::read_to_string(&marker).unwrap().trim()).exists());
    let o = synth::Options {
        engine: "codex".into(),
        range_from: Utc::now() - Duration::days(1),
        range_to: Utc::now() + Duration::days(1),
        template: "test".into(),
        prompt: String::new(),
        source: None,
        keyword: None,
        request_id: None,
    };
    let out = json!({"sections":[{"id":"sec","objective":"test","items":[{"key":"KR","title":"test","text":"test","cites":[event,id,"invalid",id]}]}]});
    fake(&format!("echo '{out}'"));
    let report = synth::execute(&p, &o, &bin, |_| {}).await?;
    cleaned();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM report_citations WHERE report_id=$1")
            .bind(
                report["report_id"]
                    .as_str()
                    .unwrap()
                    .parse::<Uuid>()
                    .unwrap()
            )
            .fetch_one(&p)
            .await?,
        2
    );
    let refs = serde_json::from_value(json!([{"kind":"todo","id":id},{"kind":"event","id":event}]))
        .unwrap();
    let resolved = db::resolve(&p, refs).await?;
    assert_eq!(resolved["todos"][0]["notes"], "note");
    assert_eq!(resolved["events"][0]["title"], "note.md");
    let mut again = synth::Options {
        request_id: Some(report["report_id"].as_str().unwrap().parse().unwrap()),
        ..o
    };
    fake("exit 1");
    assert_eq!(synth::execute(&p, &again, &bin, |_| {}).await?, report);
    again.request_id = None;
    again.source = Some("local".into());
    again.keyword = Some("keyword".into());
    let o = again;
    fake("echo '{}'");
    assert!(synth::execute(&p, &o, &bin, |_| {}).await.is_err());
    cleaned();
    fake("sleep 20");
    assert!(tokio::time::timeout(
        std::time::Duration::from_millis(400),
        synth::execute(&p, &o, &bin, |_| {})
    )
    .await
    .is_err());
    cleaned();
    sqlx::query("UPDATE _sqlx_migrations SET version=999")
        .execute(&p)
        .await?;
    assert_eq!(
        db::connect(&dsn).await.unwrap_err().code,
        "DB_SCHEMA_OUTDATED"
    );
    Ok(())
}

#[test]
fn lark_whitelist_and_pagination() {
    let page = json!({"messages":[{"message_id":"om_a","chat_id":"oc_a","create_time":"2026-02-02T10:00:00+08:00"}],"has_more":true,"page_token":"page2"});
    let (messages, token) = lark::page(&page).unwrap();
    assert_eq!(token.as_deref(), Some("page2"));
    let other = json!({"chat_id":"oc_other","name":"other"});
    assert!(lark::draft("chat", &messages[0], Some(&other), Value::Null).is_err());
    assert!(lark::page(&json!({"messages":[],"has_more":true})).is_err());
    assert!(lark::page(&json!({"unexpected":[]})).is_err());
}
#[tokio::test]
async fn directory_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("outside.md"), "skip").unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();
    fs::write(dir.path().join("keep.md"), "yes").unwrap();
    fs::write(dir.path().join("skip.env"), "skip").unwrap();
    let (v, count) = collect::scan_files(dir.path(), None, None, None)
        .await
        .unwrap();
    assert_eq!(count, 1);
    assert_eq!(v[0].text, "yes");
}
