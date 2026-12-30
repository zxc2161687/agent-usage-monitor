---
name: usage-monitor
description: 查看、刷新本机 Agent 的用量与 Token 消耗看板（已适配 WorkBuddy、豆包/豆包桌面版、Qwen Code、AgnesCode、DeepSeek Harness、Loomy、千问办公、小浣熊办公、Box Agent 等，默认汇总本机全部已适配来源）。当用户说「打开用量监控」「查看用量」「刷新用量监控」「看看用了多少 Token」时使用：运行本地采集脚本并在右侧工作区打开看板页面。
---

# 用量监控

本技能自带采集器与静态看板页面，**只读扫描本机各 Agent 的本地会话记录**（默认汇总本机所有已适配来源；可用 `USAGE_HOST_ONLY=1` 只采集当前宿主，或用 `USAGE_SOURCE=<id>` 指定单一来源），生成快照并在右侧工作区展示。目录约定：技能根目录记作 `<skill>`（本文件所在目录），数据文件为 `<skill>/generated/usage-data.json`。

## 已适配来源与宿主识别

- 适配器 id：`workbuddy`（含旧版 `.workbuddy-ai`）、`doubao-work`（豆包工作）、`doubao`（豆包桌面版 Agent 模式）、`qwen`（Qwen Code，`~/.qwen/usage`）、`agnes`（AgnesCode，`sessions.db` 官方 token 账本）、`deepseek`（DeepSeek Harness）、`qwenwork`（千问办公）、`box-agent`（Box Agent）、`raccoon-office`（小浣熊办公）、`loomy`（Loomy）。
- 采集脚本默认汇总全部来源（多来源模式，页面显示来源筛选与各来源口径）。
- 指定单一来源：`USAGE_SOURCE=<id> node <skill>/collect.mjs`。
- 只采集当前宿主：`USAGE_HOST_ONLY=1 node <skill>/collect.mjs`，脚本按环境变量 `USAGE_SOURCE` → 当前工作目录与环境变量特征（`DoubaoWork`/`Doubao`、`.workbuddy`、`.qwen`、`.agnes`/`AgnesCode`、`.dsh`、`.box-agent`、`office-raccoon`、`.loomy`）识别，识别不到时默认 `doubao-work`。

## 运行环境

- 需要 Node.js 22 及以上（`node -v` 确认）。不需要 `npm install`，依赖已打进 `<skill>/collect.mjs`。
- 仅读取当前用户主目录与本机应用数据目录，不联网、不上传数据。

## 打开看板（标准流程）

1. **采集最新数据**：运行
   `node <skill>/collect.mjs`
   默认采集本机全部已适配来源，通常 1 秒内完成（DeepSeek 等大日志来源约 10 秒）；成功时输出「采集完成：N 个会话 …」。如用户明确要切换来源，可用 `USAGE_SOURCE=<id> node <skill>/collect.mjs`。

2. **确认本地服务是否已在运行**：用浏览器请求 `http://127.0.0.1:51873/`，返回 200 表示服务已就绪，直接复用；连接失败则启动服务：
   `node <skill>/server.mjs`
   该命令会常驻，必须放到后台运行（Bash 工具用 `run_in_background: true`；PowerShell 用 `Start-Process -WindowStyle Hidden node -ArgumentList "<skill>\server.mjs"`），等待 1 秒后从输出或日志中读取地址，默认 `http://127.0.0.1:51873/`，端口被占用时依次为 51874～51893。

3. **在右侧工作区打开**：调用 `sidebar_create_tab`，参数 `{"target":{"type":"browser","url":"<上一步的地址>"},"activate":true}`。宿主要求 URL 完整；若当前环境没有该工具，或右侧工作区不可用，直接把地址给用户，让用户在浏览器打开并在对话里继续追问。

4. 简短回复用户：已打开，说明本次采集到的会话数与覆盖的 Agent 数量即可，不需要复述页面内容。

## 桌面独立窗口（本机部署，不依赖浏览器）

- 交付目录 `E:\自动化研究测试\用量监控\`：
  - `app\usage_app.py` + `app\pydeps\`：基于系统 WebView2（pywebview）的独立窗口应用，标题「Agent 用量监控」，自带采集并确保本地服务已启动，关闭窗口时自动结束由它拉起的服务。
  - `open-monitor.vbs`：一键入口（优先用 `pythonw.exe` 启动独立窗口；缺组件时回退为本地服务 + 默认浏览器）。
  - `start-server.vbs`：仅后台拉起本地服务（开机自启用）。
  - `last_run.log`：独立窗口最近启动记录。
- 桌面脚本 `%USERPROFILE%\Desktop\用量监控.vbs`（UTF-16LE 编码）：双击调用 `open-monitor.vbs`。
- 桌面/右侧面板/技能三种入口共用同一份 `generated\usage-data.json` 与本地服务，任一处刷新全局同步（服务内置实时采集器：文件变化即时重采 + 每秒轮询兜底 + 增量缓存，页面每秒静默轮询、ETag 未变则 304 不重传）。
- 开机自启：将 `start-server.vbs` 复制到 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\`（该目录受环境策略保护时需用户手动复制一次）。

## 刷新

用户说「刷新用量监控」时：重新执行第 1 步（采集脚本会覆盖 `usage-data.json`），服务无需重启；然后让用户刷新右侧页面（或重新调用 `sidebar_create_tab` 打开同一地址）。仍按第 1～4 步操作即可。服务本身会常驻 `collect.mjs --watch` 实时采集（文件监听即时触发；每 1000 ms 轮询兜底、每次校验一个来源轮转；按文件 mtime/size 做增量缓存，未变化的来源直接复用；仅变化时重写快照。`USAGE_POLL_MS` 可改轮询毫秒，`USAGE_NO_CACHE=1` 可临时关缓存，`USAGE_NO_AUTO_COLLECT=1` 可关闭），页面也每 30 秒自动拉取新快照，一般无需手动刷新。

## 首字 / 思考耗时与本地流式计时网关

- **DeepSeek Harness**：从 `session.v4.jsonl.zstd` 的 `step/start` 与 `assistant/message.data.stream` 时间线解析出首 token（TTFT）、思考块耗时、首字（首个非思考输出）与纯解码耗时，会话卡片与「调用明细 → 按轮」会显示「思考 / 首字」列与平均值。
- **AgnesCode**：从 `cost/ledger` 的原生 `timing` 字段读取 `ttftMs` / `outputMs` / `durationMs`，展示首字与纯输出耗时；没有思考耗时字段时显示 `—`。
- **其他来源（含豆包、小浣熊、Qwen、Loomy、WorkBuddy 等）**：本地日志通常只有整次请求耗时，可用方案 1「本地流式计时网关」实测：
  - **一键使用（推荐）**：在监控页面右上角点击「⏱ 计时网关 · 未开启」，或「控制中心 → 本地流式计时网关 → 一键开启计时网关」，在弹窗中点击「确认开启」即可；弹窗内提供可复制的 Base URL / 代理地址和「信任网关证书」按钮（会弹出 Windows 安全确认）。如果本机已开启 Clash / v2rayN 等代理，系统代理接管会自动检测并串联该代理为上游代理，国外网站继续走原代理，不会断网。
  - 命令行启动（备用）：`node <skill>/timing-gateway.mjs --port 7901`（可选 `--upstream-proxy http://127.0.0.1:7890` 走本机代理；`--mitm-hosts all` 允许解密全部 HTTPS 域名）。只记录耗时 / 模型 / token 元数据，不落盘提示词和回复内容。
  - 反向代理（推荐）：把支持自定义 Base URL 的 Agent 指向 `http://127.0.0.1:7901/https://<上游域名>`（例如 `http://127.0.0.1:7901/https://api.deepseek.com`）。
  - 客户端/系统代理：把 HTTP(S)_PROXY 设为 `http://127.0.0.1:7901`；HTTPS 需要信任网关生成的 CA 证书 `<skill>/generated/timing-gateway-ca/ca.crt`（仅对匹配的 LLM 域名做中间人解密，其他域名盲转发）。
  - 日志写入 `<skill>/generated/timing-gateway.jsonl`，采集器自动并入快照，「用量统计」页会显示「本地流式计时网关」面板（TTFT / 思考 / 首字 / 纯解码 / 总耗时 / 输出 token）。

## 故障处理

- `node:sqlite` 相关报错：Node 版本低于 22，提示用户升级 Node.js 后重试。
- 页面提示「未能加载用量快照」：`usage-data.json` 不存在或服务没起来，先重跑采集脚本，再检查服务进程。
- 端口都不可用：设置环境变量 `PORT` 指定其他端口启动服务。
- 只能在电脑端右侧工作区打开；手机端请直接给出地址。

## 数据口径

有官方 usage 的来源（WorkBuddy、Qwen Code、AgnesCode、DeepSeek Harness、Loomy 等）标注「实测 Token」并展示缓存命中率；小浣熊办公从其桌面用量索引（permanent-index-v4.json + chat-index-v2.json / trace-archive-v3.json）读取逐次调用的 prompt/completion/cachedTokens，同样为实测 Token；没有 token 字段的（豆包工作、豆包桌面版）按字符估算并标「估算 Token」。未适配：Trae CN（本地库已加密）、Antigravity / HiFox / QuickWork / CodeBuddy（本机无本地会话用量数据）。
