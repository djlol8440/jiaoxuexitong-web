'use strict';
/**
 * 积分中心 · 独立服务端
 * ---------------------------------------------------------------------------
 * 独立于主系统（server.js / jxcore.js 一行都不改）：
 *   · 单独端口（默认 8766），单独进程，单独页面
 *   · 对现有 教学数据_*.json 只读；所有写入只落在 积分中心/ 目录
 *   · 自带随机访问口令登录，可在页面里修改
 * 启动：node 积分中心/points-server.js   或双击 启动积分中心.bat
 */

const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const core = require('./points-core.js');

/* 一次性迁移旧的「边际递减」默认值：先按旧规则冻结历史分数，再写新规则，已得积分不变 */
try {
  const m = core.migrateDecayRule && core.migrateDecayRule('积分中心启动');
  if (m && m.changed) console.log('[迁移] 边际递减已升级：≤250 全额 / ≤350 减半 / >350 四分之一');
} catch (e) {
  console.error('递减规则迁移失败（不阻断启动）：' + e.message);
}

const PORT = Number(process.env.POINTS_PORT || 8787);
const HOST = process.env.POINTS_HOST || '127.0.0.1';
const HTML_FILE = path.join(__dirname, '积分中心.html');
const SESSION_TTL = 12 * 60 * 60 * 1000;   // 12 小时

const sessions = new Map();   // token -> {expires, code}
const loginFails = new Map(); // ip -> {count, until}

/* ---------------------------- 基础工具 ---------------------------- */

function send(res, status, body, headers) {
  const h = Object.assign({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  }, headers || {});
  res.writeHead(status, h);
  res.end(body);
}

function sendJson(res, status, obj, headers) {
  const body = JSON.stringify(obj);
  send(res, status, body, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  }, headers || {}));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    // 必须先 setEncoding：逐 chunk toString 会切断汉字三字节，产生 U+FFFD 乱码
    req.setEncoding('utf8');
    req.on('data', chunk => {
      size += Buffer.byteLength(chunk, 'utf8');
      if (size > (limit || 8 * 1024 * 1024)) { reject(new Error('请求内容过大')); req.destroy(); return; }
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/** 积分清空专用密码：优先读 积分中心/清空口令.json，缺省用内置值 */
const RESET_CODE_DEFAULT = require('../lib/local-secrets')('reset');
function resetCode() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(core.BASE_DIR, '清空口令.json'), 'utf8'));
    const c = String((j && j.code) || '').trim();
    if (c) return c;
  } catch (e) { }
  return RESET_CODE_DEFAULT;
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i < 0) return;
    out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

function getSession(req) {
  const c = parseCookies(req);
  const token = c.jfzx_sess;
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expires < Date.now()) { sessions.delete(token); return null; }
  return s;
}

function authGuard(req, res) {
  if (getSession(req)) return true;
  sendJson(res, 401, { ok: false, code: 'NOAUTH', error: '请先登录积分中心' });
  return false;
}

function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function csv(rows) {
  return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}

function downloadName(prefix, ext) {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${prefix}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.${ext}`;
}

/* ---------------------------- 业务处理 ---------------------------- */

function metaPayload(query, cfg, integrationDays) {
  const snapshot = core.buildSnapshot();
  const config = cfg || core.loadConfig(snapshot);
  const result = core.compute(snapshot, config, query);
  const cfgMap = new Map(config.categories.map(c => [c.key, c]));

  const categories = core.CATEGORY_DEFS.map(def => {
    const c = cfgMap.get(def.key) || {};
    const st = result.categoryStats[def.key] || { events: 0, students: 0, points: 0 };
    const ruleCount = c.items ? c.items.length : (c.bands ? c.bands.length : (c.levels ? c.levels.length : 0));
    return {
      key: def.key, name: def.name, icon: def.icon, mode: def.mode, desc: def.desc,
      source: def.source, tone: def.tone, ignoreRange: !!def.ignoreRange,
      enabled: c.enabled !== false,
      ruleCount,
      events: st.events || 0,
      students: st.students || 0,
      points: st.points || 0,
      unmatched: st.unmatched || 0,
      subs: st.subs || {},
      hits: st.hits || {},
    };
  });

  const hiddenSet = new Set(((config.global && config.global.hiddenStudents) || []).map(x => String(x).trim()));

  return {
    ok: true,
    hiddenStudents: Array.from(hiddenSet),
    serverTime: new Date().toISOString(),
    snapshot: {
      generatedAt: snapshot.generatedAt,
      counts: snapshot.counts,
      files: snapshot.files.map(f => ({
        label: f.label, name: f.name, size: f.size,
        mtime: f.mtime ? new Date(f.mtime).toISOString() : null,
      })),
    },
    range: result.range,
    ranges: core.RANGE_PRESETS,
    classes: snapshot.classes,
    students: snapshot.students
      .filter(s => !hiddenSet.has(String(s.name).trim()))
      .map(s => ({ name: s.name, class: s.class, orphan: s.orphan, subjects: s.subjects })),
    integration: integrationDays == null ? undefined : {
      eventCount: result.events.length,
      windows: require('../lib/points-summary').summarize(result.events, integrationDays),
    },
    scores: result.students,
    totals: result.totals,
    categories,
    config,
    archives: core.listArchives(5),
  };
}

async function handleApi(req, res, url) {
  const q = url.searchParams;

  /* 健康检查（无需登录，便于部署自检） */
  if (url.pathname === '/api/health') {
    const snap = core.buildSnapshot();
    return sendJson(res, 200, {
      ok: true, service: 'points-center', version: '1.0.0',
      subjects: snap.counts.subjects, students: snap.counts.students, events: snap.counts.events,
      configFile: fs.existsSync(core.CONFIG_FILE),
    });
  }

  /* 登录 / 登出 */
  if (url.pathname === '/api/login' && req.method === 'POST') {
    const ip = clientIp(req);
    const rec = loginFails.get(ip);
    if (rec && rec.count >= 8 && rec.until > Date.now()) {
      return sendJson(res, 429, { ok: false, error: '尝试过于频繁，请 5 分钟后再试' });
    }
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { body = {}; }
    const code = String(body.code || '').trim();
    if (!code || code !== core.getCode()) {
      const now = Date.now();
      const r = (!rec || rec.until < now) ? { count: 0, until: now + 5 * 60 * 1000 } : rec;
      r.count += 1;
      r.until = now + 5 * 60 * 1000;
      loginFails.set(ip, r);
      return sendJson(res, 401, { ok: false, error: '访问口令不正确' });
    }
    loginFails.delete(ip);
    const token = newToken();
    sessions.set(token, { expires: Date.now() + SESSION_TTL, ip });
    return sendJson(res, 200, { ok: true, expiresIn: SESSION_TTL }, {
      'Set-Cookie': `jfzx_sess=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}`,
    });
  }

  if (url.pathname === '/api/logout' && req.method === 'POST') {
    const c = parseCookies(req);
    if (c.jfzx_sess) sessions.delete(c.jfzx_sess);
    return sendJson(res, 200, { ok: true }, {
      'Set-Cookie': 'jfzx_sess=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
    });
  }

  /* 以下接口一律需要登录 */
  if (!authGuard(req, res)) return;

  if (url.pathname === '/api/meta') {
    return sendJson(res, 200, metaPayload({
      range: q.get('range') || 'all', from: q.get('from') || '', to: q.get('to') || '', class: q.get('class') || '',
    }));
  }

  /* 删除 / 恢复学生：只隐藏展示与积分，不动任何原始教学记录（可恢复） */
  if (url.pathname === '/api/students/hidden' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { body = {}; }
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { ok: false, error: '缺少学生姓名' });
    try {
      const r = core.setStudentHidden(name, body.hidden !== false, body.by || '后台');
      if (core.clearCache) core.clearCache();
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  // Authenticated, complete summaries from the same computation as the score totals.
  if (url.pathname === '/api/integration') {
    return sendJson(res, 200, metaPayload({range:'all'}, null, q.get('days') || 7));
  }

  if (url.pathname === '/api/events') {
    const snapshot = core.buildSnapshot();
    const config = core.loadConfig(snapshot);
    const opts = {
      range: q.get('range') || 'all', from: q.get('from') || '', to: q.get('to') || '', class: q.get('class') || '',
    };
    const result = core.compute(snapshot, config, opts);
    const catKey = q.get('cat') || '';
    const limit = Math.max(1, Math.min(5000, Number(q.get('limit') || 300) || 300));
    let events = result.events;
    if (catKey) events = events.filter(e => e.cat === catKey);
    const student = q.get('student') || '';
    if (student) events = events.filter(e => e.student === student);
    events = events.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const total = events.length;
    return sendJson(res, 200, {
      ok: true, cat: catKey, total, truncated: total > limit,
      events: events.slice(0, limit).map(e => ({
        id: e.id, cat: e.cat, sub: e.sub, student: e.student, subject: e.subject,
        date: e.date, title: e.title, detail: e.detail, rate: e.rate,
        points: e.points, hit: e.hit, enabled: e.enabled,
      })),
    });
  }

  if (url.pathname === '/api/student') {
    const name = q.get('name') || '';
    if (!name) return sendJson(res, 400, { ok: false, error: '缺少学生姓名' });
    const snapshot = core.buildSnapshot();
    const config = core.loadConfig(snapshot);
    const detail = core.studentDetail(snapshot, config, name, {
      range: q.get('range') || 'all', from: q.get('from') || '', to: q.get('to') || '',
    });
    if (!detail) return sendJson(res, 404, { ok: false, error: '未找到该学生' });
    const groups = {};
    detail.rows.forEach(r => { (groups[r.cat] = groups[r.cat] || []).push(r); });
    return sendJson(res, 200, { ok: true, student: detail.student, range: detail.range, groups });
  }

  if (url.pathname === '/api/week-top') {
    return sendJson(res, 200, { ok: true, ...core.weekTop({ days: q.get('days'), limit: q.get('limit') }) });
  }

  /* ---------------- 导师月度加分额度 ---------------- */
  if (url.pathname === '/api/quota' && req.method === 'GET') {
    const by = q.get('by') || '';
    if (!by) return sendJson(res, 400, { ok: false, error: '缺少 by（导师姓名）' });
    return sendJson(res, 200, { ok: true, ...core.teacherQuotaInfo(by) });
  }
  if (url.pathname === '/api/quota/list' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) {}
    const names = Array.isArray(body.names) ? body.names : [];
    return sendJson(res, 200, { ok: true, default: core.loadConfig().global.teacherQuotaDefault, list: core.teacherQuotaList(names) });
  }
  if (url.pathname === '/api/quota' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) {}
    try {
      core.setTeacherQuota(body.teacher, body.quota === null || body.quota === undefined ? null : body.quota, '导师系统 admin');
      return sendJson(res, 200, { ok: true, message: '已保存', quota: core.teacherQuotaInfo(body.teacher) });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  /* ---------------- 手工加减分（导师系统「增减」调用） ---------------- */
  if (url.pathname === '/api/manual/reasons') {
    return sendJson(res, 200, { ok: true, reasons: core.MANUAL_REASONS });
  }

  if (url.pathname === '/api/manual' && req.method === 'GET') {
    const list = core.listManual({
      student: q.get('student') || '',
      includeDeleted: q.get('includeDeleted') === '1',
    });
    const totals = list.filter(r => !r.deleted).reduce((a, r) => a + (Number(r.points) || 0), 0);
    return sendJson(res, 200, {
      ok: true, count: list.length, total: Math.round(totals * 10) / 10,
      list: list.map(r => ({
        id: r.id, student: r.student, points: Number(r.points) || 0,
        reason: r.reason || '', note: r.note || '', date: r.date || '',
        by: r.by || '', ts: r.ts || 0, deleted: !!r.deleted,
        deletedAt: r.deletedAt || '', deletedBy: r.deletedBy || '',
      })),
    });
  }

  if (url.pathname === '/api/manual' && req.method === 'POST' && q.get('_method') !== 'DELETE') {
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) {
      return sendJson(res, 400, { ok: false, error: '请求格式错误（不是合法 JSON）' });
    }
    try {
      const rec = await core.addManual(body, body.by || '积分中心');
      pLog(`手工调整 ${rec.points > 0 ? '+' : ''}${rec.points} ${rec.student} · ${rec.reason} by ${rec.by || '-'}`);
      return sendJson(res, 200, { ok: true, record: rec });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (url.pathname === '/api/manual' && (req.method === 'DELETE' || req.method === 'POST')) {
    // POST + ?_method=DELETE 也走这里（部分环境不允许 DELETE）
    const id = q.get('id') || '';
    try {
      const rec = await core.removeManual(id, q.get('by') || '积分中心');
      pLog(`撤销手工调整 ${rec.student} ${rec.points}分（${rec.reason || ''}）`);
      return sendJson(res, 200, { ok: true, record: rec });
    } catch (e) {
      return sendJson(res, e.code === 404 ? 404 : 400, { ok: false, error: e.message });
    }
  }

  if (url.pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, config: core.loadConfig(), forwardOnly: true });
  }

  if (url.pathname === '/api/config' && req.method === 'POST') {
    let body;
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) {
      return sendJson(res, 400, { ok: false, error: '配置格式错误（不是合法 JSON）' });
    }
    const incoming = body && body.config ? body.config : body;
    if (!incoming || !Array.isArray(incoming.categories)) {
      return sendJson(res, 400, { ok: false, error: '配置缺少 categories' });
    }
    try {
      const saved = core.saveConfig(incoming, body.by || '积分中心');
      core.clearCache();
      pLog(`保存积分配置 rev=${saved.meta.rev}`);
      return sendJson(res, 200, { ok: true, config: saved });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: '保存失败：' + e.message });
    }
  }

  if (url.pathname === '/api/config/reset' && req.method === 'POST') {
    try {
      const snapshot = core.buildSnapshot(true);
      const saved = core.saveConfig(core.defaultConfig(snapshot), '恢复默认');
      core.clearCache();
      pLog(`恢复默认积分配置 rev=${saved.meta.rev}`);
      return sendJson(res, 200, { ok: true, config: saved });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  /* 积分清空：需二次密码（[本地配置口令]，可在 积分中心/清空口令.json 修改）+ 确认字样。
     软清空：不删记录，把计分起算日设为今天，历史数据保留，改回 countFrom 即可恢复。 */
  if (url.pathname === '/api/points-reset' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) {
      return sendJson(res, 400, { ok: false, error: '请求格式错误' });
    }
    const pwd = String((body && body.password) || '').trim();
    if (!pwd) return sendJson(res, 400, { ok: false, error: '请输入清空密码' });
    if (pwd !== resetCode()) {
      pLog('积分清空：密码错误，已拒绝');
      return sendJson(res, 401, { ok: false, error: '清空密码错误' });
    }
    if (String((body && body.confirm) || '').toUpperCase() !== 'CLEAR') {
      return sendJson(res, 400, { ok: false, error: '未确认清空操作' });
    }
    try {
      const r = core.resetPoints({ who: String(body.by || '积分管理后台') });
      pLog(`积分已清空：计分起算日 ${r.countFrom}，清空前 ${r.before.students} 人 / 总分 ${r.before.total}，备份 ${r.backup || '(无)'}`);
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: '清空失败：' + e.message });
    }
  }

  if (url.pathname === '/api/code' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) {}
    if (String(body.old || '').trim() !== core.getCode()) {
      return sendJson(res, 403, { ok: false, error: '原口令不正确' });
    }
    try {
      core.setCode(body.next, '积分中心');
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  if (url.pathname === '/api/archive' && req.method === 'POST') {
    try {
      const snapshot = core.buildSnapshot(true);
      const config = core.loadConfig(snapshot);
      const r = core.saveArchive(config);
      pLog(`采集归档 ${r.file}`);
      return sendJson(res, 200, { ok: true, file: r.file, totals: r.totals });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  if (url.pathname === '/api/export') {
    const type = q.get('type') || 'points';
    const snapshot = core.buildSnapshot();
    const config = core.loadConfig(snapshot);
    const opts = {
      range: q.get('range') || 'all', from: q.get('from') || '', to: q.get('to') || '', class: q.get('class') || '',
    };
    const result = core.compute(snapshot, config, opts);

    if (type === 'rules') {
      const body = JSON.stringify(config, null, 2);
      return send(res, 200, body, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName('积分配置', 'json'))}`,
      });
    }

    if (type === 'events') {
      const rows = [['类别', '学生', '学科', '日期', '事项', '明细', '得分', '规则命中', '是否计分']];
      result.events.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).forEach(e => {
        rows.push([
          (core.CATEGORY_DEFS.find(d => d.key === e.cat) || {}).name || e.cat,
          e.student, e.subject, e.date, e.title, e.detail,
          e.points, e.hit, e.enabled ? '是' : '否',
        ]);
      });
      return send(res, 200, csv(rows), {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName('积分事件明细', 'csv'))}`,
      });
    }

    // points：学生 × 类别 汇总
    const cats = core.CATEGORY_DEFS.filter(d => {
      const c = config.categories.find(x => x.key === d.key);
      return c && c.enabled !== false;
    });
    const header = ['学生', '班级', ...cats.map(c => c.name), '合计'];
    const rows = [header];
    result.students.forEach(s => {
      rows.push([s.name, s.class, ...cats.map(c => s.byCat[c.key] || 0), s.total]);
    });
    rows.push([]);
    rows.push(['合计', '', ...cats.map(c => result.categoryStats[c.key].points || 0), result.totals.points]);
    rows.push(['说明', `统计范围：${result.range.preset === 'custom' ? result.range.from + ' ~ ' + result.range.to : result.range.preset}；基础分 ${config.global.baseScore}`]);
    return send(res, 200, csv(rows), {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName('学生积分试算', 'csv'))}`,
    });
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' });
}

/* ---------------------------- 静态页面 ---------------------------- */

function serveHtml(req, res) {
  fs.readFile(HTML_FILE, (err, buf) => {
    if (err) {
      return send(res, 500, '页面文件缺失：积分中心.html\n' + err.message, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
    }
    send(res, 200, buf, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
    });
  });
}

/* ---------------------------- 日志 ---------------------------- */

function pLog(msg) {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const line = `[${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(path.join(__dirname, '运行日志.log'), line + '\r\n', 'utf8'); } catch (e) {}
}

/* ---------------------------- 启动 ---------------------------- */

const requestGuard = require('../lib/http-guard')();
const server = http.createServer((req, res) => {
  if (!requestGuard(req, res)) return;
  req.setEncoding('utf8');   // 关键：跨包汉字安全解码（U+FFFD 事故教训）

  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);

  if (req.method === 'OPTIONS') {
    return send(res, 204, '', {
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
  }

  if (pathname === '/' || pathname === '/index.html' || pathname === '/积分中心.html') {
    return serveHtml(req, res);
  }

  if (pathname.startsWith('/api/')) {
    Promise.resolve(handleApi(req, res, url)).catch(err => {
      console.error('[积分中心] API 异常:', err);
      try { sendJson(res, 500, { ok: false, error: '服务器内部错误：' + err.message }); } catch (e) {}
    });
    return;
  }

  send(res, 404, '未找到：' + pathname, { 'Content-Type': 'text/plain; charset=utf-8' });
});

let ACTIVE_PORT = PORT;

function lanUrls() {
  const out = [];
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach(k => {
    (nets[k] || []).forEach(n => {
      if (n && n.family === 'IPv4' && !n.internal) out.push(`http://${n.address}:${ACTIVE_PORT}/`);
    });
  });
  return out;
}

/* Windows 上「127.0.0.1:端口」被别的程序占用时，绑 0.0.0.0 也能成功但访问会被抢走。
   所以先在 127.0.0.1 上探测一次：能连上就说明已被占用，自动换下一个端口。 */
function probeBusy(port) {
  return new Promise(resolve => {
    const sock = net.connect({ host: '127.0.0.1', port, timeout: 400 });
    const done = v => { try { sock.destroy(); } catch (e) {} resolve(v); };
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

async function pickPort(start) {
  for (let p = start; p < start + 20; p++) {
    const busy = await probeBusy(p);
    if (!busy) return p;
  }
  return start;
}

server.on('error', err => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`\n[积分中心] 端口 ${ACTIVE_PORT} 已被占用。`);
    console.error('  换个端口启动：set POINTS_PORT=8799 && node 积分中心\\points-server.js\n');
    process.exit(1);
  }
  console.error('[积分中心] 服务异常:', err);
});

async function start() {
  const port = PORT;
  if (port !== PORT) console.log(`[积分中心] 端口 ${PORT} 已被占用，自动改用 ${port}`);
  ACTIVE_PORT = port;
  server.listen(port, HOST, () => {
    console.log('');
    console.log('  积分中心 · 独立后台已启动');
    console.log('  ----------------------------------------');
    console.log(`  本机访问 : http://127.0.0.1:${port}/`);
    lanUrls().forEach(u => console.log(`  局域网   : ${u}`));
    console.log('  访问口令：见根目录 .local-secrets.json 的 center 字段');
    console.log(`  数据来源 : ${core.ROOT} 下的 教学数据_*.json（只读）`);
    console.log(`  配置存放 : ${path.relative(core.ROOT, core.CONFIG_FILE)}`);
    console.log('  ----------------------------------------');
    console.log('  主系统（8765）不受影响，可同时运行。');
    console.log('');
    pLog(`服务启动 port=${port} pid=${process.pid}`);
  });
}

start();

process.on('SIGINT', () => {
  pLog('服务停止（SIGINT）');
  server.close(() => process.exit(0));
});
