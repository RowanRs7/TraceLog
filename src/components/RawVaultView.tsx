import { useMemo, useRef, useState, useEffect } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { api, message } from '../api'
import type { Query } from '../api/types'
import { Retry, useRequest, useStore } from '../store'
import type { TimelineItem } from '../types'
import { EventDetail, SourceBadge, TodoBadge, TodoInspector, fmt } from './Inspector'

const TABS: [Query['tab'], string][] = [
  ['all', '全部记录'],
  ['todo', '已完成待办'],
  ['feishu', '飞书'],
  ['local', '本地目录'],
  ['ai', 'AI 协作对话'],
]
const date = (iso: string) => new Date(iso).toLocaleDateString('sv-SE')
export function RawVaultView() {
  const { revision } = useStore()
  const [tab, setTab] = useState<Query['tab']>('all')
  const [scope, setScope] = useState('')
  const [q, setQ] = useState('')
  const [from, since] = useState('')
  const [to, until] = useState('')
  const scopes = useRequest(api.timelineScopes, String(revision))
  const end = new Date(to + 'T00:00:00')
  end.setDate(end.getDate() + 1)
  const query: Query = {
    tab,
    scope,
    q,
    from: from ? new Date(from + 'T00:00:00').toISOString() : undefined,
    to: to ? end.toISOString() : undefined,
  }
  return (
    <div className="view vault">
      <div className="view-main">
        <div className="view-title">
          <h2>原始数据仓</h2>
          <p>按时间查看采集记录和已完成待办。点开一条记录，查看原始报文。</p>
        </div>
        <div className="toolbar">
          <div className="tabs wide">
            {TABS.map(([k, l]) => (
              <button
                key={k}
                className={tab === k ? 'on' : ''}
                onClick={() => {
                  setTab(k)
                  setScope('')
                }}
              >
                {l}
              </button>
            ))}
          </div>
          <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="按项目/会话筛选">
            <option value="">全部项目 / 会话</option>
            <option>待办</option>
            {scopes.data?.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <input type="date" aria-label="开始日期" value={from} max={to} onChange={(e) => since(e.target.value)} />
          <input type="date" aria-label="结束日期" value={to} min={from} onChange={(e) => until(e.target.value)} />
          <input
            className="search"
            placeholder="搜索标题、正文、原始报文…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        {scopes.error && <Retry error={scopes.error} retry={scopes.retry} />}
        <Results key={JSON.stringify([revision, query])} query={query} />
      </div>
    </div>
  )
}
function Results({ query }: { query: Query }) {
  const [rows, set] = useState<TimelineItem[]>([])
  const [selected, select] = useState<TimelineItem>()
  const [cursor, next] = useState<string>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(true)
  const parent = useRef<HTMLDivElement>(null)
  const load = async () => {
    fail('')
    wait(true)
    try {
      const page = await api.timelineQuery({ ...query, cursor })
      set((prev) => prev.concat(page.items))
      next(page.next_cursor)
    } catch (e) {
      fail(message(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    const id = setTimeout(load, 250)
    return () => clearTimeout(id)
  }, [])
  const entries = useMemo(() => {
    const result: (string | TimelineItem)[] = []
    let prev = ''
    for (const row of rows) {
      const day = date(row.at)
      if (day !== prev) result.push(day)
      prev = day
      result.push(row)
    }
    return result
  }, [rows])
  const virtual = useVirtualizer({
    count: entries.length,
    getScrollElement: () => parent.current,
    estimateSize: (i) => (typeof entries[i] === 'string' ? 34 : 40),
    overscan: 8,
  })
  return (
    <>
      <div className="count-line">{busy ? '加载中…' : '已显示 ' + rows.length + ' 条'}</div>
      {error && <Retry error={error} retry={load} />}
      {!busy && !error && !rows.length && (
        <div className="empty">没有符合条件的记录。可更改筛选条件或前往手动采集。</div>
      )}
      <div className="timeline" ref={parent}>
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((v) => {
            const i = entries[v.index]
            const style = { position: 'absolute' as const, top: v.start, height: v.size, left: 0 }
            return typeof i === 'string' ? (
              <div style={style} key={i} className="day-label">
                {i}
              </div>
            ) : (
              <button
                style={style}
                key={i.id}
                className={'row ' + (selected?.id === i.id ? 'on' : '')}
                onClick={() => select(i)}
              >
                <time>{fmt(i.at).slice(6)}</time>
                {i.kind === 'event' ? <SourceBadge type={i.ev.source_type} /> : <TodoBadge />}
                <span className="row-title">
                  {i.kind === 'event'
                    ? (i.group && i.group.count > 1 ? '[' + i.group.count + ' 条] ' : '') + i.ev.title
                    : i.todo.title}
                </span>
                <span className="row-scope">{i.kind === 'event' ? i.ev.scope_name : '待办'}</span>
              </button>
            )
          })}
        </div>
        {cursor && !error && (
          <button className="pill-btn" disabled={busy} onClick={load}>
            加载更多
          </button>
        )}
      </div>
      {selected && (
        <aside className="drawer open" key={selected.id}>
          {selected.kind === 'todo' ? (
            <TodoInspector t={selected.todo} onClose={() => select(undefined)} />
          ) : selected.group && selected.group.count > 1 ? (
            <>
              <div className="insp-head">
                <b>
                  {selected.ev.scope_name} · {selected.group.count} 条
                </b>
                <button aria-label="关闭" className="icon-btn" onClick={() => select(undefined)}>
                  ×
                </button>
              </div>
              {selected.group.ids.map((id) => (
                <EventDetail key={id} id={id} />
              ))}
            </>
          ) : (
            <EventDetail id={selected.id} onClose={() => select(undefined)} />
          )}
        </aside>
      )}
    </>
  )
}
