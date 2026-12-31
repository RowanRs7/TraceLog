import type { AiReport, Citation, CollectorsState, RawEvent, TimelineItem, TodoItem } from '../types'
export type Source = 'local_dir' | 'feishu' | 'ai'
export interface DbStatus {
  connected: boolean
  saved: boolean
  latency_ms?: number
  schema_version?: number
  error?: string
}
export interface DbCheck {
  label: string
  ok: boolean
  detail: string
}
export interface CliInfo {
  name: string
  ok: boolean
  version?: string
  path?: string
  note?: string
}
export interface Chat {
  name: string
  chat_id: string
  type: string
}
export interface FeishuAuth {
  logged_in: boolean
  user_name?: string
}
export interface Query {
  tab: 'all' | 'local' | 'feishu' | 'ai' | 'todo'
  scope?: string
  q?: string
  from?: string
  to?: string
  cursor?: string
  limit?: number
}
export interface Page {
  items: TimelineItem[]
  next_cursor?: string
}
export interface SynthOptions {
  request_id?: string
  source?: string
  keyword?: string
  range_from: string
  range_to: string
  template: string
  engine: 'codex' | 'agy'
  prompt: string
}
export type ReportMeta = Omit<SynthOptions, 'prompt'> & { id: string; created_at: string }
export type Evidence = { todos: TodoItem[]; events: Pick<RawEvent, 'id' | 'source_type' | 'title'>[] }
export interface Job {
  job_id: string
}
export type WidgetPreferences = { pinned: boolean; top: boolean }
export type Events = {
  'widget:preferences': WidgetPreferences
  'db:status': DbStatus
  'todos:changed': { ids: string[] }
  'events:changed': { inserted: number }
  'center:view': string
  'collector:progress': Job & { source: Source; message: string }
  'collector:done': Job & { source: Source; inserted: number; skipped: number; error?: { message: string } }
  'synth:log': Job & { line: string }
  'synth:done': Job & { report_id?: string; error?: { message: string } }
}
export interface Api {
  on<K extends keyof Events>(event: K, callback: (payload: Events[K]) => void): Promise<() => void>
  dbGetStatus(): Promise<DbStatus>
  dbSetDsn(dsn: string): Promise<void>
  dbTest(): Promise<DbCheck[]>
  cliDetect(): Promise<CliInfo[]>
  todoList(q?: { status?: TodoItem['status'] }): Promise<TodoItem[]>
  todoAdd(t: Pick<TodoItem, 'id' | 'title' | 'priority' | 'tags'>): Promise<TodoItem>
  todoToggle(id: string, status: TodoItem['status']): Promise<TodoItem>
  todoRemove(id: string): Promise<void>
  todoSetNotes(id: string, notes: string): Promise<TodoItem>
  statsToday(): Promise<{ collected_today: number; total: number }>
  timelineQuery(q: Query): Promise<Page>
  timelineScopes(): Promise<string[]>
  eventGet(id: string): Promise<RawEvent>
  collectorsGet(): Promise<CollectorsState>
  collectorsSet(s: CollectorsState): Promise<void>
  collectorRun(source: Source): Promise<Job>
  collectorCancel(job_id: string): Promise<void>
  feishuAuthStatus(): Promise<FeishuAuth>
  feishuChatSearch(query: string): Promise<Chat[]>
  synthStart(o: SynthOptions): Promise<Job>
  synthCancel(job_id: string): Promise<void>
  reportList(): Promise<ReportMeta[]>
  reportGet(id: string): Promise<AiReport>
  citationsResolve(refs: Citation[]): Promise<Evidence>
  openWidget(): Promise<void>
  openCenter(view?: string): Promise<void>
  widgetPreferences(): Promise<WidgetPreferences>
  setPinned(change: Partial<WidgetPreferences> & { solo?: boolean }): Promise<void>
  hideWidget(): Promise<void>
  startup(enabled?: boolean): Promise<{ enabled: boolean; shortcut: boolean }>
}
export const rangeText = (o: Pick<SynthOptions, 'range_from' | 'range_to'>) =>
  new Date(o.range_from).toLocaleDateString() + ' – ' + new Date(+new Date(o.range_to) - 1).toLocaleDateString()
