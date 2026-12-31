import { useState } from 'react'
import { api, desktop, message } from '../api'
import type { DbCheck } from '../api/types'
import { Retry, useRequest, useStore } from '../store'

export function CloudDbSettingsView() {
  const { db, clis, reconnect, history, notify } = useStore()
  const [editing, edit] = useState(false)
  const [dsn, set] = useState('')
  const [checks, result] = useState<DbCheck[]>([])
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const startup = useRequest(() => api.startup(), 'startup', desktop)
  const run = async (save: boolean) => {
    wait(true)
    fail('')
    result([])
    try {
      if (save) {
        await api.dbSetDsn(dsn)
        edit(false)
      }
      const data = await api.dbTest()
      result(data)
      notify(data.slice(0, 4).every((c) => c.ok) ? '连接和核心表检查通过' : '请检查未通过的项目')
    } catch (e) {
      fail(message(e))
      notify(message(e))
    } finally {
      set('')
      wait(false)
      await reconnect()
    }
  }
  return (
    <div className="view single">
      <div className="view-main wide">
        <div className="view-title">
          <h2>云端数据库与本机工具</h2>
          <p>
            {desktop
              ? '连接串仅存入 macOS 钥匙串。首次连接会自动初始化数据库。'
              : '当前为浏览器演示，连接和检测结果均为模拟数据。请在桌面客户端配置数据库。'}
          </p>
        </div>
        <section className="card">
          <h3>
            PostgreSQL 15+{' '}
            <small>
              {db.saved ? '已保存' : '未保存'} · {db.connected ? '已连接' : '未连接'}{' '}
              {db.schema_version && ' · Schema v' + db.schema_version}
            </small>
          </h3>
          <p className="insp-text warning">
            采集内容（含聊天、AI 会话）将原样写入你的云端库。请使用自有数据库并妥善管理访问权限。
          </p>
          {editing ? (
            <form
              className="dsn-row"
              onSubmit={(e) => {
                e.preventDefault()
                void run(true)
              }}
            >
              <input
                autoFocus
                required
                autoComplete="off"
                type="password"
                spellCheck={false}
                value={dsn}
                onChange={(e) => set(e.target.value)}
                aria-label="数据库连接串"
                placeholder="postgresql://用户:密码@主机:端口/库名?sslmode=require"
              />
              <button disabled={busy || !dsn.trim()} className="primary">
                验证并保存
              </button>
              <button
                type="button"
                disabled={busy}
                className="pill-btn"
                onClick={() => {
                  edit(false)
                  set('')
                }}
              >
                取消
              </button>
            </form>
          ) : (
            <div className="cfg-actions">
              {desktop && (
                <button className="pill-btn" disabled={busy} onClick={() => edit(true)}>
                  {db.saved ? '重新输入连接串' : '填写连接串'}
                </button>
              )}
              <button
                className="primary"
                disabled={busy || (desktop && !db.saved)}
                onClick={() => void run(false)}
              >
                {busy ? '检测中…' : '测试连接并检查 Schema'}
              </button>
            </div>
          )}
          {(error || db.error) && <p className="warning insp-text">{error || db.error}</p>}
          <ul className="checks">
            {checks.map((c) => (
              <li key={c.label} className={c.ok ? 'ok' : 'wait'}>
                <span>{c.ok ? '✓' : '–'}</span>
                <b>{c.label}</b>
                <small>{c.detail}</small>
              </li>
            ))}
          </ul>
        </section>
        <section className="card">
          <h3>
            本机 CLI 执行器{' '}
            <button className="pill-btn" onClick={clis.retry}>
              重新检测
            </button>
          </h3>
          {clis.error && <Retry error={clis.error} retry={clis.retry} />}
          {clis.loading && '正在检测…'}
          {clis.data?.map((c) => (
            <div className="line tight" key={c.name}>
              <span className={c.ok ? 'status ok' : 'status warning'}>{c.ok ? '已检测' : '不可用'}</span>
              <b className="cli-name">{c.name}</b>
              <code className="grow">{c.path}</code>
              <span className="cursor">{c.version || c.note}</span>
            </div>
          ))}
        </section>
        {desktop && (
          <section className="card">
            <h3>桌面设置</h3>
            {startup.error && <Retry error={startup.error} retry={startup.retry} />}
            {startup.data && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={startup.data.enabled}
                    onChange={(e) =>
                      void api.startup(e.target.checked).then(startup.retry, (e) => notify(message(e)))
                    }
                  />
                  登录时启动留痕
                </label>
                <p className="insp-text">
                  {startup.data.shortcut
                    ? '按 ⌥ Space 或点击菜单栏图标打开待办。'
                    : '快捷键 ⌥ Space 不可用，请点击菜单栏图标打开待办。'}
                  钉住后，关闭工作中心仍保留待办，下次启动只显示待办。点 ↗ 打开工作中心。按 ⌘ Q 退出应用。
                </p>
              </>
            )}
          </section>
        )}
        <section className="card">
          <h3>本次运行日志</h3>
          {history.length ? (
            history.map((line, i) => (
              <div key={i} className="line tight">
                {line}
              </div>
            ))
          ) : (
            <p className="insp-text">还没有操作记录。</p>
          )}
        </section>
      </div>
    </div>
  )
}
