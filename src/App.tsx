import { api } from './api'
import { useState, useEffect } from 'react'
import { MacDesktopStage } from './components/MacDesktopStage'
import { TodoWidget } from './components/TodoWidget'
import { WorkCenterShell, type CenterView } from './components/WorkCenterShell'
import { StoreProvider, useStore } from './store'

type Mode = 'desktop' | 'center' | 'both'

function Shell() {
  const { theme, setTheme, resetDemo, toast, handle } = useStore()
  const param = new URLSearchParams(window.location.search).get('window')
  const [mode, setMode] = useState<Mode>('both')
  const [view, setView] = useState<CenterView>('vault')
  const [bar, setBar] = useState(true)

  const openCenter = (v?: string) => {
    if (v === 'vault' || v === 'synth' || v === 'collectors' || v === 'db') setView(v)
    setMode(mode === 'desktop' ? 'center' : mode)
  }

  useEffect(() => {
    if (param !== 'center') return
    const show = (v: string) => {
      if (v === 'vault' || v === 'collectors' || v === 'db' || v === 'synth') setView(v)
    }
    show(new URLSearchParams(location.search).get('view') ?? 'vault')
    const stop = api.on('center:view', show)
    return () => {
      void stop.then((f) => f())
    }
  }, [param])
  if (param === 'widget' || param === 'center')
    return (
      <>
        {param === 'widget' ? (
          <div className="solo">
            <TodoWidget floating onOpenCenter={(v) => void api.openCenter(v).catch(handle)} />
          </div>
        ) : (
          <WorkCenterShell view={view} setView={setView} bare />
        )}
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
      </>
    )

  return (
    <div className="app">
      {bar ? (
        <div className="stagebar">
          <b>留痕 TraceLog · 前端原型</b>
          <div className="seg">
            {(
              [
                ['desktop', 'Mac 桌面待办'],
                ['center', '大中心主窗口'],
                ['both', '双窗同屏'],
              ] as [Mode, string][]
            ).map(([k, l]) => (
              <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>
                {l}
              </button>
            ))}
          </div>
          <div className="stage-right">
            <button className="pill-btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
              {theme === 'light' ? '切换深色' : '切换浅色'}
            </button>
            <button className="pill-btn" onClick={resetDemo}>
              重置演示数据
            </button>
            <button className="icon-btn" aria-label="收起演示栏" onClick={() => setBar(false)}>
              ▴
            </button>
          </div>
        </div>
      ) : (
        <button className="bar-toggle" onClick={() => setBar(true)}>
          演示栏 ▾
        </button>
      )}
      <div className={`stage mode-${mode}`}>
        {mode !== 'center' && <MacDesktopStage onOpenCenter={openCenter} />}
        {mode !== 'desktop' && <WorkCenterShell view={view} setView={setView} onSolo={() => setMode('desktop')} />}
      </div>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  )
}
