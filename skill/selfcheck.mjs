// Agent 用量监控 · 自检脚本
// 用法：node skill/selfcheck.mjs
// 检查项：Node 版本、各来源检测结果、快照是否生成、本地服务是否在线
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, 'generated', 'usage-data.json');
let failed = 0;
const ok = (m) => console.log('  [√] ' + m);
const warn = (m) => console.log('  [!] ' + m);
const bad = (m) => { failed++; console.log('  [×] ' + m); };

console.log('Agent 用量监控 · 自检');
console.log('');

// 1. Node 版本
const major = Number(process.versions.node.split('.')[0]);
if (major >= 22) ok(`Node.js ${process.versions.node}（要求 ≥ 22，内置 node:sqlite 可用）`);
else bad(`Node.js ${process.versions.node} 过低，请升级到 22 或更高：https://nodejs.org/en/download`);

// 2. 快照
if (!fs.existsSync(DATA)) {
  warn('尚未生成用量快照，运行 node skill/collect.mjs 后会生成');
} else {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  } catch (e) {
    bad('usagedata.json 解析失败：' + (e?.message || e));
  }
  if (data) {
    const st = data.stats || {};
    ok(`快照：${st.sessions || 0} 个会话 / ${st.files || 0} 个文件（采集于 ${new Date(data.generatedAt).toLocaleString()}）`);
    const sources = Array.isArray(data.sources) ? data.sources : [];
    const withData = sources.filter((s) => s.status === 'ok');
    const empty = sources.filter((s) => s.status !== 'ok');
    console.log('');
    console.log(`  已适配来源 ${sources.length} 个：有数据 ${withData.length} 个，空 ${empty.length} 个`);
    for (const s of sources) {
      const sessions = Array.isArray(data.sessions) ? data.sessions.filter((x) => x.source === s.id).length : s.sessions || 0;
      const tok = Array.isArray(data.sessions)
        ? data.sessions.filter((x) => x.source === s.id).reduce((a, x) => a + (x.tokens?.total || 0), 0)
        : 0;
      const tag = s.status === 'ok' ? '[√]' : s.status === 'error' ? '[×]' : '[-]';
      console.log(`   ${tag} ${String(s.label).padEnd(18, ' ')} ${String(s.status).padEnd(6)} ${String(sessions).padStart(3)} 会话  ${(tok / 1e6).toFixed(2).padStart(9)} M tok ${s.error ? '  ' + s.error : ''}`);
    }
    if (!withData.length) warn('本机没有检测到任何已适配 Agent 的会话数据：可能尚未使用过这些 Agent，或数据在非默认目录');
  }
}

// 3. 本地服务
function probe(port, timeout = 600) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
let found = 0;
for (let port = 51873; port <= 51893; port++) {
  if (await probe(port)) { found = port; break; }
}
console.log('');
if (found) ok(`本地服务在线：http://127.0.0.1:${found}/`);
else warn('本地服务未运行：执行 node skill/server.mjs 后重试（或双击桌面「用量监控」）');

console.log('');
console.log(failed ? `自检完成：${failed} 项失败` : '自检完成：必需项全部通过');
process.exit(failed ? 1 : 0);