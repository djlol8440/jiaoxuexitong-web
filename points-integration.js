/**
 * 积分聚合模块（导师系统 ↔ 积分中心 ↔ 积分兑换系统）
 *
 * 三个系统的分工：
 *   · 积分中心（默认 :8787）—— 读取教学数据，按「积分配置」里 9 类规则试算得出每个学生的分数。
 *     这是**分数的权威来源**：老师改一条规则，所有人的分会跟着变，不需要手工调分。
 *   · 积分兑换系统（默认 :3000）—— 学生端的兑换/人工加减分，提供「兑换」数据（兑换次数、消耗积分）。
 *   · 导师系统（本项目）—— 只读，把上面两边的数据合起来展示给学生看。
 *
 * 数据获取原则：
 *   1. 分数一律取积分中心的试算结果（scores[].total）——**唯一口径**。
 *      手工加减分也写进积分中心（积分中心/手工调整.json），因此加上去之后
 *      总表、明细、积分中心页面三处数字天然一致，不再另存「兑换系统余额」。
 *   2. 「增减」取积分中心的事件明细，按日期窗口汇总（默认近 7 天），含手工调整。
 *   3. 「兑换」取积分兑换系统的兑换记录（只统计 status=done），仅作展示，
 *      不参与分数计算（兑换系统的 base/bonus 余额体系已废弃不用）。
 *   4. 积分中心不可用时分数显示为「—」并提示，绝不拿别的来源凑数。
 *
 * 写入范围：只通过积分中心 /api/manual 增删手工调整记录（积分中心自己落盘），
 * 不直接改任何 教学数据_*.json，也不碰积分兑换系统的数据文件。
 */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const PB = require('./points-bridge');

const ROOT = __dirname;

const CFG = {
  centerBase: process.env.POINTS_BASE_URL || 'http://127.0.0.1:8787',
  centerCode: '',                       // 留空则读 积分中心/访问口令.json
  exchangeBase: process.env.EXCHANGE_BASE_URL || 'http://127.0.0.1:3000',
  exchangeUser: '测试教师',
  exchangePass: require('./lib/local-secrets')('teacher'),
  exchangeCode: '',                     // 积分管理后台口令；留空则读 积分兑换系统/data/访问口令.json，最后兜底 [本地配置口令]
  timeout: 8000,
  cacheMs: 45 * 1000,                   // 聚合结果缓存，避免每次翻页都重算 2600+ 事件
  eventLimit: 5000,
};

let CENTER_SESS = { cookie: '', at: 0 };
let CACHE = { at: 0, data: null };

function init(opts) {
  Object.assign(CFG, opts || {});
  if (CFG.centerBase) CFG.centerBase = String(CFG.centerBase).replace(/\/+$/, '');
  CENTER_SESS = { cookie: '', at: 0 };
  CACHE = { at: 0, data: null };
  // 积分管理后台改为口令登录：优先显式配置，其次读 3000 的口令文件，最后兜底
  let exchCode = CFG.exchangeCode ? String(CFG.exchangeCode).trim() : '';
  if (!exchCode) {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(ROOT, '积分兑换系统', 'data', '访问口令.json'), 'utf8'));
      if (o && o.code) exchCode = String(o.code).trim();
    } catch (e) { /* 没有文件就用默认 */ }
  }
  if (!exchCode) exchCode = require('./lib/local-secrets')('exchange');
  PB.init({ base: CFG.exchangeBase, username: CFG.exchangeUser, password: CFG.exchangePass, code: exchCode });
}

/** 积分中心访问口令：优先用显式配置，其次读它的口令文件（口令被改也能跟上） */
function centerCode() {
  if (CFG.centerCode) return String(CFG.centerCode).trim();
  try {
    const f = path.join(ROOT, '积分中心', '访问口令.json');
    const o = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (o && o.code) return String(o.code).trim();
  } catch (e) { /* 没有文件就用默认 */ }
  return require('./lib/local-secrets')('center');
}

/* ------------------------------------------------------------------ */
/* 积分中心 HTTP 客户端（Cookie 会话，401 自动重登）                   */
/* ------------------------------------------------------------------ */

function centerCall(method, p, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(CFG.centerBase + p); } catch (e) { return reject(new Error('积分中心地址无效：' + CFG.centerBase)); }
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = { Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(payload.length);
    }
    if (CENTER_SESS.cookie) headers.Cookie = CENTER_SESS.cookie;
    const req = http.request({
      host: u.hostname, port: u.port || 80, path: u.pathname + (u.search || ''), method, headers,
    }, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', c => { buf += c; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(buf); } catch (e) { /* 非 JSON */ }
        const sc = res.headers['set-cookie'];
        if (sc) {
          for (const line of [].concat(sc)) {
            const m = /(?:^|;\s*)jfzx_sess=([^;]+)/.exec(line);
            if (m && m[1]) CENTER_SESS = { cookie: 'jfzx_sess=' + m[1], at: Date.now() };
          }
        }
        resolve({ status: res.statusCode, json: j, text: j ? null : String(buf).slice(0, 300) });
      });
    });
    req.on('error', e => reject(new Error('连接积分中心失败（' + CFG.centerBase + '）：' + e.message)));
    req.setTimeout(CFG.timeout, () => { req.destroy(new Error('积分中心响应超时')); });
    if (payload) req.write(payload);
    req.end();
  });
}

async function centerLogin(force) {
  // 积分中心会话 12 小时有效，这里按 8 小时续期一次
  if (!force && CENTER_SESS.cookie && Date.now() - CENTER_SESS.at < 8 * 3600 * 1000) return;
  const r = await centerCall('POST', '/api/login', { code: centerCode() });
  if (!r.json || !r.json.ok) {
    throw new Error('积分中心登录失败：' + ((r.json && r.json.error) || r.text || ('HTTP ' + r.status)));
  }
  if (!CENTER_SESS.cookie) throw new Error('积分中心登录成功但未返回会话 Cookie');
}

async function centerGet(p) {
  await centerLogin();
  let r = await centerCall('GET', p);
  if (r.status === 401) {
    await centerLogin(true);
    r = await centerCall('GET', p);
  }
  if (!r.json) throw new Error('积分中心返回异常：' + (r.text || ('HTTP ' + r.status)));
  if (r.json.ok === false) throw new Error(r.json.error || '积分中心返回失败');
  return r.json;
}

/** 带自动重登的写请求 */
async function centerPost(method, p, body) {
  await centerLogin();
  let r = await centerCall(method, p, body);
  if (r.status === 401) {
    await centerLogin(true);
    r = await centerCall(method, p, body);
  }
  if (!r.json) throw new Error('积分中心返回异常：' + (r.text || ('HTTP ' + r.status)));
  if (r.json.ok === false) {
    const e = new Error(r.json.error || '积分中心返回失败');
    e.code = r.status;
    throw e;
  }
  return r.json;
}

/* ------------------------------------------------------------------ */
/* 手工加减分（唯一写入口：积分中心 /api/manual）                     */
/* ------------------------------------------------------------------ */

/** 预设原因清单（带建议分值），供导师系统弹窗下拉用 */
let REASONS_CACHE = { at: 0, list: null };
async function getReasons() {
  if (REASONS_CACHE.list && Date.now() - REASONS_CACHE.at < 10 * 60 * 1000) return REASONS_CACHE.list;
  try {
    const j = await centerGet('/api/manual/reasons');
    REASONS_CACHE = { at: Date.now(), list: Array.isArray(j.reasons) ? j.reasons : [] };
  } catch (e) {
    REASONS_CACHE = { at: Date.now(), list: [] };
  }
  return REASONS_CACHE.list;
}

/**
 * 加/扣分。写进积分中心，立刻影响该生总分与明细。
 * @param {{student:string, points:number, reason?:string, note?:string, date?:string, by?:string}} rec
 */
async function adjust(rec) {
  const b = rec || {};
  const j = await centerPost('POST', '/api/manual', {
    student: String(b.student || '').trim(),
    points: Number(b.points),
    reason: String(b.reason || '').trim(),
    note: String(b.note || '').trim(),
    date: String(b.date || '').trim(),
    by: String(b.by || '').trim(),
  });
  CACHE = { at: 0, data: null };
  return j.record || null;
}

/** 撤销一条手工记录 */
async function revoke(id, by) {
  const j = await centerPost('DELETE', '/api/manual?id=' + encodeURIComponent(String(id || '')) +
    '&by=' + encodeURIComponent(String(by || '')), null);
  CACHE = { at: 0, data: null };
  return j.record || null;
}

/** 某学生（或全部）的手工调整记录 */
async function manualList(student, includeDeleted) {
  const p = '/api/manual?includeDeleted=' + (includeDeleted ? '1' : '0') +
    (student ? '&student=' + encodeURIComponent(student) : '');
  const j = await centerPost('GET', p, null);
  return Array.isArray(j.list) ? j.list : [];
}

/* ------------------------------------------------------------------ */
/* 取数                                                               */
/* ------------------------------------------------------------------ */

function dayStr(d) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
/** 从今天往前第 n 天（n=0 是今天） */
function daysAgo(n) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return dayStr(d);
}

/** 积分中心：试算分数 + 类别定义 + 完整配置（含各类别分值） */
async function fetchCenterMeta() {
  const j = await centerGet('/api/meta');
  return {
    scores: Array.isArray(j.scores) ? j.scores : [],
    categories: Array.isArray(j.categories) ? j.categories : [],
    config: j.config || null,
    totals: j.totals || null,
    generatedAt: (j.snapshot && j.snapshot.generatedAt) || null,
    serverTime: j.serverTime || null,
    snapshotCounts: (j.snapshot && j.snapshot.counts) || null,
  };
}

/* ------------------------------------------------------------------ */
/* 作业加减分规则：以积分中心「作业完成」类别的配置为准               */
/* ------------------------------------------------------------------ */

const HW_DEFAULT = { excellent: 4, done: 2, poor: 1, late: 0, leave: 0, miss: -1 };
let HW_CACHE = { at: 0, data: null };

/**
 * 取作业状态 → 分值映射。积分中心是唯一配置来源（老师改一次分值，
 * 主系统新登记的作业积分立即跟着变）；连不上才回落到主系统内置默认值。
 * @returns {{ok:boolean, source:'center'|'default', enabled:boolean, map:object, items:Array, updatedAt:string, error:string}}
 */
async function getHwRules() {
  if (HW_CACHE.data && Date.now() - HW_CACHE.at < 30 * 1000) return HW_CACHE.data;

  const map = Object.assign({}, HW_DEFAULT);
  let source = 'default', items = [], enabled = true, updatedAt = null, error = '';
  try {
    const meta = await fetchCenterMeta();
    const cfg = meta.config || {};
    const cat = (cfg.categories || []).find(c => c && c.key === 'homework');
    if (!cat) {
      error = '积分中心配置里没有「作业完成」类别';
    } else {
      enabled = cat.enabled !== false;
      items = (cat.items || []).map(i => ({
        key: i.key, label: i.label, points: Number(i.points) || 0, enabled: i.enabled !== false,
      }));
      // 只要配置里有的状态就用配置的分值（没列出的状态保留默认）
      items.forEach(i => { if (Object.prototype.hasOwnProperty.call(map, i.key)) map[i.key] = i.enabled ? i.points : 0; });
      if (!enabled) Object.keys(map).forEach(k => { map[k] = 0; });   // 类别停用 → 作业不计分
      source = 'center';
      updatedAt = (cfg.meta && cfg.meta.updatedAt) || meta.generatedAt || null;
    }
  } catch (e) {
    error = e.message;
  }

  const out = { ok: source === 'center', source, enabled, map, items, updatedAt, error };
  HW_CACHE = { at: Date.now(), data: out };
  return out;
}


/** 积分中心：全部事件（用于算每个人的近 N 天增减） */
async function fetchCenterEvents() {
  const j = await centerGet('/api/events?limit=' + CFG.eventLimit + '&range=all');
  return Array.isArray(j.events) ? j.events : [];
}

/** 积分兑换系统：学生余额 + 兑换记录 + 商品目录（任一失败都只影响兑换列） */
async function fetchExchange() {
  const out = { students: new Map(), redemptions: new Map(), redemptionList: [], catalog: [], points: 0, ok: false, error: '' };
  try {
    const map = await PB.getStudents();
    out.students = map;
    out.ok = true;
  } catch (e) {
    out.error = e.message;
  }
  try {
    const r = await PB.getRedemptions();
    out.redemptionList = r.list || [];
    out.points = r.totalCost || 0;
    r.list.forEach(x => {
      if (!x || x.status !== 'done' || !x.studentName) return;
      const k = PB.normName(x.studentName);
      const cur = out.redemptions.get(k) || { count: 0, cost: 0, last: '' };
      cur.count += 1;
      cur.cost += Number(x.cost) || 0;
      const t = String(x.createdAt || '');
      if (t > cur.last) cur.last = t;
      out.redemptions.set(k, cur);
    });
  } catch (e) {
    if (!out.error) out.error = e.message;
  }
  try {
    out.catalog = await PB.getCatalog();
  } catch (e) { /* 目录只用于展示，失败不影响 */ }
  return out;
}

/* ------------------------------------------------------------------ */
/* 聚合                                                               */
/* ------------------------------------------------------------------ */

function emptyDelta() {
  return { net: 0, add: 0, deduct: 0, count: 0 };
}

/** 按学生 + 日期窗口汇总事件 */
function foldEvents(events, since) {
  const map = new Map();
  events.forEach(e => {
    if (!e || !e.student) return;
    if (e.enabled === false) return;                  // 该类别被停用，不计分
    const date = String(e.date || '');
    if (since && date && date < since) return;
    if (since && !date) return;
    const p = Number(e.points) || 0;
    if (!p) return;
    const key = PB.normName(e.student);
    const cur = map.get(key) || emptyDelta();
    cur.count += 1;
    if (p > 0) cur.add += p; else cur.deduct += p;
    map.set(key, cur);
  });
  map.forEach(v => { v.net = Math.round((v.add + v.deduct) * 10) / 10; v.add = Math.round(v.add * 10) / 10; v.deduct = Math.round(v.deduct * 10) / 10; });
  return map;
}

/**
 * 聚合总表。结果按姓名索引，供 attach() 挂到学生名单上。
 * @param {{days?:number, force?:boolean}} opts
 */
async function buildAggregate(opts) {
  const o = opts || {};
  const days = Math.max(1, Math.min(365, Number(o.days) || 7));
  if (!o.force && CACHE.data && Date.now() - CACHE.at < CFG.cacheMs) return CACHE.data;

  const data = {
    ok: true,
    days,
    updatedAt: new Date().toISOString(),
    byName: new Map(),
    redeem: new Map(),
    categories: [],
    sources: {
      center: { ok: false, students: 0, events: 0, error: '' },
      exchange: { ok: false, students: 0, redemptions: 0, error: '' },
    },
    totals: { students: 0, points: 0, avg: 0 },
  };

  let scores = [];
  let events = [];

  // ---- 积分中心（分数的权威来源）----
  try {
    const meta = await fetchCenterMeta();
    scores = meta.scores;
    data.categories = meta.categories;
    events = await fetchCenterEvents();
    data.sources.center = {
      ok: true, students: scores.length, events: events.length,
      generatedAt: meta.generatedAt, counts: meta.snapshotCounts, error: '',
    };
  } catch (e) {
    data.sources.center.error = e.message;
  }

  // ---- 积分兑换系统（兑换 + 余额兜底）----
  const ex = await fetchExchange();
  data.sources.exchange = {
    ok: ex.ok, students: ex.students.size, redemptions: ex.redemptionList.length,
    catalog: ex.catalog.length, error: ex.error,
  };

  // ---- 近 N 天 / 近 30 天增减 ----
  const sinceN = daysAgo(days - 1);
  const since30 = daysAgo(29);
  const winN = foldEvents(events, sinceN);
  const win30 = foldEvents(events, since30);

  // ---- 合并（分数只有一个来源：积分中心试算）----
  scores.forEach(s => {
    if (!s || !s.name) return;
    const k = PB.normName(s.name);
    const dN = winN.get(k) || emptyDelta();
    const d30 = win30.get(k) || emptyDelta();
    data.byName.set(k, {
      name: s.name,
      points: Number(s.total) || 0,                  // 积分中心试算总分（唯一口径，含手工调整）
      pointsSource: 'center',
      raw: Number(s.raw) || 0,
      byCat: s.byCat || {},
      catCount: s.catCount || {},
      eventCount: Number(s.eventCount) || 0,
      delta: { days, net: dN.net, add: dN.add, deduct: dN.deduct, count: dN.count },
      delta30: { days: 30, net: d30.net, add: d30.add, deduct: d30.deduct, count: d30.count },
      frozen: false,
    });
  });

  // 兑换记录独立挂一份（只用于「兑换」列，不参与分数）
  data.redeem = ex.redemptions;

  const all = Array.from(data.byName.values());
  const enabled = data.sources.center.ok ? all.filter(s => s.pointsSource === 'center') : all;
  data.totals = {
    students: enabled.length,
    points: Math.round(enabled.reduce((a, s) => a + s.points, 0) * 10) / 10,
    avg: enabled.length ? Math.round(enabled.reduce((a, s) => a + s.points, 0) / enabled.length * 10) / 10 : 0,
  };

  CACHE = { at: Date.now(), data };
  return data;
}

/**
 * 把聚合结果挂到学生名单上（名单由调用方提供，通常是教学系统的全量学生）。
 * 没匹配到积分数据的学生也会返回，points 为 null —— 前端显示「—」而不是漏掉这个人。
 */
function attach(students, agg) {
  const list = Array.isArray(students) ? students : [];
  const a = agg || { byName: new Map(), redeem: new Map() };
  const redeem = a.redeem || new Map();
  return list.map(s => {
    const k = PB.normName(s && s.name);
    const p = a.byName.get(k) || null;
    const rd = redeem.get(k) || null;
    return {
      name: s.name,
      classes: s.classes || (s.class ? [s.class] : []),
      points: p ? p.points : null,
      pointsSource: p ? p.pointsSource : 'none',
      raw: p ? p.raw : null,
      eventCount: p ? p.eventCount : 0,
      delta: p ? p.delta : null,
      delta30: p ? p.delta30 : null,
      redeemCount: rd ? rd.count : 0,
      redeemPoints: rd ? rd.cost : 0,
      redeemLast: rd ? rd.last : '',
      orphan: !!(s && s.orphan),
    };
  }).sort((x, y) => {
    const a1 = x.points == null ? -Infinity : x.points;
    const b1 = y.points == null ? -Infinity : y.points;
    if (b1 !== a1) return b1 - a1;
    return String(x.name).localeCompare(String(y.name), 'zh');
  });
}

/**
 * 单个学生的积分明细：事件时间线 + 分类汇总 + 兑换记录。
 * @param {string} name
 */
async function getDetail(name, opts) {
  const raw = String(name || '').trim();
  if (!raw) throw new Error('缺少学生姓名');
  const key = PB.normName(raw);
  const o = opts || {};
  const days = Math.max(1, Math.min(365, Number(o.days) || 7));

  const out = {
    ok: true, name: raw, days,
    points: null, pointsSource: 'none', raw: null, byCat: {}, catCount: {}, eventCount: 0,
    delta: emptyDelta(), delta30: emptyDelta(),
    categories: [], events: [], redemptionList: [], catalog: [],
    exchange: null, sources: { center: { ok: false, error: '' }, exchange: { ok: false, error: '' } },
    updatedAt: new Date().toISOString(),
  };

  // ---- 积分中心明细 ----
  try {
    const j = await centerGet('/api/student?name=' + encodeURIComponent(raw));
    const stu = j.student || {};
    out.points = Number(stu.total) || 0;
    out.pointsSource = 'center';
    out.raw = Number(stu.raw) || 0;
    out.byCat = stu.byCat || {};
    out.catCount = stu.catCount || {};
    out.eventCount = Number(stu.eventCount) || 0;
    out.sources.center.ok = true;

    const catName = {};
    try {
      const meta = await fetchCenterMeta();
      out.categories = meta.categories.map(c => ({ key: c.key, name: c.name, icon: c.icon, tone: c.tone }));
      meta.categories.forEach(c => { catName[c.key] = c.name; });
    } catch (e) { /* 类别名拿不到就用 key */ }

    const groups = j.groups || {};
    const rows = [];
    Object.keys(groups).forEach(cat => {
      (groups[cat] || []).forEach(r => {
        rows.push({
          id: r.id || '',
          date: String(r.date || ''),
          cat, catName: catName[cat] || cat,
          sub: r.sub || '',
          subject: r.subject || '',
          title: r.title || '',
          detail: r.detail || '',
          points: Number(r.points) || 0,
          enabled: r.enabled !== false,
          hit: r.hit || '',
        });
      });
    });
    rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    out.events = rows;

    const sinceN = daysAgo(days - 1);
    const since30 = daysAgo(29);
    // 与总表的 foldEvents 保持同一套口径：停用类别不计分、无日期的记录不参与时间窗统计
    const acc = (since) => {
      const d = emptyDelta();
      rows.forEach(r => {
        if (!r.enabled || !r.points) return;
        if (since && (!r.date || r.date < since)) return;
        d.count += 1;
        if (r.points > 0) d.add += r.points; else d.deduct += r.points;
      });
      d.net = Math.round((d.add + d.deduct) * 10) / 10;
      d.add = Math.round(d.add * 10) / 10;
      d.deduct = Math.round(d.deduct * 10) / 10;
      return d;
    };
    out.delta = Object.assign(acc(sinceN), { days });
    out.delta30 = Object.assign(acc(since30), { days: 30 });
  } catch (e) {
    out.sources.center.error = e.message;
  }

  // ---- 积分兑换系统：只取兑换记录（分数不来自这里）----
  try {
    const ex = await fetchExchange();
    out.sources.exchange.ok = ex.ok;
    if (!ex.ok) out.sources.exchange.error = ex.error;
    out.catalog = ex.catalog.filter(c => c && c.enabled !== false).map(c => ({
      id: c.id, name: c.name, cost: Number(c.cost) || 0, icon: c.icon || '', note: c.note || '',
    }));
    out.redemptionList = ex.redemptionList
      .filter(r => PB.normName(r.studentName) === key)
      .map(r => ({
        id: r.id, rewardName: r.rewardName, cost: Number(r.cost) || 0,
        status: r.status || 'done', createdAt: r.createdAt || '', cancelledAt: r.cancelledAt || '',
      }))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    // 兑换净消耗：仅作展示，不再提供「兑换余额」概念
    const used = out.redemptionList.filter(r => r.status === 'done').reduce((a, r) => a + r.cost, 0);
    out.redeemUsed = used;
    out.redeemCount = out.redemptionList.filter(r => r.status === 'done').length;
  } catch (e) {
    out.sources.exchange.error = e.message;
  }

  // ---- 手工调整记录（供明细页撤销用；含已撤销）----
  try {
    out.manualRecords = await manualList(raw, true);
  } catch (e) {
    out.manualRecords = [];
    out.sources.center.manualError = e.message;
  }

  return out;
}

/** 健康检查：两个数据源各自能不能连上 */
async function health() {
  const out = { center: null, exchange: null };
  const t0 = Date.now();
  try {
    const m = await fetchCenterMeta();
    out.center = { ok: true, students: m.scores.length, latencyMs: Date.now() - t0 };
  } catch (e) {
    out.center = { ok: false, error: e.message };
  }
  out.exchange = await PB.health();
  return out;
}

/** 清缓存（配置或数据变更后调用） */
/* 兑换（透传 points-bridge，走兑换系统 3000 的老师账号会话）
   3000 的这些接口都把业务数据包在 data 里（ok(res,{...})），这里统一解包成顶层字段 */
const unwrap = r => (r && r.data && typeof r.data === 'object') ? r.data : r;
async function getCatalog() { return PB.getCatalog(); }
async function redeemFor(name, rewardId, operator) {
  const r = await PB.redeemFor(name, rewardId, operator);
  CACHE.at = 0;
  return unwrap(r);
}
async function redeemCustom(name, itemName, cost, note, operator) {
  const r = await PB.redeemCustom(name, itemName, cost, note, operator);
  CACHE.at = 0;
  return unwrap(r);
}
async function approveRedemption(id, operator) { const r = await PB.approveRedemption(id, operator); CACHE.at = 0; return unwrap(r); }
async function rejectRedemption(id, operator) { const r = await PB.rejectRedemption(id, operator); CACHE.at = 0; return unwrap(r); }
async function cancelRedemption(id, operator) { const r = await PB.cancelRedemption(id, operator); CACHE.at = 0; return unwrap(r); }
async function pendingRedemptions() { return PB.getPendingRedemptions(); }

/* 导师月度加分额度（存积分中心配置，admin 可按人覆盖默认 200） */
async function quotaInfo(by) {
  const j = await centerGet('/api/quota?by=' + encodeURIComponent(by || ''));
  return { month: j.month, used: j.used, quota: j.quota, remain: j.remain, exhausted: !!j.exhausted };
}
async function quotaSet(teacher, quota) { return centerPost('POST', '/api/quota', { teacher, quota }); }
async function quotaList(names) { return centerPost('POST', '/api/quota/list', { names }); }
/** 近期已批准的兑换（供导师撤回） */
async function recentRedemptions() {
  const { list } = await PB.getRedemptions('all');
  return (list || []).filter(r => r && r.status === 'done').slice(0, 10);
}

function clearCache() { CACHE = { at: 0, data: null }; }

module.exports = {
  init, health, buildAggregate, attach, getDetail, clearCache,
  fetchCenterMeta, fetchCenterEvents, fetchExchange,
  adjust, revoke, manualList, getReasons, getHwRules,
  getCatalog, redeemFor, redeemCustom, approveRedemption, rejectRedemption, cancelRedemption, pendingRedemptions, recentRedemptions,
  quotaInfo, quotaSet, quotaList,
  HW_DEFAULT,
  CFG,
};
