import type { AiReport, CollectorsState, RawEvent, SourceType, TodoItem } from './types'

// Synthetic browser fixtures only. Use fictional authors, paths, and document IDs.
const hash = (s: string) =>
  'sha256:' +
  Array.from(s)
    .reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)
    .toString(16)
    .padStart(8, '0') +
  'c3a91f'

function ev(
  id: string,
  source_type: SourceType,
  source_uid: string,
  occurred_at: string,
  scope_name: string,
  title: string,
  content_text: string,
  raw_payload: Record<string, unknown>,
): RawEvent {
  return {
    id,
    source_type,
    source_uid,
    occurred_at,
    collected_at: occurred_at.replace(/T(\d\d):(\d\d)/, (_m, h, m) => `T${h}:${String(Math.min(59, +m + 4)).padStart(2, '0')}`),
    scope_name,
    title,
    content_text,
    content_hash: hash(source_uid + content_text),
    raw_payload,
  }
}

export const MOCK_EVENTS: RawEvent[] = [
  ev('e1', 'local_git', 'a41f9c2e7b', '2026-12-24T16:20:00+08:00', 'demo-gateway',
    'feat(ratelimit): 引入分级令牌桶，灰度后 P99 310ms → 120ms',
    '新增租户级/接口级两层令牌桶；灰度 10% → 50% → 100%，P99 延迟 310ms 降至 120ms。',
    { hash: 'a41f9c2e7b', author: 'demo', branch: 'feat/tiered-ratelimit', files_changed: 7, insertions: 412, deletions: 96,
      files: ['pkg/ratelimit/bucket.go', 'pkg/ratelimit/tiered.go', 'pkg/router/middleware.go', 'docs/ratelimit.md'] }),
  ev('e2', 'local_git', '7be03d19c4', '2026-12-19T11:05:00+08:00', 'demo-gateway',
    'fix(gateway): 修复长连接未释放导致的内存持续上涨',
    '定位到 upstream 长连接在 context 取消后未 Close，补充 defer 与连接池上限，内存日增长归零。',
    { hash: '7be03d19c4', author: 'demo', branch: 'fix/conn-leak', files_changed: 3, insertions: 58, deletions: 12,
      files: ['pkg/upstream/pool.go', 'pkg/upstream/pool_test.go'] }),
  ev('e3', 'local_git', '3d8a60f5e1', '2026-11-28T20:42:00+08:00', 'demo-gateway',
    'perf(router): 路由匹配改为 trie，压测 QPS +38%',
    '将线性匹配改为前缀 trie，基准测试 QPS 由 21.4k 提升至 29.5k。',
    { hash: '3d8a60f5e1', author: 'demo', branch: 'perf/router-trie', files_changed: 5, insertions: 231, deletions: 140,
      bench: { before_qps: 21400, after_qps: 29500 } }),
  ev('e4', 'local_file', 'fs:/Users/demo/Documents/design/网关限流方案v3.docx@2026-12-25T10:12', '2026-12-25T10:12:00+08:00', '架构方案',
    '网关限流方案 v3.docx（修改）',
    '补充分级令牌桶的容量模型、降级策略与灰度回滚预案。',
    { path: '/Users/demo/Documents/design/网关限流方案v3.docx', size_bytes: 218344, mtime: '2026-12-25T10:12:08+08:00', change: 'modified' }),
  ev('e5', 'local_file', 'fs:/Users/demo/Projects/tracelog/okr-notes.md@2026-12-29T22:01', '2026-12-29T22:01:00+08:00', '个人工作记录',
    'okr-notes.md（新增）',
    '记录 Q4 OKR 回顾提纲与待补充材料清单。',
    { path: '/Users/demo/Projects/tracelog/okr-notes.md', size_bytes: 3120, change: 'created' }),
  ev('e6', 'feishu_doc', 'docx_demo', '2026-12-27T15:30:00+08:00', '云原生网关稳定性专项',
    '《Q4 网关稳定性专项复盘》（编辑）',
    '复盘 Q4 三次线上事故，沉淀限流、连接治理与告警补全的结论与后续动作。',
    { doc_token: 'demo', type: 'docx', owner: '我', revision: 42, url: 'https://example.org/docx/demo',
      headings: ['背景', '事故时间线', '根因', '改进项', '后续计划'] }),
  ev('e7', 'feishu_calendar', 'cal_8f21', '2026-12-23T10:00:00+08:00', '云原生网关稳定性专项',
    'Q4 网关稳定性周会（含妙记）',
    '确认限流灰度窗口；冷启动告警补齐责任人；复盘文档本周内定稿。',
    { event_id: 'cal_8f21', attendees: ['我', '张工', '李工', '王经理'], minutes_url: 'https://example.org/minutes/demo',
      todos_from_minutes: ['张工：压测报告', '我：冷启动监控', '李工：灰度开关'] }),
  ev('e8', 'feishu_task', 'task_5c70', '2026-12-22T18:10:00+08:00', '云原生网关稳定性专项',
    '任务完成：DevBox 冷启动监控接入',
    '为 DevBox 冷启动链路补充分阶段耗时指标与 P95 告警。',
    { task_guid: 'task_5c70', status: 'completed', completed_at: '2026-12-22T18:09:41+08:00', creator: '王经理', assignee: '我' }),
  ev('e9', 'feishu_chat', 'om_c91d00a1', '2026-12-18T21:14:00+08:00', '云原生网关稳定性专项',
    '线上内存告警讨论串（12 条）',
    '值班告警：网关内存 24h 上涨 18%；已初步判断与长连接相关，约定次日定位。',
    { chat_id: 'oc_gateway_stability', chat_type: 'group', messages: [
      { id: 'om_c91d0091', sender: '李工', text: '网关 pod 内存 24h 涨了 18%，有人看吗？', ts: '21:03' },
      { id: 'om_c91d0097', sender: '我', text: '我看下 pprof，怀疑 upstream 长连接没释放', ts: '21:08' },
      { id: 'om_c91d00a1', sender: '我', text: '明天上午定位，先加个内存告警阈值', ts: '21:14' } ] }),
  ev('e10', 'feishu_chat', 'om_77e10b32', '2026-12-26T14:40:00+08:00', '产研核心推进群',
    '限流灰度窗口确认',
    '与产品、测试确认周日 02:00-04:00 灰度窗口，回滚预案已评审。',
    { chat_id: 'oc_core_delivery', chat_type: 'group', messages: [
      { id: 'om_77e10b30', sender: '王经理', text: '灰度窗口定在周日凌晨可以吗？', ts: '14:31' },
      { id: 'om_77e10b32', sender: '我', text: '可以，回滚预案已评审，开关由李工负责', ts: '14:40' } ] }),
  ev('e11', 'feishu_chat', 'om_1ab9ee07', '2026-12-15T17:25:00+08:00', '与 张工 私聊',
    '压测数据交换',
    '张工提供 trie 路由压测原始数据，对比结论一致（QPS +38%）。',
    { chat_id: 'oc_dm_zhang', chat_type: 'p2p', messages: [
      { id: 'om_1ab9ee07', sender: '张工', text: '压测原始数据发你了，QPS 提升 38% 和你的一致', ts: '17:25' } ] }),
  ev('e12', 'ai_codex', 'codex:rollout-2026-12-24T14-02', '2026-12-24T14:02:00+08:00', 'demo-gateway',
    'Codex 会话：重构限流中间件并补测试',
    '用户要求抽象分级令牌桶接口；Codex 完成重构，新增 14 个单测并全部通过。',
    { session_id: 'rollout-2026-12-24T14-02', cwd: '/Users/demo/Projects/demo-gateway', turns: 9,
      first_prompt: '把限流中间件抽象成可插拔的分级令牌桶，并补单测', tests: '14 passed' }),
  ev('e13', 'ai_agy', 'agy:conv-7d12', '2026-12-29T19:30:00+08:00', '个人工作记录',
    'agy 会话：设计工作留痕采集与 OKR 整理链路',
    '讨论三路采集 + 云端 PostgreSQL + CLI 整理方案，产出前端原型设计。',
    { conversation_id: 'conv-7d12', turns: 14, artifacts: ['codex-frontend-brief.md'], summary: '确定 C/S 架构，原始层不可变' }),
  ev('e14', 'ai_claude', 'claude:proj-gw/s-31', '2026-12-19T09:30:00+08:00', 'demo-gateway',
    'Claude 会话：协助排查 upstream 内存泄漏',
    '根据 pprof heap 图定位连接池未释放，给出 defer Close 与上限修复建议。',
    { session_id: 's-31', project: 'demo-gateway', turns: 11, finding: 'upstream pool 未在 ctx.Done 后回收' }),
  ev('e15', 'local_git', '0f2c1e8a55', '2026-12-30T15:10:00+08:00', '个人工作记录',
    'init: 留痕 TraceLog 前端原型',
    '初始化 Vite + React 前端原型工程。',
    { hash: '0f2c1e8a55', author: 'demo', branch: 'main', files_changed: 14, insertions: 1800, deletions: 0 }),
  ev('e16', 'feishu_calendar', 'cal_1d09', '2026-11-12T14:00:00+08:00', '架构评审群',
    '网关限流架构评审会',
    '评审通过分级令牌桶方案，要求补充回滚预案与容量模型。',
    { event_id: 'cal_1d09', attendees: ['我', '张工', '架构组×4'], decision: '方案通过，补充回滚预案' }),
]

const td = (
  id: string, title: string, status: 'todo' | 'done', priority: 1 | 2 | 3,
  tags: string[], created: string, completed?: string, notes = '',
): TodoItem => ({ id, title, notes, status, priority, tags, created_at: created, completed_at: completed })

export const MOCK_TODOS: TodoItem[] = [
  td('t2', '输出 Q4 网关稳定性复盘文档定稿', 'todo', 1, ['复盘'], '2026-12-28T09:00:00+08:00', undefined, '补上三次事故的量化指标，周五前给王经理。'),
  td('t5', '整理 Q4 OKR 述职材料', 'todo', 2, ['OKR'], '2026-12-29T22:10:00+08:00'),
  td('t6', '回复架构评审群遗留问题', 'todo', 2, ['架构'], '2026-12-30T09:20:00+08:00'),
  td('t8', '起草年终述职材料大纲', 'todo', 3, ['OKR'], '2026-12-30T10:00:00+08:00'),
  td('t1', '完成限流策略灰度方案评审', 'done', 1, ['网关'], '2026-12-20T09:00:00+08:00', '2026-12-26T15:00:00+08:00'),
  td('t3', '合并 lark-cli 采集器原型', 'done', 2, ['留痕'], '2026-12-27T10:00:00+08:00', '2026-12-29T20:30:00+08:00'),
  td('t4', '补充 DevBox 冷启动监控告警', 'done', 1, ['网关'], '2026-12-20T09:30:00+08:00', '2026-12-22T18:12:00+08:00'),
  td('t7', '升级 agy CLI 并验证 json-schema 输出', 'done', 3, ['AI'], '2026-12-28T11:00:00+08:00', '2026-12-29T11:40:00+08:00'),
]

export const MOCK_COLLECTORS: CollectorsState = {
  dirs: [
    { path: '/Users/demo/Projects/demo-gateway', enabled: true, git: true, files: true, cursor: 'a41f9c2e7b · 12-24 16:20' },
    { path: '/Users/demo/Projects/tracelog', enabled: true, git: true, files: true, cursor: '0f2c1e8a55 · 12-30 15:10' },
    { path: '/Users/demo/Documents/design', enabled: true, git: false, files: true, cursor: 'mtime 12-25 10:12' },
  ],
  feishu: {
    calendar: true, doc: true, base: true, task: true, chatEnabled: true,
    chats: [
      { chat_id: 'oc_demo0', name: '产研核心推进群', enabled: true, cursor: 'om_77e10b32' },
      { chat_id: 'oc_demo1', name: '云原生网关稳定性专项', enabled: true, cursor: 'om_c91d00a1' },
      { chat_id: 'oc_demo2', name: 'AI 工具链内部共创群', enabled: false, cursor: '—' },
      { chat_id: 'oc_demo3', name: '与 张工 私聊', enabled: true, cursor: 'om_1ab9ee07' },
    ],
  },
  ai: [
    { key: 'codex', name: 'Codex CLI', path: '~/.codex/sessions', enabled: true, sessions: 128, cursor: 'rollout-2026-12-24T14-02' },
    { key: 'agy', name: 'Antigravity', path: '~/.gemini/antigravity/brain', enabled: true, sessions: 41, cursor: 'conv-7d12 · turn 14' },
    { key: 'claude', name: 'Claude Code', path: '~/.claude/projects', enabled: true, sessions: 63, cursor: 's-31 · turn 11' },
  ],
}

export function buildReport(engine: 'codex' | 'agy', range: string, template: string): AiReport {
  return {
    id: 'r-' + Date.now(),
    range, template, engine,
    created_at: new Date().toISOString(),
    sections: [
      {
        id: 'o1', objective: 'O1 · 核心云平台网关稳定性与性能优化',
        items: [
          { key: 'KR1.1', title: '限流治理与灰度落地',
            text: '设计并落地分级令牌桶限流，经 10%→50%→100% 灰度上线，P99 延迟由 310ms 降至 120ms；方案评审与回滚预案均已文档化。',
            cites: [{ kind: 'todo', id: 't1' }, { kind: 'event', id: 'e1' }, { kind: 'event', id: 'e4' }, { kind: 'event', id: 'e10' }, { kind: 'event', id: 'e12' }] },
          { key: 'KR1.2', title: '内存泄漏与路由性能',
            text: '定位并修复 upstream 长连接泄漏，网关内存日增长归零；路由匹配改为 trie，压测 QPS +38%（21.4k→29.5k，经张工独立压测复核）。',
            cites: [{ kind: 'event', id: 'e2' }, { kind: 'event', id: 'e3' }, { kind: 'event', id: 'e9' }, { kind: 'event', id: 'e11' }, { kind: 'event', id: 'e14' }] },
          { key: 'KR1.3', title: '冷启动可观测性',
            text: '为 DevBox 冷启动链路补齐分阶段耗时指标与 P95 告警，并在周会中确认责任人与上线节奏。',
            cites: [{ kind: 'todo', id: 't4' }, { kind: 'event', id: 'e8' }, { kind: 'event', id: 'e7' }] },
        ],
      },
      {
        id: 'o2', objective: 'O2 · AI 研发工作流与个人效能',
        items: [
          { key: 'KR2.1', title: '工作留痕系统原型',
            text: '设计「三路采集 + 云端 PostgreSQL + CLI 整理」方案，完成采集器与前端原型，原始数据不可变并可溯源。',
            cites: [{ kind: 'todo', id: 't3' }, { kind: 'todo', id: 't7' }, { kind: 'event', id: 'e13' }, { kind: 'event', id: 'e15' }, { kind: 'event', id: 'e5' }] },
        ],
      },
      {
        id: 'o3', objective: '计划外高价值产出',
        items: [
          { key: 'EX1', title: '稳定性专项复盘与跨团队对齐',
            text: '主导 Q4 三次线上事故复盘并沉淀改进项，推动架构评审与产研群对齐，形成可复用的灰度与回滚规范。',
            cites: [{ kind: 'event', id: 'e6' }, { kind: 'event', id: 'e16' }, { kind: 'todo', id: 't2' }] },
        ],
      },
    ],
  }
}
