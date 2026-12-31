import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { AiReport } from '../types'
import { rangeText, type Api, type Events, type ReportMeta } from './types'

export const tauriApi: Api = {
  on: <K extends keyof Events>(event: K, fn: (p: Events[K]) => void) =>
    listen<Events[K]>(event, (e) => fn(e.payload)),
  dbGetStatus: () => invoke('db_get_status'),
  dbSetDsn: (dsn) => invoke('db_set_dsn', { dsn }),
  dbTest: () => invoke('db_test'),
  cliDetect: () => invoke('cli_detect'),
  todoList: (q) => invoke('todo_list', q),
  todoAdd: (t) => invoke('todo_add', { t }),
  todoToggle: (id, status) => invoke('todo_toggle', { id, status }),
  todoSetNotes: (id, notes) => invoke('todo_set_notes', { id, notes }),
  todoRemove: (id) => invoke('todo_remove', { id }),
  statsToday: () => invoke('stats_today'),
  timelineQuery: (q) => invoke('timeline_query', { q }),
  timelineScopes: () => invoke('timeline_scopes'),
  eventGet: (id) => invoke('event_get', { id }),
  collectorsGet: () => invoke('collectors_get'),
  collectorsSet: (s) => invoke('collectors_set', { s }),
  collectorRun: (source) => invoke('collector_run', { source }),
  collectorCancel: (job_id) => invoke('collector_cancel', { job_id }),
  feishuAuthStatus: () => invoke('feishu_auth_status'),
  feishuChatSearch: (query) => invoke('feishu_chat_search', { query }),
  synthStart: (o) => invoke('synth_start', { o }),
  synthCancel: (job_id) => invoke('synth_cancel', { job_id }),
  reportList: () => invoke('report_list'),
  reportGet: async (id) => {
    const r = await invoke<AiReport & ReportMeta>('report_get', { id })
    return { ...r, range: rangeText(r) }
  },
  citationsResolve: (refs) => invoke('citations_resolve', { refs }),
  openWidget: () => invoke('open_widget'),
  openCenter: (view) => invoke('open_center', { view }),
  setPinned: (change) => invoke('set_pinned', change),
  widgetPreferences: () => invoke('widget_preferences'),
  hideWidget: () => invoke('hide_widget'),
  startup: (enabled) => invoke('startup', { enabled }),
}
