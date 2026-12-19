/**
 * 积分系统桥接模块（points-bridge）
 *
 * 目的：让导师系统能在**不修改积分系统任何文件**的前提下，读写「积分兑换系统」的数据。
 *
 * 背景与约束：
 *   · 积分兑换系统是独立 Node 服务（默认 3000 端口，data/db.json 存储），有自己的一套
 *     老师账号（目前只有 1 个统一账号「易而知」）与学生账号。
 *   · 它的会话（Cookie sid）**不会互踢**，且持久化到 data/sessions.json（12 小时有效），
 *     所以导师系统后端可以长期持有一个服务账号会话，不会把老师自己网页上的登录顶掉。
 *   · 它的学生记录以 `id: s_001` 为主键，而导师系统的所有记录只记 `student: 姓名`。
 *     因此**姓名是唯一可用的连接键**，必须做姓名对齐（见 NAME_ALIAS）。
 *   · 绝不能直接读写 data/db.json —— 两个进程同时写会互相覆盖（对应导师系统当年
 *     「整份保存覆盖掉密码表」的事故模式）。
 *
 * 用法（服务端）：
 *   const PB = require('./points-bridge');
 *   PB.init({ base: 'http://127.0.0.1:3000', username: '易而知', password: '...' });
 *   await PB.getStudents();                    // 学生 + 当前积分
 *   await PB.adjustByName('样例人员', 5, '课堂表现'); // 按姓名加/扣分
 *
 * 该模块自身不做任何定时任务、不写本地文件，可安全地被 server.js 按需 require。
 */

const http = require('http');
const { URL } = require('url');

const DEFAULT_BASE = 'http://127.0.0.1:3000';
/* 会话缓存：token 有效 12 小时，这里提前 10 分钟过期重登 */
const SESSION_TTL = 11 * 60 * 60 * 1000;

/**
 * 姓名别名：**导师系统（及 5 个学科）的写法 → 积分系统的写法**
 * 两边历史数据不一致，接入前必须显式声明；等积分系统数据改正后可清空此表。
 */
const NAME_ALIAS = {};

let CFG = { base: DEFAULT_BASE, username: '', password: '', code: '', timeout: 8000 };
let SESS = { token: '', at: 0 };
let NAME_CACHE = { map: null, at: 0 };

function init(opts) {
  CFG = Object.assign({}, CFG, opts || {});
  if (CFG.base) CFG.base = String(CFG.base).replace(/\/+$/, '');
  SESS = { token: '', at: 0 };
  NAME_CACHE = { map: null, at: 0 };
}

/** 统一把姓名规范成积分系统的写法 */
function normName(name) {
  const n = String(name == null ? '' : name).trim();
  return NAME_ALIAS[n] || n;
}

/** 一次底层 HTTP 调用，自动带 Cookie */
function call(method, path, bodyObj, token) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(CFG.base + path); } catch (e) { return reject(new Error('积分系统地址无效：' + CFG.base)); }
    const payload = bodyObj == null ? null : Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const headers = { 'Accept': 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = payload.length;
    }
    if (token) headers['Cookie'] = 'sid=' + token;
    const req = http.request({
      host: u.hostname, port: u.port || 80, path: u.pathname + (u.search || ''),
      method, headers,
    }, res => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', c => buf += c);
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(buf); } catch (e) { /* 非 JSON 原样返回 */ }
        // 从 Set-Cookie 里抓 sid
        let sid = '';
        const sc = res.headers['set-cookie'];
        if (sc) for (const line of [].concat(sc)) {
          const m = /(?:^|;\s*)sid=([^;]+)/.exec(line);
          if (m) sid = m[1];
        }
        resolve({ status: res.statusCode, json: j, text: j ? null : buf.slice(0, 400), sid });
      });
    });
    req.on('error', e => reject(new Error('连接积分系统失败（' + CFG.base + '）：' + e.message)));
    req.setTimeout(CFG.timeout, () => { req.destroy(new Error('积分系统响应超时')); });
    if (payload) req.write(payload);
    req.end();
  });
}

/** 登录（带缓存）；返回 token */
let LOGIN_PENDING = null;
async function login(force) {
  if (LOGIN_PENDING) return LOGIN_PENDING;
  LOGIN_PENDING = performLogin(force).finally(() => { LOGIN_PENDING = null; });
  return LOGIN_PENDING;
}
async function performLogin(force) {
  const fresh = SESS.token && (Date.now() - SESS.at < SESSION_TTL);
  if (fresh && !force) return SESS.token;
  let r;
  if (CFG.code) {
    // 积分管理后台：口令登录（唯一入口）
    r = await call('POST', '/api/admin/login', { code: CFG.code });
  } else {
    if (!CFG.username || !CFG.password) throw new Error('未配置积分系统服务口令（code）或账号（username/password）');
    r = await call('POST', '/api/login', { username: CFG.username, password: CFG.password });
  }
  if (!r.json || !r.json.ok) {
    throw new Error('积分系统登录失败：' + ((r.json && r.json.error) || r.text || ('HTTP ' + r.status)));
  }
  if (!r.sid) throw new Error('积分系统登录成功但未返回会话 Cookie');
  SESS = { token: r.sid, at: Date.now() };
  return SESS.token;
}

/** 带自动重登的调用：401 时重登一次再试 */
async function authed(method, path, bodyObj) {
  let t = await login();
  let r = await call(method, path, bodyObj, t);
  if (r.status === 401) {
    t = await login(true);
    r = await call(method, path, bodyObj, t);
  }
  if (!r.json) throw new Error('积分系统返回异常：' + (r.text || ('HTTP ' + r.status)));
  if (r.json.ok === false) {
    const e = new Error(r.json.error || '积分系统返回失败');
    e.code = r.status;
    throw e;
  }
  return r.json;
}

/** 健康检查：能否连上并拿到数据 */
async function health() {
  try {
    const t0 = Date.now();
    await login();
    return { ok: true, base: CFG.base, latencyMs: Date.now() - t0 };
  } catch (e) {
    return { ok: false, base: CFG.base, error: e.message };
  }
}

/** 拉全部学生（姓名 → { id, sid, name, total, ... }），带 60 秒缓存 */
async function getStudents(force) {
  if (!force && NAME_CACHE.map && Date.now() - NAME_CACHE.at < 60 * 1000) return NAME_CACHE.map;
  const j = await authed('GET', '/api/teacher/students');
  // 兼容两种返回：{data:[...]} / {students:[...]}
  const list = (j.data && (j.data.students || j.data.list)) || j.students || (Array.isArray(j.data) ? j.data : []);
  const map = new Map();
  (list || []).forEach(s => {
    if (!s || !s.name) return;
    map.set(s.name, {
      id: s.id, sid: s.sid, name: s.name,
      total: s.total != null ? s.total : ((s.base || 0) + (s.bonus || 0)),
      base: s.base, bonus: s.bonus, frozen: !!s.frozen,
      combo: s.combo, lang: s.lang,
    });
  });
  NAME_CACHE = { map, at: Date.now() };
  return map;
}

/** 按姓名取学生；找不到返回 null */
async function findStudent(name) {
  const map = await getStudents();
  return map.get(normName(name)) || null;
}

/**
 * 按姓名加/扣分。
 * @param {string} name    学生姓名（导师系统的写法，会自动别名转换）
 * @param {number} points  正数加分 / 负数扣分
 * @param {string} reason  事由（积分系统会写进流水，必填）
 * @param {object} opt     { category, exempt, override, presetId }
 */
async function adjustByName(name, points, reason, opt) {
  const stu = await findStudent(name);
  if (!stu) {
    const e = new Error('积分系统中找不到该学生：' + name + '（请检查姓名是否一致）');
    e.code = 404;
    throw e;
  }
  const body = Object.assign({
    studentId: stu.id,
    points: Math.round(Number(points)),
    reason: String(reason || '').trim() || '导师系统同步',
  }, opt || {});
  const j = await authed('POST', '/api/teacher/adjust', body);
  NAME_CACHE.at = 0;   // 积分已变，清缓存
  return j;
}

/**
 * 某学生的积分流水（用于在导师系统里展示）。
 * 注意：积分系统 /api/teacher/logs 不支持 studentId 参数（只有 range/type/q），
 * 且 q 会同时匹配「事由」文本，容易混进别人的记录，所以在本地按 studentId 精确过滤。
 * 该接口单次最多返回 400 条，取到的只是近期流水。
 */
async function getLogs(name, range) {
  const stu = await findStudent(name);
  if (!stu) return [];
  const j = await authed('GET', '/api/teacher/logs?range=' + encodeURIComponent(range || 'all'));
  const list = (j.data && (j.data.list || j.data.logs)) || j.list || j.logs || (Array.isArray(j.data) ? j.data : []);
  return (list || []).filter(l => l && l.studentId === stu.id);
}

/**
 * 姓名对齐检查：把导师系统里出现的学生姓名与积分系统名单比对。
 * @param {string[]} mentorNames 导师系统涉及的学生姓名
 * @returns {{ matched:string[], missing:string[], suggest:Array<{name:string,like:string}> }}
 */
async function alignNames(mentorNames) {
  const map = await getStudents(true);
  const matched = [], missing = [], suggest = [];
  const pool = [...map.keys()];
  for (const raw of mentorNames) {
    const n = normName(raw);
    if (map.has(n)) { matched.push(raw); continue; }
    missing.push(raw);
    // 简单相似度：同长度且只差 1 个字 → 给出候选，便于人工确认
    const cand = pool.filter(p => p.length === n.length && [...p].filter((ch, i) => ch !== n[i]).length <= 1);
    if (cand.length) suggest.push({ name: raw, like: cand.join('/') });
  }
  return { matched, missing, suggest };
}

/**
 * 删除一条加分/扣分记录，并由积分系统自动回退对应积分。
 * 用于「导师在导师系统里点撤销」→ 积分同步回退。只有 add/deduct 可删，兑换记录不能删。
 * @param {string} logId 流水 id（形如 l_xxx），可用 getLogs() 取得
 */
async function deleteLog(logId) {
  const id = String(logId || '').trim();
  if (!id) throw new Error('缺少流水 id');
  const j = await authed('DELETE', '/api/teacher/log/' + encodeURIComponent(id));
  NAME_CACHE.at = 0;
  return j;
}

/**
 * 兑换记录（含已撤销）。用于在导师系统里展示「兑换」列与明细。
 * 返回 { list, summaryByStudent, totalCount, totalCost }，list 每项含
 *   { id, studentId, studentName, rewardName, cost, status, createdAt, cancelledAt }
 * status: done=已完成 / cancelled=已撤销；汇总只统计 done。
 */
async function getRedemptions(range) {
  const j = await authed('GET', '/api/teacher/redemptions?range=' + encodeURIComponent(range || 'all'));
  const list = (j && (j.list || (j.data && j.data.list))) || [];
  const byStudent = (j && (j.summaryByStudent || (j.data && j.data.summaryByStudent))) || [];
  return {
    list: Array.isArray(list) ? list : [],
    summaryByStudent: Array.isArray(byStudent) ? byStudent : [],
    totalCount: (j && j.totalCount) || 0,
    totalCost: (j && j.totalCost) || 0,
  };
}

/** 兑换商品目录（用于后续「可兑换什么」的展示，当前仅透传） */
async function getCatalog() {
  const j = await authed('GET', '/api/teacher/catalog');
  // 该接口是 ok(res, db.catalog)，数组被塞进 data 字段
  const list = (j && (j.catalog || (Array.isArray(j.data) ? j.data : (j.data && j.data.catalog)) || j.list)) || [];
  return Array.isArray(list) ? list : [];
}

/**
 * 导师代学生兑换：直接算批准（approved=true）。
 * @param {string} name    学生姓名（导师系统写法）
 * @param {string} rewardId 奖项 id
 * @param {string} operator 真实操作导师姓名（写入批准人，缺省用服务账号）
 */
async function redeemFor(name, rewardId, operator) {
  const stu = await findStudent(name);
  if (!stu) {
    const e = new Error('积分系统中找不到该学生：' + name);
    e.code = 404;
    throw e;
  }
  const j = await authed('POST', '/api/teacher/redeem', {
    studentId: stu.id,
    rewardId: String(rewardId || ''),
    operator: operator || undefined,
  });
  NAME_CACHE.at = 0;
  return j;
}

/** 自定义代兑换：导师指定物品名与消耗积分（不走奖项目录） */
async function redeemCustom(name, itemName, cost, note, operator) {
  const stu = await findStudent(name);
  if (!stu) {
    const e = new Error('积分系统中找不到该学生：' + name);
    e.code = 404;
    throw e;
  }
  const j = await authed('POST', '/api/teacher/redeem-custom', {
    studentId: stu.id,
    name: String(itemName || '').trim(),
    cost: Number(cost) || 0,
    note: note || '',
    operator: operator || undefined,
  });
  NAME_CACHE.at = 0;
  return j;
}

/** 批准一条待审批兑换（pending → done）。operator = 真实操作导师姓名 */
async function approveRedemption(id, operator) {
  const j = await authed('POST', '/api/teacher/redemption/' + encodeURIComponent(id) + '/approve', { operator: operator || undefined });
  NAME_CACHE.at = 0;
  return j;
}

/** 拒绝一条待审批兑换（pending → rejected，退回积分）。operator = 真实操作导师姓名 */
async function rejectRedemption(id, operator) {
  const j = await authed('POST', '/api/teacher/redemption/' + encodeURIComponent(id) + '/reject', { operator: operator || undefined });
  NAME_CACHE.at = 0;
  return j;
}

/** 撤回一条已批准的兑换（done → cancelled，退回积分）。operator = 真实操作导师姓名 */
async function cancelRedemption(id, operator) {
  const j = await authed('POST', '/api/teacher/redemption/' + encodeURIComponent(id) + '/cancel', { operator: operator || undefined });
  NAME_CACHE.at = 0;
  return j;
}

/** 待审批兑换列表（status=pending） */
async function getPendingRedemptions() {
  const { list } = await getRedemptions('all');
  return (list || []).filter(r => r && r.status === 'pending');
}

module.exports = {
  init, health, login, getStudents, findStudent, adjustByName, getLogs, deleteLog,
  getRedemptions, getCatalog, redeemFor, redeemCustom, approveRedemption, rejectRedemption,
  cancelRedemption, getPendingRedemptions, alignNames,
  normName, NAME_ALIAS,
};
