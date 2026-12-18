'use strict';
/**
 * usagecore.js —— 账号使用情况「采集 + 聚合」内核
 *
 * 解决的问题：管理员需要统一查看所有账号的使用情况（登录次数、首次/最近登录、
 * 累计在线时长、输入信息量、产生的数据量、使用趋势、下钻明细）。
 *
 * 设计原则：
 *  1. 单文件 JSON 持久化（教学数据_统计.json），全内存读写 + 节流落盘，零依赖；
 *  2. 只记录「必要的聚合量 + 滚动明细」，明细表有上限，避免文件无限膨胀；
 *  3. 采集点集中在本模块的几个函数里，业务代码只需一行调用，不污染主流程；
 *  4. 任何采集异常都不允许影响主业务（全部 try/catch 吞掉）。
 *
 * 统计口径（重要，前端「口径说明」与此处保持一致）：
 *  · 登录次数      POST /api/auth 校验成功的次数；登录失败单独计数。
 *  · 首次/最近登录 以服务端成功签发会话的时间戳为准（东八区显示）。
 *  · 累计在线时长  客户端每 60 秒发一次心跳；服务端把「本次心跳 - 上次心跳」的差值
 *                 累加进在线时长，单次差值上限 150 秒（超出按 150 秒计，避免挂机虚增）。
 *                 会话超过 10 分钟无心跳即判定结束（结束时刻 = 最后一次心跳）。
 *                 → 该指标的含义是「页面打开且联网存活的时长」，不是后台驻留时长。
 *  · 提交条数      成功写入数据的接口调用次数（学科数据 / 导师数据 / 公共数据 / 站内信 / AI）。
 *  · 输入字数      每次写库时，与上一版本相比「新增或发生变化」的文本字段的字符数合计。
 *  · 记录数        每次写库时，与上一版本相比「新增或修改」的条目数
 *                 （数组按位置比对，对象按键比对，容器内不再重复计数）。
 *  · 存储净增      写库前后目标数据文件的大小差值（字节），可为负（删数据时）。
 *  · 当前占用      该账号所负责数据文件的当前体积（查询时实时统计）。
 */

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const FILE = path.join(ROOT, '教学数据_统计.json');

const EVENT_CAP    = 20000;   // 明细流水保留上限（滚动淘汰最旧的）
const SESSION_CAP  = 3000;    // 已结束会话保留上限
const ADMINOP_CAP  = 2000;    // 管理员操作留痕上限
const HEARTBEAT_MS = 60000;   // 前端心跳间隔（与前端常量保持一致）
const MAX_TICK_MS  = 150000;  // 单次心跳最多计入的在线时长
const IDLE_END_MS  = 10 * 60 * 1000; // 会话静默多久判定结束
const SAVE_DEBOUNCE_MS = 2500;

/* 一个日聚合桶的骨架 */
function bucket() {
  return { logins: 0, fails: 0, onlineMs: 0, submits: 0, inputChars: 0, records: 0, bytes: 0, aiCalls: 0, mails: 0 };
}
const BUCKET_KEYS = Object.keys(bucket());

let db = { v: 1, accounts: {}, daily: {}, events: [], sessionsLog: [], adminOps: [] };
const sessions = Object.create(null);   // 活跃会话（内存中，重启后不计，符合预期）
let dirty = false;
let flushTimer = null;

/* ------------------------------------------------------------------ 持久化 */

function load() {
  try {
    if (fs.existsSync(FILE)) {
      const o = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (o && typeof o === 'object') {
        db = Object.assign({ v: 1, accounts: {}, daily: {}, events: [], sessionsLog: [], adminOps: [] }, o);
      }
    }
  } catch (e) {
    // 文件损坏：以空库启动，旧文件保留供人工排查
    try {
      const bad = FILE + '.broken-' + Date.now();
      fs.renameSync(FILE, bad);
    } catch (e2) { /* 忽略 */ }
    db = { v: 1, accounts: {}, daily: {}, events: [], sessionsLog: [], adminOps: [] };
  }
  db.accounts = db.accounts || {};
  db.daily = db.daily || {};
  db.events = Array.isArray(db.events) ? db.events : [];
  db.sessionsLog = Array.isArray(db.sessionsLog) ? db.sessionsLog : [];
  db.adminOps = Array.isArray(db.adminOps) ? db.adminOps : [];
  return db;
}

function flush(immediate) {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!dirty) return;
  const write = () => {
    try {
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db), 'utf8');
      fs.renameSync(tmp, FILE);
      dirty = false;
    } catch (e) { /* 落盘失败不阻断业务 */ }
  };
  if (immediate) write();
  else flushTimer = setTimeout(write, SAVE_DEBOUNCE_MS);
}

/* ------------------------------------------------------------------ 工具 */

function dateKey(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** IP 脱敏：IPv4 只保留前两段，其余打码 */
function maskIp(ip) {
  const s = String(ip || '');
  if (!s) return '—';
  const v4 = s.split('.');
  if (v4.length === 4) return `${v4[0]}.${v4[1]}.*.*`;
  return s.length > 6 ? s.slice(0, 6) + '***' : '***';
}

/** 递归统计字符串叶子节点的字符数（用于「输入字数」），带上限防止大对象拖慢 */
function textLenDeep(v, cap) {
  const lim = cap || 5000;
  let n = 0;
  const walk = (x, depth) => {
    if (n >= lim || depth > 6) return;
    if (typeof x === 'string') { n += x.trim().length; return; }
    if (!x || typeof x !== 'object') return;
    const list = Array.isArray(x) ? x : Object.values(x);
    for (const it of list) { walk(it, depth + 1); if (n >= lim) break; }
  };
  walk(v, 0);
  return Math.min(n, lim);
}

/**
 * 计算一次写库操作的「输入量」：与上版本相比新增/变化的条目数与文本字数。
 * @returns {{records:number, chars:number}}
 */
function diffWrite(oldObj, newObj) {
  let records = 0, chars = 0;
  const LIMIT_RECORDS = 2000, LIMIT_CHARS = 200000;

  const eq = (a, b) => {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
  };

  function walk(oa, ob, depth) {
    if (records >= LIMIT_RECORDS || chars >= LIMIT_CHARS) return;
    if (!ob || typeof ob !== 'object') return;

    if (Array.isArray(ob)) {
      const oaArr = Array.isArray(oa) ? oa : [];
      const n = Math.max(ob.length, oaArr.length);
      for (let i = 0; i < n; i++) {
        const vb = ob[i];
        if (i >= ob.length) continue;                 // 删除不计入输入量
        const va = i < oaArr.length ? oaArr[i] : undefined;
        if (va === undefined) {                       // 新增条目
          records++; chars += textLenDeep(vb);
        } else if (!eq(va, vb)) {                     // 修改条目
          records++; chars += textLenDeep(vb);
        }
      }
      return;                                          // 不深入元素内部，避免重复计数
    }

    for (const k of Object.keys(ob)) {
      const vb = ob[k];
      const va = (oa && typeof oa === 'object' && !Array.isArray(oa)) ? oa[k] : undefined;
      if (va === undefined) {                          // 新字段/新记录容器
        if (vb && typeof vb === 'object') walk(undefined, vb, depth + 1);
        else { records++; chars += String(vb == null ? '' : vb).trim().length; }
      } else if (!eq(va, vb)) {
        if (vb && typeof vb === 'object') walk(va && typeof va === 'object' ? va : {}, vb, depth + 1);
        else { records++; chars += String(vb == null ? '' : vb).trim().length; }
      }
    }
  }
  try { walk(oldObj, newObj, 0); } catch (e) { /* 兜底 */ }
  return { records: Math.min(records, LIMIT_RECORDS), chars: Math.min(chars, LIMIT_CHARS) };
}

/* ------------------------------------------------------------------ 采集 */

function ensureAccount(id, role) {
  if (!id) return null;
  let a = db.accounts[id];
  if (!a) {
    a = db.accounts[id] = Object.assign(bucket(), bucket0());
  }
  if (role) a.role = role;
  return a;
}
function bucket0() { return { role: '', firstLogin: 0, lastLogin: 0, sessions: 0 }; }

function addTo(acctId, patch, ts) {
  if (!acctId) return;
  const key = dateKey(ts || Date.now());
  ensureAccount(acctId);
  const d = db.daily[acctId] || (db.daily[acctId] = {});
  const b = d[key] || (d[key] = bucket());
  const a = db.accounts[acctId];
  for (const k of BUCKET_KEYS) {
    const v = Number(patch[k]) || 0;
    if (!v) continue;
    b[k] = (b[k] || 0) + v;
    a[k] = (a[k] || 0) + v;   // 全周期累计（可为负，如删数据导致 bytes 减少）
  }
  dirty = true;
}

function addEvent(ev) {
  db.events.push(ev);
  if (db.events.length > EVENT_CAP) db.events.splice(0, db.events.length - EVENT_CAP);
  dirty = true;
}

/** 登录：ok=true 成功，ok=false 失败 */
function noteLogin(id, role, ok, ip, ua) {
  const now = Date.now();
  const a = ensureAccount(id, role);
  if (ok) {
    if (!a.firstLogin) a.firstLogin = now;
    a.lastLogin = now;
    a.lastIp = ip || '';
    addTo(id, { logins: 1 }, now);
    addEvent({ t: now, account: id, role: role || '', type: 'LOGIN', detail: '登录成功', ip: maskIp(ip) });
  } else {
    addTo(id, { fails: 1 }, now);
    addEvent({ t: now, account: id, role: role || '', type: 'LOGIN_FAIL', detail: '密码错误', ip: maskIp(ip) });
  }
  dirty = true;
  flush();
}

/** 会话开始（登录成功时调用） */
function sessionStart(sid, id, role, ip, ua) {
  if (!sid) return;
  sessions[sid] = { account: id, role: role || '', start: Date.now(), last: Date.now(), onlineMs: 0, beats: 0, submits: 0, ip: ip || '' };
}

/** 心跳：累加在线时长 */
function sessionBeat(sid) {
  const s = sessions[sid];
  if (!s) return null;
  const now = Date.now();
  // 首次心跳：登录到第一次心跳之间的时间，按上限计入
  const tick = Math.min(now - s.last, MAX_TICK_MS);
  if (tick > 0) {
    s.onlineMs += tick;
    addTo(s.account, { onlineMs: tick }, now);
  }
  s.beats++;
  s.last = now;
  dirty = true;
  return s;
}

/** 会话结束（登出 / 静默超时 / 被踢下线） */
function sessionEnd(sid, reason) {
  const s = sessions[sid];
  if (!s) return null;
  delete sessions[sid];
  const now = Date.now();
  // 最后一次心跳之后到现在的这段时间不计入（视为已离开但未通知服务端）
  db.sessionsLog.push({
    account: s.account, role: s.role, start: s.start, end: Math.min(now, s.last),
    onlineMs: s.onlineMs, beats: s.beats, submits: s.submits, reason: reason || 'logout'
  });
  if (db.sessionsLog.length > SESSION_CAP) db.sessionsLog.splice(0, db.sessionsLog.length - SESSION_CAP);
  dirty = true;
  return s;
}

/** 定期清理静默会话 */
function pruneSessions() {
  const now = Date.now();
  let n = 0;
  for (const sid of Object.keys(sessions)) {
    if (now - sessions[sid].last > IDLE_END_MS) { sessionEnd(sid, 'idle'); n++; }
  }
  if (n) dirty = true;
  return n;
}

/** 当前在线（心跳在 3 分钟内）的会话列表 */
function liveSessions() {
  const now = Date.now();
  return Object.keys(sessions)
    .filter(sid => now - sessions[sid].last <= IDLE_END_MS)
    .map(sid => Object.assign({ sid: sid.slice(0, 8) }, sessions[sid]));
}

/**
 * 写数据：记录提交条数 / 输入字数 / 记录数 / 存储净增
 * @param {string} id 账号
 * @param {string} role 角色
 * @param {object} info { label, before:{records,chars}, bytes }
 */
function recordWrite(id, role, info) {
  const now = Date.now();
  const i = info || {};
  const s = ensureAccount(id, role);
  addTo(id, {
    submits: 1,
    inputChars: Math.max(0, Number(i.chars) || 0),
    records: Math.max(0, Number(i.records) || 0),
    bytes: Number(i.bytes) || 0
  }, now);
  addEvent({
    t: now, account: id, role: role || '', type: 'SAVE', detail: i.label || '数据保存',
    chars: Math.max(0, Number(i.chars) || 0),
    records: Math.max(0, Number(i.records) || 0),
    bytes: Number(i.bytes) || 0
  });
  // 归属到活跃会话的提交计数
  try {
    for (const sid of Object.keys(sessions)) {
      if (sessions[sid].account === id) sessions[sid].submits++;
    }
  } catch (e) { /* 忽略 */ }
  dirty = true;
}

/** 通用计数：AI 调用、站内信等 */
function count(id, role, type, patch, detail) {
  const now = Date.now();
  ensureAccount(id, role);
  addTo(id, patch || {}, now);
  addEvent(Object.assign({ t: now, account: id, role: role || '', type: type }, patch || {}, { detail: detail || '' }));
  dirty = true;
  return true;
}

/** 管理员操作留痕（查询/导出/改他人数据等敏感行为） */
function adminOp(id, role, op, detail) {
  const now = Date.now();
  db.adminOps.push({ t: now, account: id, role: role || '', op: op, detail: detail || '' });
  if (db.adminOps.length > ADMINOP_CAP) db.adminOps.splice(0, db.adminOps.length - ADMINOP_CAP);
  dirty = true;
  return true;
}

/* ------------------------------------------------------------------ 聚合查询 */

/** 生成 [fromTs, toTs] 覆盖的所有日期键（升序） */
function dateKeysBetween(fromTs, toTs) {
  const keys = [];
  const DAY = 24 * 60 * 60 * 1000;
  let t = new Date(fromTs); t.setHours(0, 0, 0, 0);
  const end = new Date(toTs); end.setHours(0, 0, 0, 0);
  let guard = 0;
  while (t.getTime() <= end.getTime() && guard++ < 3660) {
    keys.push(dateKey(t.getTime()));
    t = new Date(t.getTime() + DAY);
  }
  return keys;
}

function emptyStat() {
  const o = bucket();
  o.activeDays = 0;
  return o;
}

/**
 * 某个账号在给定日期区间内的聚合结果。
 * @param {string} id
 * @param {string[]|null} keys 日期键数组；传 null 表示「全部时间」（直接取全周期累计）
 */
function aggregate(id, keys) {
  const out = emptyStat();
  const a = db.accounts[id];
  if (!a) return out;
  if (keys === null) {
    for (const k of BUCKET_KEYS) out[k] = Number(a[k]) || 0;
    out.activeDays = Object.keys(db.daily[id] || {}).length;
    return out;
  }
  const d = db.daily[id] || {};
  for (const k of keys) {
    const v = d[k];
    if (!v) continue;
    out.activeDays++;
    for (const f of BUCKET_KEYS) out[f] += Number(v[f]) || 0;
  }
  return out;
}

/**
 * 使用趋势：按天汇总
 * @param {string[]} keys 日期键数组
 * @param {string[]|string|null} ids 限定账号（数组/单个/null 表示全部）
 */
function trend(keys, ids) {
  const list = Array.isArray(ids) ? ids : (ids ? [ids] : Object.keys(db.daily));
  const series = [];
  for (const k of keys) {
    const s = bucket();
    let acc = 0;
    for (const a of list) {
      const v = (db.daily[a] || {})[k];
      if (!v) continue;
      for (const f of BUCKET_KEYS) s[f] += Number(v[f]) || 0;
      if ((v.logins || 0) > 0 || (v.submits || 0) > 0) acc++;
    }
    series.push(Object.assign({ date: k, accounts: acc }, s));
  }
  return series;
}

/** 某个账号的明细流水（倒序）+ 分页 */
function eventsOf(id, fromTs, toTs, page, size) {
  const all = db.events.filter(e => e.account === id && e.t >= fromTs && e.t <= toTs);
  const total = all.length;
  const list = all.sort((a, b) => b.t - a.t).slice((page - 1) * size, page * size);
  return { total: total, list: list };
}

/** 某个账号的历史会话（倒序）+ 分页 */
function sessionsOf(id, fromTs, toTs, page, size) {
  const all = db.sessionsLog.filter(s => s.account === id && s.end >= fromTs && s.start <= toTs);
  const total = all.length;
  const list = all.sort((a, b) => b.start - a.start).slice((page - 1) * size, page * size);
  return { total: total, list: list };
}

function adminOps(page, size) {
  const total = db.adminOps.length;
  const list = db.adminOps.slice().sort((a, b) => b.t - a.t).slice((page - 1) * size, page * size);
  return { total: total, list: list };
}

/** 该文件体积（字节），不存在返回 0 */
function fileBytes(file) {
  try { return fs.statSync(file).size; } catch (e) { return 0; }
}

module.exports = {
  FILE: FILE,
  HEARTBEAT_MS: HEARTBEAT_MS,
  MAX_TICK_MS: MAX_TICK_MS,
  IDLE_END_MS: IDLE_END_MS,
  BUCKET_KEYS: BUCKET_KEYS,
  load: load,
  flush: flush,
  db: () => db,
  sessions: sessions,
  dateKey: dateKey,
  dateKeysBetween: dateKeysBetween,
  maskIp: maskIp,
  diffWrite: diffWrite,
  ensureAccount: ensureAccount,
  addTo: addTo,
  noteLogin: noteLogin,
  sessionStart: sessionStart,
  sessionBeat: sessionBeat,
  sessionEnd: sessionEnd,
  pruneSessions: pruneSessions,
  liveSessions: liveSessions,
  recordWrite: recordWrite,
  count: count,
  adminOp: adminOp,
  aggregate: aggregate,
  trend: trend,
  eventsOf: eventsOf,
  sessionsOf: sessionsOf,
  adminOps: adminOps,
  emptyStat: emptyStat,
  fileBytes: fileBytes
};
