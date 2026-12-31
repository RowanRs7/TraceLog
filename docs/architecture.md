# 留痕 TraceLog · 整体架构

> 本文档只描述**整体架构与边界**，是后端实现、前端对接的上位文档。
> 细节：[后端开发计划](./backend-development-plan.md) · [前端对接规范](./frontend-backend-contract.md)
> 桌面端实现位于 `src-tauri/`，浏览器保留演示模式。安装与验收见 [README](../README.md)。

## 1. 产品一句话
把每天的工作痕迹**全量、原样**记到云端，平时只用一个轻量待办面板；写 OKR / 周报时，让本机 `codex` / `agy` 基于原始记录整理，并能点回每条结论的原始出处。

## 2. 已确认的架构决策

| 维度 | 决策 |
|---|---|
| 形态 | Mac 桌面端 C/S：本机客户端 + 云端 PostgreSQL |
| 客户端 | Tauri v2 双窗口：① 菜单栏 / 可钉桌面的**待办面板**；② **工作中心**主窗口 |
| 云端 | **Sealos 托管的 PostgreSQL**；连接串由用户在前端「云端库」设置页**自行配置** |
| 本机落盘 | 不保存数据库或采集文件；仅 Keychain 里的连接串与应用配置 |
| 采集源 | 本地特定目录（Git + 产出文件）· 飞书（产出 + 逐条聊天，经 `lark-cli`）· 本地 AI 会话（Codex / Antigravity / Claude） |
| 采集触发 | **仅手动**，无定时 |
| 数据原则 | 全量记录；原始层**不可变**；**不脱敏、原样入库** |
| AI 整理 | 仅调用本机 `codex` / `agy` CLI；应用不持有任何模型 Key；先写临时只读快照，用完即删 |
| 溯源 | 报告每条结论 → `report_citations` → 原始事件 / 待办 |

## 3. 系统总览

```mermaid
flowchart LR
  subgraph Mac["Mac 本机（Tauri v2）"]
    W["待办面板窗口\n(React)"]
    C["工作中心窗口\n(React)"]
    R["Rust Core\n命令 · 采集器 · 整理编排"]
    K[("macOS Keychain\n连接串")]
    W <-->|invoke / events| R
    C <-->|invoke / events| R
    R --- K
  end
  subgraph Src["数据来源（只读）"]
    G["指定目录\nGit + 文件"]
    F["lark-cli\n飞书产出 + 聊天"]
    A["~/.codex · ~/.gemini/antigravity\n~/.claude"]
  end
  subgraph Cloud["云端（Sealos）"]
    PG[("PostgreSQL\ntodos · raw_events · ai_reports\nreport_citations · collector_configs")]
  end
  subgraph CLI["本机 AI CLI"]
    X["codex exec\n--sandbox read-only"]
    Y["agy -p\n--json-schema"]
  end
  G --> R
  F --> R
  A --> R
  R <-->|sqlx · TLS| PG
  R -->|"只读快照 /tmp/tracelog-job-id"| X
  R -->|"只读快照"| Y
  X -->|报告 JSON| R
  Y -->|报告 JSON| R
```

## 4. 分层与职责

| 层 | 职责 | 不做什么 |
|---|---|---|
| **UI（React）** | 渲染、交互；通过 `api` 抽象层调用后端；两个窗口共用一套组件 | 不直接访问数据库；不读取已保存的连接串 |
| **Rust Core · 命令层** | 暴露 `invoke` 命令与事件；参数校验；统一错误码 | 不含业务 SQL |
| **Rust Core · 数据层** | 连接池、迁移、仓储（todos / events / reports） | 不关心 UI |
| **采集器** | 各来源 `collect(cursor)` → 事件草稿；由调度器去重写库、推进游标 | 不改原始层；不自动定时 |
| **整理编排** | 查库 → 写快照 → 调 CLI → 校验出处 → 回写 → 清理 | 不把连接串交给 CLI |
| **云端 PG** | 唯一持久化中心；`JSONB` 存原始报文 | 不跑业务逻辑（仅触发器保证不可变） |

## 5. 三条核心数据流

**① 日常待办**：UI → `todo_*` 命令 → PG；变更发 `todos:changed`，两个窗口按事件刷新。

**② 采集（手动）**：点击「立即增量扫描」→ `collector_run` → 采集器按游标读取来源 → `INSERT … ON CONFLICT DO NOTHING`（`UNIQUE(source_type, source_uid)`）→ 成功后推进游标 → `collector:done` → 前端提示「写入 N 条」。

**③ AI 整理**：`synth_start` → 查库 → 写只读快照（不含连接串）→ 调 `codex` / `agy` 输出符合 schema 的 JSON → 校验 `cites` 必须是快照内的 ref（编造的丢弃）→ 写 `ai_reports` + `report_citations` → `synth:done` → 前端渲染；无论成败都删除快照目录。

## 6. 数据模型（概览）

```mermaid
erDiagram
  todos
  raw_events {
    uuid id
    text source_type
    text source_uid "与 source_type 唯一"
    timestamptz occurred_at
    jsonb raw_payload "原样、不可变"
  }
  collector_configs {
    text host "按机器隔离"
    text collector
    jsonb cursor_state
  }
  ai_reports ||--o{ report_citations : "含"
  report_citations }o--|| raw_events : "引用"
  report_citations }o--|| todos : "引用"
```

建表 SQL 见后端计划 §3。要点：`raw_events` 用触发器禁止 UPDATE / DELETE；会变化的来源（文档、进行中的会话）以版本后缀追加新事件。

## 7. 边界与约束（实现者必读）

1. **原始层不可变**：只追加；修正靠新版本事件。
2. **不脱敏**：采集内容（含聊天、AI 会话）原样入你自己的 Sealos 库。因此：库账号建议最小权限、强制 TLS；设置页要明确提示；采集的聊天仅限白名单会话。
3. **连接串**：只存 Keychain；前端不回显；日志中脱敏；绝不进入 CLI 快照或环境变量。
4. **CLI 调用**：`codex` 用 `--sandbox read-only`；`agy` 用 `-p` + `--json-schema`；超时、可取消；输出必须过 schema 校验。
5. **飞书**：只经 `lark-cli`（以各 `lark-*` skill 文档为命令契约）；登录/授权由用户完成，后端只检查状态。
6. **多机**：待办、原始记录、报告全局共享；本机目录配置按 `host` 隔离。
7. **扩展位**：`raw_events.embedding vector` 预留，未启用 `pgvector` 不影响主流程。

## 8. 前端现状与对接方式

- 已完成可交互原型：待办面板（菜单栏 / 钉桌面）、工作中心（原始数据仓、AI 整理与溯源、采集配置、云端库与 CLI）。
- `src/api/` 在桌面端调用 Tauri 命令，在浏览器中使用 `src/mock.ts` 样本。跨窗口状态通过后端事件刷新。
- 连接串在「云端库」设置页由用户填写；仅支持重新输入覆盖。
- 两个窗口入口：`?window=widget` / `?window=center`。

## 9. 实施顺序（里程碑）

P0 窗口与置顶 → P1 连接串 + 迁移 + 待办 → P2 原始事件写入与时间线 → P3 三类采集器 → P4 整理链路 → P5 打包。每阶段前端只替换对应 `api` 实现，可独立联调与回滚。详见后端计划 §6。

## 10. 状态

| 项 | 状态 |
|---|---|
| 云端库 | Sealos PostgreSQL（连接串用户自配） |
| 脱敏 | 不做 |
| 采集触发 | 仅手动 |
| 聊天入库 | 逐条 |
| 前端原型 | 已完成 |
| 后端实现 | 已实现，含临时签名的 macOS 构建和隔离测试 |
| 待确认（小项） | 库账号是否最小权限；该 Sealos 实例 `pgvector` 是否可用；真实飞书账号与云端库的联调。多维表格采集后置 |
