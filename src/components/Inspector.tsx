import { api } from '../api'
import { Retry, useRequest } from '../store'
import { useState } from 'react'
import { SOURCE_META, type RawEvent, type SourceType, type TodoItem } from '../types'

export const fmt = (iso: string) => {
  const d = new Date(iso)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function SourceBadge({ type }: { type: SourceType }) {
  const m = SOURCE_META[type]
  return (
    <span className={`badge g-${m.group}`}>
      <em>{m.icon}</em>
      {m.label}
    </span>
  )
}

export function TodoBadge() {
  return (
    <span className="badge g-todo">
      <em>✓</em>已完成待办
    </span>
  )
}

function Readable({ ev }: { ev: RawEvent }) {
  const p = ev.raw_payload as Record<string, any>
  if (ev.source_type === 'feishu_chat') {
    return (
      <div className="chat">
        {(Array.isArray(p.messages)
          ? p.messages
          : [
              {
                id: ev.id,
                sender: p.sender?.name ?? p.sender_name ?? p.sender?.id ?? ev.scope_name,
                text: ev.content_text,
                ts: fmt(ev.occurred_at),
              },
            ]
        ).map((m) => (
          <div key={m.id} className={`bubble ${m.sender === '我' ? 'me' : ''}`}>
            <b>{String(m.sender)}</b>
            <p>{String(m.text)}</p>
            <small>{m.ts ?? ''}</small>
          </div>
        ))}
      </div>
    )
  }
  if (ev.source_type === 'local_git') {
    return (
      <div className="kv">
        <div>
          <span>提交</span>
          <code>{p.hash}</code>
        </div>
        <div>
          <span>分支</span>
          <code>{p.branch}</code>
        </div>
        <div>
          <span>改动</span>
          {p.files_changed} 个文件 · <b className="pos">+{p.insertions}</b> <b className="neg">−{p.deletions}</b>
        </div>
        {p.files && (
          <ul className="files">
            {(p.files as string[]).map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }
  return (
    <div className="kv">
      {Object.entries(p)
        .filter(([k]) => k !== 'records')
        .slice(0, 7)
        .map(([k, v]) => (
          <div key={k}>
            <span>{k}</span>
            <code>{typeof v === 'string' || typeof v === 'number' ? String(v) : JSON.stringify(v)}</code>
          </div>
        ))}
    </div>
  )
}

export function EventInspector({ ev, onClose }: { ev: RawEvent; onClose?: () => void }) {
  const [tab, setTab] = useState<'read' | 'raw'>('read')
  const [copied, setCopied] = useState(false)
  const json = tab === 'raw' ? JSON.stringify(ev.raw_payload, null, 2) : ''
  return (
    <div className="inspector">
      <div className="insp-head">
        <SourceBadge type={ev.source_type} />
        {onClose && (
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        )}
      </div>
      <h3>{ev.title}</h3>
      <p className="insp-text">{ev.content_text}</p>
      <dl className="meta">
        <dt>source_uid</dt>
        <dd>
          <code>{ev.source_uid}</code>
        </dd>
        <dt>occurred_at</dt>
        <dd>
          <code>{ev.occurred_at}</code>
        </dd>
        <dt>collected_at</dt>
        <dd>
          <code>{ev.collected_at}</code>
        </dd>
        <dt>scope_name</dt>
        <dd>{ev.scope_name}</dd>
        <dt>content_hash</dt>
        <dd>
          <code>{ev.content_hash}</code>
        </dd>
      </dl>
      <div className="tabs">
        <button className={tab === 'read' ? 'on' : ''} onClick={() => setTab('read')}>
          可读视图
        </button>
        <button className={tab === 'raw' ? 'on' : ''} onClick={() => setTab('raw')}>
          原始 raw_payload (JSONB)
        </button>
      </div>
      {tab === 'read' ? (
        <Readable ev={ev} />
      ) : (
        <div>
          <div className="lock-row">
            <span className="lock">只读原始层 · AI 整理仅引用，不修改</span>
            <button
              className="pill-btn"
              onClick={() => {
                void navigator.clipboard?.writeText(json)
                setCopied(true)
                setTimeout(() => setCopied(false), 1400)
              }}
            >
              {copied ? '已复制' : '复制 JSON'}
            </button>
          </div>
          <pre className="json">{json}</pre>
        </div>
      )}
    </div>
  )
}

export function TodoInspector({ t, onClose }: { t: TodoItem; onClose?: () => void }) {
  return (
    <div className="inspector">
      <div className="insp-head">
        <TodoBadge />
        {onClose && (
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        )}
      </div>
      <h3>{t.title}</h3>
      {t.notes && <p className="insp-text">{t.notes}</p>}
      <dl className="meta">
        <dt>id</dt>
        <dd>
          <code>{t.id}</code>
        </dd>
        <dt>created_at</dt>
        <dd>
          <code>{t.created_at}</code>
        </dd>
        <dt>completed_at</dt>
        <dd>
          <code>{t.completed_at ?? '—'}</code>
        </dd>
        <dt>tags</dt>
        <dd>{t.tags.map((g) => `#${g}`).join(' ') || '—'}</dd>
        <dt>priority</dt>
        <dd>P{t.priority}</dd>
      </dl>
    </div>
  )
}

export function EventDetail({ id, onClose }: { id: string; onClose?: () => void }) {
  const state = useRequest(() => api.eventGet(id), id)
  if (state.data) return <EventInspector key={id} ev={state.data} onClose={onClose} />
  return (
    <>
      {onClose && (
        <button className="icon-btn" aria-label="关闭" onClick={onClose}>
          ×
        </button>
      )}
      {state.error ? <Retry error={state.error} retry={state.retry} /> : <div className="empty">加载中…</div>}
    </>
  )
}
