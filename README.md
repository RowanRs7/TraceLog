# 留痕 TraceLog

[**⬇ 下载 TraceLog v0.1.1 毛玻璃版 DMG**](https://github.com/RowanRs7/TraceLog/releases/download/v0.1.1/TraceLog_0.1.1_aarch64.dmg) · Apple 芯片 Mac · macOS 12 及以上 · [发布说明](https://github.com/RowanRs7/TraceLog/releases/tag/v0.1.1) · [SHA-256 校验文件](https://github.com/RowanRs7/TraceLog/releases/download/v0.1.1/SHA256SUMS.txt)

打开 DMG，将 **TraceLog** 拖入「应用程序」后启动。升级前请先按 ⌘ Q 退出旧版。

> 此版本使用临时签名，未经 Apple 公证，macOS 可能会阻止首次打开。

TraceLog 是 macOS 双窗口工作记录客户端。待办、原始记录、采集配置和报告保存在你自己的 PostgreSQL 中。桌面端不创建本地数据库。浏览器演示与桌面端相互独立。

## 桌面待办

首次启动只显示独立的半透明待办面板。拖动日期区域可以移动面板，点击右上角的 ↗ 打开工作中心。在工作中心点击「只留桌面待办」即可钉住面板并收起中心。

- 「已钉住」让面板在切换应用、切换桌面或关闭工作中心后继续显示。取消钉住后，面板在失去焦点时收起，下次启动先显示工作中心。
- 「置顶」单独控制面板是否显示在普通窗口上方。系统偏好设置中保存面板位置和两个开关的状态。
- × 暂时隐藏面板。点击菜单栏图标或按 ⌥ Space 再次呼出。⌘ Q 退出应用。
- 面板跟随系统深浅外观。macOS 26 起采用 Liquid Glass，早期系统使用原生侧边栏磨砂材质。系统开启「降低透明度」时使用实色背景。

## 初次使用

1. 打开 TraceLog.app，点击面板中的「配置云端库」，在工作中心的「云端库 & CLI」页面点击「填写连接串」。推荐使用专用空库。连接串只在提交时传给 Rust，验证成功后保存到 macOS 钥匙串，界面不再回显。
2. 地址格式为 `postgresql://用户名:密码@主机名:端口/数据库?sslmode=require`。用户名或密码中的特殊字符要进行 URL 编码。要求 PostgreSQL 15+ 和 TLS。可用 `verify-full` 与 `sslrootcert` 校验证书及主机名，`require` 仅要求加密。首次迁移需要建表、索引、触发器及启用 pg_trgm 的权限。pgvector 可选。版本高于客户端时会拒绝连接。
3. 测试连接后，在面板输入「完成月报 #汇报 !p1」并回车，点击标题编辑备注，失焦保存。断连时停止写入，恢复连接后重试。自启动默认为关闭，可在设置页开启。
4. 前往「手动采集」。所有真实来源默认关闭，只在点击扫描或拉取时运行。机器名隔离配置，同一数据库共享记录。扫描前核对路径和会话白名单。**采集内容原样上传，包括消息和 AI 对话，不做脱敏。原始记录禁止更新、删除和清空。**
5. 在「原始数据仓」搜索或筛选。点击行查看内容和原始 JSONB。同一会话按固定的 15 分钟区间折叠，消息仍各有独立 ID。
6. 在「AI 整理」选择时间、来源和关键词，再指定本机已登录的 codex 或 agy。CLI 可能将所选内容发送至其模型服务并产生费用。服务配置和第三方 CLI 自身的日志由各工具管理。应用只向进程提供临时快照和任务指令，不传数据库凭据或模型密钥。点击报告结论可展开依据。

## 采集边界

- 文件按路径和修改时间追加版本，md、txt 读取 UTF-8 正文，docx、xlsx、pdf、sql 只记元数据。跳过 .git 和符号链接。Git 指向仓库根目录，读取所有引用可达的提交并按哈希去重。
- 飞书先自行在终端完成 `lark-cli auth login`，按需授予只读范围。应用使用 user 身份，支持日程、妙记、已编辑的 Docx / Wiki、已完成任务和白名单会话。首次默认回溯 30 天，可在拉取前修改起始日。后续以云端游标为准。妙记逐字稿由 CLI 写入私有临时目录，读取后自动清理。未实现首版可后置的多维表格记录变更。
- AI 会话读取 ~/.codex/sessions、~/.gemini/antigravity/brain 和 ~/.claude/projects 中对应的 JSONL。记录按会话 ID、轮次和内容版本去重。中途停止允许保留已提交的批次，再次扫描会跳过重复记录。
- 整理时间为本地日期，含首尾两天。按日期分片，按约 512 KiB 分批，单条记录保持完整。输出按批次合并。仅保留引用了该批次真实 UUID 的结论，报告与引用同事务提交。任务完成、失败或取消均释放临时目录。系统强制杀进程或断电无法保证清理。

## 构建与测试

需要 macOS、Xcode Command Line Tools、Rust、Node 和 pnpm。当前使用 Rust 1.95、Node 24、pnpm 10 验证。

| 命令 | 用途 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 安装锁定版本 |
| `pnpm dev` | 浏览器演示，使用样例和 localStorage，不接真实库 |
| `pnpm desktop` | Tauri 开发模式 |
| `pnpm test` | TypeScript 检查、Vite 构建、Rust 单元测试 |
| `pnpm test:postgres` | 在临时目录启动仅监听回环地址的 TLS PostgreSQL，运行全部测试后清理。需要 initdb、pg_ctl、pg_trgm、OpenSSL 和 Python 3 |
| `pnpm bundle:local` | 先用 Cargo 编译，再由 Tauri 生成本机临时签名的 app 和 dmg，位于 src-tauri/target/native/release/bundle |
| `pnpm bundle --ci` | 使用当前环境的 Apple 签名与公证配置构建发行包 |

本机包只供 Apple Silicon 本地验证。透明窗口启用了 Tauri 的 `macOSPrivateApi`，不适用于 Mac App Store。站外分发需要有效的 Developer ID Application 签名和 Apple 公证凭据。请勿将凭据提交到项目中。

## 项目资料

[整体架构](docs/architecture.md) · [开发计划](docs/backend-development-plan.md) · [接口约定](docs/frontend-backend-contract.md)。实际调用参数见 [前端适配器](src/api/tauriApi.ts)，迁移见 [初始化 SQL](src-tauri/migrations/0001_init.sql)。
