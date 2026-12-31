import { MOCK_EVENTS, MOCK_TODOS, MOCK_COLLECTORS, buildReport } from '../mock'
import { SOURCE_META, type TodoItem, type TimelineItem, type AiReport } from '../types'
import { rangeText, type Api, type Events, type ReportMeta } from './types'

// Only the browser demo uses localStorage. Never store a connection string.
export function createMock(): Api {
  localStorage.removeItem('tracelog:dsn')
  const read = <T>(key: string, fallback: T): T => {
    try {
      return JSON.parse(localStorage.getItem('tracelog:' + key) ?? 'null') ?? fallback
    } catch {
      return fallback
    }
  }
  const save = (key: string, v: unknown) => localStorage.setItem('tracelog:' + key, JSON.stringify(v))
  let widget = read('widget', { pinned: false, top: true })
  let todos = read('todos', MOCK_TODOS)
  const events = read('events', MOCK_EVENTS)
  let config = read('demoConfig', MOCK_COLLECTORS)
  const reports = read<(AiReport & ReportMeta)[]>('demoReports', [])
  const bus = new EventTarget()
  function emit<K extends keyof Events>(k: K, p: Events[K]) {
    bus.dispatchEvent(new CustomEvent(k, { detail: p }))
  }
  const changed = (id: string) => {
    save('todos', todos)
    emit('todos:changed', { ids: [id] })
  }
  function update(id: string, patch: Partial<TodoItem>) {
    const t = todos.find((t) => t.id === id)
    if (!t) throw Error('来源已不可用')
    const item = { ...t, ...patch }
    todos = todos.map((t) => (t.id === id ? item : t))
    changed(id)
    return item
  }
  const jobs = new Map<string, () => void>()
  const cancel = async (id: string) => {
    jobs.get(id)?.()
    jobs.delete(id)
  }
  return {
    async on(k, fn) {
      const handler = (e: Event) => fn((e as CustomEvent).detail)
      bus.addEventListener(k, handler)
      return () => bus.removeEventListener(k, handler)
    },
    async dbGetStatus() {
      return { connected: true, saved: false }
    },
    async dbSetDsn() {
      throw Error('请在桌面客户端配置连接串')
    },
    async dbTest() {
      return ['TCP / TLS', '核心表', 'JSONB GIN', 'pg_trgm', 'pgvector'].map((label) => ({
        label,
        ok: true,
        detail: '演示结果',
      }))
    },
    async cliDetect() {
      return ['codex', 'agy', 'git', 'lark-cli'].map((name) => ({ name, ok: true, version: '演示' }))
    },
    async todoList(q) {
      return todos.filter((t) => !q?.status || t.status === q.status)
    },
    async todoAdd(t) {
      const item: TodoItem = { ...t, status: 'todo', notes: '', created_at: new Date().toISOString() }
      todos = [item, ...todos]
      changed(t.id)
      return item
    },
    async todoToggle(id, status) {
      return update(id, { status, completed_at: status === 'done' ? new Date().toISOString() : undefined })
    },
    async todoRemove(id) {
      todos = todos.filter((t) => t.id !== id)
      changed(id)
    },
    async todoSetNotes(id, notes) {
      return update(id, { notes })
    },
    async statsToday() {
      return {
        total: events.length,
        collected_today: events.filter(
          (e) => new Date(e.collected_at).toDateString() === new Date().toDateString(),
        ).length,
      }
    },
    async timelineScopes() {
      return [...new Set(events.map((e) => e.scope_name))]
    },
    async timelineQuery(q) {
      const rows: TimelineItem[] = []
      for (const { raw_payload, ...ev } of events) {
        if (q.tab !== 'all' && q.tab !== SOURCE_META[ev.source_type].group) continue
        if (q.scope && q.scope !== ev.scope_name) continue
        if (
          q.q &&
          !(ev.title + ev.content_text + JSON.stringify(raw_payload)).toLowerCase().includes(q.q.toLowerCase())
        )
          continue
        rows.push({ kind: 'event', id: ev.id, at: ev.occurred_at, ev })
      }
      if (['all', 'todo'].includes(q.tab) && (!q.scope || q.scope === '待办'))
        for (const todo of todos) {
          if (
            todo.status === 'done' &&
            todo.completed_at &&
            (!q.q || (todo.title + todo.notes).toLowerCase().includes(q.q.toLowerCase()))
          )
            rows.push({ kind: 'todo', id: todo.id, at: todo.completed_at, todo })
        }
      const hits = rows
        .filter(
          (r) =>
            (!q.from || +new Date(r.at) >= Date.parse(q.from)) && (!q.to || +new Date(r.at) < Date.parse(q.to)),
        )
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      const start = Number(q.cursor || 0),
        end = start + (q.limit ?? 60)
      return { items: hits.slice(start, end), next_cursor: hits.length > end ? String(end) : undefined }
    },
    async eventGet(id) {
      const ev = events.find((e) => e.id === id)
      if (!ev) throw Error('来源已不可用')
      return ev
    },
    async collectorsGet() {
      return config
    },
    async collectorsSet(s) {
      config = s
      save('demoConfig', s)
    },
    async collectorRun(source) {
      const job_id = crypto.randomUUID()
      const timer = setTimeout(() => {
        const original = MOCK_EVENTS.find(
          (e) => SOURCE_META[e.source_type].group === (source === 'local_dir' ? 'local' : source),
        )!
        const at = new Date().toISOString()
        events.unshift({ ...original, id: job_id, source_uid: job_id, occurred_at: at, collected_at: at })
        save('events', events)
        jobs.delete(job_id)
        emit('events:changed', { inserted: 1 })
        emit('collector:done', { job_id, source, inserted: 1, skipped: 0 })
      }, 800)
      jobs.set(job_id, () => {
        clearTimeout(timer)
        emit('collector:done', { job_id, source, inserted: 0, skipped: 0, error: { message: '已取消' } })
      })
      return { job_id }
    },
    collectorCancel: cancel,
    async feishuAuthStatus() {
      return { logged_in: true, user_name: '演示用户' }
    },
    async feishuChatSearch(query) {
      return [{ chat_id: 'oc_' + query, name: query, type: 'group' }]
    },
    async synthStart(o) {
      const job_id = crypto.randomUUID()
      const lines = ['读取演示数据', '生成只读快照', '模拟 ' + o.engine + ' 整理', '核对引用并保存演示报告']
      const timer = setInterval(() => {
        emit('synth:log', { job_id, line: lines.shift()! })
        if (!lines.length) {
          clearInterval(timer)
          jobs.delete(job_id)
          const r = { ...o, ...buildReport(o.engine, rangeText(o), o.template) }
          reports.unshift(r)
          save('demoReports', reports)
          emit('synth:done', { job_id, report_id: r.id })
        }
      }, 350)
      jobs.set(job_id, () => {
        clearInterval(timer)
        emit('synth:done', { job_id, error: { message: '已取消' } })
      })
      return { job_id }
    },
    synthCancel: cancel,
    async reportList() {
      return reports
    },
    async reportGet(id) {
      return reports.find((r) => r.id === id)!
    },
    async citationsResolve(refs) {
      return {
        todos: todos.filter((t) => refs.some((r) => r.kind === 'todo' && r.id === t.id)),
        events: events.filter((e) => refs.some((r) => r.kind === 'event' && r.id === e.id)),
      }
    },
    async openWidget() {
      window.location.search = '?window=widget'
    },
    async openCenter(view) {
      window.location.search = '?window=center&view=' + (view ?? 'vault')
    },
    async widgetPreferences() {
      return widget
    },
    async setPinned({ pinned, top, solo }) {
      widget = { pinned: solo || (pinned ?? widget.pinned), top: top ?? widget.top }
      save('widget', widget)
      emit('widget:preferences', widget)
    },
    async hideWidget() {},
    async startup() {
      return { enabled: false, shortcut: false }
    },
  }
}
