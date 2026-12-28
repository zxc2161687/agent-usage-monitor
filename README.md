# Agent 用量监控

一个在本机运行的「Agent Token 用量」监控面板：自动发现并解析本机多个 AI Agent / 编程助手的本地会话数据，实时汇总每个 Agent、每个会话、每个模型的 Token 消耗、缓存命中、生成速度与上下文占用，并以桌面窗口 / 浏览器 / 工作台右侧面板的形式展示。

> 全部数据只在本机读取与展示：采集脚本只读各 Agent 的本地会话文件，页面由 `127.0.0.1` 本地服务提供，不上传任何数据。

## 已适配的数据来源

| 来源 | 数据位置（示例） | Token 口径 |
|---|---|---|
| WorkBuddy / WorkBuddy AI / CodeBuddy | `~/.workbuddy/projects`、`~/.workbuddy-ai/projects`、`~/.codebuddy/projects` | 官方 usage（input/output/cache_read），实测 |
| 豆包工作 | `<LocalAppData>/DoubaoWork/.../workspace/.sessions` | 轨迹字符估算 |
| 豆包桌面版（Agent 模式） | `<LocalAppData>/Doubao/.../.doubao/agent_mode/workspace/.sessions` | 轨迹字符估算 |
| DeepSeek Harness | `~/.dsh/sessions` | 官方 usage，实测 |
| 小浣熊办公（商汤） | `~/.office-raccoon/user-data/usage-monitor` + `local-chat.sqlite3` | 逐次调用实测（含缓存命中） |
| 小浣熊 Box Agent | `~/.box-agent` | 事件流 usage，实测 |
| 千问办公 | `~/.qwenworkcn/.harness/flash-cli/qwenwork/qwenwork.db` | 官方 usage，实测 |
| Qwen Code | `~/.qwen` | 官方 usage，实测 |
| AgnesCode | `<AppData>/AgnesCode/agh/data/sessions.db` | 官方 usage，实测 |
| Loomy | `~/.loomy/harnesses` | 官方 usage，实测 |

每个来源都是一个独立适配器（见 `skill/collect.mjs`），新增 Agent 只需按相同结构补一个 `collectXxx(env)` 函数并登记到 `ADAPTERS` 与 `SIG_ROOTS`。

## 主要能力

- **三种口径切换**：全部（按 Agent 类型汇总本机所有 Agent）→ 单个 Agent（默认「全部会话」总用量）→ 单个会话（逐轮明细）。
- **真实优先**：有官方 usage 的标「实测 Token」；没有 token 字段的明确标注「估算 Token」，不混用口径。
- **模型维度**：按模型拆分 Token 消耗；每日用量按千 / 万 / 十万 / 百万 / 亿 中文单位显示。
- **细节指标**：缓存命中率、平均生成速度、上下文窗口占用、逐条模型调用的耗时与工具调用明细。
- **实时更新**：常驻采集器 `collect.mjs --watch`，文件变化即时重采 + 每秒轮询兜底 + 按文件签名做增量缓存；页面每秒静默轮询，`ETag` 未变直接 `304`，不重复传输大 JSON。
- **单实例桌面窗口**：双击桌面快捷方式先显示「正在加载中」，已有实例时直接前置已有窗口（WebView2，不弹浏览器）。

## 目录结构

```
skill/                 技能包（WorkBuddy / 豆包工作 / 任意支持 SKILL.md 的 Agent 可直接安装）
  SKILL.md             技能说明（触发词、启动方式、数据口径）
  collect.mjs          采集器：多来源适配器 + 增量缓存 + --watch 实时模式
  server.mjs           本地 HTTP 服务：静态托管 + 启动/守护实时采集器 + ETag/304
  home.html / home.js  看板前端（单页，无外部依赖）
  _icon.png            技能图标
desktop/               独立桌面程序（Windows）
  install.vbs          安装脚本：在桌面/开始菜单创建带图标的快捷方式
  open-monitor.vbs     启动器：优先拉起桌面窗口，否则回退到本地服务 + 默认浏览器
  start-server.vbs     只启动本地服务
  app/usage_app.py     pywebview / WebView2 桌面窗口（加载动画 + 单实例）
  app/icon.ico         程序图标
```

## 快速开始

### 方式一：作为技能包安装

把 `skill/` 目录放到宿主 Agent 的技能目录（例如 WorkBuddy / 豆包工作的 `skills/<技能名>/`），重启 Host 后对其说：

- 「打开用量监控」「查看用量」「看看用了多少 Token」「刷新用量监控」

技能会执行 `collect.mjs` 生成快照、启动 `server.mjs`，并在工作台右侧打开看板页面。

### 方式二：直接运行本地服务

```powershell
node skill/collect.mjs      # 首次采集（生成 skill/generated/usage-data.json）
node skill/server.mjs       # 启动服务，默认 http://127.0.0.1:51873/
```

`server.mjs` 会自动在后台拉起 `collect.mjs --watch` 做实时采集；如只想跑静态服务可设环境变量 `USAGE_NO_AUTO_COLLECT=1`。

### 方式三：Windows 桌面窗口

1. 准备 Python（含 `pywebview`、WebView2 运行时）与 Node.js；
2. 运行 `desktop/install.vbs` 在桌面生成「用量监控」快捷方式；
3. 双击快捷方式即可打开独立窗口（单实例，已启动时会前置已有窗口）。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `51873` | 本地服务端口，被占用时自动顺延 |
| `USAGE_POLL_MS` | `1000` | 轮询兜底间隔（毫秒） |
| `USAGE_NO_CACHE` | - | 设为 `1` 关闭增量缓存，强制全量重采 |
| `USAGE_NO_AUTO_COLLECT` | - | 设为 `1` 时 `server.mjs` 不自动启动实时采集器 |
| `USAGE_SOURCE` | - | 只采集指定来源（适配器 id） |
| `USAGE_HOST_ONLY` | - | 设为 `1` 时只采集当前宿主对应的来源 |
| `USAGE_SKILL_DIR` | - | 桌面启动脚本使用的 skill 目录（默认脚本同级 `../skill`） |

## 隐私说明

- `skill/generated/` 存放的是本机用量快照与增量缓存，已被 `.gitignore` 排除，不会进入仓库。
- 采集器只读取本地文件，不发起任何外发网络请求；本地服务只监听 `127.0.0.1`。

## License

MIT