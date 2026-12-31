# 留痕 TraceLog · 后端开发计划

> 本文保留原开发计划。P0–P4 已实现，P5 已生成本机临时签名包，外部分发仍需 Developer ID 与公证凭据。实际启动、范围与限制见 [README](../README.md)。
> 配套文档：[前端对接规范](./frontend-backend-contract.md)

## 1. 已确认的约束

| 项 | 结论 |
|---|---|
| 形态 | Mac 桌面端，Tauri v2 双窗口：菜单栏/可钉桌面的待办面板 + 工作中心主窗口 |
| 架构 | C/S：数据只存云端 PostgreSQL；本机不保留任何数据库或采集文件 |
| 数据库 | PostgreSQL 15+：`JSONB` 存原始报文，`pg_trgm` 检索，`pgvector` 为后续语义检索预留（可选） |
| 采集源 | ① 本地**特定目录**（Git + 文档/产出文件）② 飞书（工作产出 + 聊天，经 `lark-cli`）③ 本地 AI 会话（Codex / Antigravity / Claude） |
| 数据原则 | 全量记录，原始层不可变；整理只读原始层，结果与出处另存 |
| AI 整理 | 只调用本机 `codex` / `agy` CLI；**不得调用 Codex 以外的模型 API，应用不持有任何模型 Key** |
| 密钥 | 连接串存 macOS Keychain；不交给 AI CLI |

## 2. 技术选型

- 壳与后台：Tauri v2（Rust）。命令层 `#[tauri::command]`，后台任务用 `tokio`。
- 数据库访问：`sqlx`（postgres，TLS 用 rustls），迁移使用 `sqlx::migrate::Migrator` 和内嵌 SQL，规避本机链接器加载 SQLx 过程宏失败的问题。
- Keychain：`keyring` crate。
- 子进程：`tokio::process`，统一封装超时、取消、日志流。
- 前端不变：React + TS，通过 `invoke` 与事件通信（见对接规范）。

建议目录：

```
src-tauri/
  migrations/          # 0001_init.sql ...
  src/
    main.rs
    db/                # pool, repo_todos, repo_events, repo_reports
    collectors/        # git.rs files.rs feishu.rs ai_sessions.rs scheduler.rs
    synth/             # snapshot.rs runner.rs schema.rs
    secrets.rs         # keychain
    cli_detect.rs
    commands.rs        # 暴露给前端的全部命令
```

## 3. 数据模型（DDL 草案）

```sql
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- 可选：CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE todos (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL,
  notes        text NOT NULL DEFAULT '',
  status       text NOT NULL CHECK (status IN ('todo','done')),
  priority     smallint NOT NULL DEFAULT 2 CHECK (priority IN (1,2,3)),
  tags         text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON todos (status, priority, created_at DESC);

CREATE TABLE raw_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type  text NOT NULL CHECK (source_type IN
    ('local_git','local_file','feishu_doc','feishu_calendar','feishu_task',
     'feishu_chat','ai_codex','ai_agy','ai_claude')),
  source_uid   text NOT NULL,
  occurred_at  timestamptz NOT NULL,
  collected_at timestamptz NOT NULL DEFAULT now(),
  scope_name   text NOT NULL,
  title        text NOT NULL,
  content_text text NOT NULL DEFAULT '',
  content_hash text NOT NULL,
  raw_payload  jsonb NOT NULL,
  -- embedding vector(1024),  -- 预留
  UNIQUE (source_type, source_uid)
);
CREATE INDEX ON raw_events (occurred_at DESC);
CREATE INDEX ON raw_events (source_type, occurred_at DESC);
CREATE INDEX ON raw_events USING gin (raw_payload jsonb_path_ops);
CREATE INDEX ON raw_events USING gin (content_text gin_trgm_ops);

-- 不可变：禁止 UPDATE / DELETE（修正通过追加新版本事件，见 §5.4）
CREATE FUNCTION raw_events_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'raw_events is immutable'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_raw_events_immutable
  BEFORE UPDATE OR DELETE ON raw_events
  FOR EACH ROW EXECUTE FUNCTION raw_events_immutable();

CREATE TABLE collector_configs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host         text NOT NULL,                 -- 机器名；本机路径按机器隔离
  collector    text NOT NULL,                 -- local_dir | feishu | ai_codex | ai_agy | ai_claude
  config       jsonb NOT NULL,
  cursor_state jsonb NOT NULL DEFAULT '{}',
  last_run_at  timestamptz,
  last_status  text,
  UNIQUE (host, collector)
);

CREATE TABLE ai_reports (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  range_from timestamptz NOT NULL,
  range_to   timestamptz NOT NULL,
  template   text NOT NULL,
  engine     text NOT NULL CHECK (engine IN ('codex','agy')),
  prompt     text NOT NULL DEFAULT '',
  content    jsonb NOT NULL,                  -- sections[]，结构同前端 AiReport
  markdown   text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE report_citations (
  report_id uuid NOT NULL REFERENCES ai_reports(id) ON DELETE CASCADE,
  item_key  text NOT NULL,                    -- 如 KR1.1
  ref_kind  text NOT NULL CHECK (ref_kind IN ('todo','event')),
  ref_id    uuid NOT NULL,
  PRIMARY KEY (report_id, item_key, ref_kind, ref_id)
);
```

要点：幂等靠 `UNIQUE (source_type, source_uid)` + `INSERT … ON CONFLICT DO NOTHING`；`pgvector` 不可用时迁移自动跳过，不影响主流程。

## 4. 各采集器规格

通用：每个采集器实现 `collect(since_cursor) -> Vec<RawEventDraft>`；调度器负责去重写库、推进游标、上报进度。游标只在**写库成功后**推进，失败可重跑。

### 4.1 本地特定目录
- 只扫描用户配置的目录，不监听全局窗口。
- Git：`git log --since/--after <cursor>` 取 hash、作者、分支、改动统计、文件列表；`source_uid = commit hash`。
- 文件：扫描后缀白名单（`.md .docx .xlsx .pdf .sql`）的 mtime/大小；`source_uid = path@mtime`；可提取纯文本做 `content_text`（先支持 md/txt，其余仅元数据）。
- 配置：目录列表、是否开 Git、是否开文件。

### 4.2 飞书（经 `lark-cli`）
- 实现路径：**后端以子进程调用 `lark-cli` 的 `+shortcut` 命令，并以各 `lark-*` skill 的文档为命令契约**；不自己持有飞书凭证，不直连飞书 OpenAPI。
- 命令来源（出自本机已安装的 skill 文档；开发时先用 `lark-cli <域> <+命令> --help` 核对参数，输出统一用 JSON 解析）：

| 采集内容 | 命令（skill） | 说明 |
|---|---|---|
| 登录态检查 | `lark-cli auth status --json --verify`（lark-shared） | 采集前置检查；未登录时提示用户在设置页授权，**后端不代为授权** |
| 聊天消息 | `lark-cli im +chat-messages-list --chat-id oc_xxx --start … --end … --order asc --page-size 50 --page-all`（lark-im） | 私聊用 `--user-id ou_xxx`（需 `--as user`） |
| 会话列表（供白名单勾选） | `im +chat-list` / `im +chat-search`（lark-im） | 设置页选群；本机当前版本需核对这两个命令的实际名称 |
| 云文档 | `lark-cli drive +search --query "" --edited-since <t> --created-by-me …`（lark-drive） | 取“我创建/编辑”的文档清单，再按类型取详情 |
| 日程 | `calendar +agenda`（lark-calendar） | 日程与会议 |
| 会议纪要 / 妙记 | `minutes +search`、`minutes +detail`（lark-minutes）；已知 note_id 时用 lark-note | 摘要、待办、逐字稿 |
| 任务 | `task +get-my-tasks`（lark-task） | 完成动态 |
| 多维表格 | `base +…`（lark-base） | 记录变更；第一版可后置 |

- 工作产出：日程/妙记、云文档、多维表格、任务。聊天：仅采白名单会话，**逐条消息入库**（已确认），`source_uid = message_id`（`om_xxx`），游标为该会话最后一条 `message_id` / 时间；串联与气泡展示在查询层完成。
- 身份：默认 `--as user`（访问自己的日历/文档/聊天）；需要时才用 `--as bot`。输出里的 `[identity: …]` 记录到 `raw_payload._meta`。
- 稳定性：命令加超时；仅对限流/网络错误有限重试，`not found` / `permission denied` / `missing scope` 不重试，直接把原因报给前端；设置环境变量 `LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1 LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1` 避免 `_notice` 干扰 JSON；解析层用样本做回归测试，并在设置页展示 `lark-cli` 版本。

### 4.3 本地 AI 会话
| 来源 | 路径 | 说明 |
|---|---|---|
| Codex | `~/.codex/sessions` | rollout jsonl，`source_uid = session_id` |
| Antigravity | `~/.gemini/antigravity/brain/<conv-id>/.system_generated/logs/transcript.jsonl` | 取 conversation id、轮数、产物 |
| Claude Code | `~/.claude/projects` | 会话 jsonl |

- 以会话为单位入库，`raw_payload` 保留完整轮次；会话仍在进行时按 `(session_id, turn_count)` 追加新版本事件（见 §5.4）。
- **不做入库脱敏**（已确认）：云端库为用户自有 Sealos 库，按原样保存；风险与边界见 §5.3 / §8。

### 4.4 调度
- **仅手动触发**（已确认）：由前端「立即增量扫描 / 拉取」按钮发起，不做定时和启动补采；调度器只保留“单任务互斥 + 取消 + 进度上报”。
- 同一采集器同一时刻只允许一个任务；失败由用户重试，游标保证续采。
- 日后若要自动采集，作为独立开关新增，默认关闭。

## 5. 关键机制

### 5.1 连接与迁移
首次连接空库自动执行迁移；版本表记录 schema 版本；检测到更高版本时拒绝写入并提示升级应用。

### 5.2 AI 整理链路（零残留）
1. 按时间范围从 PG 查 `todos` + `raw_events`。
2. 在系统临时目录 `/tmp/tracelog-job-<id>/` 生成**只读快照**：`manifest.json`、按日期分片的 `events/<yyyy-mm-dd>.jsonl`、`todos.jsonl`；每条带稳定 `ref`（即其 UUID）。快照**不含连接串**。
3. 调用 CLI：
   - `codex exec --sandbox read-only -C <snapshot> …`
   - `agy -p --json-schema <report.schema.json> --add-dir <snapshot> …`
   - 要求输出符合报告 schema 的 JSON；每个 KR 的 `cites` 必须是快照里的 `ref`。
4. 校验：JSON schema 校验；`cites` 中不存在的 ref 一律丢弃并记录告警（防止 AI 编造出处）。
5. 写 `ai_reports` + `report_citations`，推送完成事件。
6. `finally` 中删除快照目录（含取消/失败路径）。
- 数据量大时：先用时间 + 来源 + `pg_trgm` 预筛并分片，再分批整理后合并，避免一次塞满上下文。

### 5.3 安全
- 连接串仅 Keychain；日志里 DSN 一律脱敏。
- 传给 CLI 的只有快照目录；不传环境变量里的密钥。
- 数据库账号建议最小权限：对 `raw_events` 仅 INSERT/SELECT。

### 5.4 不可变与修正
- 原始层禁止改删（触发器强制）。
- 对“会随时间变化”的源（文档、进行中的会话）：以 `source_uid` 带版本后缀（如 `docx_x#rev42`、`sessionId#turn14`）追加新事件，旧版本保留。

## 6. 里程碑

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 | Tauri v2 工程；把现有前端装入双窗口（`?window=widget/center`）；菜单栏图标、快捷键、钉住置顶 | 能在真机弹出待办面板并钉住 |
| P1 | 连接串 + Keychain + 迁移 + `db_test`；待办 CRUD 接真库 | 换电脑填同一连接串能看到同一份待办 |
| P2 | `raw_events` 写入/查询、时间线分页、原始详情；前端 `api` 层从 mock 切到 Tauri | 原始数据仓页面读真数据 |
| P3a | 本地目录采集器（Git + 文件） | 重复扫描不产生重复记录 |
| P3b | 飞书采集器（产出 + 聊天白名单） | 游标增量、断点续采 |
| P3c | AI 会话采集器（三类） | 会话追加版本正确 |
| P4 | 整理链路（快照 → codex/agy → 校验 → 回写 → 清理） | 报告每条结论可点开原始 JSONB；临时目录无残留 |
| P5 | 打包签名、开机自启、错误/日志面板 | 可分发安装包 |

## 7. 测试策略
- 迁移与 repo：用一次性 PG 容器做集成测试。
- 采集器：用固定样例（git 夹具仓库、各类 jsonl 样本、lark-cli 输出样本）做解析 + 幂等测试。
- 整理链路：用假 CLI（输出固定 JSON）测快照、校验、回写、清理。
- 前端：`api` 层接口不变，Playwright 冒烟（待办增删、钉住、整理、溯源）。

## 8. 风险与待决
| 风险 | 对策 |
|---|---|
| 会话/聊天含敏感信息入云（不脱敏） | 采集白名单、仅用用户自有 Sealos 库、库账号最小权限与 TLS；设置页明确提示“原样入库” |
| 云端库账号泄漏 | Keychain、最小权限、TLS 强制 |
| AI 编造出处 | cites 必须落在快照 ref 内，校验失败即丢弃 |
| 数据量增长拖慢整理 | 预筛 + 分片 + 汇总；后续启用 pgvector |
| lark-cli 输出格式变化 | 解析层加样本测试；版本检测 |
| macOS 权限（读取目录/Keychain） | 首次引导；沙盒外分发先用开发者签名 |

## 9. 已确认决策

| 项 | 结论 |
|---|---|
| 飞书聊天 | 逐条消息入库 |
| 采集触发 | 仅手动开启，无定时 |
| 脱敏 | **不做**（原样入库，库为用户自有 Sealos） |
| 云端数据库 | Sealos 托管的 PostgreSQL；连接串由用户在前端设置页自行填写 |
| 飞书采集实现 | 子进程调用 `lark-cli` 的 `+shortcut`，以各 `lark-*` skill 文档为命令契约 |

**仍待确认**：库账号是否按最小权限建专用账号（建议：`raw_events` 仅 INSERT/SELECT）；`pgvector` 在该 Sealos 实例是否可用（不影响第一版）。
