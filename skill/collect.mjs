#!/usr/bin/env node
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// tools/sources/qwen.mjs  (兼容扩展：Qwen Code)
import fs9 from "node:fs";
import path9 from "node:path";
var qwen_exports = {
  meta: {
    id: "qwen",
    label: "Qwen Code",
    short: "QW",
    realTokens: true,
    cache: true,
    model: true,
    cost: false,
    note: "~/.qwen/usage/token-usage-*.jsonl 官方用量 + ~/.qwen/projects 会话日志；按 sessionId 聚合，实测 input/output/cache"
  },
  collect: collectQwenAdapter
};
function collectQwenAdapter(env) {
  const out = { sessions: [], files: 0, bytes: 0 };
  const root = path9.join(env.home, ".qwen");
  const usageDir = path9.join(root, "usage");
  if (!fs9.existsSync(usageDir)) return out;
  const recMeta = /* @__PURE__ */ new Map();
  try {
    const rp = path9.join(root, "usage_record.jsonl");
    if (fs9.existsSync(rp)) {
      out.files++;
      out.bytes += fs9.statSync(rp).size;
      for (const line of fs9.readFileSync(rp, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line);
          if (o.sessionId) recMeta.set(o.sessionId, o);
        } catch {
        }
      }
    }
  } catch {
  }
  const chatFiles = /* @__PURE__ */ new Map();
  try {
    const projects = path9.join(root, "projects");
    for (const p of fs9.readdirSync(projects, { withFileTypes: true })) {
      if (!p.isDirectory()) continue;
      const cdir = path9.join(projects, p.name, "chats");
      let names = [];
      try {
        names = fs9.readdirSync(cdir);
      } catch {
        continue;
      }
      for (const n of names) {
        if (n.endsWith(".jsonl")) chatFiles.set(n.slice(0, -6), path9.join(cdir, n));
      }
    }
  } catch {
  }
  function readChat(sid) {
    const info = { prompts: [], calls: [], tools: /* @__PURE__ */ new Map(), toolResults: 0, images: 0, firstAssistant: "" };
    const fp = chatFiles.get(sid);
    if (!fp || !fs9.existsSync(fp)) return info;
    let lines = [];
    try {
      lines = fs9.readFileSync(fp, "utf8").split("\n");
    } catch {
      return info;
    }
    let round = -1;
    for (const line of lines) {
      if (!line.trim()) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      const parts = o.message && o.message.parts || [];
      if (o.type === "user") {
        if (o.provenance === "system") continue;
        let txt = "";
        for (const p of parts) if (p && typeof p.text === "string") txt += p.text + "\n";
        txt = txt.trim();
        if (txt && !txt.startsWith("<system-reminder>")) {
          info.prompts.push(clean(txt, 70));
          round = info.prompts.length - 1;
        }
        for (const p of parts) {
          if (p && p.functionResponse) {
            info.toolResults++;
            if (info.calls.length && (p.functionResponse.response && p.functionResponse.response.error || p.functionResponse.error)) {
              info.calls[info.calls.length - 1].ok = false;
              const nm = info.calls[info.calls.length - 1].name;
              if (info.tools.has(nm)) info.tools.get(nm).fails++;
            }
          }
        }
      } else if (o.type === "assistant") {
        for (const p of parts) {
          if (!p) continue;
          if (p.functionCall) {
            const name = String(p.functionCall.name || "unknown");
            let argsStr = "";
            try {
              argsStr = JSON.stringify(p.functionCall.args ?? "");
            } catch {
              argsStr = "";
            }
            if (!info.tools.has(name)) info.tools.set(name, { name, count: 0, fails: 0, chars: 0 });
            const t = info.tools.get(name);
            t.count++;
            t.chars += argsStr.length;
            info.calls.push({ name, chars: argsStr.length, ok: true, round: Math.max(0, round) });
          } else if (typeof p.text === "string" && p.text && !info.firstAssistant) {
            info.firstAssistant = clean(p.text, 80);
          }
          if (p.inlineData || p.mimeType) info.images++;
        }
      }
    }
    return info;
  }
  const bySession = /* @__PURE__ */ new Map();
  let names = [];
  try {
    names = fs9.readdirSync(usageDir).filter((n) => /^token-usage-.*\.jsonl$/.test(n)).sort();
  } catch {
  }
  for (const n of names) {
    const fp = path9.join(usageDir, n);
    let raw = "";
    try {
      raw = fs9.readFileSync(fp, "utf8");
    } catch {
      continue;
    }
    out.files++;
    try {
      out.bytes += fs9.statSync(fp).size;
    } catch {
    }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (!o.sessionId) continue;
      let a = bySession.get(o.sessionId);
      if (!a) {
        a = [];
        bySession.set(o.sessionId, a);
      }
      a.push(o);
    }
  }
  for (const [sid, rows] of bySession) {
    rows.sort((a, b) => String(a.timestamp || "").localeCompare(String(b.timestamp || "")));
    const info = readChat(sid);
    const rec = recMeta.get(sid);
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, est: 0 };
    const stepsArr = [];
    const modelCount = /* @__PURE__ */ new Map();
    let first = Infinity, last = 0, peak = 0;
    rows.forEach((r, i) => {
      const inp = Number(r.inputTokens) || 0;
      const cache = Number(r.cachedTokens) || 0;
      const outp = Number(r.outputTokens) || 0;
      const think = Number(r.thoughtsTokens) || 0;
      tokens.input += Math.max(0, inp - cache);
      tokens.output += outp;
      tokens.cacheRead += cache;
      tokens.reasoning += think;
      const ts = Date.parse(r.timestamp);
      if (Number.isFinite(ts)) {
        first = Math.min(first, ts);
        last = Math.max(last, ts);
      }
      const model = r.model || "unknown";
      modelCount.set(model, (modelCount.get(model) || 0) + 1);
      stepsArr.push({ i: i + 1, r: 0, in: inp, out: outp, c: cache, ret: 0, tools: "", m: model, ms: Number(r.apiDurationMs) || 0 });
      peak = Math.max(peak, inp);
    });
    let topModel = "", topN = 0;
    for (const [m, c] of modelCount) if (c > topN) {
      topModel = m;
      topN = c;
    }
    const project = rec && rec.project ? String(rec.project) : "";
    const title = info.prompts[0] || (project ? path9.basename(project) : "") || `Qwen 会话 ${sid.slice(-6)}`;
    out.sessions.push({
      id: `qwen:${sid}`,
      rawId: sid,
      source: "qwen",
      title: String(title).slice(0, 80),
      lastActive: last || rec && Number(rec.timestamp) || 0,
      wallMs: last && first < Infinity ? Math.max(0, last - first) : 0,
      model: topModel,
      tokensReal: true,
      tokens,
      cost: null,
      peakContext: peak,
      rounds: info.prompts.length,
      toolResults: info.toolResults,
      images: info.images,
      subSteps: 0,
      tools: info.tools,
      skills: [],
      prompts: info.prompts,
      stepsArr,
      calls: info.calls,
      project
    });
  }
  return out;
}

// tools/sources/agnes.mjs  (兼容扩展：AgnesCode)
import fs10 from "node:fs";
import path10 from "node:path";
var agnes_exports = {
  meta: {
    id: "agnes",
    label: "AgnesCode",
    short: "AG",
    realTokens: true,
    cache: true,
    model: true,
    cost: false,
    note: "AgnesCode 本地事件库（AppData/Roaming/AgnesCode/agh/data/sessions.db）中的 cost/ledger 官方 token 账本，实测 input/output/cache_read/cache_write"
  },
  collect: collectAgnesAdapter
};
function collectAgnesAdapter(env) {
  const out = { sessions: [], files: 0, bytes: 0 };
  const DB = path10.join(env.appdata || "", "AgnesCode", "agh", "data", "sessions.db");
  if (!fs10.existsSync(DB)) return out;
  out.files = 1;
  out.bytes = fs10.statSync(DB).size;
  const db = new DatabaseSync(DB, { readOnly: true });
  let rows = [];
  try {
    rows = db.prepare(
      `select session_key, seq, ts, type, origin,
        case when type in ('cost/ledger','tool/call','tool/result','user/message') then substr(cast(data as text),1,12000)
             when type = 'assistant/message' then substr(cast(data as text),1,6000)
             when type = 'assistant/output' then substr(cast(data as text),1,600)
             else null end as data
        from events
        where type in ('cost/ledger','user/message','assistant/message','tool/call','tool/result','assistant/output')
        order by session_key, seq`
    ).all();
  } finally {
    db.close();
  }
  const byKey = /* @__PURE__ */ new Map();
  for (const r of rows) {
    let arr = byKey.get(r.session_key);
    if (!arr) {
      arr = [];
      byKey.set(r.session_key, arr);
    }
    arr.push(r);
  }
  for (const [key, evs] of byKey) {
    if (!key || String(key).startsWith("@")) continue;
    const prompts = [], calls = [], stepsArr = [];
    const tools = /* @__PURE__ */ new Map();
    const pending = /* @__PURE__ */ new Map();
    const outMap = /* @__PURE__ */ new Map();
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, est: 0 };
    const modelCount = /* @__PURE__ */ new Map();
    let first = Infinity, last = 0, peak = 0, toolResults = 0, images = 0, firstAssistant = "", firstUser = "", round = -1;
    for (const e of evs) {
      let d = null;
      try {
        d = e.data ? JSON.parse(e.data) : null;
      } catch {
      }
      const ts = Date.parse(e.ts);
      if (Number.isFinite(ts)) {
        first = Math.min(first, ts);
        last = Math.max(last, ts);
      }
      if (e.type === "user/message" && d) {
        if (e.origin !== "principal" && d.kind !== "prompt") continue;
        let txt = "";
        for (const p of d.content || []) {
          if (p && p.type === "text" && typeof p.text === "string") txt += p.text + "\n";
          else if (p && (p.type === "image" || p.mimeType && /^image\//.test(p.mimeType))) images++;
        }
        txt = txt.trim();
        if (txt) {
          prompts.push(clean(txt, 70));
          if (!firstUser) firstUser = clean(txt, 80);
          round = prompts.length - 1;
        }
      } else if (e.type === "assistant/message" && d) {
        for (const p of d.content || []) {
          if (p && p.type === "text" && typeof p.text === "string" && p.text.trim()) {
            if (!firstAssistant) firstAssistant = clean(p.text, 80);
          }
        }
      } else if (e.type === "assistant/output" && d) {
        const eff = d.effectId;
        if (eff && Number.isFinite(ts)) {
          let rec = outMap.get(eff);
          if (!rec) { rec = { firstTs: 0, thinkTs: 0, textTs: 0 }; outMap.set(eff, rec); }
          const ch = d.chars || {};
          if (!rec.firstTs) rec.firstTs = ts;
          if (!rec.thinkTs && Number(ch.thinking) > 0) rec.thinkTs = ts;
          if (!rec.textTs && Number(ch.text) > 0) rec.textTs = ts;
        }
      } else if (e.type === "cost/ledger" && d) {
        const t = d.tokens || {};
        const inp = Number(t.input) || 0, outp = Number(t.output) || 0, cr = Number(t.cacheRead) || 0, cw = Number(t.cacheWrite) || 0, rs = Number(t.reasoning) || 0;
        tokens.input += inp;
        tokens.output += outp;
        tokens.cacheRead += cr;
        tokens.cacheWrite += cw;
        tokens.reasoning += rs;
        const m = d.model || d.response && d.response.model || "unknown";
        modelCount.set(m, (modelCount.get(m) || 0) + 1);
        const timing = d.timing || {};
        const ms = Number(timing.durationMs) || 0;
        const step = { i: stepsArr.length + 1, r: Math.max(0, round), in: inp + cr, out: outp, c: cr, ret: 0, tools: "", m, ms, purpose: d.purpose || "" };
        if (rs > 0) step.rt = rs;
        const ttft = Number(timing.ttftMs) || Number(timing.firstOutputMs) || 0;
        const decode = Number(timing.outputMs) || 0;
        if (ttft > 0) step.ttftMs = Math.round(ttft);
        if (decode > 0) step.decodeMs = Math.round(decode);
        const orec = d.effectId ? outMap.get(d.effectId) : null;
        if (orec && orec.textTs && Number.isFinite(ts) && ms > 0) {
          const stepStart = ts - ms;
          const ft = orec.textTs - stepStart;
          if (ft > 0 && ft <= ms + 1500) step.firstTextMs = Math.round(ft);
          if (orec.thinkTs && orec.textTs > orec.thinkTs) step.thinkMs = Math.round(orec.textTs - orec.thinkTs);
        }
        stepsArr.push(step);
        peak = Math.max(peak, inp + cr);
      } else if (e.type === "tool/call" && d) {
        const name = String(d.name || "unknown");
        let argsStr = "";
        try {
          argsStr = JSON.stringify(d.args ?? "");
        } catch {
        }
        pending.set(d.toolUseId, { name, chars: argsStr.length, ts });
      } else if (e.type === "tool/result" && d) {
        toolResults++;
        const rec = pending.get(d.toolUseId);
        const name = rec ? rec.name : "unknown";
        const ok = !d.isError;
        let ctext = "";
        for (const x of d.content || []) if (x && typeof x.text === "string") ctext += x.text;
        const chars = ctext.length || (rec ? rec.chars : 0);
        const ms = rec && Number.isFinite(rec.ts) && Number.isFinite(ts) ? Math.max(0, ts - rec.ts) : 0;
        calls.push({ name, chars, ok, round: Math.max(0, round), ms });
        if (!tools.has(name)) tools.set(name, { name, count: 0, fails: 0, chars: 0 });
        const tl = tools.get(name);
        tl.count++;
        tl.chars += chars;
        if (!ok) tl.fails++;
        pending.delete(d.toolUseId);
      }
    }
    if (!stepsArr.length) continue;
    let topModel = "", topN = 0;
    for (const [m, c] of modelCount) if (c > topN) {
      topModel = m;
      topN = c;
    }
    const title = String(firstUser || firstAssistant || `Agnes 会话 ${String(key).slice(0, 8)}`).slice(0, 80);
    out.sessions.push({
      id: `agnes:${key}`,
      rawId: String(key),
      source: "agnes",
      title,
      lastActive: last,
      wallMs: last > first && first < Infinity ? last - first : 0,
      model: topModel,
      tokensReal: true,
      tokens,
      cost: null,
      peakContext: peak,
      rounds: prompts.length,
      toolResults,
      images,
      subSteps: 0,
      tools,
      skills: [],
      prompts,
      stepsArr,
      calls
    });
  }
  return out;
}

// tools/sources/doubao-pc.mjs  (兼容扩展：豆包桌面版，复用豆包工作轨迹解析)
var doubao_pc_exports = {
  meta: {
    id: "doubao",
    label: "豆包",
    short: "豆包",
    realTokens: false,
    cache: false,
    model: false,
    cost: false,
    note: "豆包桌面版 Agent 模式本地轨迹（%LOCALAPPDATA%/Doubao/.../agent_mode/workspace/.sessions）；无官方 usage、无时间戳/模型，Token 按字符估算，时间取轨迹文件最后写入时间"
  },
  collect: collectDoubaoPcAdapter
};
function collectDoubaoPcAdapter(env) {
  const local = env.localappdata || path8.join(env.home, "AppData", "Local");
  const ws = path8.join(local, "Doubao", "User Data", "Default", ".doubao", "agent_mode", "workspace");
  if (!fs8.existsSync(ws)) return { sessions: [], files: 0, bytes: 0 };
  const r = doubao_work_exports.collect({ ...env, workspace: ws });
  r.sessions = (r.sessions || []).map((s) => ({ ...s, id: `doubao:${s.rawId}`, source: "doubao" }));
  return r;
}


// tools/collect-usage.mjs
import fs8 from "node:fs";
import path8 from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

// tools/lib/common.mjs
var CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g;
var CJK_TOKENS_PER_CHAR = 0.65;
var OTHER_TOKENS_PER_CHAR = 0.25;
function estimateTokens(str) {
  if (!str) return 0;
  const s = typeof str === "string" ? str : String(str);
  const cjk = (s.match(CJK_RE) || []).length;
  const other = s.length - cjk;
  return Math.round(cjk * CJK_TOKENS_PER_CHAR + other * OTHER_TOKENS_PER_CHAR);
}
var FAIL_RE = /^PowerShell 执行失败|^Error\b|^error\b|<tool_use_error>|exited with code [1-9]\d*|tool call timeout|执行失败[：:]/;
function isFailText(text) {
  return FAIL_RE.test(String(text ?? "").slice(0, 400));
}
function clean(s, max) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return max && t.length > max ? t.slice(0, max) + "\u2026" : t;
}
function stripInjected(text) {
  return String(text ?? "").replace(/<system-reminder[\s\S]*?<\/system-reminder>/g, "").replace(/<host_context>[\s\S]*?<\/host_context>/g, "").trim();
}
function textOf(content) {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c) => typeof c === "string" ? c : c && (c.text ?? c.content ?? "")).filter(Boolean).join("\n");
  }
  if (typeof content === "object") return content.text ?? content.content ?? "";
  return String(content);
}
function finishSession(s) {
  const tools = s.tools instanceof Map ? s.tools : new Map(Object.entries(s.tools || {}));
  s.tools = [...tools.values()].map((t) => ({ name: t.name || t.key, count: t.count || 0, fails: t.fails || 0, chars: t.chars || 0 })).sort((a, b) => b.count - a.count || b.chars - a.chars);
  s.skills = s.skills || [];
  const allCalls = s.calls || [];
  const toolMs = allCalls.reduce((a, c) => a + (c.ms > 0 ? c.ms : 0), 0);
  const modelMs = s.stepsArr.reduce((a, st) => a + (st.ms > 0 && st.out > 0 ? st.ms : 0), 0);
  const wallMs = s.wallMs > 0 ? s.wallMs : 0;
  s.timing = {
    modelMs,
    toolMs,
    wallMs,
    otherMs: wallMs > 0 ? Math.max(0, wallMs - modelMs - toolMs) : 0
  };
  s.toolCalls = allCalls.length;
  s.steps = s.stepsArr.length;
  s.toolFails = allCalls.filter((c) => c.ok === false).length;
  const CALL_CAP = 600;
  s.calls = allCalls.length > CALL_CAP ? allCalls.slice(0, CALL_CAP) : allCalls;
  s.callsTruncated = allCalls.length > CALL_CAP;
  if (s.tokensReal) {
    const t = s.tokens;
    t.total = t.input + t.output + t.cacheRead + t.cacheWrite + t.est;
    s.peakContext = s.stepsArr.reduce((a, st) => Math.max(a, st.in || 0), 0);
    const byModel = /* @__PURE__ */ new Map();
    let genOut = 0, genMs = 0;
    for (const st of s.stepsArr) {
      const name = st.m || s.model || "\u672A\u77E5\u6A21\u578B";
      let rec = byModel.get(name);
      if (!rec) {
        rec = { name, total: 0, input: 0, output: 0, cacheRead: 0, steps: 0, genOut: 0, genMs: 0, avgSpeed: null };
        byModel.set(name, rec);
      }
      rec.total += (st.in || 0) + (st.out || 0);
      rec.input += Math.max(0, (st.in || 0) - (st.c || 0));
      rec.output += st.out || 0;
      rec.cacheRead += st.c || 0;
      rec.steps += 1;
      if (st.ms > 0 && st.out > 0 && st.ms >= 150 && st.out / st.ms <= 1) {
        genOut += st.out;
        genMs += st.ms;
        rec.genOut += st.out;
        rec.genMs += st.ms;
      }
    }
    for (const rec of byModel.values()) {
      rec.avgSpeed = rec.genMs > 0 && rec.genOut > 0 ? rec.genOut / (rec.genMs / 1e3) : null;
    }
    s.models = [...byModel.values()].sort((a, b) => b.total - a.total);
    s.avgSpeed = genMs > 0 && genOut > 0 ? genOut / (genMs / 1e3) : null;
    s.genOut = genOut;
    s.genMs = genMs;
  } else {
    const t = s.tokens || {};
    t.total = (t.call || 0) + (t.result || 0) + (t.text || 0) + (t.user || 0);
    t.out = (t.text || 0) + (t.call || 0);
    s.models = [];
    s.avgSpeed = null;
    s.genOut = 0;
    s.genMs = 0;
  }
  const avgOf = (key) => {
    const vals = s.stepsArr.map((st) => Number(st[key]) || 0).filter((v) => v > 0);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  };
  const thinkSum = s.stepsArr.reduce((a, st) => a + (Number(st.thinkMs) || 0), 0);
  s.timing.ttftMs = avgOf("ttftMs");
  s.timing.firstTextMs = avgOf("firstTextMs");
  s.timing.decodeMs = avgOf("decodeMs");
  s.timing.thinkMs = thinkSum > 0 ? thinkSum : null;
  s.timing.timingSamples = s.stepsArr.filter((st) => (Number(st.ttftMs) || 0) > 0).length;
  return s;
}

// tools/sources/doubao-work.mjs
var doubao_work_exports = {};
__export(doubao_work_exports, {
  collect: () => collect,
  meta: () => meta
});
import fs from "node:fs";
import path from "node:path";
var SKILL_RE = /skills[\\/]+([^\\/"'\s]+)[\\/]+SKILL\.md/i;
var meta = {
  id: "doubao-work",
  label: "\u8C46\u5305\u5DE5\u4F5C",
  short: "\u8C46\u5305",
  realTokens: false,
  cache: false,
  model: false,
  cost: false,
  note: "\u672C\u673A\u8F68\u8FF9\u53EA\u8BB0\u5F55\u6D88\u606F\u4E0E\u5DE5\u5177\u8C03\u7528\uFF0C\u65E0\u65F6\u95F4\u6233\u3001\u6A21\u578B\u3001\u771F\u5B9E token\uFF1BToken \u6309\u5B57\u7B26\u4F30\u7B97\uFF0C\u65F6\u95F4\u53D6\u8F68\u8FF9\u6587\u4EF6\u6700\u540E\u5199\u5165\u65F6\u95F4"
};
function walkTrajectories(dir, out = []) {
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of ents) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTrajectories(p, out);
    else if (ent.name === "trajectory.jsonl") out.push(p);
  }
  return out;
}
function analyzeTrajectory(file) {
  const stat = fs.statSync(file);
  const raw = fs.readFileSync(file, "utf8");
  const lines = raw.split("\n");
  const res = {
    file,
    mtime: stat.mtimeMs,
    size: stat.size,
    lines: 0,
    steps: 0,
    toolCalls: 0,
    toolResults: 0,
    toolFails: 0,
    tokens: { total: 0, out: 0, call: 0, result: 0, text: 0, user: 0 },
    images: 0,
    firstUser: "",
    firstAssistant: "",
    tools: /* @__PURE__ */ new Map(),
    skills: /* @__PURE__ */ new Map(),
    prompts: [],
    stepsArr: [],
    calls: []
  };
  let running = 0;
  let curRound = -1;
  let lastStep = null;
  const pendingCalls = /* @__PURE__ */ new Map();
  for (const line of lines) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    res.lines++;
    const role = o.role;
    if (role === "user") {
      const c = typeof o.content === "string" ? o.content : JSON.stringify(o.content ?? "");
      const tk = estimateTokens(c);
      res.tokens.user += tk;
      running += tk;
      if (!res.firstUser) res.firstUser = clean(c, 80);
      res.prompts.push(clean(c, 70));
      curRound = res.prompts.length - 1;
    } else if (role === "assistant") {
      const text = typeof o.content === "string" ? o.content : "";
      const textTk = estimateTokens(text);
      res.tokens.text += textTk;
      if (!res.firstAssistant && text.trim()) res.firstAssistant = clean(text, 80);
      let argsTk = 0;
      const names = [];
      if (Array.isArray(o.tool_calls)) {
        for (const tc of o.tool_calls) {
          const fn = tc?.function || {};
          const name = fn.name || tc?.name || "unknown";
          const args = fn.arguments !== void 0 ? fn.arguments : tc?.arguments;
          const argsStr = typeof args === "string" ? args : JSON.stringify(args ?? {});
          argsTk += estimateTokens(argsStr);
          names.push(name);
          res.toolCalls++;
          const rec = { name, chars: 0, ok: true, round: curRound };
          res.calls.push(rec);
          if (tc?.id) pendingCalls.set(tc.id, rec);
          if (!res.tools.has(name)) res.tools.set(name, { name, count: 0, fails: 0, chars: 0 });
          res.tools.get(name).count++;
          const m = SKILL_RE.exec(argsStr);
          if (m && !/[*?{}[\]]/.test(m[1])) {
            const sk = m[1];
            if (!res.skills.has(sk)) res.skills.set(sk, { name: sk, count: 0 });
            res.skills.get(sk).count++;
          }
        }
      }
      res.tokens.call += argsTk;
      const outTk = textTk + argsTk;
      res.tokens.out += outTk;
      res.steps++;
      const step = { i: res.steps, r: curRound, in: running, out: outTk, ret: 0, tools: names.join(",") };
      res.stepsArr.push(step);
      lastStep = step;
      running += outTk;
    } else if (role === "tool") {
      const c = typeof o.content === "string" ? o.content : JSON.stringify(o.content ?? "");
      const tk = estimateTokens(c);
      res.tokens.result += tk;
      running += tk;
      res.toolResults++;
      if (Array.isArray(o.image_link_list) && o.image_link_list.length) res.images += o.image_link_list.length;
      if (lastStep) lastStep.ret += c.length;
      const rec = o.tool_call_id ? pendingCalls.get(o.tool_call_id) : null;
      const failed = FAIL_RE.test(c.slice(0, 400));
      if (failed) res.toolFails++;
      if (rec) {
        rec.chars = c.length;
        rec.ok = !failed;
        if (failed && res.tools.has(rec.name)) res.tools.get(rec.name).fails++;
      }
      if (rec && res.tools.has(rec.name)) res.tools.get(rec.name).chars += c.length;
    }
  }
  res.tokens.total = res.tokens.call + res.tokens.result + res.tokens.text + res.tokens.user;
  res.peakContext = res.stepsArr.length ? res.stepsArr[res.stepsArr.length - 1].in : running;
  return res;
}
function collect(env) {
  const sessionsDir = path.join(env.workspace, ".sessions");
  const sessions2 = [];
  let files = 0, bytes = 0;
  if (!fs.existsSync(sessionsDir)) return { sessions: sessions2, files, bytes };
  const dirs = fs.readdirSync(sessionsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const d of dirs) {
    const sid = d.name;
    const trajs = walkTrajectories(path.join(sessionsDir, sid)).sort();
    if (!trajs.length) continue;
    const analyzed = trajs.map(analyzeTrajectory);
    files += analyzed.length;
    bytes += analyzed.reduce((a, b) => a + b.size, 0);
    analyzed.sort((a, b) => b.lines - a.lines);
    const main = analyzed[0];
    const subs = analyzed.slice(1);
    const totals = { total: 0, out: 0, call: 0, result: 0, text: 0, user: 0 };
    for (const a of analyzed) for (const k of Object.keys(totals)) totals[k] += a.tokens[k];
    const title = main.firstUser || main.firstAssistant || `\u672A\u547D\u540D\u4F1A\u8BDD ${sid.slice(-6)}`;
    const lastActive = Math.max(...analyzed.map((a) => a.mtime));
    sessions2.push({
      id: `doubao-work:${sid}`,
      rawId: sid,
      source: "doubao-work",
      title,
      lastActive,
      model: "",
      tokensReal: false,
      tokens: totals,
      mainTokens: main.tokens,
      peakContext: analyzed.reduce((acc, a) => Math.max(acc, a.peakContext || 0), 0),
      steps: main.steps,
      rounds: main.prompts.length,
      toolCalls: main.toolCalls,
      toolResults: main.toolResults,
      toolFails: main.toolFails,
      images: main.images,
      subSteps: subs.reduce((a, b) => a + b.steps, 0),
      tools: [...main.tools.values()].sort((a, b) => b.count - a.count || b.chars - a.chars),
      skills: [...main.skills.values()].sort((a, b) => b.count - a.count),
      prompts: main.prompts,
      stepsArr: main.stepsArr,
      calls: main.calls,
      trajFiles: analyzed.length,
      trajBytes: analyzed.reduce((a, b) => a + b.size, 0)
    });
  }
  return { sessions: sessions2, files, bytes };
}

// tools/sources/workbuddy.mjs
var workbuddy_exports = {};
__export(workbuddy_exports, {
  collect: () => collect2,
  meta: () => meta2
});
import fs2 from "node:fs";
import path2 from "node:path";
import readline from "node:readline";
var meta2 = {
  id: "workbuddy",
  label: "WorkBuddy",
  short: "WB",
  realTokens: true,
  cache: true,
  model: true,
  cost: false,
  note: "\u4E8B\u4EF6\u6D41 JSONL\uFF1Busage \u4E3A\u5B98\u65B9\u8BA1\u91CF\uFF08input/output/cache_read\uFF09\uFF0C\u6309 messageId \u53BB\u91CD"
};
function listFiles(root, out = []) {
  let ents = [];
  try {
    ents = fs2.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    const p = path2.join(root, e.name);
    if (e.isDirectory()) listFiles(p, out);
    else if (e.name.endsWith(".jsonl")) out.push(p);
  }
  return out;
}
async function analyzeFile(file) {
  const r = {
    lines: 0,
    prompts: [],
    stepsArr: [],
    calls: [],
    tools: /* @__PURE__ */ new Map(),
    rounds: 0,
    toolResults: 0,
    title: "",
    firstUser: "",
    firstAssistant: "",
    model: "",
    lastTs: 0,
    firstTs: 0,
    contextTokens: 0,
    sessionId: "",
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, est: 0, reasoning: 0, total: 0 },
    stepByKey: /* @__PURE__ */ new Map(),
    stepKeyByEventId: /* @__PURE__ */ new Map()
  };
  let round = -1;
  const pending = /* @__PURE__ */ new Map();
  const usageSeen = /* @__PURE__ */ new Set();
  const size = fs2.statSync(file).size;
  let lastBoundaryTs = 0;
  const makeStep = (pd, ts) => {
    const model = String(pd && (pd.requestModelName || pd.model) || "");
    let ms = 0;
    if (ts && lastBoundaryTs && ts > lastBoundaryTs && ts - lastBoundaryTs < 18e5) ms = ts - lastBoundaryTs;
    return { i: r.stepsArr.length + 1, r: Math.max(0, round), in: 0, out: 0, c: 0, ret: 0, tools: "", m: model, ms };
  };
  const applyRawModelCalls = (step, pd) => {
    const calls = pd && pd.rawUsage && pd.rawUsage.model_calls;
    if (!step || !Array.isArray(calls) || !calls.length) return;
    const c = calls.find((x) => x && x.result === "success") || calls[calls.length - 1];
    if (!c) return;
    const ttft = Number(c.time_to_first_token_ms) || 0;
    const dur = Number(c.duration_ms) || 0;
    if (ttft > 0) step.ttftMs = Math.round(ttft);
    if (dur > 0) {
      step.ms = Math.round(dur);
      if (ttft > 0) step.decodeMs = Math.max(0, Math.round(dur - ttft));
    }
    if (c.model && !step.m) step.m = String(pd.requestModelName || c.model);
  };
  const applyUsage = (step, u) => {
    if (!step || !u) return;
    const inp = Number(u.input_tokens ?? u.inputTokens ?? 0) || 0;
    const out = Number(u.output_tokens ?? u.outputTokens ?? 0) || 0;
    const cr = Number(u.cache_read_input_tokens ?? u.cacheReadTokens ?? 0) || 0;
    const cw = Number(u.cache_creation_input_tokens ?? u.cacheWriteTokens ?? 0) || 0;
    const reasoning = Number(u.completion_thinking_tokens ?? u.reasoning_tokens ?? 0) || 0;
    step.in = inp + cr + cw;
    step.out = out;
    step.c = cr;
    if (reasoning > 0) step.rt = reasoning;
    r.tokens.input += inp;
    r.tokens.output += out;
    r.tokens.cacheRead += cr;
    r.tokens.cacheWrite += cw;
    r.tokens.reasoning += reasoning;
  };
  const applyProviderReasoning = (step, pd) => {
    if (!step || !pd || !pd.usage) return;
    const arr = Array.isArray(pd.usage.outputTokensDetails) ? pd.usage.outputTokensDetails : [];
    let rr = 0;
    for (const x of arr) rr += Number(x && x.reasoning_tokens) || 0;
    if (rr > 0) step.rt = rr;
  };
  const rl = readline.createInterface({ input: fs2.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line || line[0] !== "{") continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    r.lines++;
    const ts = Number(o.timestamp) || 0;
    if (ts > r.lastTs) r.lastTs = ts;
    if (ts && (!r.firstTs || ts < r.firstTs)) r.firstTs = ts;
    if (o.sessionId && !r.sessionId) r.sessionId = o.sessionId;
    const type = o.type;
    if (type === "ai-title") {
      if (o.aiTitle) r.title = String(o.aiTitle);
    } else if (type === "context-usage") {
      if (Number(o.contextTokens) > r.contextTokens) r.contextTokens = Number(o.contextTokens);
    } else if (type === "message") {
      const pd = o.providerData || {};
      if (pd.model && !r.model) r.model = String(pd.requestModelName || pd.model);
      if (o.role === "user") {
        lastBoundaryTs = ts || lastBoundaryTs;
        const raw = textOf(o.content);
        const text = stripInjected(raw).replace(/<\/?user_query>/g, "").trim();
        if (text && !text.startsWith("<")) {
          r.prompts.push(clean(text, 70));
          round = r.prompts.length - 1;
          if (!r.firstUser) r.firstUser = clean(text, 80);
        }
      } else if (o.role === "assistant") {
        const mid = pd.messageId || o.id || `m${r.stepsArr.length + 1}`;
        if (!r.stepKeyByEventId.has(mid)) {
          const st = makeStep(pd, ts);
          r.stepsArr.push(st);
          r.stepKeyByEventId.set(mid, st);
          const text = textOf(o.content);
          if (text && !r.firstAssistant) r.firstAssistant = clean(text, 80);
        }
        const step = r.stepKeyByEventId.get(mid);
        applyRawModelCalls(step, pd);
        applyProviderReasoning(step, pd);
        if (o.message?.usage && !usageSeen.has(mid)) {
          usageSeen.add(mid);
          applyUsage(step, o.message.usage);
        }
      }
    } else if (type === "reasoning") {
      const pd = o.providerData || {};
      if (pd.model && !r.model) r.model = String(pd.requestModelName || pd.model);
      const mid = pd.messageId;
      if (mid && o.message?.usage && !usageSeen.has(mid)) {
        usageSeen.add(mid);
        let step = r.stepKeyByEventId.get(mid);
        if (!step) {
          step = makeStep(pd, ts);
          r.stepsArr.push(step);
          r.stepKeyByEventId.set(mid, step);
        }
        applyRawModelCalls(step, pd);
        applyProviderReasoning(step, pd);
        applyUsage(step, o.message.usage);
      }
    } else if (type === "function_call") {
      const pd = o.providerData || {};
      if (pd.model && !r.model) r.model = String(pd.requestModelName || pd.model);
      const mid = pd.messageId;
      let step = mid ? r.stepKeyByEventId.get(mid) : null;
      if (mid && !step) {
        step = makeStep(pd, ts);
        r.stepsArr.push(step);
        r.stepKeyByEventId.set(mid, step);
      }
      applyRawModelCalls(step, pd);
        applyProviderReasoning(step, pd);
      if (mid && o.message?.usage && !usageSeen.has(mid)) {
        usageSeen.add(mid);
        applyUsage(step, o.message.usage);
      }
      const name = o.name || o.function?.name || "unknown";
      const args = typeof o.arguments === "string" ? o.arguments : JSON.stringify(o.arguments ?? {});
      const call = { name, chars: 0, ok: true, round: Math.max(0, round), ms: 0 };
      r.calls.push(call);
      if (o.callId) pending.set(o.callId, { call, step, ts });
      if (step) step.tools = step.tools ? `${step.tools},${name}` : name;
      if (!r.tools.has(name)) r.tools.set(name, { name, count: 0, fails: 0, chars: 0 });
      r.tools.get(name).count++;
      void args;
    } else if (type === "function_call_result") {
      lastBoundaryTs = ts || lastBoundaryTs;
      r.toolResults++;
      const text = textOf(o.output);
      const chars = text.length;
      const rec = o.callId ? pending.get(o.callId) : null;
      const statusBad = o.status && o.status !== "completed" && o.status !== "success";
      const failed = statusBad || isFailText(text);
      if (rec) {
        if (rec.ts && ts > rec.ts && ts - rec.ts < 18e5) rec.call.ms = ts - rec.ts;
        rec.call.chars = chars;
        rec.call.ok = !failed;
        if (rec.step) rec.step.ret += chars;
        const t = r.tools.get(rec.call.name);
        if (t) {
          t.chars += chars;
          if (failed) t.fails++;
        }
      }
    }
  }
  r.size = size;
  return r;
}
async function collect2(env) {
  const roots = [
    path2.join(env.home, ".workbuddy", "projects"),
    path2.join(env.home, ".workbuddy-ai", "projects"),
    path2.join(env.home, ".codebuddy", "projects")
  ];
  const mains = [];
  const subsByParent = /* @__PURE__ */ new Map();
  for (const root of roots) {
    for (const f of listFiles(root)) {
      const norm = f.split(path2.sep).join("/");
      if (/\/subagents\//.test(norm)) {
        const parent = norm.split("/subagents/")[0].split("/").slice(-1)[0];
        if (!subsByParent.has(parent)) subsByParent.set(parent, []);
        subsByParent.get(parent).push(f);
      } else {
        mains.push(f);
      }
    }
  }
  const sessions2 = [];
  let files = 0, bytes = 0;
  for (const file of mains) {
    const rawId = path2.basename(file, ".jsonl");
    let r;
    try {
      r = await analyzeFile(file);
    } catch {
      continue;
    }
    files++;
    bytes += r.size;
    const subFiles = subsByParent.get(rawId) || [];
    let subSteps = 0, subBytes = 0;
    const tokens = { input: r.tokens.input, output: r.tokens.output, cacheRead: r.tokens.cacheRead, cacheWrite: r.tokens.cacheWrite, reasoning: r.tokens.reasoning, est: 0 };
    for (const sf of subFiles) {
      try {
        const sr = await analyzeFile(sf);
        files++;
        subBytes += sr.size;
        subSteps += sr.stepsArr.length;
        for (const k of ["input", "output", "cacheRead", "cacheWrite"]) tokens[k] += sr.tokens[k];
      } catch {
      }
    }
    bytes += subBytes;
    const mtime = fs2.statSync(file).mtimeMs;
    const title = r.title || r.firstUser || r.firstAssistant || `\u672A\u547D\u540D\u4F1A\u8BDD ${rawId.slice(0, 8)}`;
    sessions2.push({
      id: `workbuddy:${rawId}`,
      rawId,
      source: "workbuddy",
      title,
      lastActive: r.lastTs || mtime,
      wallMs: r.firstTs && r.lastTs > r.firstTs ? r.lastTs - r.firstTs : 0,
      model: r.model,
      tokensReal: true,
      tokens: { ...tokens, total: 0 },
      cost: null,
      peakContext: r.contextTokens || r.stepsArr.reduce((a, s) => Math.max(a, s.in || 0), 0),
      rounds: r.prompts.length,
      toolResults: r.toolResults,
      images: 0,
      subSteps,
      tools: r.tools,
      skills: [],
      prompts: r.prompts,
      stepsArr: r.stepsArr,
      calls: r.calls,
      est: estimateTokens
    });
  }
  void estimateTokens;
  return { sessions: sessions2, files, bytes };
}

// tools/sources/qwenwork.mjs
var qwenwork_exports = {};
__export(qwenwork_exports, {
  collect: () => collect3,
  meta: () => meta3
});
import fs3 from "node:fs";
import path3 from "node:path";
import { DatabaseSync } from "node:sqlite";
var meta3 = {
  id: "qwenwork",
  label: "\u5343\u95EE\u529E\u516C",
  short: "\u5343\u95EE",
  realTokens: true,
  cache: true,
  model: true,
  cost: true,
  note: "SQLite \u4F1A\u8BDD\u5E93\uFF1Btokens / \u7F13\u5B58\u8BFB\u5199 / \u6A21\u578B / \u8D39\u7528\u5747\u4E3A\u5B98\u65B9\u8BB0\u5F55"
};
function shortTool(name) {
  return String(name || "unknown").replace(/^mcp__qwapp\.com\.qwenwork\.qwoffice__/, "qwoffice.").replace(/^qw-builtin_mcp__[a-z_]+__/, "").replace(/^qw-builtin_qwenwork_/, "").replace(/^qw-builtin_/, "");
}
function collect3(env) {
  const DB = path3.join(env.home, ".qwenworkcn", ".harness", "flash-cli", "qwenwork", "qwenwork.db");
  const sessions2 = [];
  let files = 0, bytes = 0;
  if (!fs3.existsSync(DB)) return { sessions: sessions2, files, bytes };
  files = 1;
  bytes = fs3.statSync(DB).size;
  const db = new DatabaseSync(DB, { readOnly: true });
  const sessRows = db.prepare(
    "select id,title,model,tokens_input,tokens_output,tokens_reasoning,tokens_cache_read,tokens_cache_write,cost,time_created,time_updated,parent_id from session order by time_updated desc"
  ).all();
  const msgStmt = db.prepare("select id,time_created,data from message where session_id = ? order by time_created, id");
  const partStmt = db.prepare("select message_id,data from part where session_id = ? order by message_id, time_created, id");
  for (const s of sessRows) {
    const rawId = String(s.id);
    const msgs = msgStmt.all(rawId);
    const partsRows = partStmt.all(rawId);
    const partsByMsg = /* @__PURE__ */ new Map();
    for (const p of partsRows) {
      let d;
      try {
        d = JSON.parse(p.data);
      } catch {
        continue;
      }
      if (!partsByMsg.has(p.message_id)) partsByMsg.set(p.message_id, []);
      partsByMsg.get(p.message_id).push(d);
    }
    const prompts = [];
    const stepsArr = [];
    const calls = [];
    const tools = /* @__PURE__ */ new Map();
    const pending = /* @__PURE__ */ new Map();
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, est: 0 };
    let round = -1;
    let model = "";
    let toolResults = 0;
    let firstUser = "";
    let firstAssistant = "";
    try {
      model = JSON.parse(s.model || "{}").id || "";
    } catch {
      model = "";
    }
    for (const m of msgs) {
      let d;
      try {
        d = JSON.parse(m.data);
      } catch {
        continue;
      }
      const parts = partsByMsg.get(m.id) || [];
      if (d.role === "user") {
        let txt = "";
        for (const p of parts) {
          if (p.type === "text") txt += textOf(p.text ?? p.content) + "\n";
        }
        txt = stripInjected(txt).trim();
        if (txt) {
          prompts.push(clean(txt, 70));
          round = prompts.length - 1;
          if (!firstUser) firstUser = clean(txt, 80);
        }
        continue;
      }
      if (d.role !== "assistant") continue;
      if (!model && d.modelID) model = d.modelID;
      const tCreate = Number(d.time?.created) || 0;
      const tCompleted = Number(d.time?.completed) || 0;
      const stepMs = tCreate && tCompleted && tCompleted > tCreate && tCompleted - tCreate < 18e5 ? tCompleted - tCreate : 0;
      const step = { i: stepsArr.length + 1, r: Math.max(0, round), in: 0, out: 0, c: 0, ret: 0, tools: "", m: String(d.modelID || model || ""), ms: stepMs };
      const names = [];
      let finish = null;
      for (const p of parts) {
        if (p.type === "text") {
          const t = textOf(p.text);
          if (t && !firstAssistant) firstAssistant = clean(t, 80);
        } else if (p.type === "tool") {
          const name = shortTool(p.tool);
          const st = p.state || {};
          const outStr = typeof st.output === "string" ? st.output : JSON.stringify(st.output ?? "");
          const tStart = Number(st.time?.start) || 0;
          const tEnd = Number(st.time?.end) || 0;
          const callMs = tStart && tEnd && tEnd > tStart && tEnd - tStart < 18e5 ? tEnd - tStart : 0;
          const call = { name, chars: outStr.length, ok: true, round: step.r, ms: callMs };
          const failed = st.status === "error" || st.status === "failed" || isFailText(outStr);
          call.ok = !failed;
          calls.push(call);
          if (p.callID) pending.set(p.callID, call);
          names.push(name);
          if (!tools.has(name)) tools.set(name, { name, count: 0, fails: 0, chars: 0 });
          const t = tools.get(name);
          t.count++;
          t.chars += outStr.length;
          step.ret += outStr.length;
          toolResults++;
        } else if (p.type === "step-finish" && p.tokens) {
          finish = p.tokens;
        }
      }
      const tk = finish || d.tokens || null;
      if (tk) {
        const inp = Number(tk.input) || 0;
        const out = Number(tk.output) || 0;
        const reason = Number(tk.reasoning) || 0;
        const cr = Number(tk.cache?.read) || 0;
        const cw = Number(tk.cache?.write) || 0;
        step.in = inp + cr + cw;
        step.out = out;
        step.c = cr;
        tokens.input += inp;
        tokens.output += out;
        tokens.reasoning += reason;
        tokens.cacheRead += cr;
        tokens.cacheWrite += cw;
      }
      if (names.length) step.tools = names.join(",");
      stepsArr.push(step);
    }
    let title = String(s.title || "");
    if (!title || /^New session - /.test(title)) title = firstUser || firstAssistant || `\u672A\u547D\u540D\u4F1A\u8BDD ${rawId.slice(-6)}`;
    sessions2.push({
      id: `qwenwork:${rawId}`,
      rawId,
      source: "qwenwork",
      title,
      lastActive: Math.max(Number(s.time_updated) || 0, Number(s.time_created) || 0),
      wallMs: Math.max(0, (Number(s.time_updated) || 0) - (Number(s.time_created) || 0)),
      model,
      tokensReal: true,
      tokens: { ...tokens, total: 0 },
      cost: typeof s.cost === "number" ? s.cost : null,
      peakContext: stepsArr.reduce((a, st) => Math.max(a, st.in || 0), 0),
      rounds: prompts.length,
      toolResults,
      images: 0,
      subSteps: 0,
      tools,
      skills: [],
      prompts,
      stepsArr,
      calls
    });
  }
  db.close();
  return { sessions: sessions2, files, bytes };
}

// tools/sources/deepseek.mjs
var deepseek_exports = {};
__export(deepseek_exports, {
  collect: () => collect4,
  meta: () => meta4
});
import fs4 from "node:fs";
import path4 from "node:path";

// tools/node_modules/fzstd/esm/index.mjs
var ab = ArrayBuffer;
var u8 = Uint8Array;
var u16 = Uint16Array;
var i16 = Int16Array;
var i32 = Int32Array;
var slc = function(v, s, e) {
  if (u8.prototype.slice)
    return u8.prototype.slice.call(v, s, e);
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  var n = new u8(e - s);
  n.set(v.subarray(s, e));
  return n;
};
var fill = function(v, n, s, e) {
  if (u8.prototype.fill)
    return u8.prototype.fill.call(v, n, s, e);
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  for (; s < e; ++s)
    v[s] = n;
  return v;
};
var cpw = function(v, t, s, e) {
  if (u8.prototype.copyWithin)
    return u8.prototype.copyWithin.call(v, t, s, e);
  if (s == null || s < 0)
    s = 0;
  if (e == null || e > v.length)
    e = v.length;
  while (s < e) {
    v[t++] = v[s++];
  }
};
var ec = [
  "invalid zstd data",
  "window size too large (>2046MB)",
  "invalid block type",
  "FSE accuracy too high",
  "match distance too far back",
  "unexpected EOF"
];
var err = function(ind, msg, nt) {
  var e = new Error(msg || ec[ind]);
  e.code = ind;
  if (Error.captureStackTrace)
    Error.captureStackTrace(e, err);
  if (!nt)
    throw e;
  return e;
};
var rb = function(d, b, n) {
  var i = 0, o = 0;
  for (; i < n; ++i)
    o |= d[b++] << (i << 3);
  return o;
};
var b4 = function(d, b) {
  return (d[b] | d[b + 1] << 8 | d[b + 2] << 16 | d[b + 3] << 24) >>> 0;
};
var rzfh = function(dat, w) {
  var n3 = dat[0] | dat[1] << 8 | dat[2] << 16;
  if (n3 == 3126568 && dat[3] == 253) {
    var flg = dat[4];
    var ss = flg >> 5 & 1, cc = flg >> 2 & 1, df = flg & 3, fcf = flg >> 6;
    if (flg & 8)
      err(0);
    var bt = 6 - ss;
    var db = df == 3 ? 4 : df;
    var di = rb(dat, bt, db);
    bt += db;
    var fsb = fcf ? 1 << fcf : ss;
    var fss = rb(dat, bt, fsb) + (fcf == 1 && 256);
    var ws = fss;
    if (!ss) {
      var wb = 1 << 10 + (dat[5] >> 3);
      ws = wb + (wb >> 3) * (dat[5] & 7);
    }
    if (ws > 2145386496)
      err(1);
    var buf = new u8((w == 1 ? fss || ws : w ? 0 : ws) + 12);
    buf[0] = 1, buf[4] = 4, buf[8] = 8;
    return {
      b: bt + fsb,
      y: 0,
      l: 0,
      d: di,
      w: w && w != 1 ? w : buf.subarray(12),
      e: ws,
      o: new i32(buf.buffer, 0, 3),
      u: fss,
      c: cc,
      m: Math.min(131072, ws)
    };
  } else if ((n3 >> 4 | dat[3] << 20) == 25481893) {
    return b4(dat, 4) + 8;
  }
  err(0);
};
var msb = function(val) {
  var bits = 0;
  for (; 1 << bits <= val; ++bits)
    ;
  return bits - 1;
};
var rfse = function(dat, bt, mal) {
  var tpos = (bt << 3) + 4;
  var al = (dat[bt] & 15) + 5;
  if (al > mal)
    err(3);
  var sz = 1 << al;
  var probs = sz, sym = -1, re = -1, i = -1, ht = sz;
  var buf = new ab(512 + (sz << 2));
  var freq = new i16(buf, 0, 256);
  var dstate = new u16(buf, 0, 256);
  var nstate = new u16(buf, 512, sz);
  var bb1 = 512 + (sz << 1);
  var syms = new u8(buf, bb1, sz);
  var nbits = new u8(buf, bb1 + sz);
  while (sym < 255 && probs > 0) {
    var bits = msb(probs + 1);
    var cbt = tpos >> 3;
    var msk = (1 << bits + 1) - 1;
    var val = (dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (tpos & 7) & msk;
    var msk1fb = (1 << bits) - 1;
    var msv = msk - probs - 1;
    var sval = val & msk1fb;
    if (sval < msv)
      tpos += bits, val = sval;
    else {
      tpos += bits + 1;
      if (val > msk1fb)
        val -= msv;
    }
    freq[++sym] = --val;
    if (val == -1) {
      probs += val;
      syms[--ht] = sym;
    } else
      probs -= val;
    if (!val) {
      do {
        var rbt = tpos >> 3;
        re = (dat[rbt] | dat[rbt + 1] << 8) >> (tpos & 7) & 3;
        tpos += 2;
        sym += re;
      } while (re == 3);
    }
  }
  if (sym > 255 || probs)
    err(0);
  var sympos = 0;
  var sstep = (sz >> 1) + (sz >> 3) + 3;
  var smask = sz - 1;
  for (var s = 0; s <= sym; ++s) {
    var sf = freq[s];
    if (sf < 1) {
      dstate[s] = -sf;
      continue;
    }
    for (i = 0; i < sf; ++i) {
      syms[sympos] = s;
      do {
        sympos = sympos + sstep & smask;
      } while (sympos >= ht);
    }
  }
  if (sympos)
    err(0);
  for (i = 0; i < sz; ++i) {
    var ns = dstate[syms[i]]++;
    var nb = nbits[i] = al - msb(ns);
    nstate[i] = (ns << nb) - sz;
  }
  return [tpos + 7 >> 3, {
    b: al,
    s: syms,
    n: nbits,
    t: nstate
  }];
};
var rhu = function(dat, bt) {
  var i = 0, wc = -1;
  var buf = new u8(292), hb = dat[bt];
  var hw = buf.subarray(0, 256);
  var rc = buf.subarray(256, 268);
  var ri = new u16(buf.buffer, 268);
  if (hb < 128) {
    var _a = rfse(dat, bt + 1, 6), ebt = _a[0], fdt = _a[1];
    bt += hb;
    var epos = ebt << 3;
    var lb = dat[bt];
    if (!lb)
      err(0);
    var st1 = 0, st2 = 0, btr1 = fdt.b, btr2 = btr1;
    var fpos = (++bt << 3) - 8 + msb(lb);
    for (; ; ) {
      fpos -= btr1;
      if (fpos < epos)
        break;
      var cbt = fpos >> 3;
      st1 += (dat[cbt] | dat[cbt + 1] << 8) >> (fpos & 7) & (1 << btr1) - 1;
      hw[++wc] = fdt.s[st1];
      fpos -= btr2;
      if (fpos < epos)
        break;
      cbt = fpos >> 3;
      st2 += (dat[cbt] | dat[cbt + 1] << 8) >> (fpos & 7) & (1 << btr2) - 1;
      hw[++wc] = fdt.s[st2];
      btr1 = fdt.n[st1];
      st1 = fdt.t[st1];
      btr2 = fdt.n[st2];
      st2 = fdt.t[st2];
    }
    if (++wc > 255)
      err(0);
  } else {
    wc = hb - 127;
    for (; i < wc; i += 2) {
      var byte = dat[++bt];
      hw[i] = byte >> 4;
      hw[i + 1] = byte & 15;
    }
    ++bt;
  }
  var wes = 0;
  for (i = 0; i < wc; ++i) {
    var wt = hw[i];
    if (wt > 11)
      err(0);
    wes += wt && 1 << wt - 1;
  }
  var mb = msb(wes) + 1;
  var ts = 1 << mb;
  var rem = ts - wes;
  if (rem & rem - 1)
    err(0);
  hw[wc++] = msb(rem) + 1;
  for (i = 0; i < wc; ++i) {
    var wt = hw[i];
    ++rc[hw[i] = wt && mb + 1 - wt];
  }
  var hbuf = new u8(ts << 1);
  var syms = hbuf.subarray(0, ts), nb = hbuf.subarray(ts);
  ri[mb] = 0;
  for (i = mb; i > 0; --i) {
    var pv = ri[i];
    fill(nb, i, pv, ri[i - 1] = pv + rc[i] * (1 << mb - i));
  }
  if (ri[0] != ts)
    err(0);
  for (i = 0; i < wc; ++i) {
    var bits = hw[i];
    if (bits) {
      var code = ri[bits];
      fill(syms, i, code, ri[bits] = code + (1 << mb - bits));
    }
  }
  return [bt, {
    n: nb,
    b: mb,
    s: syms
  }];
};
var dllt = rfse(/* @__PURE__ */ new u8([
  81,
  16,
  99,
  140,
  49,
  198,
  24,
  99,
  12,
  33,
  196,
  24,
  99,
  102,
  102,
  134,
  70,
  146,
  4
]), 0, 6)[1];
var dmlt = rfse(/* @__PURE__ */ new u8([
  33,
  20,
  196,
  24,
  99,
  140,
  33,
  132,
  16,
  66,
  8,
  33,
  132,
  16,
  66,
  8,
  33,
  68,
  68,
  68,
  68,
  68,
  68,
  68,
  68,
  36,
  9
]), 0, 6)[1];
var doct = rfse(/* @__PURE__ */ new u8([
  32,
  132,
  16,
  66,
  102,
  70,
  68,
  68,
  68,
  68,
  36,
  73,
  2
]), 0, 5)[1];
var b2bl = function(b, s) {
  var len = b.length, bl = new i32(len);
  for (var i = 0; i < len; ++i) {
    bl[i] = s;
    s += 1 << b[i];
  }
  return bl;
};
var llb = /* @__PURE__ */ new u8((/* @__PURE__ */ new i32([
  0,
  0,
  0,
  0,
  16843009,
  50528770,
  134678020,
  202050057,
  269422093
])).buffer, 0, 36);
var llbl = /* @__PURE__ */ b2bl(llb, 0);
var mlb = /* @__PURE__ */ new u8((/* @__PURE__ */ new i32([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  16843009,
  50528770,
  117769220,
  185207048,
  252579084,
  16
])).buffer, 0, 53);
var mlbl = /* @__PURE__ */ b2bl(mlb, 3);
var dhu = function(dat, out, hu) {
  var len = dat.length, ss = out.length, lb = dat[len - 1], msk = (1 << hu.b) - 1, eb = -hu.b;
  if (!lb)
    err(0);
  var st = 0, btr = hu.b, pos = (len << 3) - 8 + msb(lb) - btr, i = -1;
  for (; pos > eb && i < ss; ) {
    var cbt = pos >> 3;
    var val = (dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (pos & 7);
    st = (st << btr | val) & msk;
    out[++i] = hu.s[st];
    pos -= btr = hu.n[st];
  }
  if (pos != eb || i + 1 != ss)
    err(0);
};
var dhu4 = function(dat, out, hu) {
  var bt = 6;
  var ss = out.length, sz1 = ss + 3 >> 2, sz2 = sz1 << 1, sz3 = sz1 + sz2;
  dhu(dat.subarray(bt, bt += dat[0] | dat[1] << 8), out.subarray(0, sz1), hu);
  dhu(dat.subarray(bt, bt += dat[2] | dat[3] << 8), out.subarray(sz1, sz2), hu);
  dhu(dat.subarray(bt, bt += dat[4] | dat[5] << 8), out.subarray(sz2, sz3), hu);
  dhu(dat.subarray(bt), out.subarray(sz3), hu);
};
var rzb = function(dat, st, out) {
  var _a;
  var bt = st.b;
  var b0 = dat[bt], btype = b0 >> 1 & 3;
  st.l = b0 & 1;
  var sz = b0 >> 3 | dat[bt + 1] << 5 | dat[bt + 2] << 13;
  var ebt = (bt += 3) + sz;
  if (btype == 1) {
    if (bt >= dat.length)
      return;
    st.b = bt + 1;
    if (out) {
      fill(out, dat[bt], st.y, st.y += sz);
      return out;
    }
    return fill(new u8(sz), dat[bt]);
  }
  if (ebt > dat.length)
    return;
  if (btype == 0) {
    st.b = ebt;
    if (out) {
      out.set(dat.subarray(bt, ebt), st.y);
      st.y += sz;
      return out;
    }
    return slc(dat, bt, ebt);
  }
  if (btype == 2) {
    var b3 = dat[bt], lbt = b3 & 3, sf = b3 >> 2 & 3;
    var lss = b3 >> 4, lcs = 0, s4 = 0;
    if (lbt < 2) {
      if (sf & 1)
        lss |= dat[++bt] << 4 | (sf & 2 && dat[++bt] << 12);
      else
        lss = b3 >> 3;
    } else {
      s4 = sf;
      if (sf < 2)
        lss |= (dat[++bt] & 63) << 4, lcs = dat[bt] >> 6 | dat[++bt] << 2;
      else if (sf == 2)
        lss |= dat[++bt] << 4 | (dat[++bt] & 3) << 12, lcs = dat[bt] >> 2 | dat[++bt] << 6;
      else
        lss |= dat[++bt] << 4 | (dat[++bt] & 63) << 12, lcs = dat[bt] >> 6 | dat[++bt] << 2 | dat[++bt] << 10;
    }
    ++bt;
    var buf = out ? out.subarray(st.y, st.y + st.m) : new u8(st.m);
    var spl = buf.length - lss;
    if (lbt == 0)
      buf.set(dat.subarray(bt, bt += lss), spl);
    else if (lbt == 1)
      fill(buf, dat[bt++], spl);
    else {
      var hu = st.h;
      if (lbt == 2) {
        var hud = rhu(dat, bt);
        lcs += bt - (bt = hud[0]);
        st.h = hu = hud[1];
      } else if (!hu)
        err(0);
      (s4 ? dhu4 : dhu)(dat.subarray(bt, bt += lcs), buf.subarray(spl), hu);
    }
    var ns = dat[bt++];
    if (ns) {
      if (ns == 255)
        ns = (dat[bt++] | dat[bt++] << 8) + 32512;
      else if (ns > 127)
        ns = ns - 128 << 8 | dat[bt++];
      var scm = dat[bt++];
      if (scm & 3)
        err(0);
      var dts = [dmlt, doct, dllt];
      for (var i = 2; i > -1; --i) {
        var md = scm >> (i << 1) + 2 & 3;
        if (md == 1) {
          var rbuf = new u8([0, 0, dat[bt++]]);
          dts[i] = {
            s: rbuf.subarray(2, 3),
            n: rbuf.subarray(0, 1),
            t: new u16(rbuf.buffer, 0, 1),
            b: 0
          };
        } else if (md == 2) {
          _a = rfse(dat, bt, 9 - (i & 1)), bt = _a[0], dts[i] = _a[1];
        } else if (md == 3) {
          if (!st.t)
            err(0);
          dts[i] = st.t[i];
        }
      }
      var _b = st.t = dts, mlt = _b[0], oct = _b[1], llt = _b[2];
      var lb = dat[ebt - 1];
      if (!lb)
        err(0);
      var spos = (ebt << 3) - 8 + msb(lb) - llt.b, cbt = spos >> 3, oubt = 0;
      var lst = (dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << llt.b) - 1;
      cbt = (spos -= oct.b) >> 3;
      var ost = (dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << oct.b) - 1;
      cbt = (spos -= mlt.b) >> 3;
      var mst = (dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << mlt.b) - 1;
      for (++ns; --ns; ) {
        var llc = llt.s[lst];
        var lbtr = llt.n[lst];
        var mlc = mlt.s[mst];
        var mbtr = mlt.n[mst];
        var ofc = oct.s[ost];
        var obtr = oct.n[ost];
        cbt = (spos -= ofc) >> 3;
        var ofp = 1 << ofc;
        var off = ofp + ((dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16 | dat[cbt + 3] << 24) >>> (spos & 7) & ofp - 1);
        cbt = (spos -= mlb[mlc]) >> 3;
        var ml = mlbl[mlc] + ((dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (spos & 7) & (1 << mlb[mlc]) - 1);
        cbt = (spos -= llb[llc]) >> 3;
        var ll = llbl[llc] + ((dat[cbt] | dat[cbt + 1] << 8 | dat[cbt + 2] << 16) >> (spos & 7) & (1 << llb[llc]) - 1);
        cbt = (spos -= lbtr) >> 3;
        lst = llt.t[lst] + ((dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << lbtr) - 1);
        cbt = (spos -= mbtr) >> 3;
        mst = mlt.t[mst] + ((dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << mbtr) - 1);
        cbt = (spos -= obtr) >> 3;
        ost = oct.t[ost] + ((dat[cbt] | dat[cbt + 1] << 8) >> (spos & 7) & (1 << obtr) - 1);
        if (off > 3) {
          st.o[2] = st.o[1];
          st.o[1] = st.o[0];
          st.o[0] = off -= 3;
        } else {
          var idx = off - (ll != 0);
          if (idx) {
            off = idx == 3 ? st.o[0] - 1 : st.o[idx];
            if (idx > 1)
              st.o[2] = st.o[1];
            st.o[1] = st.o[0];
            st.o[0] = off;
          } else
            off = st.o[0];
        }
        for (var i = 0; i < ll; ++i) {
          buf[oubt + i] = buf[spl + i];
        }
        oubt += ll, spl += ll;
        var stin = oubt - off;
        if (stin < 0) {
          var len = -stin;
          var bs = st.e + stin;
          if (len > ml)
            len = ml;
          for (var i = 0; i < len; ++i) {
            buf[oubt + i] = st.w[bs + i];
          }
          oubt += len, ml -= len, stin = 0;
        }
        for (var i = 0; i < ml; ++i) {
          buf[oubt + i] = buf[stin + i];
        }
        oubt += ml;
      }
      if (oubt != spl) {
        while (spl < buf.length) {
          buf[oubt++] = buf[spl++];
        }
      } else
        oubt = buf.length;
      if (out)
        st.y += oubt;
      else
        buf = slc(buf, 0, oubt);
    } else if (out) {
      st.y += lss;
      if (spl) {
        for (var i = 0; i < lss; ++i) {
          buf[i] = buf[spl + i];
        }
      }
    } else if (spl)
      buf = slc(buf, spl);
    st.b = ebt;
    return buf;
  }
  err(2);
};
var cct = function(bufs, ol) {
  if (bufs.length == 1)
    return bufs[0];
  var buf = new u8(ol);
  for (var i = 0, b = 0; i < bufs.length; ++i) {
    var chk = bufs[i];
    buf.set(chk, b);
    b += chk.length;
  }
  return buf;
};
function decompress(dat, buf) {
  var bufs = [], nb = +!buf;
  var bt = 0, ol = 0;
  for (; dat.length; ) {
    var st = rzfh(dat, nb || buf);
    if (typeof st == "object") {
      if (nb) {
        buf = null;
        if (st.w.length == st.u) {
          bufs.push(buf = st.w);
          ol += st.u;
        }
      } else {
        bufs.push(buf);
        st.e = 0;
      }
      for (; !st.l; ) {
        var blk = rzb(dat, st, buf);
        if (!blk)
          err(5);
        if (buf)
          st.e = st.y;
        else {
          bufs.push(blk);
          ol += blk.length;
          cpw(st.w, 0, blk.length);
          st.w.set(blk, st.w.length - blk.length);
        }
      }
      bt = st.b + st.c * 4;
    } else
      bt = st;
    dat = dat.subarray(bt);
  }
  return cct(bufs, ol);
}

// 从 DeepSeek Harness 的 assistant/message.data.stream 时间线中提取：首 token、思考耗时、首可见输出、纯解码耗时
function timingFromDeepSeekStream(stream, endTs, startTs) {
  let arr = stream;
  if (typeof arr === "string") {
    try { arr = JSON.parse(arr); } catch { return null; }
  }
  if (!Array.isArray(arr) || !arr.length) return null;
  let firstAny = Infinity, lastAny = 0, firstVisible = Infinity, thinkMs = 0;
  const reasonOpen = /* @__PURE__ */ new Map();
  const reasonDone = /* @__PURE__ */ new Set();
  for (const e of arr) {
    if (!e || typeof e !== "object") continue;
    const t0 = Number(e.time0) || 0;
    if (t0 > 0) {
      firstAny = Math.min(firstAny, t0);
      let dtSum = 0;
      if (Array.isArray(e.dt)) for (const d of e.dt) dtSum += Number(d) || 0;
      lastAny = Math.max(lastAny, t0 + dtSum);
    }
    if (e.type === "chunk" && e.chunk) {
      const t = Number(e.time) || 0;
      if (t > 0) {
        firstAny = Math.min(firstAny, t);
        lastAny = Math.max(lastAny, t);
      }
      const c = e.chunk;
      if (c.type === "block-start") {
        if (c.blockType === "reasoning") {
          if (t > 0) reasonOpen.set(c.index, t);
        } else if (t > 0) {
          firstVisible = Math.min(firstVisible, t);
        }
      } else if (c.type === "block-end") {
        if (c.block && c.block.type === "reasoning" && reasonOpen.has(c.index) && !reasonDone.has(c.index)) {
          const s = reasonOpen.get(c.index);
          if (t > s) thinkMs += t - s;
          reasonDone.add(c.index);
        }
      }
    }
  }
  if (!Number.isFinite(firstAny) || firstAny <= 0) return null;
  let start = Number(startTs) || 0;
  if (!start || start > firstAny) start = firstAny;
  let end = Number(endTs) > 0 ? Number(endTs) : lastAny;
  if (end < lastAny) end = lastAny;
  const visible = Number.isFinite(firstVisible) ? firstVisible : firstAny;
  return {
    ttftMs: Math.max(0, Math.round(firstAny - start)),
    firstTextMs: Math.max(0, Math.round(visible - start)),
    thinkMs: Math.max(0, Math.round(thinkMs)),
    decodeMs: Math.max(0, Math.round(end - visible)),
    durationMs: Math.max(0, Math.round(end - start))
  };
}
// tools/sources/deepseek.mjs
var meta4 = {
  id: "deepseek",
  label: "DeepSeek Harness",
  short: "DS",
  realTokens: true,
  cache: true,
  model: true,
  cost: false,
  note: "\u4F1A\u8BDD\u65E5\u5FD7\u4E3A\u591A\u5E27 zstd \u538B\u7F29\u7684 JSONL\uFF1Busage \u4E3A\u5B98\u65B9\u8BA1\u91CF\uFF08\u542B\u7F13\u5B58\u8BFB\u5199\uFF09\uFF0C\u6A21\u578B\u540D\u53D6\u81EA\u6D88\u606F\u6765\u6E90"
};
function listSessionFiles(root) {
  const out = [];
  let ents = [];
  try {
    ents = fs4.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const ws = path4.join(root, e.name);
    let subs = [];
    try {
      subs = fs4.readdirSync(ws, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sd of subs) {
      if (!sd.isDirectory() || !sd.name.startsWith("session-")) continue;
      const sdir = path4.join(ws, sd.name);
      let fs22 = [];
      try {
        fs22 = fs4.readdirSync(sdir);
      } catch {
        continue;
      }
      for (const f of fs22) {
        if (f.startsWith("session.v") && (f.endsWith(".jsonl.zstd") || f.endsWith(".jsonl"))) out.push(path4.join(sdir, f));
      }
    }
  }
  return out;
}
function analyze(file) {
  const buf = fs4.readFileSync(file);
  let text;
  try {
    text = Buffer.from(file.endsWith(".zstd") ? decompress(buf) : buf).toString("utf8");
  } catch {
    return null;
  }
  const lines = text.split("\n");
  const r = {
    prompts: [],
    stepsArr: [],
    calls: [],
    tools: /* @__PURE__ */ new Map(),
    rounds: 0,
    toolResults: 0,
    title: "",
    firstUser: "",
    firstAssistant: "",
    model: "",
    lastTs: 0,
    firstTs: 0,
    size: fs4.statSync(file).size,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, est: 0 }
  };
  let round = -1;
  const pending = /* @__PURE__ */ new Map();
  const stepByKey = /* @__PURE__ */ new Map();
  const stepStartByKey = /* @__PURE__ */ new Map();
  let lastBoundaryTs = 0;
  const callTs = /* @__PURE__ */ new Map();
  for (const line of lines) {
    if (!line || line[0] !== "{") continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = Number(o.time) || 0;
    if (ts > r.lastTs) r.lastTs = ts;
    if (ts && (!r.firstTs || ts < r.firstTs)) r.firstTs = ts;
    const t = o.type;
    if (t === "step/start") {
      const k = `${o.data?.turn}:${o.data?.step}`;
      if (ts) stepStartByKey.set(k, ts);
    } else if (t === "user/message") {
      if (ts) lastBoundaryTs = ts;
      const txt = stripInjected(textOf(o.data?.content));
      if (txt) {
        r.prompts.push(clean(txt, 70));
        round = r.prompts.length - 1;
        if (!r.firstUser) r.firstUser = clean(txt, 80);
      }
    } else if (t === "assistant/message") {
      const d = o.data || {};
      const u = d.usage || null;
      const src = d.message?.source || d.message?.meta || {};
      const model = src.model || "";
      if (model && !r.model) r.model = String(model);
      const stepMs = ts && lastBoundaryTs && ts > lastBoundaryTs && ts - lastBoundaryTs < 18e5 ? ts - lastBoundaryTs : 0;
      const step = { i: r.stepsArr.length + 1, r: Math.max(0, round), in: 0, out: 0, c: 0, ret: 0, tools: "", m: String(model || ""), ms: stepMs };
      const tm = timingFromDeepSeekStream(d.stream, ts, stepStartByKey.get(`${d.turn}:${d.step}`));
      if (tm) {
        if (tm.ttftMs > 0) step.ttftMs = tm.ttftMs;
        if (tm.thinkMs > 0) step.thinkMs = tm.thinkMs;
        if (tm.firstTextMs > 0) step.firstTextMs = tm.firstTextMs;
        if (tm.decodeMs > 0) step.decodeMs = tm.decodeMs;
      }
      if (u) {
        const inp = Number(u.inputTokens ?? u.input_tokens ?? 0) || 0;
        const out = Number(u.outputTokens ?? u.output_tokens ?? 0) || 0;
        const cr = Number(u.cacheReadTokens ?? u.cache_read_input_tokens ?? 0) || 0;
        const cw = Number(u.cacheWriteTokens ?? u.cache_creation_input_tokens ?? 0) || 0;
        step.in = inp + cr + cw;
        step.out = out;
        step.c = cr;
        const rt = Number(u.reasoningTokens ?? u.reasoning_tokens ?? u.completion_thinking_tokens ?? 0) || (Array.isArray(u.outputTokensDetails) ? u.outputTokensDetails.reduce((a, x) => a + (Number(x && x.reasoning_tokens) || 0), 0) : 0);
        if (rt > 0) step.rt = rt;
        r.tokens.input += inp;
        r.tokens.output += out;
        r.tokens.cacheRead += cr;
        r.tokens.cacheWrite += cw;
      }
      r.stepsArr.push(step);
      if (d.turn != null && d.step != null) stepByKey.set(`${d.turn}:${d.step}`, step);
      const texts = (d.message?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      if (texts && !r.firstAssistant) r.firstAssistant = clean(texts, 80);
    } else if (t === "tool/call") {
      const d = o.data || {};
      const name = String(d.name || "unknown");
      const argsStr = typeof d.arguments === "string" ? d.arguments : JSON.stringify(d.arguments ?? {});
      const call = { name, chars: 0, ok: true, round: Math.max(0, round), ms: 0 };
      r.calls.push(call);
      if (d.callId) pending.set(d.callId, call);
      if (d.callId && ts) callTs.set(d.callId, ts);
      if (!r.tools.has(name)) r.tools.set(name, { name, count: 0, fails: 0, chars: 0 });
      r.tools.get(name).count++;
      const step = stepByKey.get(`${d.turn}:${d.step}`);
      if (step) step.tools = step.tools ? `${step.tools},${name}` : name;
      void argsStr;
    } else if (t === "tool/result") {
      if (ts) lastBoundaryTs = ts;
      r.toolResults++;
      const m = o.data?.message || {};
      const txt = textOf(m.content);
      const chars = txt.length;
      const rec = m.toolCallId ? pending.get(m.toolCallId) : null;
      const failed = m.isError === true || isFailText(txt);
      if (rec) {
        const t0 = m.toolCallId ? callTs.get(m.toolCallId) : 0;
        if (t0 && ts > t0 && ts - t0 < 18e5) rec.ms = ts - t0;
        rec.chars = chars;
        rec.ok = !failed;
        const tl = r.tools.get(rec.name);
        if (tl) {
          tl.chars += chars;
          if (failed) tl.fails++;
        }
        const d = o.data || {};
        const step = stepByKey.get(`${d.turn}:${d.step}`);
        if (step) step.ret += chars;
      }
    } else if (t === "session/title") {
      if (o.data?.title) r.title = String(o.data.title);
    }
  }
  return r;
}
function collect4(env) {
  const root = path4.join(env.home, ".dsh", "sessions");
  const sessions2 = [];
  let files = 0, bytes = 0;
  for (const file of listSessionFiles(root)) {
    let r;
    try {
      r = analyze(file);
    } catch {
      continue;
    }
    if (!r) continue;
    files++;
    bytes += r.size;
    const m = /session-([0-9a-f-]+)/i.exec(file);
    const rawId = m ? m[1] : path4.basename(path4.dirname(file));
    const mtime = fs4.statSync(file).mtimeMs;
    sessions2.push({
      id: `deepseek:${rawId}`,
      rawId,
      source: "deepseek",
      title: r.title || r.firstUser || r.firstAssistant || `\u672A\u547D\u540D\u4F1A\u8BDD ${rawId.slice(0, 8)}`,
      lastActive: r.lastTs || mtime,
      wallMs: r.firstTs && r.lastTs > r.firstTs ? r.lastTs - r.firstTs : 0,
      model: r.model,
      tokensReal: true,
      tokens: { ...r.tokens, total: 0 },
      cost: null,
      peakContext: r.stepsArr.reduce((a, s) => Math.max(a, s.in || 0), 0),
      rounds: r.prompts.length,
      toolResults: r.toolResults,
      images: 0,
      subSteps: 0,
      tools: r.tools,
      skills: [],
      prompts: r.prompts,
      stepsArr: r.stepsArr,
      calls: r.calls
    });
  }
  return { sessions: sessions2, files, bytes };
}

// tools/sources/box-agent.mjs
var box_agent_exports = {};
__export(box_agent_exports, {
  collect: () => collect5,
  meta: () => meta5
});
import fs5 from "node:fs";
import path5 from "node:path";
import readline2 from "node:readline";
var meta5 = {
  id: "box-agent",
  label: "\u5C0F\u6D63\u718A\uFF08Box Agent\uFF09",
  short: "\u5C0F\u6D63\u718A",
  realTokens: true,
  cache: false,
  model: true,
  cost: false,
  note: "\u4E8B\u4EF6\u6D41 JSONL\uFF08\u5355\u6587\u4EF6\u53EF\u8FBE\u6570\u767E MB\uFF0C\u6D41\u5F0F\u8BFB\u53D6\uFF09\uFF1Bassistant/message \u5E26\u5B98\u65B9 usage\uFF08prompt/completion tokens\uFF09"
};
function listSessionDirs(root) {
  const out = [];
  let ents = [];
  try {
    ents = fs5.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    const f = path5.join(root, e.name, "session.jsonl");
    if (fs5.existsSync(f)) out.push({ sid: e.name, file: f });
  }
  return out;
}
async function analyzeFile2(file) {
  const r = {
    prompts: [],
    stepsArr: [],
    calls: [],
    tools: /* @__PURE__ */ new Map(),
    rounds: 0,
    toolResults: 0,
    title: "",
    firstUser: "",
    firstAssistant: "",
    model: "",
    lastTs: 0,
    firstTs: 0,
    sessionId: "",
    cwd: "",
    tokenLimit: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, est: 0 }
  };
  let round = -1;
  const pending = /* @__PURE__ */ new Map();
  const stepByKey = /* @__PURE__ */ new Map();
  let lastStep = null;
  let lastBoundaryTs = 0;
  const callTs = /* @__PURE__ */ new Map();
  const rl = readline2.createInterface({ input: fs5.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line || line[0] !== "{") continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const t = o.type;
    const ts = Number(o.time ?? o.createdAt) || 0;
    if (ts > r.lastTs) r.lastTs = ts;
    if (ts && (!r.firstTs || ts < r.firstTs)) r.firstTs = ts;
    if (t === "session") {
      r.sessionId = o.id || "";
      r.cwd = o.cwd || "";
    } else if (t === "user/message") {
      if (ts) lastBoundaryTs = ts;
      const d = o.data || {};
      const srcKind = d.source && typeof d.source === "object" ? d.source.kind : d.source;
      const txt = textOf(d.content);
      const cleaned = clean(txt, 200);
      const injected = srcKind && srcKind !== "user" || !cleaned || /^[<[{(]/.test(cleaned) || /^Host Skill catalog|^\[Host Skill/.test(cleaned);
      if (!injected) {
        r.prompts.push(clean(txt, 70));
        round = r.prompts.length - 1;
        if (!r.firstUser) r.firstUser = clean(txt, 80);
      }
    } else if (t === "assistant/message") {
      const d = o.data || {};
      const m = d.message || {};
      const u = m.usage || d.usage || null;
      const stepMs = ts && lastBoundaryTs && ts > lastBoundaryTs && ts - lastBoundaryTs < 18e5 ? ts - lastBoundaryTs : 0;
      const step = { i: r.stepsArr.length + 1, r: Math.max(0, round), in: 0, out: 0, c: 0, ret: 0, tools: "", m: String(r.model || ""), ms: stepMs };
      if (u) {
        const inp = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
        const out = Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0;
        const cr = Number(u.cache_read_input_tokens ?? u.prompt_cache_hit_tokens ?? 0) || 0;
        step.in = inp + cr;
        step.out = out;
        step.c = cr;
        r.tokens.input += inp;
        r.tokens.output += out;
        r.tokens.cacheRead += cr;
      }
      r.stepsArr.push(step);
      if (d.turn != null && d.step != null) stepByKey.set(`${d.turn}:${d.step}`, step);
      lastStep = step;
      const txt = textOf(m.content);
      if (txt && !r.firstAssistant) r.firstAssistant = clean(txt, 80);
    } else if (t === "tool/call") {
      const d = o.data || {};
      const name = String(d.name || "unknown");
      const call = { name, chars: 0, ok: true, round: Math.max(0, round), ms: 0 };
      r.calls.push(call);
      if (d.callId) {
        pending.set(d.callId, call);
        callTs.set(d.callId, ts);
      }
      if (!r.tools.has(name)) r.tools.set(name, { name, count: 0, fails: 0, chars: 0 });
      r.tools.get(name).count++;
      const step = stepByKey.get(`${d.turn}:${d.step}`) || lastStep;
      if (step) step.tools = step.tools ? `${step.tools},${name}` : name;
      void d.arguments;
    } else if (t === "tool/result") {
      if (ts) lastBoundaryTs = ts;
      r.toolResults++;
      const d = o.data || {};
      const m = d.message || {};
      const txt = textOf(m.content);
      const chars = txt.length;
      const rec = m.tool_call_id ? pending.get(m.tool_call_id) : null;
      const res = d.result;
      const failed = isFailText(txt) || res?.ok === false || res?.isError === true;
      if (rec) {
        const t0 = m.tool_call_id ? callTs.get(m.tool_call_id) : 0;
        if (t0 && ts > t0 && ts - t0 < 18e5) rec.ms = ts - t0;
        rec.chars = chars;
        rec.ok = !failed;
        const tl = r.tools.get(rec.name);
        if (tl) {
          tl.chars += chars;
          if (failed) tl.fails++;
        }
        const step = stepByKey.get(`${d.turn}:${d.step}`) || lastStep;
        if (step) step.ret += chars;
      }
    } else if (t === "request/context") {
      const d = o.data || {};
      if (d.model && !r.model) r.model = String(d.model);
      if (Number(d.tokenLimit) > r.tokenLimit) r.tokenLimit = Number(d.tokenLimit);
    }
  }
  return r;
}
async function collect5(env) {
  const base = path5.join(env.home, ".box-agent");
  const list = [...listSessionDirs(path5.join(base, "sessions")), ...listSessionDirs(path5.join(base, "recovered-sessions"))];
  const sessions2 = [];
  let files = 0, bytes = 0;
  for (const { sid, file } of list) {
    let r;
    try {
      r = await analyzeFile2(file);
    } catch {
      continue;
    }
    files++;
    let st;
    try {
      st = fs5.statSync(file);
    } catch {
      continue;
    }
    bytes += st.size;
    const rawId = r.sessionId || sid;
    sessions2.push({
      id: `box-agent:${rawId}`,
      rawId,
      source: "box-agent",
      title: r.firstUser || r.firstAssistant || (r.cwd ? path5.basename(r.cwd) : `\u672A\u547D\u540D\u4F1A\u8BDD ${String(rawId).slice(0, 8)}`),
      lastActive: r.lastTs || st.mtimeMs,
      wallMs: r.firstTs && r.lastTs > r.firstTs ? r.lastTs - r.firstTs : 0,
      model: r.model,
      tokensReal: true,
      tokens: { ...r.tokens, total: 0 },
      cost: null,
      contextWindow: r.tokenLimit || null,
      peakContext: r.stepsArr.reduce((a, s) => Math.max(a, s.in || 0), 0),
      rounds: r.prompts.length,
      toolResults: r.toolResults,
      images: 0,
      subSteps: 0,
      tools: r.tools,
      skills: [],
      prompts: r.prompts,
      stepsArr: r.stepsArr,
      calls: r.calls
    });
  }
  return { sessions: sessions2, files, bytes };
}

// tools/sources/raccoon-office.mjs
var raccoon_office_exports = {};
__export(raccoon_office_exports, {
  collect: () => collect6,
  meta: () => meta6
});
import fs6 from "node:fs";
import path6 from "node:path";
import { DatabaseSync as DatabaseSync2 } from "node:sqlite";
var meta6 = {
  id: "raccoon-office",
  label: "小浣熊办公",
  short: "浣熊办公",
  realTokens: true,
  cache: true,
  model: true,
  cost: false,
  note: "读取商汤小浣熊桌面的用量索引 .office-raccoon\\user-data\\usage-monitor\\permanent-index-v4.json（逐次模型调用 prompt/completion、耗时、工具调用），并用同目录 chat-index-v2.json / trace-archive-v3.json 补齐缓存命中（cachedTokens，按轮/按调用分摊到每次调用）；缺索引时回退 local-chat.sqlite3 的 tokenUsage 或字符估算"
};
function raccoonDbPaths(env) {
  const paths = [
    path6.join(env.home || "", ".office-raccoon", "user-data", "local-chat.sqlite3"),
    path6.join(env.home || "", ".raccoon-office", "user-data", "local-chat.sqlite3"),
    path6.join(env.appdata || "", "office-raccoon", "local-chat.sqlite3"),
    path6.join(env.appdata || "", "office-raccoon", "user-data", "local-chat.sqlite3"),
    path6.join(env.localappdata || "", "office-raccoon", "local-chat.sqlite3")
  ];
  return [...new Set(paths.filter(Boolean))];
}
function raccoonIndexPaths(env) {
  const paths = [
    path6.join(env.home || "", ".office-raccoon", "user-data", "usage-monitor", "permanent-index-v4.json"),
    path6.join(env.appdata || "", "office-raccoon", "user-data", "usage-monitor", "permanent-index-v4.json"),
    path6.join(env.appdata || "", "office-raccoon", "usage-monitor", "permanent-index-v4.json"),
    path6.join(env.localappdata || "", "office-raccoon", "user-data", "usage-monitor", "permanent-index-v4.json")
  ];
  return [...new Set(paths.filter(Boolean))];
}
function raccoonUserText(content) {
  let txt = "";
  if (typeof content === "string") txt = content;
  else if (content && typeof content === "object") {
    if (typeof content.text === "string") txt = content.text;
    else if (Array.isArray(content.stages)) txt = content.stages.map((x) => textOf(x.content)).join("\n");
  }
  return stripInjected(txt).trim();
}
function loadRaccoonPrompts(env) {
  const map = /* @__PURE__ */ new Map();
  const dbPath = raccoonDbPaths(env).find((p) => fs6.existsSync(p));
  if (!dbPath) return map;
  let db;
  try {
    db = new DatabaseSync2(dbPath, { readOnly: true });
    const msgStmt = db.prepare("select role,payload_json from messages where session_id = ? order by seq");
    for (const s of db.prepare("select id from sessions").all()) {
      const list = [];
      for (const m of msgStmt.all(String(s.id))) {
        if (m.role !== "user") continue;
        let d;
        try {
          d = JSON.parse(m.payload_json);
        } catch {
          continue;
        }
        const txt = raccoonUserText(d.content);
        if (txt) list.push(clean(txt, 70));
      }
      if (list.length) map.set(String(s.id), list);
    }
    db.close();
  } catch {
    try {
      db && db.close();
    } catch {}
  }
  return map;
}
function loadRaccoonCached(env) {
  const map = /* @__PURE__ */ new Map();
  const dirs = [path6.join(env.home || "", ".office-raccoon", "user-data", "usage-monitor"), path6.join(env.appdata || "", "office-raccoon", "user-data", "usage-monitor")];
  for (const dir of dirs) {
    try {
      const ciFile = path6.join(dir, "chat-index-v2.json");
      if (fs6.existsSync(ciFile)) {
        const ci = JSON.parse(fs6.readFileSync(ciFile, "utf8"));
        const rows = Array.isArray(ci.rows) ? ci.rows : Object.values(ci.rows || {});
        for (const r of rows) {
          if (!r || !r.id) continue;
          let c = 0;
          for (const t of r.turns || []) c += Number(t.cachedTokens) || 0;
          if (c > 0 && !map.has(String(r.id))) map.set(String(r.id), c);
        }
      }
    } catch {}
    try {
      const trFile = path6.join(dir, "trace-archive-v3.json");
      if (fs6.existsSync(trFile)) {
        const tr = JSON.parse(fs6.readFileSync(trFile, "utf8"));
        for (const [id, s] of Object.entries(tr.sessions || {})) {
          if (map.has(id)) continue;
          let c = 0;
          for (const call of s.calls || []) c += Number(call.cachedTokens) || 0;
          if (c > 0) map.set(id, c);
        }
      }
    } catch {}
  }
  return map;
}

import { DatabaseSync as __RcNodeDb } from "node:sqlite";
var __rcRelayCache = new Map();
function loadRaccoonRelayEvents(env, rawId) {
  const p = path6.join(env.home || "", ".office-raccoon", "user-data", "mobile-relay", "event-outbox.sqlite3");
  let ent = __rcRelayCache.get(rawId);
  if (!ent) { ent = { lastId: 0, events: [], checkedAt: 0, dbPath: p, failed: false }; __rcRelayCache.set(rawId, ent); }
  const now = Date.now();
  if (now - ent.checkedAt < 1500) return ent.events;
  ent.checkedAt = now;
  if (!fs6.existsSync(p)) return ent.events;
  let db = null;
  try {
    db = new __RcNodeDb(p, { readOnly: true });
    const rows = db.prepare("SELECT id, created_at, event_json FROM events WHERE local_conversation_id = ? AND id > ? AND (event_json LIKE '%assistant_message_delta%' OR event_json LIKE '%\"stage_type\":\"think\"%') ORDER BY id").all(String(rawId), ent.lastId);
    for (const row of rows) {
      if (row.id > ent.lastId) ent.lastId = row.id;
      let o; try { o = JSON.parse(row.event_json); } catch { continue; }
      const t = Date.parse(row.created_at || "");
      if (!t) continue;
      const pl = o.payload || {};
      if (o.type === "assistant_stage_update" && pl.stage_type === "think" && typeof pl.delta === "string" && pl.delta) {
        ent.events.push({ t, kind: "think" });
      } else if (o.type === "assistant_message_delta" && typeof pl.delta === "string" && pl.delta) {
        ent.events.push({ t, kind: "text" });
      }
    }
    if (ent.events.length > 40000) ent.events = ent.events.slice(-30000);
  } catch {} finally { try { if (db) db.close(); } catch {} }
  return ent.events;
}
function raccoonRelayWindow(events, lo, hi) {
  if (!events || !events.length || hi <= lo) return null;
  let l = 0, r = events.length;
  while (l < r) { const m = (l + r) >> 1; if (events[m].t < lo) l = m + 1; else r = m; }
  let firstThink = 0, lastThink = 0, firstText = 0;
  for (let i = l; i < events.length; i++) {
    const e = events[i];
    if (e.t > hi) break;
    if (e.kind === "think") { if (!firstThink) firstThink = e.t; lastThink = e.t; }
    else if (e.kind === "text") { if (!firstText) firstText = e.t; }
  }
  if (!firstThink && !firstText) return null;
  return { firstThink, lastThink, firstText };
}

var __rcAgentLogCache = new Map();
function loadRaccoonAgentLog(env, rawId) {
  const home = env.home || "";
  const p = path6.join(home, ".office-raccoon", "agent", "log", "sessions", String(rawId) + ".jsonl");
  if (!fs6.existsSync(p)) return { byTs: [], lastTs: 0 };
  let st;
  try { st = fs6.statSync(p); } catch { return { byTs: [], lastTs: 0 }; }
  let ent = __rcAgentLogCache.get(p);
  const sameFile = ent && ent.size === st.size && ent.mtimeMs === Math.round(st.mtimeMs);
  const relayEvents = loadRaccoonRelayEvents(env, rawId);
  const relayChanged = ent ? ent.relayRef !== relayEvents || ent.relayLen !== relayEvents.length : true;
  if (sameFile && !relayChanged) return ent;
  let offset = ent && st.size >= ent.offset ? ent.offset : 0;
  let byTs = ent && offset === ent.offset ? ent.byTs : [];
  let reqMap = ent && offset === ent.offset && ent.reqMap ? ent.reqMap : /* @__PURE__ */ new Map();
  if (offset === 0) { byTs = []; reqMap = /* @__PURE__ */ new Map(); }
  let lastTs = ent && offset === ent.offset ? ent.lastTs : 0;
  try {
    const len = st.size - offset;
    if (len > 0) {
      const fd = fs6.openSync(p, "r");
      const buf = Buffer.alloc(len);
      fs6.readSync(fd, buf, 0, len, offset);
      fs6.closeSync(fd);
      const nl = buf.lastIndexOf(10);
      if (nl >= 0) {
        const text = buf.slice(0, nl + 1).toString("utf8");
        offset += nl + 1;
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          let d; try { d = JSON.parse(line); } catch { continue; }
          const t = Date.parse(d.timestamp || "");
          if (t > lastTs) lastTs = t;
          if (d.event === "llm.request") {
            const cid = d.llm_call_id || (d.data && d.data.llm_call_id) || "";
            if (cid && t) reqMap.set(cid, t);
          } else if (d.event === "llm.response" && d.data) {
            const tm = d.data.timing || {};
            const u = d.data.usage || {};
            const cid = d.llm_call_id || (d.data && d.data.llm_call_id) || "";
            const durationMs = Number(tm.duration_ms) || 0;
            const reqTs = (cid && reqMap.get(cid)) || (t && durationMs ? t - durationMs : 0);
            byTs.push({
              ts: t || 0,
              reqTs,
              ttftLog: Number(tm.first_event_ms || tm.first_content_ms || tm.ttfb_ms) || 0,
              firstContentLog: Number(tm.first_content_ms || tm.first_event_ms || tm.ttfb_ms) || 0,
              durationMs,
              hasThink: !!(d.data.thinking && String(d.data.thinking).trim()),
              promptTokens: Number(u.prompt_tokens) || 0,
              completionTokens: Number(u.completion_tokens) || 0,
              cachedTokens: Number(u.cached_tokens) || 0
            });
          }
        }
        if (byTs.length > 1) byTs.sort((a, b) => a.ts - b.ts);
      }
    }
  } catch {}
  // 用本机中继发件箱里的 think / text 增量时间戳计算：首字（可见正文）耗时、思考耗时
  for (let i = 0; i < byTs.length; i++) {
    const en = byTs[i];
    if (en.relayDone && !relayChanged) continue;
    const reqTs = en.reqTs || (en.durationMs ? en.ts - en.durationMs : en.ts);
    const nextReq = i + 1 < byTs.length && byTs[i + 1].reqTs ? byTs[i + 1].reqTs : 0;
    let hi = en.ts + 4000;
    if (nextReq && nextReq - 100 < hi) hi = nextReq - 100;
    const rw = raccoonRelayWindow(relayEvents, Math.max(0, reqTs - 150), hi);
    const dur = en.durationMs || 0;
    const clamp = (v, max) => Math.max(0, Math.min(Math.round(v), max > 0 ? max : Math.round(v)));
    let ttft = en.ttftLog > 0 ? en.ttftLog : 0;
    let firstText = 0;
    let think = 0;
    if (rw) {
      if (!ttft && reqTs && (rw.firstThink || rw.firstText)) ttft = Math.max(0, (rw.firstThink || rw.firstText) - reqTs);
      if (rw.firstText && reqTs) firstText = clamp(rw.firstText - reqTs, dur || 0);
      if (rw.firstThink && rw.firstText) think = clamp(rw.firstText - rw.firstThink, dur || 0);
      else if (rw.firstThink && rw.lastThink && rw.lastThink > rw.firstThink) think = clamp(rw.lastThink - rw.firstThink, dur || 0);
    }
    en.ttft = ttft;
    en.firstText = firstText > 0 ? firstText : (en.firstContentLog > 0 ? clamp(en.firstContentLog, dur || 0) : 0);
    en.thinkMs = think > 0 ? think : 0;
    en.decodeMs = dur > 0 && en.firstText > 0 ? Math.max(0, dur - en.firstText) : (dur > 0 && en.firstContentLog > 0 ? Math.max(0, dur - en.firstContentLog) : 0);
    en.relayDone = true;
  }
  ent = { size: st.size, mtimeMs: Math.round(st.mtimeMs), offset, byTs, lastTs, reqMap, relayRef: relayEvents, relayLen: relayEvents.length };
  __rcAgentLogCache.set(p, ent);
  return ent;
}
function nearestRaccoonTiming(byTs, ts) {
  if (!byTs.length || !ts) return null;
  let lo = 0, hi = byTs.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (byTs[mid].ts < ts) lo = mid + 1; else hi = mid; }
  let best = byTs[lo];
  if (lo > 0 && Math.abs(byTs[lo - 1].ts - ts) < Math.abs(best.ts - ts)) best = byTs[lo - 1];
  return Math.abs(best.ts - ts) <= 3000 ? best : null;
}

function collect6FromIndex(env) {
  const sessions2 = [];
  let files = 0, bytes = 0;
  const seen = /* @__PURE__ */ new Set();
  const promptsBySession = loadRaccoonPrompts(env);
  const cachedBySession = loadRaccoonCached(env);
  for (const file of raccoonIndexPaths(env)) {
    if (!fs6.existsSync(file)) continue;
    files += 1;
    bytes += fs6.statSync(file).size;
    let j;
    try {
      j = JSON.parse(fs6.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const entries = Array.isArray(j.files) ? j.files : Object.values(j.files || {});
    for (const ent of entries) {
      const sm = ent?.summary;
      if (!sm || !sm.id) continue;
      const rawId = String(sm.id);
      if (seen.has(rawId)) continue;
      const agentLog = loadRaccoonAgentLog(env, rawId);
      const steps = (sm.steps || []).filter((st) => st && st.usageReported !== false && ((Number(st.promptTokens) || 0) + (Number(st.completionTokens) || 0) > 0 || (Number(st.totalTokens) || 0) > 0));
      const toolCallsRaw = Array.isArray(sm.permToolCalls) ? sm.permToolCalls : [];
      if (!steps.length && !toolCallsRaw.length) continue;
      const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, est: 0, reasoning: 0 };
      const stepsArr = [];
      let maxTurn = 1;
      let model = "";
      let tokenLimit = 0;
      let totalPrompt = 0;
      for (const st of steps) totalPrompt += Number(st.promptTokens) || 0;
      const turnCache = Math.min(totalPrompt, Number(cachedBySession.get(rawId)) || 0);
      let allocated = 0;
      for (let idx = 0; idx < steps.length; idx++) {
        const st = steps[idx];
        const pTok = Number(st.promptTokens) || 0;
        const cTok = Number(st.completionTokens) || 0;
        let cached = 0;
        if (turnCache > 0 && totalPrompt > 0) {
          if (idx === steps.length - 1) cached = Math.max(0, turnCache - allocated);
          else cached = Math.min(pTok, Math.round(turnCache * pTok / totalPrompt));
          allocated += cached;
        }
        tokens.input += Math.max(0, pTok - cached);
        tokens.cacheRead += cached;
        tokens.output += cTok;
        const turn = Math.max(1, Number(st.turn) || 1);
        if (turn > maxTurn) maxTurn = turn;
        const ms = Number(st.durationMs) > 0 ? Number(st.durationMs) : 0;
        const m = String(st.model || "");
        if (m) model = m;
        if (Number(st.tokenLimit) > tokenLimit) tokenLimit = Number(st.tokenLimit);
        const stTs = Number(st.timestamp) || 0;
        const rtm = nearestRaccoonTiming(agentLog.byTs, stTs);
        const rtk = Number(st.reasoningTokens ?? st.reasoning_tokens ?? st.thinkingTokens ?? 0) || 0;
        stepsArr.push({
          i: stepsArr.length + 1,
          r: turn - 1,
          in: pTok,
          out: cTok,
          c: cached,
          ms,
          m: m || void 0,
          tools: Array.isArray(st.tools) ? st.tools.join(",") : "",
          ttftMs: rtm && rtm.ttft > 0 ? rtm.ttft : void 0,
          firstTextMs: rtm && rtm.firstText > 0 ? rtm.firstText : void 0,
          decodeMs: rtm && rtm.decodeMs > 0 ? rtm.decodeMs : void 0,
          thinkMs: rtm && rtm.thinkMs > 0 ? rtm.thinkMs : void 0,
          rt: rtk > 0 ? rtk : void 0
        });
      }
      const tools = /* @__PURE__ */ new Map();
      const calls = [];
      for (const tc of toolCallsRaw) {
        const name = String(tc.toolName || "unknown");
        const ok = tc.success !== false && !tc.error;
        const ms = Number(tc.durationMs) > 0 ? Number(tc.durationMs) : 0;
        calls.push({ name, chars: Number(tc.outputChars) || 0, ok, round: Math.max(0, (Number(tc.turn) || 1) - 1), ms });
        if (!tools.has(name)) tools.set(name, { name, count: 0, fails: 0, chars: 0 });
        const tl = tools.get(name);
        tl.count++;
        tl.chars += Number(tc.outputChars) || 0;
        if (!ok) tl.fails++;
      }
      const dbPrompts = promptsBySession.get(rawId) || [];
      const prompts = [];
      for (let k = 0; k < maxTurn; k++) prompts.push(dbPrompts[k] || `第 ${k + 1} 轮`);
      if (!tokenLimit) tokenLimit = Number(sm.tokenLimit) || 0;
      const createdAt = Number(sm.createdAt) || 0;
      const updatedAt = Number(sm.updatedAt) || 0;
      const lastTs = steps.length ? Number(steps[steps.length - 1].timestamp) || 0 : 0;
      const lastActive = Math.max(updatedAt, lastTs, agentLog.lastTs || 0);
      const usedSkills = Array.isArray(sm.usedSkills) ? sm.usedSkills : [];
      const skills = usedSkills.map((n) => ({ name: String(n), count: 1 }));
      sessions2.push({
        id: `raccoon-office:${rawId}`,
        rawId,
        source: "raccoon-office",
        title: String(sm.title || "") || dbPrompts[0] || (sm.workspaceName ? `${sm.workspaceName} 会话 ${rawId.slice(-6)}` : `未命名会话 ${rawId.slice(-6)}`),
        lastActive,
        wallMs: createdAt && lastActive > createdAt ? lastActive - createdAt : 0,
        model,
        tokensReal: true,
        tokens,
        contextWindow: tokenLimit > 0 ? tokenLimit : null,
        peakContext: stepsArr.reduce((a, s) => Math.max(a, s.in || 0), 0),
        rounds: prompts.length,
        toolResults: calls.length,
        images: 0,
        subSteps: 0,
        tools,
        skills,
        prompts,
        stepsArr,
        calls
      });
      seen.add(rawId);
    }
  }
  return { sessions: sessions2, files, bytes, seen };
}
function collect6FromSqlite(env) {
  const dbs = raccoonDbPaths(env).filter((p) => fs6.existsSync(p));
  const sessions2 = [];
  let files = 0, bytes = 0;
  for (const DB of dbs) {
    files += 1;
    bytes += fs6.statSync(DB).size;
    let db;
    try {
      db = new DatabaseSync2(DB, { readOnly: true });
    } catch {
      continue;
    }
    let sessRows = [];
    try {
      sessRows = db.prepare("select id,title,chat_type,payload_json,created_at_ms,updated_at_ms,last_chatted_at_ms from sessions order by updated_at_ms desc").all();
    } catch {
      db.close();
      continue;
    }
    const msgStmt = db.prepare("select role,seq,created_at_ms,updated_at_ms,payload_json from messages where session_id = ? order by seq");
    for (const s of sessRows) {
      const rawId = String(s.id);
      let sp = {};
      try {
        sp = JSON.parse(s.payload_json || "{}");
      } catch {}
      const mb = sp.clientBinding?.modelBinding || {};
      const sessionModel = String(mb.model || "");
      const contextWindow = Number(mb.contextWindow) > 0 ? Number(mb.contextWindow) : null;
      const msgs = msgStmt.all(rawId);
      let hasUsage = false;
      const parsed2 = [];
      for (const m of msgs) {
        let d;
        try {
          d = JSON.parse(m.payload_json);
        } catch {
          continue;
        }
        parsed2.push({ m, d });
        if ((d.role || m.role) !== "assistant") continue;
        const stages0 = Array.isArray(d.content?.stages) ? d.content.stages : [];
        for (let k = stages0.length - 1; k >= 0; k--) {
          const tu = stages0[k]?.content?.usage?.tokenUsage;
          if (tu && (tu.promptTokens || tu.completionTokens || tu.totalTokens)) {
            hasUsage = true;
            break;
          }
        }
      }
      const prompts = [];
      const stepsArr = [];
      const calls = [];
      const tools = /* @__PURE__ */ new Map();
      const skillsMap = /* @__PURE__ */ new Map();
      const tokens = hasUsage ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, est: 0, reasoning: 0 } : { total: 0, out: 0, call: 0, result: 0, text: 0, user: 0 };
      let round = -1;
      let running = 0;
      let firstUser = "";
      let firstAssistant = "";
      let toolResults = 0;
      for (const { m, d } of parsed2) {
        const role = d.role || m.role;
        const content = d.content;
        if (role === "user") {
          const txt = raccoonUserText(content);
          if (txt) {
            prompts.push(clean(txt, 70));
            round = prompts.length - 1;
            if (!firstUser) firstUser = clean(txt, 80);
            if (!hasUsage) {
              const tk = estimateTokens(txt);
              tokens.user += tk;
              running += tk;
            }
          }
          continue;
        }
        const stages = content && Array.isArray(content.stages) ? content.stages : [];
        let outTk = 0, retChars = 0, resultTk = 0;
        const names = [];
        let lastUsage = null;
        for (const st of stages) {
          const t = st.type;
          const c = st.content;
          if (t === "local_agent_progress") {
            const tu = c?.usage?.tokenUsage;
            if (tu && (tu.promptTokens || tu.completionTokens || tu.totalTokens)) lastUsage = tu;
            for (const sn of c?.usage?.skills || c?.usedSkills || []) {
              if (typeof sn === "string") skillsMap.set(sn, (skillsMap.get(sn) || 0) + 1);
            }
          }
          if (t === "think" || t === "generate" || t === "code" || t === "web_search") {
            const txt = typeof c === "string" ? c : JSON.stringify(c ?? "");
            if (!hasUsage) outTk += estimateTokens(txt);
            if (t === "generate" && txt && !firstAssistant) firstAssistant = clean(txt, 80);
          } else if (t === "local_agent_tool_call") {
            const name = String(c?.toolName || c?.title || "unknown");
            names.push(name);
            const argsStr = typeof c?.input === "string" ? c.input : JSON.stringify(c?.input ?? "");
            const outStr = typeof c?.output === "string" ? c.output : JSON.stringify(c?.output ?? "");
            if (!hasUsage) {
              outTk += estimateTokens(argsStr);
              resultTk += estimateTokens(outStr);
            }
            retChars += outStr.length;
            const failed = c?.status === "error" || c?.status === "failed" || !!c?.error;
            const ms = Number(c?.completedAt) > Number(c?.startedAt) ? Number(c.completedAt) - Number(c.startedAt) : 0;
            calls.push({ name, chars: outStr.length, ok: !failed, round: Math.max(0, round), ms });
            toolResults++;
            if (!tools.has(name)) tools.set(name, { name, count: 0, fails: 0, chars: 0 });
            const tl = tools.get(name);
            tl.count++;
            tl.chars += outStr.length;
            if (failed) tl.fails++;
          }
        }
        if (hasUsage) {
          if (lastUsage) {
            const p = Number(lastUsage.promptTokens) || 0;
            const cp = Number(lastUsage.completionTokens) || 0;
            const ca = Number(lastUsage.cachedTokens) || 0;
            tokens.input += Math.max(0, p - ca);
            tokens.cacheRead += ca;
            tokens.output += cp;
            stepsArr.push({ i: stepsArr.length + 1, r: Math.max(0, round), in: p, out: cp, c: ca, ret: retChars, tools: names.join(","), m: sessionModel || void 0 });
          }
          continue;
        }
        if (!stages.length && typeof content === "string") {
          outTk += estimateTokens(content);
          if (!firstAssistant) firstAssistant = clean(content, 80);
        }
        tokens.text += outTk;
        tokens.result += resultTk;
        if (!stages.length && !outTk) continue;
        stepsArr.push({ i: stepsArr.length + 1, r: Math.max(0, round), in: running, out: outTk, ret: retChars, tools: names.join(",") });
        running += outTk + resultTk;
      }
      const title = String(s.title || "") || firstUser || firstAssistant || `未命名会话 ${rawId.slice(-6)}`;
      const skills = [...skillsMap.entries()].map(([name, count]) => ({ name, count }));
      const lastActive = Number(s.last_chatted_at_ms || s.updated_at_ms || s.created_at_ms) || 0;
      const wallMs = stepsArr.length && s.created_at_ms ? Math.max(0, lastActive - Number(s.created_at_ms)) : 0;
      sessions2.push({
        id: `raccoon-office:${rawId}`,
        rawId,
        source: "raccoon-office",
        title,
        lastActive,
        wallMs,
        model: sessionModel,
        tokensReal: hasUsage,
        tokens,
        contextWindow,
        peakContext: stepsArr.reduce((a, st) => Math.max(a, st.in || 0), 0),
        rounds: prompts.length,
        toolResults,
        images: 0,
        subSteps: 0,
        tools,
        skills,
        prompts,
        stepsArr,
        calls
      });
    }
    db.close();
  }
  return { sessions: sessions2, files, bytes };
}
function collect6(env) {
  const idx = collect6FromIndex(env);
  if (idx.sessions.length) return { sessions: idx.sessions, files: idx.files, bytes: idx.bytes };
  return collect6FromSqlite(env);
}

// tools/sources/loomy.mjs
var loomy_exports = {};
__export(loomy_exports, {
  collect: () => collect7,
  meta: () => meta7
});
import fs7 from "node:fs";
import path7 from "node:path";
var meta7 = {
  id: "loomy",
  label: "Loomy",
  short: "Loomy",
  realTokens: true,
  cache: true,
  model: true,
  cost: false,
  note: "conversation JSONL\uFF1Bassistant \u6D88\u606F\u5E26 usage\uFF08input/output/cacheRead/cacheWrite\uFF09\uFF0C\u90E8\u5206\u6A21\u578B\u672A\u8BA1\u91CF\uFF08\u6309\u4F30\u7B97\u8865\u9F50\uFF09"
};
function listFiles2(root, out = []) {
  let ents = [];
  try {
    ents = fs7.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    const p = path7.join(root, e.name);
    if (e.isDirectory()) listFiles2(p, out);
    else if (e.name === "conversation.jsonl") out.push(p);
  }
  return out;
}
function analyze2(file) {
  const lines = fs7.readFileSync(file, "utf8").split("\n");
  const r = {
    prompts: [],
    stepsArr: [],
    calls: [],
    tools: /* @__PURE__ */ new Map(),
    rounds: 0,
    toolResults: 0,
    title: "",
    firstUser: "",
    firstAssistant: "",
    model: "",
    lastTs: 0,
    firstTs: 0,
    sessionId: "",
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, est: 0 }
  };
  let round = -1;
  const pending = /* @__PURE__ */ new Map();
  let lastIn = 0;
  let lastBoundaryTs = 0;
  for (const line of lines) {
    if (!line || line[0] !== "{") continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.type === "session") {
      r.sessionId = o.id || "";
      const ts = Date.parse(o.timestamp || "");
      if (Number.isFinite(ts) && ts > r.lastTs) r.lastTs = ts;
      continue;
    }
    if (o.type !== "message" || !o.message) continue;
    const m = o.message;
    const tsMs = typeof m.timestamp === "number" ? m.timestamp : Date.parse(o.timestamp || m.timestamp || "");
    if (Number.isFinite(tsMs) && tsMs > r.lastTs) r.lastTs = tsMs;
    if (Number.isFinite(tsMs) && tsMs && (!r.firstTs || tsMs < r.firstTs)) r.firstTs = tsMs;
    if (m.role === "user") {
      if (Number.isFinite(tsMs)) lastBoundaryTs = tsMs;
      const txt = stripInjected(textOf(m.content));
      if (txt) {
        r.prompts.push(clean(txt, 70));
        round = r.prompts.length - 1;
        if (!r.firstUser) r.firstUser = clean(txt, 80);
      }
    } else if (m.role === "assistant") {
      if (m.model && !r.model) r.model = String(m.model);
      const content = Array.isArray(m.content) ? m.content : [];
      const texts = content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
      if (texts && !r.firstAssistant) r.firstAssistant = clean(texts, 80);
      const u = m.usage || {};
      const total = Number(u.totalTokens ?? u.total ?? 0) || 0;
      const out = Number(u.output ?? u.outputTokens ?? 0) || 0;
      const cr = Number(u.cacheRead ?? 0) || 0;
      const cw = Number(u.cacheWrite ?? 0) || 0;
      const inp = Number(u.input ?? u.inputTokens ?? 0) || 0;
      const stepMs = Number.isFinite(tsMs) && lastBoundaryTs && tsMs > lastBoundaryTs && tsMs - lastBoundaryTs < 18e5 ? tsMs - lastBoundaryTs : 0;
      const step = { i: r.stepsArr.length + 1, r: Math.max(0, round), in: 0, out: 0, c: 0, ret: 0, tools: "", m: String(m.model || r.model || ""), ms: stepMs };
      const names = [];
      let argsChars = 0;
      for (const c of content) {
        if (c.type !== "toolCall") continue;
        const name = String(c.name || "unknown");
        names.push(name);
        const argsStr = typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments ?? {});
        argsChars += argsStr.length;
        const call = { name, chars: 0, ok: true, round: step.r, ms: 0 };
        r.calls.push(call);
        if (c.id) pending.set(c.id, { call, step, ts: Number.isFinite(tsMs) ? tsMs : 0 });
        if (!r.tools.has(name)) r.tools.set(name, { name, count: 0, fails: 0, chars: 0 });
        r.tools.get(name).count++;
      }
      if (names.length) step.tools = names.join(",");
      if (total > 0) {
        step.in = Math.max(0, total - out);
        step.out = out;
        step.c = cr;
        r.tokens.input += inp;
        r.tokens.output += out;
        r.tokens.cacheRead += cr;
        r.tokens.cacheWrite += cw;
        r.tokens.reasoning += Number(u.reasoning) || 0;
        lastIn = step.in;
      } else {
        const outEst = estimateTokens(texts) + estimateTokens(content.filter((c) => c.type === "toolCall").map((c) => JSON.stringify(c.arguments ?? {})).join(""));
        step.out = outEst;
        step.in = lastIn;
        r.tokens.est += outEst;
        void argsChars;
      }
      r.stepsArr.push(step);
    } else if (m.role === "toolResult") {
      if (Number.isFinite(tsMs)) lastBoundaryTs = tsMs;
      r.toolResults++;
      const txt = textOf(m.content);
      const chars = txt.length;
      const rec = m.toolCallId ? pending.get(m.toolCallId) : null;
      const failed = m.isError === true || isFailText(txt);
      if (rec) {
        if (rec.ts && Number.isFinite(tsMs) && tsMs > rec.ts && tsMs - rec.ts < 18e5) rec.call.ms = tsMs - rec.ts;
        rec.call.chars = chars;
        rec.call.ok = !failed;
        rec.step.ret += chars;
        const tl = r.tools.get(rec.call.name);
        if (tl) {
          tl.chars += chars;
          if (failed) tl.fails++;
        }
      }
    }
  }
  return r;
}
function collect7(env) {
  const root = path7.join(env.home, ".loomy", "harnesses");
  const sessions2 = [];
  let files = 0, bytes = 0;
  for (const file of listFiles2(root)) {
    let r;
    try {
      r = analyze2(file);
    } catch {
      continue;
    }
    files++;
    let st;
    try {
      st = fs7.statSync(file);
    } catch {
      continue;
    }
    bytes += st.size;
    const dir = path7.dirname(path7.dirname(file));
    const rawId = r.sessionId || path7.basename(dir);
    sessions2.push({
      id: `loomy:${rawId}`,
      rawId,
      source: "loomy",
      title: r.firstUser || r.firstAssistant || `\u672A\u547D\u540D\u4F1A\u8BDD ${rawId.slice(0, 8)}`,
      lastActive: r.lastTs || st.mtimeMs,
      wallMs: r.firstTs && r.lastTs > r.firstTs ? r.lastTs - r.firstTs : 0,
      model: r.model,
      tokensReal: true,
      tokens: { ...r.tokens, total: 0 },
      cost: null,
      peakContext: r.stepsArr.reduce((a, s) => Math.max(a, s.in || 0), 0),
      rounds: r.prompts.length,
      toolResults: r.toolResults,
      images: 0,
      subSteps: 0,
      tools: r.tools,
      skills: [],
      prompts: r.prompts,
      stepsArr: r.stepsArr,
      calls: r.calls
    });
  }
  return { sessions: sessions2, files, bytes };
}

// tools/collect-usage.mjs
import { createHash } from "node:crypto";
var __dirname = path8.dirname(fileURLToPath(import.meta.url));
var OUT_FILE = path8.join(__dirname, "generated", "usage-data.json");
var LOCALAPPDATA = process.env.LOCALAPPDATA || path8.join(os.homedir(), "AppData", "Local");
var WORKSPACE = path8.join(LOCALAPPDATA, "DoubaoWork", "User Data", "Default", ".doubaowork", "agent_mode", "workspace");
var ENV = {
  home: os.homedir(),
  appdata: process.env.APPDATA || path8.join(os.homedir(), "AppData", "Roaming"),
  localappdata: LOCALAPPDATA,
  workspace: WORKSPACE
};
var ADAPTERS = [doubao_work_exports, doubao_pc_exports, workbuddy_exports, qwenwork_exports, deepseek_exports, box_agent_exports, raccoon_office_exports, loomy_exports, qwen_exports, agnes_exports];
var SKILL_MODE = true;
function detectHostSource() {
  const explicit = process.env.USAGE_SOURCE;
  if (explicit && ADAPTERS.some((a) => a.meta.id === explicit)) return explicit;
  const cwd = process.cwd().toLowerCase();
  const envKeys = Object.keys(process.env).join(" ").toLowerCase();
  if (/doubaowork|\.doubaowork|doubao_work/.test(cwd) || /doubao/.test(envKeys)) return "doubao-work";
  if (/\.workbuddy|workbuddy|codebuddy/.test(cwd) || /codebuddy|workbuddy/.test(envKeys)) return "workbuddy";
  if (/qwenwork|\.qwenworkcn/.test(cwd) || /qwenwork/.test(envKeys)) return "qwenwork";
  if (/\.dsh|deepseek/.test(cwd) || /(^|_)dsh_|deepseek/.test(envKeys)) return "deepseek";
  if (/\.box-agent/.test(cwd) || /box_agent/.test(envKeys)) return "box-agent";
  if (/office-raccoon/.test(cwd) || /office_raccoon/.test(envKeys)) return "raccoon-office";
  if (/\.loomy/.test(cwd) || /loomy/.test(envKeys)) return "loomy";
  return "doubao-work";
}
var EXPLICIT_SOURCE = String(process.env.USAGE_SOURCE || "").trim();
var HOST_ONLY = /^(1|true|yes)$/i.test(String(process.env.USAGE_HOST_ONLY || ""));
var HOST_SOURCE = EXPLICIT_SOURCE && ADAPTERS.some((a) => a.meta.id === EXPLICIT_SOURCE) ? EXPLICIT_SOURCE : SKILL_MODE && HOST_ONLY ? detectHostSource() : null;
var ACTIVE_ADAPTERS = HOST_SOURCE ? ADAPTERS.filter((a) => a.meta.id === HOST_SOURCE) : ADAPTERS;
var SIG_ROOTS = {
  "doubao-work": (env) => [path8.join(env.workspace, ".sessions")],
  "doubao": (env) => [path8.join(env.localappdata, "Doubao", "User Data", "Default", ".doubao", "agent_mode", "workspace", ".sessions")],
  "workbuddy": (env) => [path8.join(env.home, ".workbuddy", "projects"), path8.join(env.home, ".workbuddy-ai", "projects"), path8.join(env.home, ".codebuddy", "projects")],
  "qwenwork": (env) => [path8.join(env.home, ".qwenworkcn", ".harness", "flash-cli", "qwenwork", "qwenwork.db"), path8.join(env.home, ".qwenworkcn", ".harness", "flash-cli", "qwenwork", "qwenwork.db-wal")],
  "deepseek": (env) => [path8.join(env.home, ".dsh", "sessions")],
  "box-agent": (env) => [path8.join(env.home, ".box-agent")],
  "raccoon-office": (env) => [path8.join(env.home, ".office-raccoon", "user-data", "usage-monitor"), path8.join(env.home, ".office-raccoon", "user-data", "local-chat.sqlite3"), path8.join(env.home, ".office-raccoon", "user-data", "local-chat.sqlite3-wal"), path8.join(env.home, ".office-raccoon", "user-data", "mobile-relay", "event-outbox.sqlite3"), path8.join(env.home, ".office-raccoon", "agent", "log", "sessions"), path8.join(env.appdata, "office-raccoon")],
  "loomy": (env) => [path8.join(env.home, ".loomy", "harnesses")],
  "qwen": (env) => [path8.join(env.home, ".qwen", "usage"), path8.join(env.home, ".qwen", "usage_record.jsonl"), path8.join(env.home, ".qwen", "projects")],
  "agnes": (env) => [path8.join(env.appdata, "AgnesCode", "agh", "data", "sessions.db"), path8.join(env.appdata, "AgnesCode", "agh", "data", "sessions.db-wal")]
};
var SIG_FILE_RE = /\.(jsonl|ndjson|json|sqlite3?|db)(-wal|-shm)?$/i;
var CACHE_FILE = path8.join(__dirname, "generated", ".collect-cache.json");
var NO_CACHE = /^(1|true|yes)$/i.test(String(process.env.USAGE_NO_CACHE || ""));
var CACHE_MEM = null;
var LAST_CACHE_WRITE = 0;
function _sigPath(root, out) {
  let st;
  try {
    st = fs8.statSync(root);
  } catch {
    return;
  }
  if (st.isDirectory()) {
    let ents;
    try {
      ents = fs8.readdirSync(root, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      const p = path8.join(root, e.name);
      if (e.isDirectory()) {
        _sigPath(p, out);
      } else if (e.isFile() && SIG_FILE_RE.test(e.name)) {
        try {
          const fst = fs8.statSync(p);
          out.push(p + "|" + fst.size + "|" + Math.round(fst.mtimeMs));
        } catch {}
      }
      if (out.length > 30000) return;
    }
  } else if (st.isFile()) {
    if (SIG_FILE_RE.test(root)) out.push(root + "|" + st.size + "|" + Math.round(st.mtimeMs));
  }
}
function sigForAdapter(env, id) {
  const roots = SIG_ROOTS[id] ? SIG_ROOTS[id](env) : null;
  if (!roots) return null;
  const parts = [];
  for (const r of roots) {
    _sigPath(r, parts);
    if (parts.length > 30000) return null;
  }
  if (!parts.length) return "empty";
  parts.sort();
  return createHash("sha1").update(parts.join("\n")).digest("hex");
}
var GATEWAY_LOG = path8.join(__dirname, "generated", "timing-gateway.jsonl");
function gatewayLogSig() {
  try {
    const st = fs8.statSync(GATEWAY_LOG);
    return st.size + "|" + Math.round(st.mtimeMs);
  } catch {
    return "none";
  }
}
function loadGatewayTiming() {
  const out = { updatedAt: null, requests: [], summary: { count: 0, avgTtftMs: null, avgFirstTextMs: null, avgThinkMs: null, avgDecodeMs: null, avgDurationMs: null, completionTokens: 0 } };
  let raw;
  try {
    raw = fs8.readFileSync(GATEWAY_LOG, "utf8");
  } catch {
    return out;
  }
  const lines = raw.split(/\r?\n/).filter(Boolean).slice(-300);
  for (const line of lines) {
    try {
      const o = JSON.parse(line);
      if (o && typeof o === "object") out.requests.push(o);
    } catch {}
  }
  out.requests = out.requests.slice(-120);
  const avg = (k) => {
    const vals = out.requests.map((r) => Number(r[k])).filter((v) => Number.isFinite(v) && v > 0);
    return vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  };
  out.summary.count = out.requests.length;
  out.summary.avgTtftMs = avg("ttftMs");
  out.summary.avgFirstTextMs = avg("firstTextMs");
  out.summary.avgThinkMs = avg("thinkMs");
  out.summary.avgDecodeMs = avg("decodeMs");
  out.summary.avgDurationMs = avg("durationMs");
  out.summary.completionTokens = out.requests.reduce((a, r) => a + (Number(r.completionTokens) || 0), 0);
  out.updatedAt = out.requests.length ? out.requests[out.requests.length - 1].endTs || out.requests[out.requests.length - 1].ts || null : null;
  return out;
}
async function runCollect(sigs) {
  const __t0 = Date.now();
  let cache = CACHE_MEM;
  if (!cache) {
    cache = { v: 5, adapters: {} };
    try {
      if (fs8.existsSync(CACHE_FILE)) {
        const c = JSON.parse(fs8.readFileSync(CACHE_FILE, "utf8"));
        if (c && c.v === 5 && c.adapters) cache = c;
      }
    } catch {
    }
    CACHE_MEM = cache;
  }
  let dirty = false;
  const sessions = [];
  const sources = [];
  let totalFiles = 0;
  let totalBytes = 0;
  for (const ad of ACTIVE_ADAPTERS) {
    const id = ad.meta.id;
    const t0 = Date.now();
    const sig = NO_CACHE ? null : sigs && sigs[id] !== void 0 ? sigs[id] : sigForAdapter(ENV, id);
    const hit = sig && cache.adapters[id] && cache.adapters[id].sig === sig ? cache.adapters[id] : null;
    let list, files, bytes;
    if (hit) {
      list = hit.sessions || [];
      files = hit.files || 0;
      bytes = hit.bytes || 0;
    } else {
      let r;
      try {
        r = await ad.collect(ENV);
      } catch (e) {
        sources.push({ ...ad.meta, status: "error", error: String(e && e.message || e), sessions: 0, files: 0, bytes: 0, ms: Date.now() - t0 });
        console.error(`[${id}] 采集失败：${e && e.message || e}`);
        continue;
      }
      list = (r.sessions || []).map((s) => finishSession(s)).filter((s) => s.steps > 0 || (s.tokens && s.tokens.total || 0) > 0);
      files = r.files || 0;
      bytes = r.bytes || 0;
      if (sig) {
        cache.adapters[id] = { sig, sessions: list, files, bytes };
        dirty = true;
      }
    }
    for (const s of list) sessions.push(s);
    totalFiles += files;
    totalBytes += bytes;
    sources.push({ ...ad.meta, status: list.length ? "ok" : "empty", sessions: list.length, files, bytes, ms: hit ? 0 : Date.now() - t0 });
  }
  if (dirty && (!WATCH_MODE || Date.now() - LAST_CACHE_WRITE > 30000)) {
    LAST_CACHE_WRITE = Date.now();
    try {
      fs8.mkdirSync(path8.dirname(CACHE_FILE), { recursive: true });
      const tmp = CACHE_FILE + ".tmp";
      fs8.writeFileSync(tmp, JSON.stringify(cache), "utf8");
      fs8.renameSync(tmp, CACHE_FILE);
    } catch (e) {
      console.error("写入采集缓存失败：" + (e && e.message || e));
    }
  }
  const __t1 = Date.now();
  sessions.sort((a, b) => b.lastActive - a.lastActive);
  const data = {
    generatedAt: Date.now(),
    gateway: loadGatewayTiming(),
    workspace: WORKSPACE,
    hostSource: HOST_SOURCE || null,
    singleSource: !!HOST_SOURCE,
    estimate: { cjkPerChar: CJK_TOKENS_PER_CHAR, otherPerChar: OTHER_TOKENS_PER_CHAR, note: "无官方 usage 的来源按字符估算，不是官方计量" },
    sources,
    stats: {
      sessions: sessions.length,
      files: totalFiles,
      bytes: totalBytes,
      realSessions: sessions.filter((s) => s.tokensReal).length,
      estSessions: sessions.filter((s) => !s.tokensReal).length
    },
    sessions
  };
  fs8.mkdirSync(path8.dirname(OUT_FILE), { recursive: true });
  const tmpOut = OUT_FILE + ".tmp";
  fs8.writeFileSync(tmpOut, JSON.stringify(data), "utf8");
  try {
    fs8.renameSync(tmpOut, OUT_FILE);
  } catch {
    fs8.writeFileSync(OUT_FILE, fs8.readFileSync(tmpOut));
    try { fs8.unlinkSync(tmpOut); } catch {}
  }
  const __t2 = Date.now();
  if (process.env.USAGE_DEBUG) console.error(`[debug] collect=${__t1 - __t0}ms serialize+write=${__t2 - __t1}ms dirty=${dirty}`);
  const dt = data.generatedAt;
  console.log(`[${new Date(dt).toLocaleTimeString()}] 采集完成：${sessions.length} 个会话 / ${totalFiles} 个文件 / ${(totalBytes / 1048576).toFixed(1)} MB`);
  for (const s of sources) {
    const tok = sessions.filter((x) => x.source === s.id).reduce((a, x) => a + (x.tokens && x.tokens.total || 0), 0);
    const tag = s.ms === 0 ? "(缓存)" : s.ms + " ms";
    console.log(` - ${s.label.padEnd(18, " ")} ${s.status.padEnd(5)} ${String(s.sessions).padStart(3)} 会话  ${(tok / 1e6).toFixed(2).padStart(8)} M tok  ${tag.padStart(8)}  ${s.error || ""}`);
  }
  console.log(`输出：${OUT_FILE}（${(fs8.statSync(OUT_FILE).size / 1024).toFixed(0)} KB）`);
  return data;
}
var WATCH_MODE = process.argv.includes("--watch");
var POLL_MS = Math.max(200, Number(process.env.USAGE_POLL_MS) || 1000);
if (!WATCH_MODE) {
  const sigs = {};
  for (const ad of ACTIVE_ADAPTERS) sigs[ad.meta.id] = sigForAdapter(ENV, ad.meta.id);
  await runCollect(sigs);
} else {
  let sigs = {};
  let gwSig = gatewayLogSig();
  let first = true;
  let wakeResolve = null;
  let wakeFlag = false;
  const wake = () => {
    wakeFlag = true;
    if (wakeResolve) {
      const r = wakeResolve;
      wakeResolve = null;
      r();
    }
  };
  const wait = (ms) => new Promise((res) => {
    if (wakeFlag) {
      wakeFlag = false;
      res();
      return;
    }
    const t = setTimeout(() => {
      wakeResolve = null;
      res();
    }, ms);
    wakeResolve = () => {
      clearTimeout(t);
      res();
    };
  });
  const pending = /* @__PURE__ */ new Set();
  let debTimer = null;
  const onEvent = (id) => {
    pending.add(id);
    clearTimeout(debTimer);
    debTimer = setTimeout(wake, 300);
  };
  const watchers = [];
  for (const ad of ACTIVE_ADAPTERS) {
    const id = ad.meta.id;
    const roots = SIG_ROOTS[id] ? SIG_ROOTS[id](ENV) : [];
    for (const root of roots) {
      try {
        if (!fs8.existsSync(root)) continue;
        const st = fs8.statSync(root);
        const w = fs8.watch(root, st.isDirectory() ? { recursive: true } : {}, () => onEvent(id));
        w.on("error", () => {});
        watchers.push(w);
      } catch {}
    }
  }
  console.log(`实时采集已启动：文件监听即时触发 + 每秒轮询兜底（${ACTIVE_ADAPTERS.length} 个来源轮询一圈约 ${ACTIVE_ADAPTERS.length} 秒）+ 增量缓存`);
  let rr = 0;
  while (true) {
    let changed = first || !fs8.existsSync(OUT_FILE);
    const next = { ...sigs };
    const ids = new Set(pending);
    pending.clear();
    if (first) for (const ad of ACTIVE_ADAPTERS) ids.add(ad.meta.id);
    else {
      const rrAd = ACTIVE_ADAPTERS[rr % ACTIVE_ADAPTERS.length];
      if (rrAd) ids.add(rrAd.meta.id);
    }
    rr++;
    for (const id of ids) {
      const s2 = sigForAdapter(ENV, id);
      if (first || next[id] !== s2) {
        next[id] = s2;
        changed = true;
      }
    }
    const gwNow = gatewayLogSig();
    if (gwNow !== gwSig) {
      gwSig = gwNow;
      changed = true;
    }
    if (changed) {
      const t0 = Date.now();
      try {
        await runCollect(next);
        sigs = next;
        first = false;
        if (process.env.USAGE_DEBUG) console.error(`[debug] collect done in ${Date.now() - t0}ms`);
      } catch (e) {
        console.error("采集失败：" + (e && e.stack || e));
      }
    }
    await wait(POLL_MS);
  }
}

