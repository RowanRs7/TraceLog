# 前端 ↔ 后端对接规范

> 原型基线：数据与逻辑集中在 [`src/store.tsx`](../src/store.tsx)（状态与动作）、[`src/mock.ts`](../src/mock.ts)（仿真数据）、[`src/types.ts`](../src/types.ts)（类型）。
> 已通过 `src/api/` 对接。本文保留原型约定供对照，当前参数以 [Api](../src/api/types.ts) 和 [Tauri 适配器](../src/api/tauriApi.ts) 为准。
> 后端计划见 [backend-development-plan.md](./backend-development-plan.md)。

## 0. 实现差异

- 使用 Tauri v2 的 `isTauri()` 选择运行环境。桌面端不启用全局 API 注入，浏览器才初始化 mock。待办离线时禁写。
- `todo_add` 接收 `{ t: { id, title, priority, tags } }`，由前端解析标签并提供 UUID。重复提交同一 UUID 不增加记录。`todo_toggle` 接收 `{ id, status }` 并设置目标状态，重放不会反向切换。
- `timeline_query` 和 `collectors_set` 入参分别包装在 `q` 和 `s` 中。`timeline_scopes` 返回跨页项目，日期采用左闭右开区间。列表摘要限 240 字。会话聚合附加 `group.ids`，可逐个请求原始详情。
- `synth_start` 参数为 `{ o }`，可带 `source`、`keyword` 和 `request_id`。重复请求同一已保存报告 ID 会复用结果。CLI 仅输出 UUID 字符串，后端验证后补齐引用类型。`citations_resolve` 返回待办和事件标题、来源、ID，展开再读完整 JSONB。
- `open_widget` 可由工作中心主动呼出面板。`startup` 查询或更新登录项并返回快捷键注册状态。`center:view` 负责窗口导航。
- `widget_preferences` 读取本机的 `{ pinned, top }`。`set_pinned` 接收可选的 `pinned`（跨桌面常驻）、`top`（钉住时置顶）及 `solo`（钉住并收起中心），变更后广播 `widget:preferences`。`hide_widget` 临时收起面板，保留偏好。
- 飞书会话使用 `chat_id`，配置可选 `minutes`、`since`。CLI 版本通过 `cli_detect` 读取。各来源分别维护提交游标，保存在每台机器的 settings 行中。

## 1. 约定

- 通信：Tauri `invoke`（请求/响应）+ 事件 `listen`（流式/推送）。命令名 `snake_case`，字段 `snake_case`（与前端现有类型一致）。
- 时间：一律 ISO 8601 字符串（带时区，如 `2026-12-24T16:20:00+08:00`）。
- ID：后端为 UUID 字符串；前端当不透明字符串使用（mock 中的 `e1`/`t1` 仅是演示）。
- 错误：命令失败返回 `{ code: string, message: string, detail?: unknown }`。前端用 `message` 直接展示，不弹原始堆栈。
- 幂等：所有写命令可安全重试。

错误码：`DB_UNREACHABLE` `DB_AUTH` `DB_SCHEMA_OUTDATED` `NOT_FOUND` `VALIDATION` `CLI_NOT_FOUND` `COLLECTOR_BUSY` `SYNTH_FAILED` `CANCELLED`。

## 2. 前端 `api` 层接口（TypeScript）

```ts
export interface Api {
  // 连接
  dbGetStatus(): Promise<DbStatus>
  dbSetDsn(dsn: string): Promise<void>            // 写入 Keychain，不回显
  dbTest(): Promise<DbCheck[]>                    // 对应「测试连接并检查 Schema」
  cliDetect(): Promise<CliInfo[]>

  // 待办
  todoList(q?: { status?: 'todo'|'done' }): Promise<TodoItem[]>
  todoAdd(raw: string): Promise<TodoItem>         // 解析 #标签 / !p1 放在后端或前端均可，见 §4
  todoToggle(id: string): Promise<TodoItem>
  todoRemove(id: string): Promise<void>
  todoSetNotes(id: string, notes: string): Promise<TodoItem>

  // 原始数据仓
  timelineQuery(q: TimelineQuery): Promise<Page<TimelineItem>>
  eventGet(id: string): Promise<RawEvent>         // 含完整 raw_payload
  statsToday(): Promise<{ collected_today: number }>

  // 采集
  collectorsGet(): Promise<CollectorsState>
  collectorsSet(s: CollectorsState): Promise<void>
  collectorRun(source: 'local_dir'|'feishu'|'ai'): Promise<{ job_id: string }>
  collectorCancel(job_id: string): Promise<void>

  // AI 整理
  synthStart(o: SynthOptions): Promise<{ job_id: string }>
  synthCancel(job_id: string): Promise<void>
  reportList(): Promise<ReportMeta[]>
  reportGet(id: string): Promise<AiReport>
  citationsResolve(refs: Citation[]): Promise<{ todos: TodoItem[]; events: RawEvent[] }>

  // 窗口
  openCenter(view?: CenterView): Promise<void>    // 小面板「↗」与底部状态条跳转
  setPinned(pinned: boolean): Promise<void>       // 置顶/常驻
}
```

`src/api/index.ts` 根据 `window.__TAURI__` 是否存在选择 `tauriApi` 或 `mockApi`。`store.tsx` 里的动作改为调用 `api`，对外的 `useStore()` 形状保持不变，组件无需改动。

## 3. 命令 / 事件清单

### 3.1 命令（invoke）

| 命令 | 入参 | 返回 | 对应前端位置 |
|---|---|---|---|
| `db_get_status` | — | `DbStatus` | 中心顶栏 PG 状态条、小面板底部 |
| `db_set_dsn` | `{ dsn }` | `void` | 云端库设置页 |
| `db_test` | — | `DbCheck[]` | 「测试连接并检查 Schema」 |
| `cli_detect` | — | `CliInfo[]` | 本机 CLI 执行器卡片 |
| `todo_list` / `todo_add` / `todo_toggle` / `todo_remove` / `todo_set_notes` | 见 §2 | `TodoItem` | `TodoWidget` |
| `timeline_query` | `TimelineQuery` | `Page<TimelineItem>` | `RawVaultView` |
| `event_get` | `{ id }` | `RawEvent` | `EventInspector` 原始 JSONB 视图 |
| `stats_today` | — | `{ collected_today }` | 小面板底部状态条 |
| `collectors_get` / `collectors_set` | `CollectorsState` | — | `CollectorsView` |
| `collector_run` / `collector_cancel` | `{ source }` / `{ job_id }` | `{ job_id }` | 「立即增量扫描 / 拉取」（**唯一触发方式，无定时采集**） |
| `feishu_auth_status` | — | `FeishuAuth` | 飞书卡片的「已授权在线 / 未登录」（对应 `lark-cli auth status`） |
| `feishu_chat_search` | `{ query }` | `{ chat_id, name, type }[]` | 白名单「添加群聊/私聊」时搜索选择 |
| `synth_start` / `synth_cancel` | `SynthOptions` / `{ job_id }` | `{ job_id }` | 「开始 AI 整理」 |
| `report_list` / `report_get` | — / `{ id }` | `ReportMeta[]` / `AiReport` | 历史报告下拉 |
| `citations_resolve` | `Citation[]` | `{ todos, events }` | 溯源证据链抽屉 |
| `open_center` / `set_pinned` | `{ view? }` / `{ pinned }` | — | 小面板按钮 |

### 3.2 事件（listen）

| 事件 | 载荷 | 用途 |
|---|---|---|
| `db:status` | `DbStatus` | 连接状态变化 |
| `collector:progress` | `{ job_id, source, phase, done, total?, message }` | 采集进度 |
| `collector:done` | `{ job_id, source, inserted, skipped, error? }` | 完成后前端 toast「写入 N 条」并刷新时间线 |
| `synth:log` | `{ job_id, line }` | 整理终端逐行日志（对应现在 `runSynthesis` 的 `log` 回调） |
| `synth:done` | `{ job_id, report_id }` / `{ job_id, error }` | 完成后 `reportGet` 渲染 |
| `todos:changed` | `{ ids }` | 多窗口（小面板 ↔ 中心）同步 |
| `events:changed` | `{ inserted }` | 采集写入后刷新 |

多窗口同步：小面板和中心是两个独立 WebView，**以后端事件为准**刷新，不依赖共享内存（原型里的 localStorage 同步仅用于演示）。

## 4. 数据结构（与现有前端类型对齐）

沿用 [`src/types.ts`](../src/types.ts) 中的 `TodoItem` / `RawEvent` / `SourceType` / `Citation` / `ReportItem` / `ReportSection` / `AiReport` / `CollectorsState`，字段与后端 DDL 一一对应。需要**新增或调整**的：

```ts
interface DbStatus { connected: boolean; latency_ms?: number; schema_version?: number; error?: string }
interface DbCheck  { label: string; ok: boolean; detail: string }       // 对应设置页 5 项检测
interface CliInfo  { name: 'codex'|'agy'|'lark-cli'|'git'; path?: string; version?: string; ok: boolean; note?: string }

interface FeishuAuth { logged_in: boolean; identity?: 'user'|'bot'; user_name?: string; cli_version?: string; error?: string }

interface TimelineQuery {
  tab: 'all'|'todo'|'feishu'|'local'|'ai'      // 对应原型的 5 个页签
  scope?: string                                // 项目/会话下拉
  q?: string                                    // 关键词：标题、正文、raw_payload
  from?: string; to?: string
  cursor?: string; limit?: number               // keyset 分页：occurred_at + id
}
interface Page<T> { items: T[]; next_cursor?: string; total?: number }

interface SynthOptions { range_from: string; range_to: string; template: string; engine: 'codex'|'agy'; prompt: string }
interface ReportMeta { id: string; range_from: string; range_to: string; template: string; engine: string; created_at: string }
```

差异说明：
- 原型的 `range` 是展示用字符串；真实接口传 `range_from/range_to`。预设（Q4/12 月/本周）在**前端换算成时间范围**。
- `RawEvent.collected_at`、`content_hash`、`raw_payload` 与库一致。列表接口**不返回 `raw_payload`**（只返回摘要字段），详情用 `event_get` 取，避免大报文拖慢时间线。为此列表项类型为 `Omit<RawEvent,'raw_payload'>`。
- `TimelineItem` 保持 `kind: 'todo' | 'event'`；已完成待办按 `completed_at` 并入时间线，由后端 `UNION` 排序返回。
- `todo_add`：建议后端接收已解析的 `{ title, priority, tags }`，`#标签 / !p1` 解析留在前端（现有 `addTodo` 逻辑直接复用），后端不关心输入语法。
- 采集配置里的本机路径按 `host` 隔离，前端无感；`CollectorsState` 不变。
- 飞书聊天**逐条入库**：`feishu_chat` 的 `RawEvent` 一条对应一条消息（`source_uid = om_xxx`），`raw_payload` 是单条消息。原型里“一条含多条消息的会话串”改为**查询层聚合**：`timeline_query` 对同一会话、相邻时间窗内的聊天消息折叠为一行（返回 `group: { count, first_id, last_id }`），点开时用 `event_get` 取单条，或新增 `chat_thread_get({ chat_id, around })` 取上下文。前端 `Readable` 的聊天气泡由此组装。
- 原始数据**不脱敏、原样入库**；设置页需明确提示“采集内容（含聊天、AI 会话）将原样写入你的云端库”。

## 5. 各页面 ↔ 接口映射

| 页面 / 组件 | 读取 | 写入 / 动作 |
|---|---|---|
| `TodoWidget` | `todo_list`、`stats_today`、`db_get_status` | `todo_add/toggle/remove/set_notes`、`set_pinned`、`open_center` |
| `MacDesktopStage` | 同上（真实环境由系统菜单栏/窗口替代，仅原型保留） | — |
| `RawVaultView` | `timeline_query`（筛选变化即重新请求，防抖 250ms）、`event_get` | — |
| `AiSynthesisView` | `report_list`、`report_get`、`citations_resolve` | `synth_start`（监听 `synth:log/done`）、`synth_cancel` |
| `CollectorsView` | `collectors_get`、`feishu_auth_status` | `collectors_set`、`collector_run`（监听 `collector:*`）、`feishu_chat_search` |
| `CloudDbSettingsView` | `db_get_status`、`cli_detect` | `db_set_dsn`、`db_test` |

## 6. 行为约定

1. **DSN**：前端从不读取已保存的连接串。设置页显示的是“已保存 / 未保存”，点击「显示并编辑」时只允许**重新输入**覆盖。（原型里的明文回显仅为演示，对接时去掉。）
2. **整理引擎**：`engine` 仅 `codex` | `agy`；若 `cli_detect` 显示不可用，前端禁用对应卡片并提示。
3. **溯源**：`AiReport.sections[].items[].cites` 的 `id` 必为真实 UUID；点击后用 `citations_resolve` 批量取，再用 `event_get` 取完整 `raw_payload`。引用已不存在时（理论上不会，原始层不可删）显示“来源已不可用”。
4. **加载与空态**：所有列表需有 loading / 空态 / 错误三态；错误展示 `message` 并提供“重试”。
5. **离线 / 断连**：`DbStatus.connected=false` 时，待办写入进入前端内存队列并显示“未同步”；恢复后按序重放（命令幂等）。第一版可先只做只读降级并提示，队列后置。
6. **窗口**：`?window=widget` 与 `?window=center` 已在原型支持，Tauri 里分别作为两个窗口入口；点击「↗」调用 `open_center(view)`，不再在同一页切换。
7. **性能**：时间线使用 keyset 分页 + 虚拟滚动（条目超过几百时）；待办面板只取 `status` 所需字段。

## 7. 前端改造清单（对接时）

1. 新增 `src/api/{index,types,mockApi,tauriApi}.ts`；把 `store.tsx` 内的数据动作改为调用 `api`。
2. 把 `mock.ts` 保留为 `mockApi` 的数据源（浏览器开发、截图、演示仍可用）。
3. `RawVaultView` 改为服务端筛选 + 分页；列表项不再带 `raw_payload`，选中时调用 `event_get`。
4. `AiSynthesisView`：`runSynthesis` 改为 `synthStart` + 订阅 `synth:log/done`；`range` 改传时间范围；增加取消按钮。
5. `CloudDbSettingsView`：去掉明文 DSN 回显；`DbCheck[]` 来自后端；CLI 卡片来自 `cli_detect`。
6. 去掉 `MacDesktopStage` 在真实窗口中的渲染（仅原型/演示模式保留）。
7. 订阅 `todos:changed` / `events:changed` 实现双窗同步。

## 8. 联调顺序（与后端里程碑对应）

P0 窗口与置顶 → P1 `db_*` + `todo_*` → P2 `timeline_query` / `event_get` → P3 `collectors_*` / `collector_*` 事件 → P4 `synth_*` / `report_*` / `citations_resolve`。每一阶段前端只替换对应的 `api` 实现，其余仍走 mock，可独立联调与回滚。
