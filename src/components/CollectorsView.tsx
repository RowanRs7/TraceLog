import { useState } from 'react'
import { api, desktop } from '../api'
import type { Chat, Source } from '../api/types'
import { useRequest, Retry, useStore } from '../store'
import type { CollectorsState } from '../types'

function Switch({ on, onChange, label }: { on: boolean; onChange: (b: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={'switch ' + (on ? 'on' : '')}
      onClick={() => onChange(!on)}
    >
      <i />
    </button>
  )
}
function Run({ source, disabled }: { source: Source; disabled: boolean }) {
  const { active, start, cancel } = useStore()
  const job = active[source]
  return job ? (
    <>
      <span className="cursor">{job.message}</span>
      <button className="pill-btn" disabled={!job.id} onClick={() => cancel(source)}>
        取消
      </button>
    </>
  ) : (
    <button disabled={disabled} className="primary sm" onClick={() => void start(source)}>
      {source === 'feishu' ? '立即增量拉取' : '立即增量扫描'}
    </button>
  )
}
export function CollectorsView() {
  const { revision } = useStore()
  const saved = useRequest(api.collectorsGet, String(revision))
  if (saved.error) return <Retry error={saved.error} retry={saved.retry} />
  return saved.data ? <Config initial={saved.data} /> : <div className="empty">读取采集配置中…</div>
}
function Config({ initial }: { initial: CollectorsState }) {
  const { active, handle, clis, notify } = useStore()
  const [c, set] = useState(initial)
  const [busy, wait] = useState(false)
  const [path, dir] = useState('')
  const [query, search] = useState('')
  const [hits, show] = useState<Chat[]>()
  const [searching, loading] = useState(false)
  const auth = useRequest(api.feishuAuthStatus, 'auth')
  const save = async (next: CollectorsState) => {
    wait(true)
    try {
      await api.collectorsSet(next)
      set(next)
    } catch (e) {
      handle(e)
    } finally {
      wait(false)
    }
  }
  const f = c.feishu
  const patch = (change: Partial<typeof f>) => save({ ...c, feishu: { ...f, ...change } })
  const locked = busy || !!(active.ai || active.feishu || active.local_dir)
  return (
    <div className="view single">
      <div className="view-main wide">
        <div className="view-title">
          <h2>手动采集</h2>
          <p>每次只采集你启用的来源。配置自动保存，点击扫描或拉取才会开始。</p>
          <p className="warning">采集内容（含聊天、AI 会话）将原样写入你的云端库。请先确认目录和会话范围。</p>
        </div>
        <section className="card">
          <h3>
            ① 本地特定目录 <small>仅扫描所列目录，Git 需填写仓库根目录</small>
          </h3>
          <fieldset disabled={locked}>
            {c.dirs.map((d, i) => {
              const update = (change: Partial<typeof d>) =>
                save({ ...c, dirs: c.dirs.map((x, j) => (j === i ? { ...x, ...change } : x)) })
              return (
                <div key={d.path} className="line">
                  <Switch label="启用目录" on={d.enabled} onChange={(enabled) => update({ enabled })} />
                  <div className="grow">
                    <code>{d.path}</code>
                    <div className="opts">
                      <label>
                        <input
                          type="checkbox"
                          checked={d.git}
                          onChange={(e) => update({ git: e.target.checked })}
                        />
                        Git 提交与分支
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          checked={d.files}
                          onChange={(e) => update({ files: e.target.checked })}
                        />
                        文档（md、txt、docx、xlsx、pdf、sql）
                      </label>
                      <span className="cursor">{d.cursor}</span>
                    </div>
                  </div>
                  <button
                    aria-label="移除目录"
                    className="icon-btn"
                    onClick={() => save({ ...c, dirs: c.dirs.filter((x) => x !== d) })}
                  >
                    ×
                  </button>
                </div>
              )
            })}
            <form
              className="add-line"
              onSubmit={(e) => {
                e.preventDefault()
                const p = path.trim()
                if (!p.startsWith('/') || c.dirs.some((x) => x.path === p)) {
                  notify('请填写未添加过的绝对路径')
                  return
                }
                void save({
                  ...c,
                  dirs: [...c.dirs, { path: p, enabled: true, git: true, files: true, cursor: '尚未扫描' }],
                })
                dir('')
              }}
            >
              <input placeholder="输入目录的绝对路径" value={path} onChange={(e) => dir(e.target.value)} />
              <button className="pill-btn">添加</button>
            </form>
          </fieldset>
          <div className="add-line">
            <Run source="local_dir" disabled={busy || !c.dirs.some((d) => d.enabled && (d.git || d.files))} />
          </div>
        </section>
        <section className="card">
          <h3>
            ② 飞书 <small>lark-cli {clis.data?.find((c) => c.name === 'lark-cli')?.version}</small>
          </h3>
          <div className="line">
            <span className="grow">
              {auth.loading
                ? '检查登录状态…'
                : auth.data?.logged_in
                  ? '已登录 ' + (auth.data.user_name ?? '')
                  : (auth.error ?? '未登录，请在终端执行 lark-cli auth login')}
            </span>
            <button className="pill-btn" onClick={auth.retry}>
              重新检查
            </button>
            <Run
              source="feishu"
              disabled={
                busy ||
                !auth.data?.logged_in ||
                !(
                  f.calendar ||
                  f.doc ||
                  f.minutes ||
                  f.task ||
                  (f.chatEnabled && f.chats.some((ch) => ch.enabled))
                )
              }
            />
          </div>
          <fieldset disabled={locked}>
            <label className="line tight">
              首次拉取起始日{' '}
              <input type="date" value={f.since ?? ''} onChange={(e) => patch({ since: e.target.value })} />
              <small>默认近 30 天，已有游标的来源从上次继续</small>
            </label>
            <div className="grid2">
              {(
                [
                  ['calendar', '日程'],
                  ['minutes', '会议妙记与逐字稿'],
                  ['doc', '编辑的云文档（Docx / Wiki）'],
                  ['task', '任务完成动态'],
                ] as const
              ).map(([k, l]) => (
                <div key={k} className="line tight">
                  <Switch label={l} on={!!f[k]} onChange={(v) => patch({ [k]: v })} />
                  {l}
                </div>
              ))}
            </div>
            <div className="sub">
              聊天白名单{' '}
              <Switch label="聊天级采集" on={f.chatEnabled} onChange={(chatEnabled) => patch({ chatEnabled })} />
            </div>
            {f.chats.map((ch) => (
              <div key={ch.chat_id} className="line tight">
                <input
                  aria-label={ch.name}
                  type="checkbox"
                  disabled={!f.chatEnabled}
                  checked={ch.enabled}
                  onChange={(e) =>
                    patch({ chats: f.chats.map((x) => (x === ch ? { ...x, enabled: e.target.checked } : x)) })
                  }
                />
                <span className="grow">
                  {ch.name} <small>{ch.chat_id}</small>
                </span>
                <span className="cursor">{ch.cursor}</span>
                <button
                  className="icon-btn"
                  onClick={() => patch({ chats: f.chats.filter((x) => x !== ch) })}
                  aria-label="移除会话"
                >
                  ×
                </button>
              </div>
            ))}
            <form
              className="add-line"
              onSubmit={async (e) => {
                e.preventDefault()
                loading(true)
                try {
                  show(await api.feishuChatSearch(query.trim()))
                } catch (e) {
                  handle(e)
                } finally {
                  loading(false)
                }
              }}
            >
              <input
                required
                placeholder="搜索群聊或私聊名称"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  show(undefined)
                }}
              />
              <button className="pill-btn" disabled={searching || !auth.data?.logged_in}>
                {searching ? '搜索中…' : '搜索'}
              </button>
            </form>
            {hits?.length === 0 && <p>没有匹配的会话</p>}
            {hits?.map((h) => (
              <div className="line" key={h.chat_id}>
                <span className="grow">
                  {h.name} · {h.chat_id}
                </span>
                <button
                  className="pill-btn"
                  disabled={f.chats.some((ch) => ch.chat_id === h.chat_id)}
                  onClick={() => {
                    void patch({ chats: [...f.chats, { ...h, enabled: true, cursor: '—' }] })
                    show(undefined)
                    search('')
                  }}
                >
                  加入白名单
                </button>
              </div>
            ))}
          </fieldset>
        </section>
        <section className="card">
          <h3>③ 本地 AI 协作对话</h3>
          <fieldset disabled={locked}>
            {c.ai.map((a) => (
              <div key={a.key} className="line">
                <Switch
                  label={a.name}
                  on={a.enabled}
                  onChange={(enabled) => save({ ...c, ai: c.ai.map((x) => (x === a ? { ...x, enabled } : x)) })}
                />
                <div className="grow">
                  <b>{a.name}</b>{' '}
                  <span className="cursor">
                    {a.sessions} 个会话 · {a.cursor}
                  </span>
                  <div>
                    <code>{a.path}</code>
                  </div>
                </div>
              </div>
            ))}
          </fieldset>
          <div className="add-line">
            <Run source="ai" disabled={busy || !c.ai.some((a) => a.enabled)} />
          </div>
        </section>
        {!desktop && <small>演示模式使用固定样本，不读取本机或飞书内容。</small>}
      </div>
    </div>
  )
}
