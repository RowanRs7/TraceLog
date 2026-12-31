import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, desktop, message } from "./api";
import type { DbStatus, Events, Source, SynthOptions } from "./api/types";
import type { TodoItem } from "./types";

export function useRequest<T>(
  load: () => Promise<T>,
  key: string,
  enabled = true,
  delay = 0,
) {
  const [attempt, retry] = useState(0);
  const [state, set] = useState<{ key: string; data?: T; error?: string }>({
    key: "",
  });
  const current = JSON.stringify([key, attempt, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const t = setTimeout(() => {
      load().then(
        (data) => {
          if (live) set({ key: current, data });
        },
        (e) => {
          if (live) set({ key: current, error: message(e) });
        },
      );
    }, delay);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [current]);
  return {
    data: state.key === current ? state.data : undefined,
    error: state.key === current ? state.error : undefined,
    loading: enabled && state.key !== current,
    retry: () => retry((n) => n + 1),
  };
}
export function Retry({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div className="empty warning" role="alert">
      {error}{" "}
      <button className="pill-btn" onClick={retry}>
        重试
      </button>
    </div>
  );
}
type Task = Source | "synth";
interface Active {
  id: string;
  message: string;
}
function useModel() {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.window === "widget" &&
    matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light",
  );
  useEffect(() => {
    if (document.documentElement.dataset.window !== "widget") return;
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setTheme(scheme.matches ? "dark" : "light");
    scheme.addEventListener("change", sync);
    return () => scheme.removeEventListener("change", sync);
  }, []);
  const [widget, setWidget] = useState({ pinned: desktop, top: true });
  const [toast, setToast] = useState("");
  const [history, record] = useState<string[]>([]);
  const [db, setDb] = useState<DbStatus>({ saved: false, connected: false });
  const [checking, setChecking] = useState(true);
  const [revision, refresh] = useState(0);
  const [database, reset] = useState(0);
  const [active, setActive] = useState<Partial<Record<Task, Active>>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [latest, setLatest] = useState("");
  const [ready, setReady] = useState(false);
  const timer = useRef<number>();
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const notify = useCallback((m: string) => {
    setToast(m);
    record((lines) =>
      [new Date().toLocaleTimeString() + "  " + m, ...lines].slice(0, 40),
    );
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(""), 3600);
  }, []);
  const reconnect = useCallback(async () => {
    setChecking(true);
    try {
      setDb(await api.dbGetStatus());
      refresh((n) => n + 1);
    } catch (e) {
      setDb((prev) => ({ ...prev, connected: false, error: message(e) }));
    } finally {
      setChecking(false);
    }
  }, []);
  const handle = useCallback(
    (e: unknown) => {
      notify(message(e));
      if ((e as { code?: string })?.code === "DB_UNREACHABLE") void reconnect();
    },
    [notify, reconnect],
  );
  useEffect(() => {
    let alive = true;
    const stops: Promise<() => void>[] = [];
    const on = <K extends keyof Events>(key: K, fn: (v: Events[K]) => void) =>
      stops.push(
        api.on(key, (v) => {
          if (alive) fn(v);
        }),
      );
    const bump = () => refresh((n) => n + 1);
    on("widget:preferences", setWidget);
    on("todos:changed", bump);
    on("events:changed", bump);
    on("db:status", (s) => {
      setDb(s);
      reset((n) => n + 1);
      bump();
      setLatest("");
      setLogs([]);
    });
    const done = (k: Task, id: string) => {
      setActive((prev) =>
        prev[k]?.id && prev[k]?.id !== id ? prev : { ...prev, [k]: undefined },
      );
    };
    on("collector:progress", (v) =>
      setActive((prev) => ({
        ...prev,
        [v.source]: { id: v.job_id, message: v.message },
      })),
    );
    on("collector:done", (v) => {
      done(v.source, v.job_id);
      notify(
        v.error?.message ??
          "采集完成，新增 " + v.inserted + " 条，重复 " + v.skipped + " 条",
      );
    });
    on("synth:log", (v) => setLogs((lines) => [...lines.slice(-99), v.line]));
    on("synth:done", (v) => {
      done("synth", v.job_id);
      if (v.report_id) {
        setLatest(v.report_id);
        notify("整理完成，已保存报告");
      }
      if (v.error) {
        notify(v.error.message);
        setLogs((l) => [...l, v.error!.message]);
      }
    });
    Promise.all(stops).then(() => {
      if (alive) {
        void api.widgetPreferences().then((v) => {
          if (alive) setWidget(v);
        }, handle);
        setReady(true);
        void reconnect();
      }
    }, handle);
    const focus = () => {
      if (!alive || !desktop) return;
      void api.dbGetStatus().then(
        (s) => {
          if (alive) setDb(s);
        },
        (e) => {
          if (alive)
            setDb((prev) => ({ ...prev, connected: false, error: message(e) }));
        },
      );
    };
    window.addEventListener("focus", focus);
    return () => {
      alive = false;
      window.removeEventListener("focus", focus);
      for (const s of stops)
        void s.then(
          (stop) => stop(),
          () => {},
        );
    };
  }, [handle, notify, reconnect]);

  const start = async (k: Task, o?: SynthOptions) => {
    if (active[k] || !ready) return;
    setActive((prev) => ({ ...prev, [k]: { id: "", message: "正在启动" } }));
    if (o) setLogs([]);
    try {
      const { job_id } = await (k === "synth"
        ? api.synthStart(o!)
        : api.collectorRun(k));
      setActive((prev) =>
        prev[k]?.id === ""
          ? { ...prev, [k]: { id: job_id, message: "运行中" } }
          : prev,
      );
    } catch (e) {
      handle(e);
      setActive((prev) => ({ ...prev, [k]: undefined }));
    }
  };
  const cancel = (k: Task) => {
    const id = active[k]?.id;
    if (id)
      void (
        k === "synth" ? api.synthCancel(id) : api.collectorCancel(id)
      ).catch(handle);
  };
  const key = database + ":" + revision;
  const todoState = useRequest(() => api.todoList(), key, db.connected);
  const stats = useRequest(api.statsToday, key, db.connected);
  const clis = useRequest(
    api.cliDetect,
    "cli",
    new URLSearchParams(location.search).get("window") !== "widget",
  );
  const pending = useRef<{ id: string; raw: string; database: number }>();
  const addTodo = async (raw: string) => {
    const priority = Number(
      raw.match(/!p([123])/i)?.[1] ?? 2,
    ) as TodoItem["priority"];
    const tags = [...new Set(Array.from(raw.matchAll(/#(\S+)/g), (m) => m[1]))];
    const title = raw
      .replace(/!p[123]/i, "")
      .replace(/#\S+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!title) {
      notify("请填写待办标题");
      return false;
    }
    try {
      if (
        !pending.current ||
        pending.current.raw !== raw ||
        pending.current.database !== database
      )
        pending.current = { id: crypto.randomUUID(), raw, database };
      await api.todoAdd({ id: pending.current.id, title, tags, priority });
      pending.current = undefined;
      return true;
    } catch (e) {
      handle(e);
      return false;
    }
  };
  const resetDemo = () => {
    if (desktop) return;
    for (const k of Object.keys(localStorage))
      if (k.startsWith("tracelog:")) localStorage.removeItem(k);
    location.reload();
  };
  return {
    theme,
    setTheme,
    pinned: widget.pinned,
    top: widget.top,
    setPinned: (pinned: boolean) => api.setPinned({ pinned }).catch(handle),
    setTop: (top: boolean) => api.setPinned({ top }).catch(handle),
    toast,
    notify,
    history,
    db,
    checking,
    reconnect,
    revision,
    database,
    active,
    start,
    cancel,
    logs,
    latest,
    clis,
    handle,
    resetDemo,
    todos: todoState.data ?? [],
    todoState,
    stats,
    todayCount: stats.data?.collected_today ?? 0,
    addTodo,
    toggleTodo: (t: TodoItem) =>
      api.todoToggle(t.id, t.status === "done" ? "todo" : "done").catch(handle),
    removeTodo: (id: string) => api.todoRemove(id).catch(handle),
    setNotes: (id: string, notes: string) =>
      api.todoSetNotes(id, notes).catch(handle),
  };
}
const Ctx = createContext<ReturnType<typeof useModel> | null>(null);
export function useStore() {
  const s = useContext(Ctx);
  if (!s) throw Error("store missing");
  return s;
}
export function StoreProvider({ children }: { children: ReactNode }) {
  return <Ctx.Provider value={useModel()}>{children}</Ctx.Provider>;
}
