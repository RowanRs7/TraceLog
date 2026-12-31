import { useRef, useState } from 'react'
import { useStore } from '../store'
import { TodoWidget } from './TodoWidget'

export function MacDesktopStage({ onOpenCenter }: { onOpenCenter: (view?: string) => void }) {
  const { pinned, todos } = useStore()
  const [popover, setPopover] = useState(false)
  const [pos, setPos] = useState({ x: 40, y: 70 })
  const drag = useRef<{ dx: number; dy: number } | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const left = todos.filter((t) => t.status === 'todo').length
  const now = new Date()
  const clock = `${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`

  const handle = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button')) return
      drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y }
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return
      const box = stageRef.current?.getBoundingClientRect()
      const maxX = (box?.width ?? 900) - 340
      const maxY = (box?.height ?? 700) - 120
      setPos({
        x: Math.max(0, Math.min(maxX, e.clientX - drag.current.dx)),
        y: Math.max(28, Math.min(maxY, e.clientY - drag.current.dy)),
      })
    },
    onPointerUp: () => {
      drag.current = null
    },
    style: { cursor: 'grab', touchAction: 'none' } as React.CSSProperties,
  }

  return (
    <div className="desktop" ref={stageRef}>
      <div className="menubar">
        <div className="mb-left">
          <span className="apple">◉</span>
          <b>访达</b>
          <span>文件</span>
          <span>编辑</span>
          <span>显示</span>
        </div>
        <div className="mb-right">
          <button
            className={`mb-icon ${popover && !pinned ? 'active' : ''}`}
            onClick={() => setPopover(!popover)}
            title="留痕 · 点击呼出待办面板（快捷键 ⌥Space）"
          >
            ◐ <i>{left}</i>
          </button>
          <span>{clock}</span>
        </div>
      </div>

      <div className="desktop-hint">
        {pinned
          ? '待办已钉在桌面：拖动标题栏可移动位置，点「已钉住」可收回菜单栏。'
          : '点击右上角菜单栏的 ◐ 图标呼出待办面板；点「钉在桌面」可变成常驻便签。'}
      </div>

      {!pinned && popover && (
        <div className="popover-anchor">
          <TodoWidget onOpenCenter={onOpenCenter} />
        </div>
      )}
      {pinned && (
        <div className="floating-anchor" style={{ left: pos.x, top: pos.y }}>
          <TodoWidget floating onOpenCenter={onOpenCenter} dragHandleProps={handle} />
        </div>
      )}
    </div>
  )
}
