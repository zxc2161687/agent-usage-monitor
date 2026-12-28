// 用量监控 · 技能版本地静态服务（只监听 127.0.0.1）
// 用法：node scripts/server.mjs            → 自动选端口
//       PORT=51873 node scripts/server.mjs → 指定端口
// 实时策略：常驻采集器 collect.mjs --watch（文件监听 + 每秒 stat 变更检测 + 增量缓存），
//          本服务只负责静态托管，并为 /usage-data.json 提供 ETag / 304，页面每秒静默轮询。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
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

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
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
server.on('listening', () => {
  console.log(`用量监控已就绪：http://127.0.0.1:${port}/ （实时采集：文件监听 + 每 ${POLL_MS} ms 检测 + 增量缓存）`);
});
server.listen(port, '127.0.0.1');
