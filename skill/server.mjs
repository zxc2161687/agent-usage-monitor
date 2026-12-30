// 用量监控 · 技能版本地静态服务（只监听 127.0.0.1）
// 用法：node scripts/server.mjs            → 自动选端口
//       PORT=51873 node scripts/server.mjs → 指定端口
// 实时策略：常驻采集器 collect.mjs --watch（文件监听 + 每秒 stat 变更检测 + 增量缓存），
//          本服务只负责静态托管，并为 /usage-data.json 提供 ETag / 304，页面每秒静默轮询。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 兼容两种布局：脚本在技能根目录（当前安装形态）或 scripts/ 子目录
const WEB = fs.existsSync(path.join(__dirname, 'home.html')) ? __dirname : path.resolve(__dirname, '..', 'web');
const DATA = fs.existsSync(path.join(__dirname, 'generated')) ? path.join(__dirname, 'generated', 'usage-data.json') : path.join(__dirname, '..', 'generated', 'usage-data.json');
const COLLECT = fs.existsSync(path.join(__dirname, 'collect.mjs')) ? path.join(__dirname, 'collect.mjs') : path.join(__dirname, '..', 'collect.mjs');
const POLL_MS = Math.max(200, Number(process.env.USAGE_POLL_MS) || 1000);

// 启动常驻实时采集器（--watch）：内部自带文件监听 + 每秒变更检测 + 增量缓存，未变化时不重写快照
let watcher = null;
let stopping = false;
function startWatcher() {
  if (stopping) return;
  try {
    watcher = spawn(process.execPath, [COLLECT, '--watch'], {
      cwd: path.resolve(__dirname),
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, USAGE_POLL_MS: String(POLL_MS) },
    });
    watcher.on('exit', (code) => {
      watcher = null;
      if (!stopping) setTimeout(startWatcher, 2000);
    });
    watcher.on('error', () => {
      watcher = null;
      if (!stopping) setTimeout(startWatcher, 2000);
    });
  } catch (e) {
    console.error('[实时采集] 启动失败：', e?.message || e);
    setTimeout(startWatcher, 2000);
  }
}
function stopWatcher() {
  stopping = true;
  try { watcher?.kill(); } catch {}
}
process.on('exit', stopWatcher);
process.on('SIGINT', () => { stopWatcher(); process.exit(0); });
process.on('SIGTERM', () => { stopWatcher(); process.exit(0); });
if (!process.env.USAGE_NO_AUTO_COLLECT) startWatcher();

// ── 本地流式计时网关控制（供页面一键开启，无需用户敲命令） ──
const GATEWAY = path.join(__dirname, 'timing-gateway.mjs');
const GATEWAY_PORT = Math.max(1, Number(process.env.GATEWAY_PORT) || 7901);
const GATEWAY_CA = path.join(__dirname, 'generated', 'timing-gateway-ca', 'ca.crt');
let gatewayProc = null;

function gatewayHttpStatus(timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: GATEWAY_PORT, path: '/__timing', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 65536) body += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          resolve({ running: true, pid: j.pid || null, port: GATEWAY_PORT, caCert: j.caCert || (fs.existsSync(GATEWAY_CA) ? GATEWAY_CA : null), caTrustedHint: false });
        } catch {
          resolve({ running: false, port: GATEWAY_PORT });
        }
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch {} resolve({ running: false, port: GATEWAY_PORT }); });
    req.on('error', () => resolve({ running: false, port: GATEWAY_PORT }));
  });
}
async function gatewayStatus() {
  const st = await gatewayHttpStatus();
  st.caExists = fs.existsSync(GATEWAY_CA);
  st.caCert = st.caExists ? GATEWAY_CA : null;
  return st;
}
async function startGateway() {
  const cur = await gatewayStatus();
  if (cur.running) return { ok: true, ...cur };
  if (!fs.existsSync(GATEWAY)) return { ok: false, error: '未找到 timing-gateway.mjs' };
  try {
    gatewayProc = spawn(process.execPath, [GATEWAY, '--port', String(GATEWAY_PORT)], {
      cwd: __dirname,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env },
    });
    gatewayProc.on('exit', () => { gatewayProc = null; });
    gatewayProc.on('error', () => { gatewayProc = null; });
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const st = await gatewayStatus();
    if (st.running) return { ok: true, ...st };
  }
  return { ok: false, error: '网关启动超时，请检查 7901 端口是否被占用' };
}
async function stopGateway() {
  const st = await gatewayStatus();
  if (!st.running) return { ok: true, running: false };
  try {
    if (st.pid) process.kill(st.pid);
    else if (gatewayProc) gatewayProc.kill();
  } catch (e) {
    return { ok: false, running: true, error: String(e?.message || e) };
  }
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const s2 = await gatewayStatus();
    if (!s2.running) {
      let restored = false;
      try { if (systemProxyStatus().pointsToGateway) { restoreSystemProxy(); restored = true; } } catch {}
      return { ok: true, running: false, proxyRestored: restored };
    }
  }
  return { ok: false, running: true, error: '停止超时' };
}
function trustGatewayCA() {
  return new Promise((resolve) => {
    if (!fs.existsSync(GATEWAY_CA)) { resolve({ ok: false, error: 'CA 证书尚未生成，请先启动网关' }); return; }
    if (process.platform !== 'win32') { resolve({ ok: false, error: '仅支持在 Windows 上一键信任；其他系统请手动导入 CA' }); return; }
    try {
      const p = spawn('certutil.exe', ['-user', '-addstore', 'Root', GATEWAY_CA], { stdio: 'ignore', windowsHide: false });
      p.on('exit', (code) => resolve({ ok: code === 0, code, caCert: GATEWAY_CA }));
      p.on('error', (e) => resolve({ ok: false, error: String(e?.message || e) }));
    } catch (e) {
      resolve({ ok: false, error: String(e?.message || e) });
    }
  });
}

// ── Windows 系统代理一键接管 / 恢复（方式 B） ──
const INET_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const PROXY_BACKUP = path.join(__dirname, 'generated', 'proxy-backup.json');
function regQueryValue(name) {
  try {
    const r = spawnSync('reg.exe', ['query', INET_KEY, '/v', name], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    if (r.status !== 0) return null;
    const out = r.stdout || '';
    const m = new RegExp(name + '\\s+REG_\\w+\\s+(.+)', 'i').exec(out);
    return m ? m[1].trim() : null;
  } catch { return null; }
}
function regSet(name, type, value) {
  const args = ['add', INET_KEY, '/v', name, '/t', type, '/d', String(value), '/f'];
  const r = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 4000 });
  if (r.status !== 0) throw new Error('写入注册表失败：' + name);
}
function regDelete(name) {
  try { spawnSync('reg.exe', ['delete', INET_KEY, '/v', name, '/f'], { encoding: 'utf8', windowsHide: true, timeout: 4000 }); } catch {}
}
// 只让需要计时的 LLM/豆包域名走网关，其他网站直连（PAC 分流，不经过网关、不记录）
const PAC_FILE = path.join(__dirname, 'generated', 'proxy.pac');
const TRACK_HOSTS = [
  'api.openai.com','api.anthropic.com','api.deepseek.com','generativelanguage.googleapis.com',
  'dashscope.aliyuncs.com','api.siliconflow.cn','openrouter.ai','doubao.com','byteintlapi.com',
  'volces.com','volcengineapi.com','codebuddy.cn','codebuddy.ai','workbuddy.ai','kimi.moonshot.cn',
  'api.minimax.chat','api.zhipuai.cn','api.stepfun.com','api.lingyiwanwu.com','qianwen.com','aliyuncs.com'
];
function pacScript() {
  return `function FindProxyForURL(url, host) {
  host = String(host || "").toLowerCase();
  var d = ${JSON.stringify(TRACK_HOSTS)};
  for (var i = 0; i < d.length; i++) {
    if (host === d[i] || host.slice(-(d[i].length + 1)) === "." + d[i]) return "PROXY 127.0.0.1:${GATEWAY_PORT}; DIRECT";
  }
  return "DIRECT";
}\n`;
}
function currentServerPort() {
  try { const a = server && server.address(); if (a && a.port) return a.port; } catch {}
  return 51873;
}
function systemProxyStatus() {
  const en = Number(regQueryValue('ProxyEnable') || 0) || 0;
  const serverVal = regQueryValue('ProxyServer') || '';
  const pac = regQueryValue('AutoConfigURL') || '';
  const pacActive = /^(?:file:\/\/\/.*proxy\.pac|http:\/\/127\.0\.0\.1:\d+\/proxy\.pac)$/i.test(pac.trim());
  return {
    enabled: en === 1 || pacActive,
    proxyMode: pacActive ? 'pac' : en === 1 ? 'manual' : 'off',
    proxyServer: pacActive ? pac : serverVal,
    AutoConfigURL: pac,
    pointsToGateway: pacActive || (en === 1 && /^127\.0\.0\.1:7901$/i.test(serverVal.trim())),
    backupExists: fs.existsSync(PROXY_BACKUP)
  };
}
function notifyProxyChanged() {
  try {
    const ps = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class W32 { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, UIntPtr w, string l, uint f, uint t, out UIntPtr r); [DllImport("wininet.dll")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l); }'; [W32]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null; [W32]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null; $r=[UIntPtr]::Zero; [W32]::SendMessageTimeout([IntPtr]0xffff, 0x001A, [UIntPtr]::Zero, 'Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', 2, 2000, [ref]$r) | Out-Null`;
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true });
  } catch {}
}
function enableSystemProxy() {
  const cur = systemProxyStatus();
  if (cur.pointsToGateway && cur.proxyMode === 'manual') return { ok: true, ...cur };
  let origOverride = '';
  if (!fs.existsSync(PROXY_BACKUP)) {
    fs.mkdirSync(path.dirname(PROXY_BACKUP), { recursive: true });
    const backup = {
      savedAt: Date.now(),
      ProxyEnable: Number(regQueryValue('ProxyEnable') || 0) || 0,
      ProxyServer: regQueryValue('ProxyServer') || '',
      ProxyOverride: regQueryValue('ProxyOverride') || '',
      AutoConfigURL: regQueryValue('AutoConfigURL') || ''
    };
    fs.writeFileSync(PROXY_BACKUP, JSON.stringify(backup, null, 2), 'utf8');
    origOverride = backup.ProxyOverride;
  } else {
    try { origOverride = JSON.parse(fs.readFileSync(PROXY_BACKUP, 'utf8')).ProxyOverride || ''; } catch {}
  }
  let override = origOverride;
  for (const item of ['localhost', '127.0.0.1', '<local>']) {
    if (!override.split(';').some((x) => x.trim().toLowerCase() === item)) override += (override ? ';' : '') + item;
  }
  regSet('ProxyEnable', 'REG_DWORD', 1);
  regSet('ProxyServer', 'REG_SZ', `127.0.0.1:${GATEWAY_PORT}`);
  regSet('ProxyOverride', 'REG_SZ', override);
  regDelete('AutoConfigURL');
  notifyProxyChanged();
  return { ok: true, ...systemProxyStatus() };
}
function restoreSystemProxy() {
  let backup = null;
  try { if (fs.existsSync(PROXY_BACKUP)) backup = JSON.parse(fs.readFileSync(PROXY_BACKUP, 'utf8')); } catch {}
  if (!backup) {
    if (systemProxyStatus().pointsToGateway) {
      regSet('ProxyEnable', 'REG_DWORD', 0);
      notifyProxyChanged();
    }
    return { ok: true, ...systemProxyStatus() };
  }
  try {
    regSet('ProxyEnable', 'REG_DWORD', Number(backup.ProxyEnable) ? 1 : 0);
    if (backup.ProxyServer) regSet('ProxyServer', 'REG_SZ', backup.ProxyServer); else regDelete('ProxyServer');
    if (backup.ProxyOverride) regSet('ProxyOverride', 'REG_SZ', backup.ProxyOverride); else regDelete('ProxyOverride');
    if (backup.AutoConfigURL) regSet('AutoConfigURL', 'REG_SZ', backup.AutoConfigURL); else regDelete('AutoConfigURL');
    notifyProxyChanged();
    try { fs.unlinkSync(PROXY_BACKUP); } catch {}
    return { ok: true, ...systemProxyStatus() };
  } catch (e) {
    return { ok: false, error: String(e?.message || e), ...systemProxyStatus() };
  }
}
process.on('exit', () => {
  try {
    const st = systemProxyStatus();
    if (st.pointsToGateway) restoreSystemProxy();
  } catch {}
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/gateway/') || url.pathname.startsWith('/api/proxy/')) {
      const sendJson = (obj, code = 200) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(obj));
      };
      if (url.pathname === '/api/gateway/status') {
        const st = await gatewayStatus();
        sendJson({ ...st, proxy: systemProxyStatus() });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy/enable') {
        const gs = await gatewayStatus();
        if (!gs.running) {
          const sr = await startGateway();
          if (!sr.ok) { sendJson({ ok: false, error: sr.error }, 500); return; }
        }
        try { sendJson(enableSystemProxy()); } catch (e) { sendJson({ ok: false, error: String(e?.message || e) }, 500); }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/proxy/restore') {
        try { sendJson(restoreSystemProxy()); } catch (e) { sendJson({ ok: false, error: String(e?.message || e) }, 500); }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/start') {
        const r = await startGateway();
        sendJson(r, r.ok ? 200 : 500);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/stop') {
        const r = await stopGateway();
        sendJson(r, r.ok ? 200 : 500);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/gateway/trust-ca') {
        let r = await trustGatewayCA();
        if (!r.ok && /尚未生成/.test(r.error || '')) {
          const s = await startGateway();
          if (s.ok) r = await trustGatewayCA();
        }
        sendJson(r, r.ok ? 200 : 500);
        return;
      }
      sendJson({ error: 'not_found' }, 404);
      return;
    }
    if (url.pathname === '/proxy.pac') {
      res.writeHead(200, { 'content-type': 'application/x-ns-proxy-autoconfig; charset=utf-8', 'cache-control': 'no-store' });
      res.end(pacScript());
      return;
    }
    let file;
    if (url.pathname === '/' || url.pathname === '/index.html') file = path.join(WEB, 'home.html');
    else if (url.pathname === '/usage-data.json') file = DATA;
    else {
      const name = path.basename(url.pathname);
      file = path.join(WEB, name);
    }
    if (!file.startsWith(WEB) && file !== DATA) { res.writeHead(403).end(); return; }
    if (!fs.existsSync(file)) {
      res.writeHead(url.pathname === '/usage-data.json' ? 503 : 404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(url.pathname === '/usage-data.json' ? '尚未采集：请先运行 node scripts/collect.mjs' : 'Not Found');
      return;
    }
    const headers = {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
    };
    if (file === DATA) {
      // ETag：快照变化才会变，页面每秒轮询时数据没变直接 304，不重复传输 5 MB JSON
      try {
        const st = fs.statSync(file);
        const etag = 'W/"' + st.size + '-' + Math.round(st.mtimeMs) + '"';
        headers.etag = etag;
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
      } catch {}
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(String(e?.message || e));
  }
});

const preferred = Number(process.env.PORT) || 51873;
let port = preferred;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && port < preferred + 20) {
    port += 1;
    server.listen(port, '127.0.0.1');
  } else {
    console.error('服务启动失败：', err.message);
    process.exit(1);
  }
});
server.on('listening', async () => {
  console.log(`用量监控已就绪：http://127.0.0.1:${port}/ （实时采集：文件监听 + 每 ${POLL_MS} ms 检测 + 增量缓存）`);
  // 开箱即用：本地服务启动时自动拉起计时网关（已运行则复用）
  try {
    const gs = await gatewayStatus();
    if (!gs.running) await startGateway();
  } catch (e) {
    console.error('[计时网关] 自动启动失败：', e?.message || e);
  }
});
server.listen(port, '127.0.0.1');
