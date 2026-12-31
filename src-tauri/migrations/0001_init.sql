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

CREATE TRIGGER no_truncate BEFORE TRUNCATE ON raw_events
  FOR EACH STATEMENT EXECUTE FUNCTION raw_events_immutable();
CREATE INDEX raw_page ON raw_events(occurred_at DESC,id DESC);
CREATE INDEX raw_collected ON raw_events(collected_at);
CREATE INDEX raw_scope ON raw_events(scope_name);
CREATE INDEX raw_title ON raw_events USING gin(title gin_trgm_ops);
CREATE INDEX todos_page ON todos(completed_at DESC,id DESC) WHERE status='done';
