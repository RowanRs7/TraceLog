use super::*;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

pub fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").expect("HOME"))
}
fn search_path() -> String {
    format!("{0}/.local/bin:{0}/.local/lark-cli/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:{1}",home().display(),std::env::var("PATH").unwrap_or_default())
}
pub fn find(name: &str) -> Result<PathBuf> {
    std::env::split_paths(&search_path())
        .filter(|p| p.is_absolute())
        .map(|p| p.join(name))
        .find(|p| p.is_file())
        .ok_or_else(|| error("CLI_NOT_FOUND", &format!("未找到 {name}，请先安装")))
}
// Drop also runs on cancellation of the containing future.
struct Group(Option<u32>);
impl Drop for Group {
    fn drop(&mut self) {
        if let Some(pid) = self.0 {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
    }
}
pub async fn exec(
    bin: &Path,
    args: &[&str],
    cwd: &Path,
    input: &str,
    seconds: u64,
) -> Result<String> {
    let mut c = Command::new(bin);
    c.env_clear()
        .env("HOME", home())
        .env("PATH", search_path())
        .env("LANG", "en_US.UTF-8")
        .env("LARKSUITE_CLI_NO_UPDATE_NOTIFIER", "1")
        .env("LARKSUITE_CLI_NO_SKILLS_NOTIFIER", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(args)
        .current_dir(cwd)
        .process_group(0)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = c.spawn()?;
    let mut group = Group(child.id());
    let output = tokio::time::timeout(Duration::from_secs(seconds), async {
        let mut stdin = child.stdin.take().unwrap();
        let send = async {
            stdin.write_all(input.as_bytes()).await?;
            drop(stdin);
            Ok(())
        };
        tokio::try_join!(send, child.wait_with_output()).map(|(_, out)| out)
    })
    .await
    .map_err(|_| error("TIMEOUT", "本机命令超时"))??;
    group.0 = None;
    if !output.status.success() {
        let s = String::from_utf8_lossy(&output.stderr).to_lowercase();
        let has = |keys: &[&str]| keys.iter().any(|k| s.contains(k));
        return Err(
            if has(&[
                "missing_scope",
                "missing scope",
                "permission denied",
                "forbidden",
                "unauthorized",
                "授权",
                "权限",
            ]) {
                error(
                    "PERMISSION",
                    "命令权限不足，请检查登录状态、授权范围或文件访问权限",
                )
            } else if has(&["not found", "not_found"]) {
                error("NOT_FOUND", "命令或资源不存在")
            } else if has(&[
                "rate limit",
                "rate_limit",
                "network",
                "429",
                "timeout",
                "限流",
            ]) {
                error("TRANSIENT", "网络异常或请求限流")
            } else {
                error(
                    "CLI_FAILED",
                    &format!(
                        "{} 执行失败（{}），请检查版本和登录状态",
                        bin.file_name().unwrap_or_default().to_string_lossy(),
                        output.status
                    ),
                )
            },
        );
    }
    String::from_utf8(output.stdout).map_err(|_| validation("命令输出不是 UTF-8"))
}
async fn detect(name: &str) -> Value {
    let Ok(path) = find(name) else {
        return json!({"name":name,"ok":false,"note":"未安装"});
    };
    match exec(&path, &["--version"], &home(), "", 8).await {
        Ok(v) => {
            json!({"name":name,"ok":true,"path":path,"version":v.lines().next().unwrap_or("")})
        }
        Err(e) => json!({"name":name,"ok":false,"path":path,"note":e.message}),
    }
}
#[tauri::command]
pub async fn cli_detect() -> Vec<Value> {
    futures_util::future::join_all(["codex", "agy", "lark-cli", "git"].map(detect)).await
}
