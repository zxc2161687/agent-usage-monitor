#!/usr/bin/env node
// 本地流式计时网关（方案 1）
// 作用：代理 LLM API 请求，只记录「耗时 / 模型 / token 用量」元数据，不落盘提示词或回复内容。
// 用法：
//   1) 反向代理（推荐，Agent 里把 Base URL 改成 http://127.0.0.1:7901/https://api.openai.com 即可）：
//        node timing-gateway.mjs --port 7901
//   2) 作为系统/客户端 HTTP 代理（支持 HTTPS CONNECT 中间人解密，需要本机 openssl 生成证书）：
//        node timing-gateway.mjs --port 7901 --mitm-hosts all
//      Windows 需先信任 generated/timing-gateway-ca/ca.crt（或对单个客户端设置 --cacert）。
// 输出：generated/timing-gateway.jsonl（每行一条请求的耗时元数据）
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GEN_DIR = path.join(__dirname, "generated");
const CA_DIR = path.join(GEN_DIR, "timing-gateway-ca");
const HOST_CERT_DIR = path.join(CA_DIR, "hosts");
const LOG_FILE = path.join(GEN_DIR, "timing-gateway.jsonl");
const HOSTS_FILE = path.join(GEN_DIR, "timing-gateway-hosts.log");
const seenHosts = new Set();
function logConnectHost(host, mitm) {
  const key = stringifyHost(host, mitm);
  if (seenHosts.has(key)) return;
  seenHosts.add(key);
  try { fs.appendFileSync(HOSTS_FILE, new Date().toISOString() + " " + (mitm ? "MITM " : "TUNNEL ") + host + "\n", "utf8"); } catch {}
}
function stringifyHost(h, m) { return (m ? "M:" : "T:") + h; }

function argValue(name, def) {
  const i = process.argv.indexOf(name);
  if (i >= 0 && i + 1 < process.argv.length) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(name + "="));
  if (eq) return eq.slice(name.length + 1);
  return def;
}
const PORT = Math.max(1, Number(argValue("--port", process.env.GATEWAY_PORT || 7901)) || 7901);
const HOST = argValue("--host", "127.0.0.1");
const UPSTREAM_PROXY = argValue("--upstream-proxy", process.env.GATEWAY_UPSTREAM_PROXY || "");
const MITM_HOSTS_RAW = argValue("--mitm-hosts", process.env.GATEWAY_MITM_HOSTS || "api.openai.com,api.anthropic.com,api.deepseek.com,generativelanguage.googleapis.com,dashscope.aliyuncs.com,api.siliconflow.cn,openrouter.ai,doubao.com,byteintlapi.com,volces.com,volcengineapi.com,codebuddy.cn,codebuddy.ai,workbuddy.ai,kimi.moonshot.cn,api.minimax.chat,api.zhipuai.cn,api.stepfun.com,api.lingyiwanwu.com,xiaohuanxiong.com,sensenova.cn,sensenova.com");
const MITM_ALL = /^(all|\*)$/i.test(MITM_HOSTS_RAW);
const MITM_HOSTS = MITM_HOSTS_RAW.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

fs.mkdirSync(GEN_DIR, { recursive: true });

function logLine(obj) {
  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify(obj) + "\n", "utf8");
  } catch (e) {
    console.error("[gateway] 写日志失败：" + (e && e.message || e));
  }
}

// ---------- openssl / 证书 ----------
function findOpenssl() {
  const cands = [
    process.env.OPENSSL_BIN,
    "openssl",
    "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
    "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
    "C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe",
    "/usr/bin/openssl",
    "/usr/local/bin/openssl"
  ].filter(Boolean);
  for (const c of cands) {
    try {
      execFileSync(c, ["version"], { stdio: "ignore", windowsHide: true });
      return c;
    } catch {}
  }
  return null;
}
let OPENSSL = null;
function ensureCA() {
  fs.mkdirSync(HOST_CERT_DIR, { recursive: true });
  const key = path.join(CA_DIR, "ca.key");
  const crt = path.join(CA_DIR, "ca.crt");
  if (fs.existsSync(key) && fs.existsSync(crt)) return { key, crt };
  if (!OPENSSL) OPENSSL = findOpenssl();
  if (!OPENSSL) throw new Error("未找到 openssl，无法生成中间人证书；可改用反向代理模式（无需证书）");
  execFileSync(OPENSSL, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "3650", "-subj", "/CN=Agent Usage Monitor Timing CA/O=Local Timing Gateway"], { stdio: "ignore", windowsHide: true });
  return { key, crt };
}
let CA_INFO = null;
function caInfo() {
  if (!CA_INFO) {
    const { key, crt } = ensureCA();
    CA_INFO = { keyPath: key, crtPath: crt, key: fs.readFileSync(key), crt: fs.readFileSync(crt) };
  }
  return CA_INFO;
}
const hostCertCache = new Map();
function certForHost(host) {
  const h = String(host || "").toLowerCase();
  if (hostCertCache.has(h)) return hostCertCache.get(h);
  const ca = caInfo();
  const safe = h.replace(/[^a-z0-9.-]/gi, "_");
  const keyPath = path.join(HOST_CERT_DIR, safe + ".key");
  const crtPath = path.join(HOST_CERT_DIR, safe + ".crt");
  if (!fs.existsSync(keyPath) || !fs.existsSync(crtPath)) {
    const csrPath = path.join(HOST_CERT_DIR, safe + ".csr");
    const extPath = path.join(HOST_CERT_DIR, safe + ".ext");
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
    fs.writeFileSync(extPath, `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${isIp ? "IP" : "DNS"}:${h}\n`, "utf8");
    execFileSync(OPENSSL, ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", csrPath, "-subj", "/CN=" + h], { stdio: "ignore", windowsHide: true });
    execFileSync(OPENSSL, ["x509", "-req", "-in", csrPath, "-CA", ca.crtPath, "-CAkey", ca.keyPath, "-CAcreateserial", "-out", crtPath, "-days", "825", "-sha256", "-extfile", extPath], { stdio: "ignore", windowsHide: true });
    try { fs.unlinkSync(csrPath); } catch {}
  }
  const info = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(crtPath) };
  hostCertCache.set(h, info);
  return info;
}

// ---------- 流式响应计时 ----------
function createTracker(contentType) {
  const isSSE = /text\/event-stream/i.test(contentType || "");
  return {
    isSSE,
    buf: "",
    bodyChunks: [],
    bodySize: 0,
    firstByteTs: 0,
    firstTokenTs: 0,
    firstReasoningTs: 0,
    lastReasoningTs: 0,
    firstVisibleTs: 0,
    lastDataTs: 0,
    sawReasoning: false,
    sawVisible: false,
    model: null,
    promptTokens: null,
    completionTokens: null,
    reasoningTokens: null,
    cachedTokens: null,
    _markReasoning(now) {
      if (!this.sawReasoning) {
        this.sawReasoning = true;
        this.firstReasoningTs = now;
      }
      this.lastReasoningTs = now;
      if (!this.firstTokenTs) this.firstTokenTs = now;
    },
    _markVisible(now) {
      if (!this.sawVisible) {
        this.sawVisible = true;
        this.firstVisibleTs = now;
      }
      if (!this.firstTokenTs) this.firstTokenTs = now;
    },
    _absorbUsage(o) {
      if (!o || typeof o !== "object") return;
      const u = o.usage || (o.message && o.message.usage) || (o.response && o.response.usage);
      if (!u) return;
      const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      const pt = num(u.prompt_tokens) ?? num(u.input_tokens);
      const ct = num(u.completion_tokens) ?? num(u.output_tokens);
      const rt = num(u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) ?? num(u.reasoning_tokens) ?? num(u.output_tokens_details && u.output_tokens_details.reasoning_tokens);
      const cache = num(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) ?? num(u.cache_read_input_tokens);
      if (pt != null) this.promptTokens = pt;
      if (ct != null) this.completionTokens = ct;
      if (rt != null) this.reasoningTokens = rt;
      if (cache != null) this.cachedTokens = cache;
    },
    _handleEvent(o, now) {
      if (!o || typeof o !== "object") return;
      if (o.model && typeof o.model === "string") this.model = o.model;
      if (o.message && typeof o.message.model === "string") this.model = o.message.model;
      this._absorbUsage(o);
      if (o.type === "content_block_delta" && o.delta) {
        const d = o.delta;
        if (d.type === "thinking_delta" || (typeof d.thinking === "string" && d.thinking)) this._markReasoning(now);
        else if ((d.type === "text_delta" && typeof d.text === "string" && d.text) || (d.type === "input_json_delta" && d.partial_json)) this._markVisible(now);
        return;
      }
      if (o.type === "content_block_start" && o.content_block) {
        // 有些实现会在 start 时直接带完整内容
        const cb = o.content_block;
        if (cb.type === "text" && typeof cb.text === "string" && cb.text) this._markVisible(now);
        else if (cb.type === "tool_use" && cb.input) this._markVisible(now);
        return;
      }
      if (Array.isArray(o.choices)) {
        for (const ch of o.choices) {
          const d = ch && ch.delta;
          if (!d || typeof d !== "object") continue;
          const reason = typeof d.reasoning_content === "string" ? d.reasoning_content : typeof d.reasoning === "string" ? d.reasoning : typeof d.thinking === "string" ? d.thinking : "";
          if (reason) this._markReasoning(now);
          const content = typeof d.content === "string" ? d.content : "";
          const tool = (Array.isArray(d.tool_calls) && d.tool_calls.length > 0) || (d.function_call && (d.function_call.name || d.function_call.arguments));
          if (content || tool) this._markVisible(now);
        }
      }
    },
    push(chunk) {
      const now = Date.now();
      if (!this.firstByteTs) this.firstByteTs = now;
      this.lastDataTs = now;
      if (this.isSSE) {
        this.buf += chunk.toString("utf8");
        let idx;
        while ((idx = this.buf.indexOf("\n")) >= 0) {
          const line = this.buf.slice(0, idx).replace(/\r$/, "");
          this.buf = this.buf.slice(idx + 1);
          const m = /^data:\s*(.*)$/.exec(line);
          if (!m) continue;
          const payload = m[1].trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const o = JSON.parse(payload);
            this._handleEvent(o, now);
          } catch {}
        }
      } else if (this.bodySize < 8 * 1024 * 1024) {
        this.bodyChunks.push(chunk);
        this.bodySize += chunk.length;
      }
    },
    finish(endTs) {
      const now = endTs || Date.now();
      if (!this.isSSE) {
        let full = null;
        try {
          full = JSON.parse(Buffer.concat(this.bodyChunks).toString("utf8"));
        } catch {}
        if (full) {
          this._handleEvent(full, this.firstByteTs || now);
          const first = this.firstByteTs || now;
          this.firstTokenTs = this.firstTokenTs || first;
          if (!this.sawReasoning && !this.sawVisible) this.sawVisible = true;
          if (!this.firstVisibleTs) this.firstVisibleTs = first;
        }
      }
      const firstToken = this.firstTokenTs || this.firstByteTs || now;
      const hasTiming = !!this.firstByteTs;
      const ttftMs = hasTiming ? Math.max(0, Math.round(firstToken - this.reqStartTs)) : null;
      const firstTextMs = this.sawVisible && this.firstVisibleTs ? Math.max(0, Math.round(this.firstVisibleTs - this.reqStartTs)) : null;
      let thinkMs = null;
      if (this.sawReasoning && this.firstReasoningTs) {
        const endThink = this.sawVisible && this.firstVisibleTs ? this.firstVisibleTs : this.lastReasoningTs || now;
        thinkMs = Math.max(0, Math.round(endThink - this.firstReasoningTs));
      }
      const decodeMs = this.sawVisible && this.firstVisibleTs ? Math.max(0, Math.round(now - this.firstVisibleTs)) : null;
      return {
        stream: this.isSSE,
        ttftMs,
        firstTextMs,
        thinkMs,
        decodeMs,
        durationMs: Math.max(0, Math.round(now - this.reqStartTs))
      };
    }
  };
}

// ---------- 向上游发请求 ----------
function parseProxy(s) {
  if (!s) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : "http://" + s);
    return { host: u.hostname, port: Number(u.port) || 80 };
  } catch {
    return null;
  }
}
const PROXY = parseProxy(UPSTREAM_PROXY);

function connectTunnel(targetHost, targetPort, cb) {
  // 返回一个已连通目标（或经上游代理 CONNECT）的裸 socket
  if (!PROXY) {
    const sock = net.connect(targetPort, targetHost);
    sock.once("connect", () => cb(null, sock));
    sock.once("error", cb);
    return;
  }
  const req = http.request({ host: PROXY.host, port: PROXY.port, method: "CONNECT", path: `${targetHost}:${targetPort}`, headers: { Host: `${targetHost}:${targetPort}` } });
  req.once("connect", (res, socket, head) => {
    if (res.statusCode !== 200) {
      socket.destroy();
      cb(new Error("上游代理 CONNECT 失败 " + res.statusCode));
      return;
    }
    if (head && head.length) socket.unshift(head);
    cb(null, socket);
  });
  req.once("error", cb);
  req.end();
}

function logRequest(entry) {
  logLine(entry);
}

function proxyRequest(req, res, targetUrl, gwStart, track = true) {
  const reqStart = gwStart || Date.now();
  const isHttps = targetUrl.protocol === "https:";
  const mod = isHttps ? https : http;
  const headers = { ...req.headers };
  delete headers["proxy-connection"];
  delete headers["proxy-authorization"];
  headers.host = targetUrl.host;
  if (!headers["user-agent"]) headers["user-agent"] = "timing-gateway/1.0";
  headers["accept-encoding"] = "identity";
  const options = {
    hostname: targetUrl.hostname,
    port: Number(targetUrl.port) || (isHttps ? 443 : 80),
    path: targetUrl.pathname + targetUrl.search,
    method: req.method,
    headers
  };
  let finished = false;
  const base = {
    ts: reqStart,
    host: targetUrl.hostname,
    path: targetUrl.pathname,
    method: req.method
  };
  const finishLog = (extra) => {
    if (finished) return;
    finished = true;
    // 只记录目标 LLM/豆包等域名的请求元数据，其他网站经代理直接转发但不记录
    if (!track) return;
    logRequest({ ...base, ...extra, endTs: Date.now() });
  };
  const sendUpstream = (extraOpts) => {
    const upReq = mod.request({ ...options, ...extraOpts }, (upRes) => {
      const tracker = createTracker(upRes.headers["content-type"]);
      tracker.reqStartTs = reqStart;
      const outHeaders = { ...upRes.headers };
      delete outHeaders["content-encoding"];
      res.writeHead(upRes.statusCode || 502, outHeaders);
      upRes.on("data", (chunk) => {
        try { tracker.push(chunk); } catch {}
        res.write(chunk);
      });
      upRes.on("end", () => {
        try { res.end(); } catch {}
        const tm = tracker.finish(Date.now());
        finishLog({
          status: upRes.statusCode || 0,
          mode: isHttps && req.socket && req.socket._gwHost ? "mitm" : "reverse",
          model: tracker.model,
          promptTokens: tracker.promptTokens,
          completionTokens: tracker.completionTokens,
          reasoningTokens: tracker.reasoningTokens,
          cachedTokens: tracker.cachedTokens,
          ...tm
        });
      });
      upRes.on("error", (e) => {
        try { res.destroy(); } catch {}
        finishLog({ status: upRes.statusCode || 0, mode: "reverse", error: String(e && e.message || e) });
      });
    });
    upReq.on("error", (e) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "gateway_upstream_error", message: String(e && e.message || e) }));
      } else {
        try { res.destroy(); } catch {}
      }
      finishLog({ status: 0, mode: "reverse", error: String(e && e.message || e) });
    });
    req.on("aborted", () => {
      try { upReq.destroy(); } catch {}
      finishLog({ status: 499, mode: "reverse", error: "client_aborted" });
    });
    req.pipe(upReq);
  };
  if (!PROXY) {
    sendUpstream({});
    return;
  }
  // 经上游 HTTP 代理
  if (!isHttps) {
    sendUpstream({
      hostname: PROXY.host,
      port: PROXY.port,
      path: targetUrl.href,
      headers: { ...headers, host: targetUrl.host }
    });
    return;
  }
  connectTunnel(options.hostname, options.port, (err, tunnel) => {
    if (err) {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "gateway_tunnel_error", message: String(err.message || err) }));
      }
      finishLog({ status: 0, mode: "reverse", error: String(err.message || err) });
      return;
    }
    const tlsSock = tls.connect({ socket: tunnel, servername: options.hostname, ALPNProtocols: ["http/1.1"] });
    tlsSock.once("error", (e) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "gateway_tls_error", message: String(e && e.message || e) }));
      }
      finishLog({ status: 0, mode: "reverse", error: String(e && e.message || e) });
    });
    sendUpstream({ createConnection: () => tlsSock, agent: false });
  });
}

function proxyPathFromUrl(rawUrl) {
  // /https://api.openai.com/v1/chat/completions  ->  https://api.openai.com/v1/chat/completions
  const s = rawUrl.replace(/^\/+/, "");
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    u.hash = "";
    return u;
  } catch {
    return null;
  }
}

function handleHttp(req, res) {
  const gwStart = Date.now();
  if (process.env.GATEWAY_DEBUG) console.error("[gw] http", req.method, req.url, req.socket && req.socket._gwHost || "");
  // 状态页
  if (req.url === "/" || req.url === "/__timing") {
    let caPath = path.join(CA_DIR, "ca.crt");
    if (!fs.existsSync(caPath)) {
      try { ensureCA(); } catch {}
    }
    const info = {
      ok: true,
      name: "agent-usage-monitor timing gateway",
      pid: process.pid,
      port: PORT,
      modes: ["reverse: http://127.0.0.1:" + PORT + "/https://api.example.com/v1/...", "proxy: set HTTP(S)_PROXY to this port; MITM hosts=" + (MITM_ALL ? "all" : MITM_HOSTS.join(","))],
      caCert: fs.existsSync(path.join(CA_DIR, "ca.crt")) ? path.join(CA_DIR, "ca.crt") : null,
      upstreamProxy: PROXY ? `${PROXY.host}:${PROXY.port}` : null,
      logFile: LOG_FILE
    };
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(info, null, 2));
    return;
  }
  let target = proxyPathFromUrl(req.url);
  if (!target && /^https?:\/\//i.test(req.url)) {
    try { target = new URL(req.url); } catch {}
  }
  if (!target && req.socket && req.socket._gwHost) {
    try { target = new URL(`https://${req.socket._gwHost}${req.url}`); } catch {}
  }
  if (!target) {
    res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "unknown_target", hint: "使用 /https://host/path 形式或通过系统代理访问" }));
    return;
  }
  proxyRequest(req, res, target, gwStart, shouldMitm(target.hostname));
}

function shouldMitm(host) {
  if (MITM_ALL) return true;
  const h = String(host || "").toLowerCase();
  return MITM_HOSTS.some((d) => h === d || h.endsWith("." + d));
}

function tunnelConnect(clientSocket, head, host, port) {
  const onSock = (err, upstream) => {
    if (err) {
      try { clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"); } catch {}
      return;
    }
    try { clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n"); } catch {}
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
    upstream.on("error", () => { try { clientSocket.destroy(); } catch {} });
    clientSocket.on("error", () => { try { upstream.destroy(); } catch {} });
  };
  connectTunnel(host, port, onSock);
}

const httpServer = http.createServer(handleHttp);
let MITM_AVAILABLE = true;

httpServer.on("connect", (req, clientSocket, head) => {
  if (process.env.GATEWAY_DEBUG) console.error("[gw] CONNECT", req.url);
  const [host, portStr] = String(req.url || "").split(":");
  const port = Number(portStr) || 443;
  if (!host) {
    try { clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n"); } catch {}
    return;
  }
  const _mitmThis = shouldMitm(host);
  logConnectHost(host, _mitmThis);
  if (!MITM_AVAILABLE || !_mitmThis) {
    tunnelConnect(clientSocket, head, host, port);
    return;
  }
  let certInfo;
  try {
    certInfo = certForHost(host);
  } catch (e) {
    console.error("[gateway] 生成证书失败：" + (e && e.message || e));
    tunnelConnect(clientSocket, head, host, port);
    return;
  }
  try { clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n"); } catch {}
  const secureContext = tls.createSecureContext({ key: certInfo.key, cert: certInfo.cert });
  const tlsSocket = new tls.TLSSocket(clientSocket, {
    isServer: true,
    secureContext,
    ALPNProtocols: ["http/1.1"]
  });
  tlsSocket._gwHost = port === 443 ? host : `${host}:${port}`;
  tlsSocket.on("error", () => { try { tlsSocket.destroy(); } catch {} });
  httpServer.emit("connection", tlsSocket);
  if (head && head.length) tlsSocket.unshift(head);
});

httpServer.on("upgrade", (req, clientSocket, head) => {
  // WebSocket / 长连接升级：不打断，直接透传到上游
  let targetHost = "", targetPort = 443;
  if (req.socket && req.socket._gwHost) {
    const hp = String(req.socket._gwHost).split(":");
    targetHost = hp[0];
    targetPort = Number(hp[1]) || 443;
  } else {
    const hp = String(req.headers.host || "").split(":");
    targetHost = hp[0];
    targetPort = Number(hp[1]) || 80;
  }
  if (!targetHost) { try { clientSocket.destroy(); } catch {} return; }
  const forward = (upstream) => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    raw += "\r\n";
    try { upstream.write(raw); if (head && head.length) upstream.write(head); } catch {}
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
    upstream.on("error", () => { try { clientSocket.destroy(); } catch {} });
    clientSocket.on("error", () => { try { upstream.destroy(); } catch {} });
  };
  if (req.socket && req.socket._gwHost) {
    const up = tls.connect({ host: targetHost, port: targetPort, servername: targetHost, ALPNProtocols: ["http/1.1"] });
    up.once("secureConnect", () => forward(up));
    up.once("error", () => { try { clientSocket.destroy(); } catch {} });
  } else {
    const up = net.connect(targetPort, targetHost, () => forward(up));
    up.once("error", () => { try { clientSocket.destroy(); } catch {} });
  }
});

httpServer.on("clientError", (err, socket) => {
  try { socket.destroy(); } catch {}
});

httpServer.listen(PORT, HOST, () => {
  try { OPENSSL = findOpenssl(); } catch {}
  let caReady = false;
  try { ensureCA(); caReady = true; } catch (e) { console.error("[gateway] 预生成 CA 失败：" + (e && e.message || e)); }
  console.log(`计时网关已启动：http://${HOST}:${PORT}`);
  console.log(` - 反向代理：把 Agent 的 Base URL 设为 http://${HOST}:${PORT}/https://<上游域名>（如 https://api.deepseek.com）`);
  console.log(` - 客户端/系统代理：HTTP(S)_PROXY=http://${HOST}:${PORT}（HTTPS 需信任 CA：${path.join(CA_DIR, "ca.crt")}）`);
  console.log(` - 仅中间人解密：${MITM_ALL ? "全部域名" : MITM_HOSTS.join(", ")}${OPENSSL ? "" : "（未找到 openssl，HTTPS 只能盲转发不计时）"}`);
  console.log(` - 上游代理：${PROXY ? PROXY.host + ":" + PROXY.port : "无（直连）"}`);
  console.log(` - 耗时日志：${LOG_FILE}（仅元数据，不记录提示词/回复内容）`);
});