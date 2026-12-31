export type SourceType =
  | 'local_git'
  | 'local_file'
  | 'feishu_doc'
  | 'feishu_calendar'
  | 'feishu_task'
  | 'feishu_chat'
  | 'ai_codex'
  | 'ai_agy'
  | 'ai_claude'

export interface RawEvent {
  id: string
  source_type: SourceType
  source_uid: string
  occurred_at: string
  collected_at: string
  scope_name: string
  title: string
  content_text: string
  content_hash: string
  raw_payload: Record<string, unknown>
}

export interface TodoItem {
  id: string
  title: string
  notes: string
  status: 'todo' | 'done'
  priority: 1 | 2 | 3
  tags: string[]
  created_at: string
  completed_at?: string
}

export interface Citation {
  kind: 'todo' | 'event'
  id: string
}

export interface ReportItem {
  key: string
  title: string
  text: string
  cites: Citation[]
}

export interface ReportSection {
  id: string
  objective: string
  items: ReportItem[]
}

export interface AiReport {
  id: string
  range: string
  template: string
  engine: 'codex' | 'agy'
  created_at: string
  sections: ReportSection[]
}

export interface WatchedDir {
  path: string
  enabled: boolean
  git: boolean
  files: boolean
  cursor: string
}

export interface ChatRule {
  chat_id: string
  name: string
  enabled: boolean
  cursor: string
}

export interface FeishuConfig {
  calendar: boolean
  doc: boolean
  minutes?: boolean
  since?: string
  base: boolean
  task: boolean
  chatEnabled: boolean
  chats: ChatRule[]
}

export interface AiSourceConfig {
  key: 'codex' | 'agy' | 'claude'
  name: string
  path: string
  enabled: boolean
  sessions: number
  cursor: string
}

export interface CollectorsState {
  dirs: WatchedDir[]
  feishu: FeishuConfig
  ai: AiSourceConfig[]
}

export type TimelineItem =
  | { kind: 'todo'; id: string; at: string; todo: TodoItem }
  | {
      kind: 'event'
      id: string
      at: string
      ev: Omit<RawEvent, 'raw_payload'>
      group?: { count: number; ids: string[]; first_id: string; last_id: string }
    }

export const SOURCE_META: Record<SourceType, { label: string; group: 'feishu' | 'local' | 'ai'; icon: string }> = {
  local_git: { label: 'Git 提交', group: 'local', icon: '⎇' },
  local_file: { label: '本地文件', group: 'local', icon: '▤' },
  feishu_doc: { label: '飞书文档', group: 'feishu', icon: '▦' },
  feishu_calendar: { label: '飞书日程', group: 'feishu', icon: '◷' },
  feishu_task: { label: '飞书任务', group: 'feishu', icon: '☑' },
  feishu_chat: { label: '飞书聊天', group: 'feishu', icon: '✉' },
  ai_codex: { label: 'Codex 会话', group: 'ai', icon: '✦' },
  ai_agy: { label: 'agy 会话', group: 'ai', icon: '✧' },
  ai_claude: { label: 'Claude 会话', group: 'ai', icon: '✺' },
}
