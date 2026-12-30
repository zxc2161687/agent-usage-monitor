# Agent 用量监控

一个在本机运行的「Agent Token 用量」监控面板：自动发现并解析本机多个 AI Agent / 编程助手的本地会话数据，实时汇总每个 Agent、每个会话、每个模型的 Token 消耗、缓存命中、生成速度与上下文占用，并以桌面窗口 / 浏览器 / 工作台右侧面板的形式展示。

> 全部数据只在本机读取与展示：采集脚本只读各 Agent 的本地会话文件，页面由 `127.0.0.1` 本地服务提供，不上传任何数据。

## 下载安装（不想 clone 的话）

- 直接下载最新压缩包：[agent-usage-monitor-v1.0.6.zip](https://github.com/zxc2161687/agent-usage-monitor/releases/download/v1.0.6/agent-usage-monitor-v1.0.6.zip)
- 全部版本：[Releases](https://github.com/zxc2161687/agent-usage-monitor/releases/latest)

解压后双击 `setup.bat` 即可（需要 Node.js 22+；桌面窗口为可选）。

## 更新记录

### v1.0.6

- 解决与 Clash / v2rayN 等网络代理的冲突：开启计时网关时自动检测已有代理并串联为上游代理，国外网站继续走原代理，监控只记录 LLM 请求。
- 修复一键配置方式 B 的接口路径与 `reg.exe` 绝对路径问题；增加网关守护，网关异常退出时自动拉起，拉起失败则恢复系统代理避免断网。
- 修复桌面窗口 WebView2「Out of Memory」：使用持久化配置目录、关闭 GPU 加速、提高 JS 堆上限，并改进便携版 skill 目录探测。

### v1.0.5

- 新增思考耗时、首字耗时、纯解码速度（首字后）、TTFT、标准解码速度（含思考 token）等真实耗时指标卡片，并按速度阈值分档配色。
- 标准解码速度对齐官方口径：`输出 Token ÷（总耗时 − TTFT）`，包含首 token 后的思考 token。
- 支持卡片拖拽排序并持久化顺序；新增本地流式计时网关与一键开启入口。
- 修复桌面程序图标、便携路径解析和后台服务常驻问题。

## 截图

会话概览（全部 Agent 汇总 / 单个 Agent 视图，示例数据中的会话标题已打码）：

![会话概览](docs/screenshots/overview.png)

桌面窗口（每日 Token 与模型消耗，WebView2 独立窗口）：

![桌面窗口](docs/screenshots/desktop.png)

调用明细（逐轮提问、每步模型耗时、TTFT、缓存命中，示例数据中的提问内容已打码）：

![调用明细](docs/screenshots/detail.png)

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
- **细节指标**：缓存命中率、平均生成速度、思考耗时、首字耗时、纯解码速度（首字后）、TTFT（首 token 耗时）、标准解码速度（含思考 token）、工具调用成功率、上下文窗口占用、逐条模型调用的耗时与工具调用明细；速度按快（蓝）/正常（绿）/偏慢（橙）/更慢（红）分档，卡片支持拖拽排序并记住顺序。
- **实时更新**：常驻采集器 `collect.mjs --watch`，文件变化即时重采 + 每秒轮询兜底 + 按文件签名做增量缓存；页面每秒静默轮询，`ETag` 未变直接 `304`，不重复传输大 JSON。
- **可选本地流式计时网关**：页面控制中心可一键开启，为缺少耗时字段的 Agent 实测 TTFT / 思考 / 首字 / 纯解码耗时，日志仅保存耗时与 Token 元数据，不落盘提示词和回复内容。
- **单实例桌面窗口**：双击桌面快捷方式先显示「正在加载中」，已有实例时直接前置已有窗口（WebView2，不弹浏览器）。

## 目录结构

```
setup.bat / install.ps1 一键安装（Windows）：检查 Node → 复制 skill 到宿主技能目录 → 首次采集 → 自检 → 建桌面快捷方式
requirements.txt        桌面窗口的可选依赖（pywebview）
LICENSE                 MIT
docs/screenshots/       界面截图（会话概览 / 桌面窗口 / 调用明细）
skill/                  技能包（WorkBuddy / 豆包工作 / 任意支持 SKILL.md 的 Agent 可直接安装）
  SKILL.md              技能说明（触发词、启动方式、数据口径）
  collect.mjs           采集器：多来源适配器 + 增量缓存 + --watch 实时模式
  server.mjs            本地 HTTP 服务：静态托管 + 启动/守护实时采集器 + ETag/304
  selfcheck.mjs         自检：Node 版本、各来源检测结果、快照与本地服务状态
  home.html / home.js   看板前端（单页，无外部依赖）
  _icon.png             技能图标
desktop/                独立桌面程序（Windows，可选）
  install.vbs           快捷方式安装脚本：在桌面/开始菜单创建带图标的快捷方式
  open-monitor.vbs      启动器：有 Python+pywebview 用桌面窗口，否则回退本地服务 + 默认浏览器；缺 Node 弹窗提示
  start-server.vbs      只启动本地服务
  app/usage_app.py      pywebview / WebView2 桌面窗口（加载动画 + 单实例）
  app/icon.ico          程序图标
```

## 快速开始

### 方式零：一键安装（Windows，推荐）

```powershell
# 双击 setup.bat，或：
powershell -ExecutionPolicy Bypass -File install.ps1
```

脚本会依次完成：检查 Node.js ≥ 22 → 把 `skill/` 复制到检测到的宿主技能目录（WorkBuddy / 豆包工作，没有则跳过）→ 首次采集 → 自检 → 在桌面创建「用量监控」快捷方式。

可选参数：`-SkillDest <目录>` 指定 skill 安装位置、`-NoCopy` / `-NoShortcut` / `-NoCollect` 跳过对应步骤。

启动器 `open-monitor.vbs` 会自动选可用的运行方式：

1. 装了 Python 且 `pip install -r requirements.txt`（pywebview）→ 打开独立桌面窗口；
2. 否则只要有 Node.js 22+ → 启动本地服务并用默认浏览器打开（**零 Python 依赖**）；
3. 都没有 → 弹窗提示安装 Node.js。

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

### 方式三：Windows 桌面窗口（可选）

桌面窗口只是锦上添花，不是必需：没有 Python 时启动器会自动回退到浏览器方式。

1. 准备 Node.js 22+ 与 Python 3.9+，执行 `pip install -r requirements.txt`（pywebview）；
2. 运行 `desktop/install.vbs`（或由 `setup.bat` 自动完成）在桌面生成「用量监控」快捷方式；
3. 双击快捷方式即可打开独立窗口（单实例，已启动时会前置已有窗口）。

### 自检

```powershell
node skill/selfcheck.mjs
```

会输出 Node 版本是否达标、10 个已适配来源各自识别到多少会话 / Token、快照是否生成、本地服务是否在线；必选项失败时退出码非 0。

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