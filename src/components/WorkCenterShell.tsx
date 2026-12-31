import { api, desktop } from '../api'
import { useStore } from '../store'
import { AiSynthesisView } from './AiSynthesisView'
import { CloudDbSettingsView } from './CloudDbSettingsView'
import { CollectorsView } from './CollectorsView'
import { RawVaultView } from './RawVaultView'

export type CenterView = 'vault' | 'synth' | 'collectors' | 'db'

const NAV: [CenterView, string, string][] = [
  ['vault', '原始数据仓', '◫'],
  ['synth', 'AI 整理 · OKR', '✦'],
  ['collectors', '手动采集', '⇣'],
  ['db', '云端库 & CLI', '☁'],
]

export function WorkCenterShell({
  view,
  setView,
  bare,
  onSolo,
}: {
  view: CenterView
  setView: (v: CenterView) => void
  bare?: boolean
  onSolo?: () => void
}) {
  const { db, handle, todos, stats, checking, reconnect, database } = useStore()
  return (
    <div className={`center ${bare ? 'bare' : ''}`}>
      <header className="center-bar">
        {!bare && (
          <div className="lights">
            <i />
            <i />
            <i />
          </div>
        )}
        <b>留痕 · 工作中心</b>
        {desktop && (
          <button className="pill-btn" onClick={() => void api.openWidget().catch(handle)}>
            打开待办面板
          </button>
        )}
        <button
          className="pill-btn"
          title="钉住待办并收起工作中心"
          onClick={() =>
            void api.setPinned({ solo: true }).then(() => {
              if (!desktop) {
                if (onSolo) onSolo()
                else void api.openWidget()
              }
            }, handle)
          }
        >
          只留桌面待办
        </button>
        <button className="pg-pill" onClick={() => setView('db')}>
          <i className={db.connected ? '' : 'offline'} />
          {db.connected
            ? (desktop ? '云端 PG 已连接' : '浏览器演示') +
              ' · ' +
              (stats.data?.total ?? '—') +
              ' 条原始记录 · ' +
              todos.length +
              ' 条待办'
            : checking
              ? '连接中…'
              : '云端库未连接'}
        </button>
      </header>
      <div className="center-body">
        <nav className="sidebar">
          {NAV.map(([k, l, ic]) => (
            <button key={k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>
              <em>{ic}</em>
              {l}
            </button>
          ))}
        </nav>
        <main key={view === 'db' ? 'settings' : database}>
          {view !== 'db' && !db.connected ? (
            <div className="empty big">
              {checking ? (
                '正在连接…'
              ) : (
                <>
                  <p>{db.error ?? '首次使用，请先连接自己的 PostgreSQL 数据库。'}</p>
                  <button className="primary" onClick={() => setView('db')}>
                    云端库设置
                  </button>{' '}
                  <button className="pill-btn" onClick={reconnect}>
                    重试
                  </button>
                </>
              )}
            </div>
          ) : (
            <>
              {view === 'vault' && <RawVaultView />}
              {view === 'synth' && <AiSynthesisView />}
              {view === 'collectors' && <CollectorsView />}
              {view === 'db' && <CloudDbSettingsView />}
            </>
          )}
        </main>
      </div>
    </div>
  )
}
