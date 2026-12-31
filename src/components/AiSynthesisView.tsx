import { useState } from 'react'
import { api, desktop } from '../api'
import { rangeText } from '../api/types'
import { useStore, Retry, useRequest } from '../store'
import type { AiReport, Citation } from '../types'
import { EventDetail, TodoInspector } from './Inspector'

type Engine = 'codex' | 'agy'
const RANGES = ['本季度', '上季度', '本月', '本周', '自定义']
const date = (d: Date) => d.toLocaleDateString('sv-SE')
function bounds(r: string) {
  const now = new Date(),
    year = now.getFullYear(),
    m = now.getMonth(),
    quarter = m - (m % 3)
  const start =
    r === '本周'
      ? new Date(year, m, now.getDate() - ((now.getDay() + 6) % 7))
      : new Date(year, r === '本月' ? m : r === '上季度' ? quarter - 3 : quarter, 1)
  const end = r === '上季度' ? new Date(year, quarter, 0) : now
  return [date(start), date(end)]
}
const TEMPLATES = ['季度 OKR 成果提炼与复盘', '周报 / 月报按项目汇总', '自由主题检索提炼']

function cn(c: Citation[], kind: Citation['kind']) {
  return c.filter((x) => x.kind === kind).length
}

export function AiSynthesisView() {
  const { revision, start: launch, active, logs, cancel, latest, clis, notify } = useStore()
  const [range, setRange] = useState(RANGES[0])
  const [[from, to], setDates] = useState(() => bounds(range))
  const [source, setSource] = useState('')
  const [keyword, setKeyword] = useState('')
  const [template, setTemplate] = useState(TEMPLATES[0])
  const [engine, setEngine] = useState<Engine>('codex')
  const [prompt, setPrompt] = useState('')
  const [focus, setFocus] = useState<{ title: string; cites: Citation[] } | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [choice, choose] = useState<{ id: string; latest: string } | null>(null)
  const history = useRequest(api.reportList, latest)
  const reports = history.data ?? []
  const id = (choice?.latest === latest ? choice.id : latest) || reports[0]?.id
  const current = useRequest(() => api.reportGet(id), id, !!id)
  const report = current.data
  const refs = report?.sections.flatMap((s) => s.items.flatMap((i) => i.cites)) ?? []
  const evidence = useRequest(() => api.citationsResolve(refs), id + revision, !!report)
  const events = evidence.data?.events ?? [],
    todos = evidence.data?.todos ?? []
  const running = active.synth
  const available = (name: Engine) => clis.data?.some((c) => c.name === name && c.ok)
  const start = () => {
    const end = new Date(to + 'T00:00:00')
    end.setDate(end.getDate() + 1)
    setFocus(null)
    void launch('synth', {
      range_from: new Date(from + 'T00:00:00').toISOString(),
      range_to: end.toISOString(),
      request_id: crypto.randomUUID(),
      source,
      keyword: keyword.trim(),
      template,
      engine,
      prompt,
    })
  }

  const toMarkdown = (r: AiReport) =>
    r.sections
      .map((s) => `## ${s.objective}\n` + s.items.map((i) => `- **${i.key} ${i.title}**：${i.text}`).join('\n'))
      .join('\n\n')

  const resolve = (c: Citation) =>
    c.kind === 'event' ? { ev: events.find((e) => e.id === c.id) } : { todo: todos.find((t) => t.id === c.id) }

  return (
    <div className="view synth">
      <div className="view-main">
        <div className="view-title">
          <h2>AI 整理 · OKR 材料工作台</h2>
          <p>所选记录会交给本机 CLI 处理，可能发送至其模型服务。生成后可点击结论查看出处。</p>
        </div>

        <div className="card cfg">
          <div className="cfg-grid">
            <label>
              时间范围
              <select
                value={range}
                onChange={(e) => {
                  const v = e.target.value
                  setRange(v)
                  if (v !== '自定义') setDates(bounds(v))
                }}
              >
                {RANGES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label>
              整理模板
              <select value={template} onChange={(e) => setTemplate(e.target.value)}>
                {TEMPLATES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="cfg-grid">
            <label>
              开始日期
              <input
                type="date"
                value={from}
                max={to}
                onChange={(e) => {
                  setRange('自定义')
                  setDates([e.target.value, to])
                }}
              />
            </label>
            <label>
              结束日期
              <input
                type="date"
                value={to}
                min={from}
                onChange={(e) => {
                  setRange('自定义')
                  setDates([from, e.target.value])
                }}
              />
            </label>
          </div>
          {desktop && (
            <div className="cfg-grid">
              <label>
                来源
                <select value={source} onChange={(e) => setSource(e.target.value)}>
                  <option value="">全部来源</option>
                  <option value="todo">待办</option>
                  <option value="local">本地目录</option>
                  <option value="feishu">飞书</option>
                  <option value="ai">AI 会话</option>
                </select>
              </label>
              <label>
                限定关键词
                <input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="标题或正文，可留空"
                />
              </label>
            </div>
          )}
          <div className="engines" role="radiogroup" aria-label="执行引擎">
            {(
              [
                ['codex', 'codex CLI', 'codex exec --sandbox read-only'],
                ['agy', 'agy CLI', 'agy -p --json-schema …'],
              ] as [Engine, string, string][]
            ).map(([k, n, c]) => (
              <button
                key={k}
                disabled={!available(k) || !!running}
                role="radio"
                aria-checked={engine === k}
                className={`engine ${engine === k ? 'on' : ''}`}
                onClick={() => setEngine(k)}
              >
                <b>{n}</b>
                <code>{available(k) ? c : clis.loading ? '检测中…' : '不可用，请在云端库与 CLI 页重新检测'}</code>
              </button>
            ))}
          </div>
          <label>
            补充要求
            <textarea rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          </label>
          <div className="cfg-actions">
            <button
              className="primary"
              disabled={!!running || !available(engine) || !from || !to || from > to}
              onClick={start}
            >
              {running ? '整理中…' : '开始 AI 整理'}
            </button>
            {running && (
              <button className="pill-btn" onClick={() => cancel('synth')}>
                取消整理
              </button>
            )}
            {reports.length > 0 && (
              <select
                aria-label="历史报告"
                value={id}
                onChange={(e) => {
                  choose({ id: e.target.value, latest })
                  setFocus(null)
                }}
              >
                {reports.map((r) => (
                  <option key={r.id} value={r.id}>
                    历史：{rangeText(r)} · {r.engine} · {new Date(r.created_at).toLocaleTimeString()}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {logs.length > 0 && (
          <pre className="terminal">
            {logs.join('\n')}
            {running ? '\n▍' : ''}
          </pre>
        )}

        {[history, current, evidence].map((s, i) =>
          s.error ? <Retry key={i} error={s.error} retry={s.retry} /> : null,
        )}
        {history.loading || current.loading ? (
          <div className="empty">读取报告…</div>
        ) : report ? (
          <div className="report">
            <div className="report-head">
              <div>
                <h3>{report.range.split('（')[0]} · 成果报告</h3>
                <small>
                  {report.template} · 由 {report.engine} 生成
                </small>
              </div>
              <button
                className="pill-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(toMarkdown(report))
                  notify('已复制为 Markdown')
                }}
              >
                复制 Markdown
              </button>
            </div>
            {report.sections.map((s) => (
              <div key={s.id} className="obj">
                <h4>{s.objective}</h4>
                {s.items.map((it) => (
                  <div
                    key={it.key}
                    className={`kr ${focus?.title === it.key ? 'on' : ''}`}
                    onClick={() => {
                      setFocus({ title: it.key, cites: it.cites })
                      setOpenId(null)
                    }}
                  >
                    <div className="kr-key">{it.key}</div>
                    <div>
                      <b>{it.title}</b>
                      <p>{it.text}</p>
                      <div className="chips">
                        {cn(it.cites, 'todo') > 0 && (
                          <span className="chip g-todo">待办 ×{cn(it.cites, 'todo')}</span>
                        )}
                        {(['feishu', 'local', 'ai'] as const).map((g) => {
                          const n = it.cites.filter(
                            (c) =>
                              c.kind === 'event' &&
                              events.find((e) => e.id === c.id) &&
                              (
                                {
                                  feishu: ['feishu_doc', 'feishu_calendar', 'feishu_task', 'feishu_chat'],
                                  local: ['local_git', 'local_file'],
                                  ai: ['ai_codex', 'ai_agy', 'ai_claude'],
                                } as Record<string, string[]>
                              )[g].includes(events.find((e) => e.id === c.id)!.source_type),
                          ).length
                          const label = { feishu: '飞书', local: '本地', ai: 'AI 对话' }[g]
                          return n > 0 ? (
                            <span key={g} className={`chip g-${g}`}>
                              {label} ×{n}
                            </span>
                          ) : null
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className="empty big">还没有整理结果。选择时间范围和引擎后，点「开始 AI 整理」。</div>
        )}
      </div>

      <aside className={`drawer ${focus ? 'open' : ''}`}>
        {focus ? (
          <div>
            <div className="insp-head">
              <h3>溯源证据链 · {focus.title}</h3>
              <button className="icon-btn" onClick={() => setFocus(null)} aria-label="关闭">
                ×
              </button>
            </div>
            <p className="insp-text">共 {focus.cites.length} 条原始依据，点击展开查看未改动的 raw_payload。</p>
            {focus.cites.map((c) => {
              const r = resolve(c)
              const title =
                'ev' in r && r.ev
                  ? r.ev.title
                  : 'todo' in r && r.todo
                    ? r.todo.title
                    : evidence.loading
                      ? '加载中…'
                      : '来源已不可用'
              const key = c.kind + c.id
              return (
                <div key={key} className="evidence">
                  <button onClick={() => setOpenId(openId === key ? null : key)}>
                    <span>{c.kind === 'todo' ? '待办' : 'raw'}</span>
                    {title}
                  </button>
                  {openId === key &&
                    ('ev' in r && r.ev ? (
                      <EventDetail id={r.ev.id} />
                    ) : 'todo' in r && r.todo ? (
                      <TodoInspector t={r.todo} />
                    ) : null)}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="drawer-empty">点击报告中的任意一条 KR，右侧展示支撑它的全部原始记录。</div>
        )}
      </aside>
    </div>
  )
}
