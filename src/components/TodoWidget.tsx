import { useState } from "react";
import { api, desktop } from "../api";
import { Retry, useStore } from "../store";
import type { TodoItem } from "../types";

type Filter = "focus" | "all" | "done";

const PRI = { 1: "高优", 2: "常规", 3: "低优" } as const;

const paths = {
  pin: "M15 3l6 6m-5-5-6 5-4 .5-1.5 1.5 8.5 8.5 1.5-1.5.5-4 5-6M9 15l-6 6",
  layers: "M2 8l10-5 10 5-10 5zM2 13l10 5 10-5M2 17l10 5 10-5",
  expand: "M6 18 18 6M7 6h11v11",
  close: "M6 6l12 12M6 18 18 6",
  list: "M2 6l1.5 1.5L7 4M11 6h10M2 13l1.5 1.5L7 11M11 13h10M3 20h2m6 0h10",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function TodoRow({ t }: { t: TodoItem }) {
  const { toggleTodo, removeTodo, setNotes } = useStore();
  const [draft, setDraft] = useState(t.notes);
  const [open, setOpen] = useState(false);
  return (
    <li className={`todo ${t.status === "done" ? "is-done" : ""}`}>
      <button
        className={`check p${t.priority}`}
        aria-label={t.status === "done" ? "标记为未完成" : "标记为完成"}
        onClick={() => toggleTodo(t)}
      >
        {t.status === "done" ? "✓" : ""}
      </button>
      <div className="todo-main">
        <div
          className="todo-title"
          onClick={() => {
            setDraft(t.notes);
            setOpen(!open);
          }}
        >
          {t.title}
          {t.notes && !open && (
            <span className="has-note" title="有备注">
              ≡
            </span>
          )}
        </div>
        <div className="todo-meta">
          {t.priority === 1 && t.status !== "done" && (
            <span className="pri-tag">{PRI[1]}</span>
          )}
          {t.tags.map((g) => (
            <span key={g} className="tag">
              #{g}
            </span>
          ))}
        </div>
        {open && (
          <textarea
            className="note-edit"
            autoFocus
            placeholder="添加备注…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (draft !== t.notes) void setNotes(t.id, draft);
            }}
          />
        )}
      </div>
      <button
        className="icon-btn ghost del"
        aria-label="删除待办"
        onClick={() => removeTodo(t.id)}
      >
        ×
      </button>
    </li>
  );
}

export function TodoWidget({
  floating,
  onOpenCenter,
  dragHandleProps,
}: {
  floating?: boolean;
  onOpenCenter: (view?: string) => void;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}) {
  const {
    todos,
    addTodo,
    pinned,
    setPinned,
    top,
    setTop,
    handle,
    todayCount,
    db,
    todoState,
    checking,
    stats,
  } = useStore();
  const [saving, setSaving] = useState(false);
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<Filter>("focus");

  const open = todos.filter((t) => t.status === "todo");
  const done = todos.filter((t) => t.status === "done");
  const list =
    filter === "done"
      ? done
      : filter === "all"
        ? [...open, ...done]
        : [...open].sort((a, b) => a.priority - b.priority).slice(0, 6);

  const now = new Date();
  const wk = ["日", "一", "二", "三", "四", "五", "六"][now.getDay()];

  return (
    <section className={`widget ${floating ? "floating" : "popover"}`}>
      <header
        data-tauri-drag-region
        className="widget-head"
        {...dragHandleProps}
      >
        <div>
          <div className="w-date">
            {now.getMonth() + 1}月{now.getDate()}日 <span>周{wk}</span>
          </div>
          <div className="w-sub">
            还剩 <b>{open.length}</b> 项待办
          </div>
        </div>
        <div className="w-actions">
          <button
            onClick={() => setPinned(!pinned)}
            aria-pressed={pinned}
            title={
              pinned
                ? "取消钉住，切换窗口时自动收起"
                : "钉在桌面，工作中心关闭后仍然显示"
            }
          >
            <Icon name="pin" />
            {pinned ? "已钉住" : "钉在桌面"}
          </button>
          {desktop && pinned && (
            <button
              aria-pressed={top}
              title={top ? "取消置顶，保留桌面待办" : "始终显示在其他窗口上方"}
              onClick={() => void setTop(!top)}
            >
              <Icon name="layers" />
              置顶
            </button>
          )}
          <button
            className="icon-btn"
            title="打开工作中心"
            aria-label="打开工作中心"
            onClick={() => onOpenCenter()}
          >
            <Icon name="expand" />
          </button>
          {desktop && (
            <button
              className="icon-btn"
              title="暂时隐藏，可从菜单栏重新打开"
              aria-label="暂时隐藏待办"
              onClick={() => void api.hideWidget().catch(handle)}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
      </header>

      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (saving || !db.connected) return;
          setSaving(true);
          void addTodo(text).then((ok) => {
            if (ok) setText("");
            setSaving(false);
          });
        }}
      >
        <span className="plus">＋</span>
        <input
          disabled={!db.connected || saving}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="新增待办，回车确认  ·  #标签  !p1"
        />
      </form>

      <nav className="filters" aria-label="待办筛选">
        {(
          [
            ["focus", "今日聚焦", Math.min(open.length, 6)],
            ["all", "全部", open.length + done.length],
            ["done", "已完成", done.length],
          ] as [Filter, string, number][]
        ).map(([k, label, n]) => (
          <button
            key={k}
            aria-pressed={filter === k}
            onClick={() => setFilter(k)}
          >
            {label}
            <i>{n}</i>
          </button>
        ))}
      </nav>

      <ul className="todo-list">
        {!db.connected ? (
          <li className="empty todo-start">
            <Icon name="list" />
            {checking ? (
              "正在连接云端库…"
            ) : (
              <>
                <p>
                  {db.saved
                    ? "连接已断开，请检查云端库设置"
                    : "连接云端库后，即可添加待办"}
                </p>
                <button onClick={() => onOpenCenter("db")}>
                  {db.saved ? "检查连接" : "配置云端库"}
                </button>
              </>
            )}
          </li>
        ) : todoState.error ? (
          <li>
            <Retry error={todoState.error} retry={todoState.retry} />
          </li>
        ) : todoState.loading ? (
          <li className="empty">加载中…</li>
        ) : (
          list.length === 0 && (
            <li className="empty todo-start">
              <Icon name="list" />
              {filter === "done"
                ? "还没有已完成的待办"
                : done.length
                  ? "待办已全部完成"
                  : "在上方输入第一条待办"}
            </li>
          )
        )}
        {list.map((t) => (
          <TodoRow key={t.id} t={t} />
        ))}
      </ul>

      <button
        className="w-foot"
        onClick={() => onOpenCenter(db.connected ? "vault" : "db")}
      >
        <span className={db.connected ? "dot" : "dot offline"} />
        {!db.connected
          ? "云端库未连接"
          : (desktop ? "云端 PG 已连接" : "演示数据") +
            " · " +
            (stats.error ? "统计失败" : "今日采集 " + todayCount + " 条")}
        <span className="foot-link">
          {db.connected ? "工作中心" : "连接设置"}
          <Icon name="expand" />
        </span>
      </button>
    </section>
  );
}
